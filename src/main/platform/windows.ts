import { app, shell } from 'electron';
import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFileSync, existsSync, rmSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import type { PermissionState, PlatformInfo, Settings } from '@shared/types';
import type { PermissionKind, PlatformAdapter } from './adapter';
import { nativeDir } from '../paths';

const VERB_KEYS = ['HKCU\\Software\\Classes\\*\\shell\\Orbit', 'HKCU\\Software\\Classes\\Directory\\shell\\Orbit'];

function reg(args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile('reg.exe', args, { windowsHide: true, timeout: 15_000 }, (err, stdout) => {
      resolve({ code: err ? ((err as NodeJS.ErrnoException & { code?: number }).code as unknown as number) || 1 : 0, out: String(stdout) });
    });
  });
}

/** The command line Explorer runs. Paths are passed as %1 by Explorer, never interpolated by Orbit. */
function launchCommand(): string {
  const exe = process.execPath;
  if (app.isPackaged) return `"${exe}" --convert "%1"`;
  return `"${exe}" "${app.getAppPath()}" --convert "%1"`;
}

function sendToPath(): string {
  return join(app.getPath('appData'), 'Microsoft', 'Windows', 'SendTo', 'Orbit.lnk');
}

/**
 * A long-lived STA PowerShell process that answers "selection" requests. Starting PowerShell and
 * compiling the C# shim takes ~1 s, so it is kept warm and restarted on demand.
 * The script is sent with -EncodedCommand: execution policy applies to script files, so the policy
 * is respected without changing it.
 */
class ShellHelper {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private buf = '';
  private waiters: ((line: string | null) => void)[] = [];

  private start(): void {
    const script = readFileSync(join(nativeDir(), 'orbit-helper.ps1'), 'utf8');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const proc = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Sta', '-EncodedCommand', encoded], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (c: string) => {
      this.buf += c;
      let nl: number;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (line.startsWith('{')) this.waiters.shift()?.(line);
      }
    });
    proc.stderr.resume();
    proc.on('exit', () => {
      this.proc = null;
      for (const w of this.waiters.splice(0)) w(null);
    });
    this.proc = proc;
  }

  async request(cmd: 'ping' | 'selection', timeoutMs = 8000): Promise<{ ok: boolean; paths?: string[]; error?: string } | null> {
    if (!this.proc) this.start();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const i = this.waiters.indexOf(waiter);
        if (i >= 0) this.waiters.splice(i, 1);
        resolve(null);
      }, timeoutMs);
      const waiter = (line: string | null) => {
        clearTimeout(timer);
        if (!line) return resolve(null);
        try {
          resolve(JSON.parse(line));
        } catch {
          resolve(null);
        }
      };
      this.waiters.push(waiter);
      this.proc!.stdin.write(`${cmd}\n`);
    });
  }

  dispose(): void {
    this.proc?.stdin.end();
    this.proc?.kill();
    this.proc = null;
  }
}

export class WindowsAdapter implements PlatformAdapter {
  readonly platform = 'win32' as const;
  private helper = new ShellHelper();
  private installed = false;

  async init(): Promise<void> {
    this.installed = await this.integrationInstalled();
    // Warm the helper in the background so the first shortcut press is fast.
    setTimeout(() => void this.helper.request('ping', 15_000), 4000).unref();
  }

  async getSelectedFiles(): Promise<string[] | null> {
    const res = await this.helper.request('selection');
    if (!res || !res.ok) return null;
    const paths = (res.paths ?? []).filter((p) => typeof p === 'string' && isAbsolute(p) && existsSync(p));
    return paths.length ? paths : null;
  }

  capabilities(): PlatformInfo['capabilities'] {
    return {
      selectionDetection: true,
      contextMenu: true,
      contextMenuLabel: 'Explorer "Convert with Orbit" + Send To',
      dragGesture: true,
      trayDrop: false,
      loginItem: true
    };
  }

  permissions(): PlatformInfo['permissions'] {
    return { accessibility: 'not-required', automation: 'not-required' };
  }

  async requestPermission(_kind: PermissionKind): Promise<PermissionState> {
    return 'not-required';
  }

  async openPermissionSettings(): Promise<void> {
    /* Windows needs no special permissions. */
  }

  async installIntegration(): Promise<{ ok: boolean; message: string }> {
    const icon = `"${process.execPath}",0`;
    for (const key of VERB_KEYS) {
      const steps: string[][] = [
        ['add', key, '/ve', '/d', 'Convert with Orbit', '/f'],
        ['add', key, '/v', 'Icon', '/d', icon, '/f'],
        ['add', key, '/v', 'MultiSelectModel', '/d', 'Player', '/f'],
        ['add', `${key}\\command`, '/ve', '/d', launchCommand(), '/f']
      ];
      for (const s of steps) {
        const r = await reg(s);
        if (r.code !== 0) return { ok: false, message: 'Could not write the Explorer context-menu entry.' };
      }
    }
    const ok = shell.writeShortcutLink(sendToPath(), 'create', {
      target: process.execPath,
      args: app.isPackaged ? '--convert' : `"${app.getAppPath()}" --convert`,
      description: 'Convert with Orbit',
      icon: process.execPath,
      iconIndex: 0
    });
    this.installed = true;
    return {
      ok: true,
      message: ok
        ? 'Added "Convert with Orbit" to the Explorer context menu (Windows 11: under "Show more options") and to Send To.'
        : 'Added the Explorer context-menu entry. The Send To shortcut could not be created.'
    };
  }

  async uninstallIntegration(): Promise<{ ok: boolean; message: string }> {
    for (const key of VERB_KEYS) await reg(['delete', key, '/f']);
    rmSync(sendToPath(), { force: true });
    this.installed = false;
    return { ok: true, message: 'Removed Orbit from the Explorer context menu and Send To.' };
  }

  async integrationInstalled(): Promise<boolean> {
    const r = await reg(['query', `${VERB_KEYS[0]}\\command`, '/ve']);
    return r.code === 0;
  }

  setLaunchAtLogin(enabled: boolean): void {
    app.setLoginItemSettings({ openAtLogin: enabled, args: app.isPackaged ? ['--hidden'] : [app.getAppPath(), '--hidden'] });
  }

  reveal(path: string): void {
    shell.showItemInFolder(path);
  }

  updateDockVisibility(): void {
    /* Windows uses the taskbar while the main window is open, and the tray otherwise. */
  }

  canUseGestureHook(): boolean {
    return true;
  }

  modifierLabel(m: Settings['dragGesture']['modifier']): string {
    return { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', meta: 'Win' }[m];
  }

  isInstalledCached(): boolean {
    return this.installed;
  }

  dispose(): void {
    this.helper.dispose();
  }
}

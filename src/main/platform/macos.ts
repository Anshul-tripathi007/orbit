import { app, shell, systemPreferences } from 'electron';
import { execFile } from 'node:child_process';
import { promises as fs, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { APP_ID } from '@shared/constants';
import type { PermissionState, PlatformInfo, Settings } from '@shared/types';
import type { PermissionKind, PlatformAdapter } from './adapter';
import { nativeDir } from '../paths';

const WORKFLOW_NAME = 'Convert with Orbit.workflow';

function run(cmd: string, args: string[], timeout = 10_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/** Finder selection via Apple Events. Paths come back as text; nothing is ever interpolated into the script. */
const FINDER_SELECTION_SCRIPT = [
  'tell application "Finder"',
  'set sel to selection',
  'set out to ""',
  'repeat with i in sel',
  'try',
  'set out to out & POSIX path of (i as alias) & linefeed',
  'end try',
  'end repeat',
  'return out',
  'end tell'
];

export class MacAdapter implements PlatformAdapter {
  readonly platform = 'darwin' as const;
  private automation: PermissionState = 'unknown';

  async init(): Promise<void> {
    /* nothing to warm up */
  }

  private async frontmostBundleId(): Promise<string | null> {
    // lsappinfo needs no special permission (unlike System Events).
    const front = await run('/usr/bin/lsappinfo', ['front']);
    const asn = front.stdout.trim();
    if (front.code !== 0 || !asn) return null;
    const info = await run('/usr/bin/lsappinfo', ['info', '-only', 'bundleid', asn]);
    const m = /"CFBundleIdentifier"="([^"]+)"/.exec(info.stdout);
    return m ? m[1]! : null;
  }

  async getSelectedFiles(): Promise<string[] | null> {
    const front = await this.frontmostBundleId();
    if (front !== 'com.apple.finder') return null;
    const args = FINDER_SELECTION_SCRIPT.flatMap((l) => ['-e', l]);
    const res = await run('/usr/bin/osascript', args, 8000);
    if (res.code !== 0) {
      // -1743: the user denied Automation access to Finder.
      if (/-1743|not authori[sz]ed/i.test(res.stderr)) this.automation = 'denied';
      return null;
    }
    this.automation = 'granted';
    const paths = res.stdout
      .split('\n')
      .map((s) => s.trim().replace(/\/$/, '') || s.trim())
      .filter((p) => p && isAbsolute(p) && existsSync(p));
    return paths.length ? paths : null;
  }

  capabilities(): PlatformInfo['capabilities'] {
    return {
      selectionDetection: true,
      contextMenu: true,
      contextMenuLabel: 'Finder Quick Action "Convert with Orbit"',
      dragGesture: true,
      trayDrop: true,
      loginItem: true
    };
  }

  permissions(): PlatformInfo['permissions'] {
    return {
      accessibility: systemPreferences.isTrustedAccessibilityClient(false) ? 'granted' : 'not-determined',
      automation: this.automation
    };
  }

  async requestPermission(kind: PermissionKind): Promise<PermissionState> {
    if (kind === 'accessibility') {
      // Shows the system prompt that deep-links to System Settings → Privacy → Accessibility.
      return systemPreferences.isTrustedAccessibilityClient(true) ? 'granted' : 'not-determined';
    }
    // Asking Finder for its selection triggers the one-time Automation consent dialog.
    const res = await run('/usr/bin/osascript', ['-e', 'tell application "Finder" to get name of startup disk'], 60_000);
    this.automation = res.code === 0 ? 'granted' : /-1743/.test(res.stderr) ? 'denied' : 'unknown';
    return this.automation;
  }

  async openPermissionSettings(kind: PermissionKind): Promise<void> {
    const pane = kind === 'accessibility' ? 'Privacy_Accessibility' : 'Privacy_Automation';
    await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`);
  }

  private servicesDir(): string {
    return join(homedir(), 'Library', 'Services');
  }

  async installIntegration(): Promise<{ ok: boolean; message: string }> {
    const src = join(nativeDir(), WORKFLOW_NAME);
    const dest = join(this.servicesDir(), WORKFLOW_NAME);
    try {
      await fs.mkdir(this.servicesDir(), { recursive: true });
      await fs.rm(dest, { recursive: true, force: true });
      await fs.cp(src, dest, { recursive: true });
      const doc = join(dest, 'Contents', 'document.wflow');
      const text = await fs.readFile(doc, 'utf8');
      await fs.writeFile(doc, text.replaceAll('__ORBIT_BUNDLE_ID__', APP_ID), 'utf8');
      await run('/System/Library/CoreServices/pbs', ['-update']);
      return {
        ok: true,
        message: 'Installed the "Convert with Orbit" Quick Action. Right-click files in Finder → Quick Actions. You may need to enable it in System Settings → Keyboard → Keyboard Shortcuts → Services.'
      };
    } catch (e) {
      return { ok: false, message: `Could not install the Quick Action: ${(e as Error).message}` };
    }
  }

  async uninstallIntegration(): Promise<{ ok: boolean; message: string }> {
    await fs.rm(join(this.servicesDir(), WORKFLOW_NAME), { recursive: true, force: true });
    await run('/System/Library/CoreServices/pbs', ['-update']);
    return { ok: true, message: 'Removed the Quick Action.' };
  }

  async integrationInstalled(): Promise<boolean> {
    return existsSync(join(this.servicesDir(), WORKFLOW_NAME));
  }

  setLaunchAtLogin(enabled: boolean): void {
    app.setLoginItemSettings({ openAtLogin: enabled, type: 'mainAppService' });
  }

  reveal(path: string): void {
    shell.showItemInFolder(path);
  }

  updateDockVisibility(mainWindowVisible: boolean, settings: Settings): void {
    if (!app.dock) return;
    if (mainWindowVisible || !settings.backgroundMode) void app.dock.show();
    else app.dock.hide();
  }

  canUseGestureHook(): boolean {
    return systemPreferences.isTrustedAccessibilityClient(false);
  }

  modifierLabel(m: Settings['dragGesture']['modifier']): string {
    return { ctrl: '⌃ Control', alt: '⌥ Option', shift: '⇧ Shift', meta: '⌘ Command' }[m];
  }

  dispose(): void {
    /* nothing */
  }
}

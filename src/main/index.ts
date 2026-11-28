import { app } from 'electron';
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { APP_ID } from '@shared/constants';
import { hardenDefaultSession, hardenWebContents, registerSchemes } from './security/electron';
import { CancelledError, EngineError } from './engines/types';
import type { PureRunner } from './engines';
import type { WorkerMessage } from './engines/pure-types';
import createPureWorker from './engines/worker?nodeWorker';
import type { OrbitApp } from './app';

const argv = process.argv.slice(1);
const SELFTEST = argv.includes('--selftest');

/** Extracts file paths handed over by Explorer / Send To / the CLI. */
function filesFromArgv(args: string[]): string[] {
  const idx = args.indexOf('--convert');
  const candidates = idx >= 0 ? args.slice(idx + 1) : args.filter((a) => !a.startsWith('-'));
  return candidates.filter((a) => isAbsolute(a) && a !== process.execPath && a !== app.getAppPath() && existsSync(a));
}

const workerRunner: PureRunner = (job, ctx) =>
  new Promise<void>((resolve, reject) => {
    const worker = createPureWorker({ workerData: job, resourceLimits: { maxOldGenerationSizeMb: 2048 } });
    let settled = false;
    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      ctx.signal.removeEventListener('abort', onAbort);
      void worker.terminate();
      if (err) reject(err);
      else resolve();
    };
    const onAbort = () => done(new CancelledError());
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    worker.on('message', (m: WorkerMessage) => {
      if (m.type === 'progress') ctx.progress(m.fraction);
      else if (m.type === 'warn') ctx.warn(m.message);
      else if (m.type === 'done') done();
      else if (m.type === 'error') done(new EngineError(m.message, m.code));
    });
    worker.on('error', (e) => done(e));
    worker.on('exit', (code) => done(code === 0 ? undefined : new EngineError(`Worker exited (${code}); the file may be too large`, 'WORKER_EXIT')));
  });

// Isolated profile for tests (never used in normal runs).
if (process.env.ORBIT_USER_DATA) app.setPath('userData', process.env.ORBIT_USER_DATA);

registerSchemes();
hardenWebContents();
app.setAppUserModelId(APP_ID);
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling,MediaSessionService');

if (!SELFTEST && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  const early: string[] = [];
  let orbit: OrbitApp | null = null;

  // macOS delivers files (Quick Action, `open -b`, Dock drops) through open-file, possibly before ready.
  app.on('open-file', (e, path) => {
    e.preventDefault();
    if (orbit) orbit.queueOpenFiles([path]);
    else early.push(path);
  });

  app.on('second-instance', (_e, args) => {
    const files = filesFromArgv(args.slice(1));
    if (!orbit) return;
    if (files.length) orbit.queueOpenFiles(files);
    else orbit.windows.showMain();
  });

  app.on('window-all-closed', () => {
    /* Orbit keeps running in the tray / menu bar. */
  });

  app.on('activate', () => orbit?.windows.showMain());

  app.on('before-quit', () => {
    (globalThis as { __orbitQuitting?: boolean }).__orbitQuitting = true;
  });

  app.on('will-quit', (e) => {
    if (!orbit) return;
    e.preventDefault();
    const o = orbit;
    orbit = null;
    void o.shutdown().finally(() => app.exit(0));
  });

  void app.whenReady().then(async () => {
    hardenDefaultSession();
    if (SELFTEST) {
      const { runSelftest } = await import('./selftest');
      const code = await runSelftest(workerRunner);
      app.exit(code);
      return;
    }
    const { createAdapter } = await import('./platform');
    const { OrbitApp } = await import('./app');
    const { registerIpc } = await import('./ipc');
    const adapter = await createAdapter();
    orbit = new OrbitApp(adapter, workerRunner);
    registerIpc(orbit);
    // Test hook for Playwright end-to-end tests only.
    if (process.env.ORBIT_E2E === '1') (globalThis as { __orbit?: unknown }).__orbit = orbit;
    const files = [...early, ...filesFromArgv(argv)];
    const loginLaunch = process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin;
    const hidden = argv.includes('--hidden') || loginLaunch || files.length > 0;
    await orbit.start({ hidden });
    if (files.length) orbit.queueOpenFiles(files);
  });
}

/**
 * IPC surface. Every handler:
 *  1. verifies the sender is one of Orbit's own windows showing app content, and
 *  2. validates its payload with zod before doing anything.
 * Renderers get no generic filesystem, shell or process access.
 */
import { ipcMain, type IpcMainInvokeEvent, type IpcMainEvent } from 'electron';
import { z } from 'zod';
import { IPC } from '@shared/ipc';
import { acceleratorSchema, convertRequestSchema, idSchema, pathListSchema, pathSchema } from '@shared/validation';
import { isAppUrl } from '../security/electron';
import type { OrbitApp } from '../app';

type Role = 'any' | 'main' | 'overlay' | 'toast' | 'dropzone' | 'main+overlay';

function senderAllowed(app: OrbitApp, e: IpcMainInvokeEvent | IpcMainEvent, role: Role): boolean {
  const url = e.senderFrame?.url ?? '';
  if (!isAppUrl(url)) return false;
  const w = app.windows;
  const id = e.sender.id;
  switch (role) {
    case 'main':
      return !!w.main && !w.main.isDestroyed() && w.main.webContents.id === id;
    case 'overlay':
      return !!w.overlay && !w.overlay.isDestroyed() && w.overlay.webContents.id === id;
    case 'toast':
      return !!w.toast && !w.toast.isDestroyed() && w.toast.webContents.id === id;
    case 'main+overlay':
      return senderAllowed(app, e, 'main') || senderAllowed(app, e, 'overlay');
    case 'dropzone':
      return !!w.dropzone && !w.dropzone.isDestroyed() && w.dropzone.webContents.id === id;
    default:
      return w.allWebContentsIds().has(id);
  }
}

function handle<S extends z.ZodType>(
  app: OrbitApp,
  channel: string,
  role: Role,
  schema: S,
  fn: (arg: z.infer<S>, e: IpcMainInvokeEvent) => unknown
): void {
  ipcMain.handle(channel, async (e, raw: unknown) => {
    if (!senderAllowed(app, e, role)) throw new Error('Unauthorized IPC sender');
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new Error(`Invalid request: ${parsed.error.issues[0]?.message ?? 'bad payload'}`);
    return fn(parsed.data, e);
  });
}

const none = z.undefined().or(z.null());
const permissionKind = z.enum(['accessibility', 'automation']);
const choiceSchema = z.object({
  actionId: z.string().max(64),
  options: z.record(z.string().max(64), z.union([z.string().max(512), z.number().finite(), z.boolean(), z.null()])),
  paths: pathListSchema.optional()
});

export function registerIpc(app: OrbitApp): void {
  handle(app, IPC.settingsGet, 'any', none, () => app.settings.get());
  handle(app, IPC.settingsUpdate, 'main', z.record(z.string(), z.unknown()), (patch) => app.updateSettings(patch));
  handle(app, IPC.settingsReset, 'main', none, () => app.resetSettings());
  handle(app, IPC.platformInfo, 'any', none, () => app.platformInfo());
  handle(app, IPC.filesDescribe, 'any', pathListSchema, (paths) => app.describeFiles(paths));
  handle(app, IPC.filesPick, 'main', none, () => app.pickFiles());
  handle(app, IPC.folderPick, 'main', none, () => app.pickFolder());
  handle(app, IPC.convert, 'main', convertRequestSchema, (req) => app.convert(req));
  handle(app, IPC.jobCancel, 'any', idSchema, (id) => app.queue.cancel(id));
  handle(app, IPC.jobDismiss, 'any', idSchema, (id) => app.queue.dismiss(id));
  handle(app, IPC.jobsGet, 'any', none, () => app.queue.list());
  handle(app, IPC.historyGet, 'main', none, () => app.history.list());
  handle(app, IPC.historyRemove, 'main', idSchema, (id) => app.history.remove(id));
  handle(app, IPC.historyClear, 'main', none, () => app.history.clear());
  handle(app, IPC.historyRepeat, 'main', idSchema, (id) => app.repeatHistory(id));
  handle(app, IPC.statsGet, 'main', none, () => app.history.getStats());
  handle(app, IPC.openPath, 'any', pathSchema, (p) => app.openOutput(p));
  handle(app, IPC.revealPath, 'any', pathSchema, (p) => app.revealOutput(p));
  handle(app, IPC.mediaProbe, 'main', pathSchema, (p) => app.probeMedia(p));
  handle(app, IPC.watchStatus, 'main', none, () => app.watcher.statuses());
  handle(app, IPC.shortcutTest, 'main', z.string().max(64), (acc) => {
    const parsed = acceleratorSchema.safeParse(acc);
    if (!parsed.success) return { ok: false, error: 'Use at least one modifier (Ctrl/Cmd/Alt/Win) plus a key.' };
    return app.testShortcut(parsed.data);
  });
  handle(app, IPC.permissionRequest, 'main', permissionKind, (k) => app.requestPermission(k));
  handle(app, IPC.permissionSettings, 'main', permissionKind, (k) => app.adapter.openPermissionSettings(k));
  handle(app, IPC.integrationInstall, 'main', none, () => app.installIntegration());
  handle(app, IPC.integrationUninstall, 'main', none, () => app.uninstallIntegration());
  handle(app, IPC.windowOpenMain, 'any', z.string().max(32).optional().or(z.null()), (page) => void app.windows.showMain(page ?? undefined));
  handle(app, IPC.windowControl, 'main', z.enum(['minimize', 'close']), (a) => {
    const w = app.windows.main;
    if (!w) return;
    if (a === 'minimize') w.minimize();
    else w.close();
  });
  handle(app, IPC.ringFromApp, 'main+overlay', pathListSchema, (paths) => app.showRing(paths));
  handle(app, IPC.overlayChoose, 'overlay', choiceSchema, (c) => app.onOverlayChoice(c));
  handle(app, IPC.overlayCancel, 'overlay', none, () => app.cancelOverlay());
  handle(app, IPC.overlayReady, 'overlay', none, () => app.windows.markOverlayReady());
  handle(app, IPC.toastResize, 'toast', z.number().min(0).max(4000), (h) => app.windows.resizeToast(h));
  handle(app, IPC.dropzoneDrop, 'dropzone', pathListSchema, (paths) => app.showRing(paths));
}

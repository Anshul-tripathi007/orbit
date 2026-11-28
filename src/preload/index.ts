/**
 * Preload for every Orbit window. Exposes a narrow, typed API (window.orbit). No Node, fs, shell or
 * arbitrary IPC is reachable from renderer code.
 */
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import { IPC, PUSH, type OrbitAPI } from '../shared/ipc';

const invoke = (channel: string, arg?: unknown) => ipcRenderer.invoke(channel, arg);

function on<T>(channel: string, cb: (payload: T) => void) {
  const listener = (_e: IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const api: OrbitAPI = {
  platform: process.platform as OrbitAPI['platform'],
  getSettings: () => invoke(IPC.settingsGet),
  updateSettings: (patch) => invoke(IPC.settingsUpdate, patch),
  resetSettings: () => invoke(IPC.settingsReset),
  onSettings: (cb) => on(PUSH.settings, cb),
  getPlatformInfo: () => invoke(IPC.platformInfo),
  describeFiles: (paths) => invoke(IPC.filesDescribe, paths),
  pickFiles: () => invoke(IPC.filesPick),
  pickFolder: () => invoke(IPC.folderPick),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  convert: (req) => invoke(IPC.convert, req),
  cancelJob: (id) => invoke(IPC.jobCancel, id),
  dismissJob: (id) => invoke(IPC.jobDismiss, id),
  getJobs: () => invoke(IPC.jobsGet),
  onJobs: (cb) => on(PUSH.jobs, cb),
  getHistory: () => invoke(IPC.historyGet),
  removeHistory: (id) => invoke(IPC.historyRemove, id),
  clearHistory: () => invoke(IPC.historyClear),
  repeatHistory: (id) => invoke(IPC.historyRepeat, id),
  getStats: () => invoke(IPC.statsGet),
  onHistory: (cb) => on(PUSH.history, cb),
  openPath: (p) => invoke(IPC.openPath, p),
  revealPath: (p) => invoke(IPC.revealPath, p),
  probeMedia: (p) => invoke(IPC.mediaProbe, p),
  getWatchStatus: () => invoke(IPC.watchStatus),
  onWatchStatus: (cb) => on(PUSH.watch, cb),
  testShortcut: (acc) => invoke(IPC.shortcutTest, acc),
  requestPermission: (kind) => invoke(IPC.permissionRequest, kind),
  openPermissionSettings: (kind) => invoke(IPC.permissionSettings, kind),
  installIntegration: () => invoke(IPC.integrationInstall),
  uninstallIntegration: () => invoke(IPC.integrationUninstall),
  openMainWindow: (page) => invoke(IPC.windowOpenMain, page ?? null),
  windowControl: (action) => invoke(IPC.windowControl, action),
  showRingForFiles: (paths) => invoke(IPC.ringFromApp, paths),
  onNavigate: (cb) => on(PUSH.navigate, cb),
  onTheme: (cb) => on(PUSH.theme, cb),
  overlay: {
    onShow: (cb) => on(PUSH.overlayShow, cb),
    onHide: (cb) => on(PUSH.overlayHide, cb),
    choose: (choice) => invoke(IPC.overlayChoose, choice),
    cancel: () => invoke(IPC.overlayCancel),
    ready: () => invoke(IPC.overlayReady)
  },
  toast: { resize: (h) => invoke(IPC.toastResize, h) },
  dropzone: { drop: (paths) => invoke(IPC.dropzoneDrop, paths) }
};

contextBridge.exposeInMainWorld('orbit', api);

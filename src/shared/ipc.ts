import type {
  ActionOptions,
  ConvertRequest,
  FileInfo,
  HistoryEntry,
  JobSnapshot,
  OverlayPayload,
  PermissionState,
  PlatformInfo,
  Settings,
  Stats,
  WatchFolderStatus
} from './types';

/** Invoke (request/response) channels. */
export const IPC = {
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  settingsReset: 'settings:reset',
  platformInfo: 'platform:info',
  filesDescribe: 'files:describe',
  filesPick: 'files:pick',
  folderPick: 'folder:pick',
  convert: 'jobs:convert',
  jobCancel: 'jobs:cancel',
  jobDismiss: 'jobs:dismiss',
  jobsGet: 'jobs:get',
  historyGet: 'history:get',
  historyRemove: 'history:remove',
  historyClear: 'history:clear',
  historyRepeat: 'history:repeat',
  statsGet: 'stats:get',
  openPath: 'shell:open',
  revealPath: 'shell:reveal',
  mediaProbe: 'media:probe',
  watchStatus: 'watch:status',
  shortcutTest: 'shortcut:test',
  permissionRequest: 'permission:request',
  permissionSettings: 'permission:settings',
  integrationInstall: 'integration:install',
  integrationUninstall: 'integration:uninstall',
  windowOpenMain: 'window:open-main',
  windowControl: 'window:control',
  overlayChoose: 'overlay:choose',
  overlayCancel: 'overlay:cancel',
  overlayReady: 'overlay:ready',
  toastResize: 'toast:resize',
  dropzoneDrop: 'dropzone:drop',
  ringFromApp: 'ring:from-app'
} as const;

/** Main → renderer push channels. */
export const PUSH = {
  settings: 'push:settings',
  jobs: 'push:jobs',
  history: 'push:history',
  watch: 'push:watch',
  overlayShow: 'push:overlay-show',
  overlayHide: 'push:overlay-hide',
  navigate: 'push:navigate',
  theme: 'push:theme'
} as const;

export interface MediaInfo {
  duration: number | null;
  format: string;
  bitRate: number | null;
  size: number;
  streams: {
    index: number;
    type: string;
    codec: string;
    width?: number;
    height?: number;
    fps?: number;
    channels?: number;
    sampleRate?: number;
    language?: string;
    title?: string;
  }[];
  tags: Record<string, string>;
}

export type Unsubscribe = () => void;

export interface OverlayChoice {
  actionId: string;
  options: ActionOptions;
  /** Present in drop mode: the paths delivered by the OS drop. */
  paths?: string[];
}

export interface OrbitAPI {
  platform: 'darwin' | 'win32' | 'linux';
  getSettings(): Promise<Settings>;
  updateSettings(patch: Partial<Settings>): Promise<Settings>;
  resetSettings(): Promise<Settings>;
  onSettings(cb: (s: Settings) => void): Unsubscribe;
  getPlatformInfo(): Promise<PlatformInfo>;
  describeFiles(paths: string[]): Promise<FileInfo[]>;
  pickFiles(): Promise<string[]>;
  pickFolder(): Promise<string | null>;
  /** Resolves the absolute path of a File delivered by an OS drag-and-drop. */
  getPathForFile(file: File): string;
  convert(req: ConvertRequest): Promise<string[]>;
  cancelJob(id: string): Promise<void>;
  dismissJob(id: string): Promise<void>;
  getJobs(): Promise<JobSnapshot[]>;
  onJobs(cb: (jobs: JobSnapshot[]) => void): Unsubscribe;
  getHistory(): Promise<HistoryEntry[]>;
  removeHistory(id: string): Promise<void>;
  clearHistory(): Promise<void>;
  repeatHistory(id: string): Promise<string[]>;
  getStats(): Promise<Stats>;
  onHistory(cb: (h: { history: HistoryEntry[]; stats: Stats }) => void): Unsubscribe;
  openPath(path: string): Promise<boolean>;
  revealPath(path: string): Promise<boolean>;
  probeMedia(path: string): Promise<MediaInfo | null>;
  getWatchStatus(): Promise<WatchFolderStatus[]>;
  onWatchStatus(cb: (s: WatchFolderStatus[]) => void): Unsubscribe;
  testShortcut(accelerator: string): Promise<{ ok: boolean; error?: string }>;
  requestPermission(kind: 'accessibility' | 'automation'): Promise<PermissionState>;
  openPermissionSettings(kind: 'accessibility' | 'automation'): Promise<void>;
  installIntegration(): Promise<{ ok: boolean; message: string }>;
  uninstallIntegration(): Promise<{ ok: boolean; message: string }>;
  openMainWindow(page?: string): Promise<void>;
  windowControl(action: 'minimize' | 'close'): Promise<void>;
  showRingForFiles(paths: string[]): Promise<void>;
  onNavigate(cb: (page: string) => void): Unsubscribe;
  onTheme(cb: (theme: 'light' | 'dark') => void): Unsubscribe;
  overlay: {
    onShow(cb: (p: OverlayPayload) => void): Unsubscribe;
    onHide(cb: () => void): Unsubscribe;
    choose(choice: OverlayChoice): Promise<void>;
    cancel(): Promise<void>;
    ready(): Promise<void>;
  };
  toast: { resize(height: number): Promise<void> };
  dropzone: { drop(paths: string[]): Promise<void> };
}

/** Narrow API for the hidden PDF rasteriser window. */
export interface WorkerAPI {
  onTask(cb: (task: RasterTask) => void): Unsubscribe;
  sendResult(msg: RasterMessage): void;
}

export interface RasterTask {
  id: string;
  data: Uint8Array;
  pages: number[] | null;
  dpi: number;
  maxPixels: number;
  countOnly?: boolean;
}

export type RasterMessage =
  | { id: string; type: 'meta'; pageCount: number }
  | { id: string; type: 'page'; page: number; width: number; height: number; png: Uint8Array }
  | { id: string; type: 'done' }
  | { id: string; type: 'error'; message: string; code?: string };

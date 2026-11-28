import type { CompressionLevel } from './constants';

export type FileKind =
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'document'
  | 'data'
  | 'archive'
  | 'subtitle'
  | 'folder'
  | 'other';

export type EngineName = 'image' | 'video' | 'audio' | 'pdf' | 'document' | 'data' | 'archive' | 'subtitle';

export type ActionOptions = Record<string, string | number | boolean | null | undefined>;

export interface FileInfo {
  path: string;
  name: string;
  ext: string;
  size: number;
  kind: FileKind;
  isDirectory: boolean;
}

export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'ineffective';

export type JobSource = 'ring' | 'app' | 'watch' | 'cli' | 'history';

export interface ConvertRequest {
  inputs: string[];
  actionId: string;
  options?: ActionOptions;
  /** null/undefined = next to the original (or the settings default). */
  outputDir?: string | null;
  source: JobSource;
  watchFolderId?: string;
}

export interface JobSnapshot {
  id: string;
  actionId: string;
  actionLabel: string;
  options: ActionOptions;
  inputs: string[];
  displayName: string;
  status: JobStatus;
  /** 0..1, or null when progress is indeterminate. */
  progress: number | null;
  stage?: string;
  outputs: string[];
  error?: string;
  warnings: string[];
  inputSize: number;
  outputSize: number;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  source: JobSource;
}

export interface HistoryEntry {
  id: string;
  date: number;
  actionId: string;
  actionLabel: string;
  options: ActionOptions;
  inputs: string[];
  outputs: string[];
  fileName: string;
  fromFormat: string;
  toFormat: string;
  inputSize: number;
  outputSize: number;
  durationMs: number;
  status: JobStatus;
  error?: string;
}

export interface Stats {
  totalConversions: number;
  bytesSaved: number;
}

export interface WatchFolder {
  id: string;
  path: string;
  actionId: string;
  options: ActionOptions;
  /** Lower-case extensions (no dot). Empty = every extension the action accepts. */
  inputExtensions: string[];
  /** null = "<folder>/Orbit Converted". */
  outputDir: string | null;
  preset: CompressionLevel;
  enabled: boolean;
  recursive: boolean;
}

export type WatchFolderState = 'watching' | 'paused' | 'offline' | 'error';

export interface WatchFolderStatus {
  id: string;
  state: WatchFolderState;
  message?: string;
  processed: number;
}

export type ThemeSetting = 'system' | 'light' | 'dark';
export type GestureModifier = 'ctrl' | 'alt' | 'shift' | 'meta';
export type FitBackground = 'blur' | 'black' | 'white' | 'transparent' | 'custom';

export interface Settings {
  version: 1;
  theme: ThemeSetting;
  shortcut: string;
  dragGesture: { enabled: boolean; modifier: GestureModifier };
  outputDir: string | null;
  imageQuality: number;
  videoQuality: 'high' | 'balanced' | 'small';
  hardwareAcceleration: boolean;
  qualityFirstSoftware: boolean;
  cropMode: 'center' | 'smart';
  fitBackground: FitBackground;
  fitColor: string;
  preserveMetadata: boolean;
  paperSize: 'A4' | 'Letter';
  pdfDpi: number;
  maxConcurrentJobs: number;
  startAtLogin: boolean;
  /** macOS: hide the Dock icon while no Orbit window is open. Windows: keep running in the tray when the window closes. */
  backgroundMode: boolean;
  notifications: boolean;
  reducedMotion: 'system' | 'on' | 'off';
  historyRetentionDays: number;
  showDropTarget: boolean;
  watchFolders: WatchFolder[];
  pausedWatchFolders: boolean;
  onboarded: boolean;
}

export type PermissionState = 'granted' | 'denied' | 'not-determined' | 'not-required' | 'unknown';

export interface PlatformInfo {
  platform: 'darwin' | 'win32' | 'linux';
  arch: string;
  version: string;
  electron: string;
  capabilities: {
    selectionDetection: boolean;
    contextMenu: boolean;
    contextMenuLabel: string;
    dragGesture: boolean;
    trayDrop: boolean;
    loginItem: boolean;
  };
  permissions: {
    accessibility: PermissionState;
    automation: PermissionState;
  };
  integrations: {
    contextMenuInstalled: boolean;
  };
  shortcut: { accelerator: string; registered: boolean; error?: string };
  ffmpeg: { available: boolean; version?: string; hwEncoders: string[] };
}

/** Ring model sent to the overlay. */
export interface RingLeaf {
  type: 'action';
  id: string;
  label: string;
  hint?: string;
  icon: string;
  actionId: string;
  options: ActionOptions;
}

export interface RingGroup {
  type: 'group';
  id: string;
  label: string;
  icon: string;
  children: RingLeaf[];
}

export type RingItem = RingLeaf | RingGroup;

export interface OverlayPayload {
  mode: 'select' | 'drop';
  files: FileInfo[];
  items: RingItem[];
  title: string;
  subtitle: string;
  theme: 'light' | 'dark';
  reducedMotion: boolean;
  platform: 'darwin' | 'win32' | 'linux';
}

export type { CompressionLevel };

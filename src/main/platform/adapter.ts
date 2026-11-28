import type { PermissionState, PlatformInfo, Settings } from '@shared/types';

export type PermissionKind = 'accessibility' | 'automation';

/**
 * Everything OS-specific lives behind this interface. Conversion logic never branches on platform.
 */
export interface PlatformAdapter {
  readonly platform: 'darwin' | 'win32' | 'linux';
  init(): Promise<void>;
  /** Paths selected in Finder / File Explorer. null = unavailable (no file manager in front, no permission). */
  getSelectedFiles(): Promise<string[] | null>;
  capabilities(): PlatformInfo['capabilities'];
  permissions(): PlatformInfo['permissions'];
  requestPermission(kind: PermissionKind): Promise<PermissionState>;
  openPermissionSettings(kind: PermissionKind): Promise<void>;
  /** Context menu / Send To (Windows) or Finder Quick Action (macOS). */
  installIntegration(): Promise<{ ok: boolean; message: string }>;
  uninstallIntegration(): Promise<{ ok: boolean; message: string }>;
  integrationInstalled(): Promise<boolean>;
  setLaunchAtLogin(enabled: boolean): void;
  reveal(path: string): void;
  /** Called whenever the set of visible windows changes (macOS Dock icon policy). */
  updateDockVisibility(mainWindowVisible: boolean, settings: Settings): void;
  /** The global mouse hook may run (permission granted where required). */
  canUseGestureHook(): boolean;
  /** Human label for the gesture modifier key. */
  modifierLabel(m: Settings['dragGesture']['modifier']): string;
  dispose(): void;
}

import { app, BrowserWindow, nativeTheme, screen, type Rectangle } from 'electron';
import { join } from 'node:path';
import { PUSH } from '@shared/ipc';
import type { OverlayPayload, Settings } from '@shared/types';
import { rendererUrl } from '../security/electron';
import { assetPath } from '../paths';

const OVERLAY_SIZE = 560;
const TOAST_WIDTH = 372;
const DROPZONE_SIZE = 96;
const isMac = process.platform === 'darwin';

const secureWebPreferences = () => ({
  preload: join(app.getAppPath(), 'out', 'preload', 'index.cjs'),
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webSecurity: true,
  spellcheck: false,
  navigateOnDragDrop: false,
  devTools: !process.env.ORBIT_DISABLE_DEVTOOLS
});

export function effectiveTheme(s: Settings): 'light' | 'dark' {
  if (s.theme === 'system') return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  return s.theme;
}

export function clampToWorkArea(cx: number, cy: number, w: number, h: number, wa: Rectangle): Rectangle {
  const x = Math.round(Math.min(Math.max(cx - w / 2, wa.x), wa.x + wa.width - w));
  const y = Math.round(Math.min(Math.max(cy - h / 2, wa.y), wa.y + wa.height - h));
  return { x, y, width: w, height: h };
}

/** Sets bounds twice: moving between monitors with different scale factors can mis-size on the first call (Windows). */
function setBoundsSafely(win: BrowserWindow, b: Rectangle): void {
  win.setBounds(b);
  const now = win.getBounds();
  if (now.width !== b.width || now.height !== b.height || now.x !== b.x || now.y !== b.y) win.setBounds(b);
}

export class WindowManager {
  main: BrowserWindow | null = null;
  overlay: BrowserWindow | null = null;
  toast: BrowserWindow | null = null;
  dropzone: BrowserWindow | null = null;
  overlayMode: 'select' | 'drop' | null = null;
  private overlayReady: Promise<void> | null = null;
  private resolveOverlayReady: (() => void) | null = null;
  private toastIdle: NodeJS.Timeout | null = null;
  onMainVisibility: (visible: boolean) => void = () => undefined;
  onOverlayCancel: () => void = () => undefined;

  constructor(private getSettings: () => Settings) {}

  allWebContentsIds(): Set<number> {
    const ids = new Set<number>();
    for (const w of [this.main, this.overlay, this.toast, this.dropzone]) if (w && !w.isDestroyed()) ids.add(w.webContents.id);
    return ids;
  }

  broadcast(channel: string, payload: unknown): void {
    for (const w of [this.main, this.overlay, this.toast, this.dropzone]) {
      if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
    }
  }

  // ───────────────────────────── main window ─────────────────────────────

  showMain(page?: string): BrowserWindow {
    if (this.main && !this.main.isDestroyed()) {
      if (this.main.isMinimized()) this.main.restore();
      this.main.show();
      this.main.focus();
      if (page) this.main.webContents.send(PUSH.navigate, page);
      return this.main;
    }
    const dark = effectiveTheme(this.getSettings()) === 'dark';
    const win = new BrowserWindow({
      width: 1120,
      height: 740,
      minWidth: 880,
      minHeight: 600,
      show: false,
      title: 'Orbit',
      icon: isMac ? undefined : assetPath('icons', 'icon.png'),
      backgroundColor: isMac ? '#00000000' : dark ? '#17171c' : '#f6f6f8',
      titleBarStyle: 'hidden',
      ...(isMac
        ? { trafficLightPosition: { x: 18, y: 18 }, vibrancy: 'sidebar' as const, visualEffectState: 'followWindow' as const, transparent: false }
        : { titleBarOverlay: { color: '#00000000', symbolColor: dark ? '#e5e5ea' : '#3a3a3c', height: 44 } }),
      webPreferences: secureWebPreferences()
    });
    win.once('ready-to-show', () => {
      win.show();
      if (page) win.webContents.send(PUSH.navigate, page);
    });
    win.on('show', () => this.onMainVisibility(true));
    win.on('hide', () => this.onMainVisibility(false));
    win.on('close', (e) => {
      // Keep running in the menu bar / tray: closing the window only hides it.
      if (!(globalThis as { __orbitQuitting?: boolean }).__orbitQuitting && this.getSettings().backgroundMode) {
        e.preventDefault();
        win.hide();
      }
    });
    win.on('closed', () => {
      this.main = null;
      this.onMainVisibility(false);
    });
    void win.loadURL(rendererUrl('index') + (page ? `#${page}` : ''));
    this.main = win;
    return win;
  }

  updateTitleBar(): void {
    if (isMac || !this.main || this.main.isDestroyed()) return;
    const dark = effectiveTheme(this.getSettings()) === 'dark';
    this.main.setTitleBarOverlay({ color: '#00000000', symbolColor: dark ? '#e5e5ea' : '#3a3a3c', height: 44 });
    this.main.setBackgroundColor(dark ? '#17171c' : '#f6f6f8');
  }

  // ───────────────────────────── ring overlay ─────────────────────────────

  /** Pre-creates the hidden ring window so activation is instant. */
  warmOverlay(): void {
    if (this.overlay && !this.overlay.isDestroyed()) return;
    const win = new BrowserWindow({
      width: OVERLAY_SIZE,
      height: OVERLAY_SIZE,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: true,
      ...(isMac ? { type: 'panel' as const } : { thickFrame: false }),
      webPreferences: { ...secureWebPreferences(), backgroundThrottling: false }
    });
    win.setAlwaysOnTop(true, isMac ? 'pop-up-menu' : 'screen-saver');
    if (isMac) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.on('blur', () => {
      if (this.overlayMode === 'select') this.onOverlayCancel();
    });
    win.on('closed', () => {
      this.overlay = null;
      this.overlayReady = null;
    });
    this.overlayReady = new Promise((r) => (this.resolveOverlayReady = r));
    void win.loadURL(rendererUrl('overlay'));
    this.overlay = win;
  }

  markOverlayReady(): void {
    this.resolveOverlayReady?.();
  }

  async showOverlay(payload: Omit<OverlayPayload, 'theme' | 'reducedMotion' | 'platform'>, reducedMotion: boolean): Promise<void> {
    this.warmOverlay();
    const win = this.overlay!;
    await Promise.race([this.overlayReady, new Promise((r) => setTimeout(r, 3000))]);
    const pt = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(pt);
    setBoundsSafely(win, clampToWorkArea(pt.x, pt.y, OVERLAY_SIZE, OVERLAY_SIZE, display.workArea));
    const full: OverlayPayload = {
      ...payload,
      theme: effectiveTheme(this.getSettings()),
      reducedMotion,
      platform: process.platform as OverlayPayload['platform']
    };
    this.overlayMode = payload.mode;
    win.webContents.send(PUSH.overlayShow, full);
    if (payload.mode === 'drop') {
      win.showInactive();
    } else {
      win.show();
      win.focus();
      win.webContents.focus();
    }
  }

  hideOverlay(): void {
    this.overlayMode = null;
    if (!this.overlay || this.overlay.isDestroyed()) return;
    this.overlay.webContents.send(PUSH.overlayHide, null);
    this.overlay.hide();
  }

  overlayVisible(): boolean {
    return !!this.overlay && !this.overlay.isDestroyed() && this.overlay.isVisible();
  }

  // ───────────────────────────── toasts ─────────────────────────────

  ensureToast(): BrowserWindow {
    if (this.toastIdle) clearTimeout(this.toastIdle);
    this.toastIdle = null;
    if (this.toast && !this.toast.isDestroyed()) return this.toast;
    const win = new BrowserWindow({
      width: TOAST_WIDTH,
      height: 10,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      alwaysOnTop: true,
      ...(isMac ? { type: 'panel' as const } : {}),
      webPreferences: secureWebPreferences()
    });
    win.setAlwaysOnTop(true, 'floating');
    if (isMac) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.on('closed', () => (this.toast = null));
    void win.loadURL(rendererUrl('toast'));
    this.toast = win;
    return win;
  }

  resizeToast(height: number): void {
    const win = this.toast;
    if (!win || win.isDestroyed()) return;
    if (height <= 0) {
      win.hide();
      if (this.toastIdle) clearTimeout(this.toastIdle);
      this.toastIdle = setTimeout(() => {
        if (this.toast && !this.toast.isDestroyed() && !this.toast.isVisible()) this.toast.destroy();
      }, 60_000);
      return;
    }
    const h = Math.min(Math.ceil(height), 640);
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const wa = display.workArea;
    const margin = 12;
    const x = wa.x + wa.width - TOAST_WIDTH - margin;
    const y = isMac ? wa.y + margin : wa.y + wa.height - h - margin;
    setBoundsSafely(win, { x, y, width: TOAST_WIDTH, height: h });
    if (!win.isVisible()) win.showInactive();
  }

  // ───────────────────────────── floating drop target ─────────────────────────────

  setDropzone(enabled: boolean): void {
    if (!enabled) {
      if (this.dropzone && !this.dropzone.isDestroyed()) this.dropzone.destroy();
      this.dropzone = null;
      return;
    }
    if (this.dropzone && !this.dropzone.isDestroyed()) return;
    const wa = screen.getPrimaryDisplay().workArea;
    const win = new BrowserWindow({
      width: DROPZONE_SIZE,
      height: DROPZONE_SIZE,
      x: wa.x + wa.width - DROPZONE_SIZE - 24,
      y: wa.y + Math.round(wa.height * 0.4),
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: false,
      ...(isMac ? { type: 'panel' as const } : {}),
      webPreferences: secureWebPreferences()
    });
    win.setAlwaysOnTop(true, 'floating');
    if (isMac) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.once('ready-to-show', () => win.showInactive());
    win.on('closed', () => (this.dropzone = null));
    void win.loadURL(rendererUrl('dropzone'));
    this.dropzone = win;
  }

  destroyAll(): void {
    for (const w of [this.overlay, this.toast, this.dropzone, this.main]) if (w && !w.isDestroyed()) w.destroy();
  }
}

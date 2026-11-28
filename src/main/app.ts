/** OrbitApp wires settings, jobs, windows, platform integration and watch folders together. */
import { app, dialog, globalShortcut, nativeTheme, Notification, shell, systemPreferences } from 'electron';
import { promises as fs } from 'node:fs';
import { basename } from 'node:path';
import { buildRing, describeSelection, extOf, kindForExt } from '@shared/catalog';
import { PUSH, type MediaInfo, type OverlayChoice } from '@shared/ipc';
import type { ConvertRequest, FileInfo, PermissionState, PlatformInfo, Settings } from '@shared/types';
import { SettingsStore } from './settings';
import { HistoryStore } from './history';
import { JobQueue } from './jobs/queue';
import { WindowManager } from './windows';
import { ElectronRenderHost } from './windows/render-host';
import { WatchService } from './watcher';
import { TrayController } from './tray';
import { GestureDetector } from './platform/gesture';
import type { PlatformAdapter, PermissionKind } from './platform/adapter';
import { dataDir, fallbackOutputDir, tempRoot, toolPaths, toolsAvailable } from './paths';
import { detectHardwareEncoders, ffmpegVersion, probe, toMediaInfo } from './engines/video/ffmpeg';
import type { HwEncoders } from './engines/types';
import type { PureRunner } from './engines';
import { isSafeToOpen } from './security/open';

export class OrbitApp {
  readonly settings: SettingsStore;
  readonly history: HistoryStore;
  readonly queue: JobQueue;
  readonly windows: WindowManager;
  readonly watcher: WatchService;
  readonly render: ElectronRenderHost;
  readonly tray: TrayController;
  readonly tools = toolPaths();
  private gesture: GestureDetector;
  private shortcutState: PlatformInfo['shortcut'] = { accelerator: '', registered: false };
  private ringFiles: string[] = [];
  private hw: Promise<HwEncoders | null> | null = null;
  private produced = new Set<string>();
  private pendingOpen: string[] = [];
  private openTimer: NodeJS.Timeout | null = null;
  private dropReleaseTimer: NodeJS.Timeout | null = null;
  private ffmpegInfo: PlatformInfo['ffmpeg'] = { available: false, hwEncoders: [] };

  constructor(
    readonly adapter: PlatformAdapter,
    pureRunner?: PureRunner
  ) {
    this.settings = new SettingsStore(dataDir());
    this.history = new HistoryStore(dataDir(), () => this.settings.get().historyRetentionDays);
    this.windows = new WindowManager(() => this.settings.get());
    this.render = new ElectronRenderHost();
    this.queue = new JobQueue({
      getSettings: () => this.settings.get(),
      tools: this.tools,
      getHw: () => this.getHw(),
      render: this.render,
      pureRunner,
      fallbackDir: fallbackOutputDir,
      tempRoot: tempRoot(),
      onUpdate: (jobs) => {
        if (jobs.some((j) => j.status === 'queued' || j.status === 'running' || j.source !== 'watch' || this.settings.get().notifications)) {
          if (jobs.length) this.windows.ensureToast();
        }
        this.windows.broadcast(PUSH.jobs, jobs);
      },
      onFinished: (job) => {
        for (const o of job.outputs) this.produced.add(o);
        this.history.record(job);
        this.notifyFinished(job);
      }
    });
    this.watcher = new WatchService({
      enqueue: (req) => this.queue.enqueue(req),
      isProduced: (p) => this.produced.has(p) || this.history.hasOutput(p),
      onStatus: (s) => this.windows.broadcast(PUSH.watch, s)
    });
    this.tray = new TrayController(this);
    this.gesture = new GestureDetector(
      () => this.onGestureStart(),
      () => this.onGestureRelease()
    );
    this.windows.onMainVisibility = (visible) => this.adapter.updateDockVisibility(visible, this.settings.get());
    this.windows.onOverlayCancel = () => this.cancelOverlay();
    this.history.on('change', (history, stats) => {
      this.windows.broadcast(PUSH.history, { history, stats });
      this.tray.refresh();
    });
    this.settings.on('change', (next: Settings, prev: Settings) => void this.applySettings(next, prev));
    nativeTheme.on('updated', () => this.broadcastTheme());
  }

  async start(opts: { hidden: boolean }): Promise<void> {
    await this.adapter.init();
    const s = this.settings.get();
    this.tray.create();
    this.registerShortcut(s.shortcut);
    this.applyGesture(s);
    this.windows.setDropzone(s.showDropTarget);
    this.windows.warmOverlay();
    await this.watcher.update(s.watchFolders, s.pausedWatchFolders);
    this.adapter.updateDockVisibility(!opts.hidden, s);
    if (!opts.hidden) this.windows.showMain();
    void this.loadFfmpegInfo();
  }

  private async loadFfmpegInfo(): Promise<void> {
    if (!toolsAvailable(this.tools)) return;
    const version = await ffmpegVersion(this.tools);
    this.ffmpegInfo = { available: !!version, version: version ?? undefined, hwEncoders: [] };
    if (this.settings.get().hardwareAcceleration) {
      const hw = await this.getHw();
      this.ffmpegInfo.hwEncoders = hw ? [...hw.h264, ...hw.hevc] : [];
    }
  }

  private getHw(): Promise<HwEncoders | null> {
    if (!this.settings.get().hardwareAcceleration || !toolsAvailable(this.tools)) return Promise.resolve(null);
    if (!this.hw) this.hw = detectHardwareEncoders(this.tools).catch(() => null);
    return this.hw;
  }

  // ───────────────────────────── settings ─────────────────────────────

  updateSettings(patch: Record<string, unknown>): Promise<Settings> {
    return this.settings.update(patch);
  }

  resetSettings(): Promise<Settings> {
    return this.settings.reset();
  }

  private async applySettings(next: Settings, prev: Settings): Promise<void> {
    this.windows.broadcast(PUSH.settings, next);
    if (next.shortcut !== prev.shortcut) this.registerShortcut(next.shortcut);
    if (JSON.stringify(next.dragGesture) !== JSON.stringify(prev.dragGesture)) this.applyGesture(next);
    if (next.startAtLogin !== prev.startAtLogin) this.adapter.setLaunchAtLogin(next.startAtLogin);
    if (next.showDropTarget !== prev.showDropTarget) this.windows.setDropzone(next.showDropTarget);
    if (next.theme !== prev.theme) this.broadcastTheme();
    if (next.historyRetentionDays !== prev.historyRetentionDays) this.history.applyRetention();
    if (next.hardwareAcceleration !== prev.hardwareAcceleration) {
      this.hw = null;
      void this.loadFfmpegInfo();
    }
    if (next.backgroundMode !== prev.backgroundMode) this.adapter.updateDockVisibility(!!this.windows.main?.isVisible(), next);
    if (JSON.stringify(next.watchFolders) !== JSON.stringify(prev.watchFolders) || next.pausedWatchFolders !== prev.pausedWatchFolders) {
      await this.watcher.update(next.watchFolders, next.pausedWatchFolders);
    }
    this.tray.refresh();
  }

  private broadcastTheme(): void {
    const s = this.settings.get();
    const theme = s.theme === 'system' ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : s.theme;
    this.windows.broadcast(PUSH.theme, theme);
    this.windows.updateTitleBar();
  }

  private reducedMotion(): boolean {
    const s = this.settings.get();
    if (s.reducedMotion === 'on') return true;
    if (s.reducedMotion === 'off') return false;
    if (process.platform === 'darwin') return systemPreferences.getUserDefault('reduceMotion', 'boolean') === true;
    return !systemPreferences.getAnimationSettings().shouldRenderRichAnimation;
  }

  // ───────────────────────────── shortcut & gesture ─────────────────────────────

  private registerShortcut(acc: string): void {
    if (this.shortcutState.registered) globalShortcut.unregister(this.shortcutState.accelerator);
    let ok: boolean;
    try {
      ok = globalShortcut.register(acc, () => void this.activateFromShortcut());
    } catch {
      ok = false;
    }
    this.shortcutState = ok
      ? { accelerator: acc, registered: true }
      : { accelerator: acc, registered: false, error: 'This shortcut is already used by another app or reserved by the system. Choose a different one.' };
  }

  testShortcut(acc: string): { ok: boolean; error?: string } {
    if (this.shortcutState.registered && this.shortcutState.accelerator === acc) return { ok: true };
    if (globalShortcut.isRegistered(acc)) return { ok: false, error: 'Already registered by Orbit.' };
    let ok: boolean;
    try {
      ok = globalShortcut.register(acc, () => undefined);
      if (ok) globalShortcut.unregister(acc);
    } catch {
      ok = false;
    }
    return ok ? { ok: true } : { ok: false, error: 'This shortcut is used by another app or reserved by the system.' };
  }

  private applyGesture(s: Settings): void {
    this.gesture.stop();
    if (!s.dragGesture.enabled) return;
    if (!this.adapter.canUseGestureHook()) return; // macOS without Accessibility permission
    this.gesture.start(s.dragGesture.modifier);
  }

  private onGestureStart(): void {
    if (this.windows.overlayVisible()) return;
    if (this.dropReleaseTimer) clearTimeout(this.dropReleaseTimer);
    void this.windows.showOverlay({ mode: 'drop', files: [], items: [], title: 'Drop here', subtitle: 'Release over an action' }, this.reducedMotion());
  }

  private onGestureRelease(): void {
    // If the user released without dropping on a slice, close the ring shortly afterwards.
    if (this.dropReleaseTimer) clearTimeout(this.dropReleaseTimer);
    this.dropReleaseTimer = setTimeout(() => {
      if (this.windows.overlayMode === 'drop') this.windows.hideOverlay();
    }, 450);
  }

  async activateFromShortcut(): Promise<void> {
    if (this.windows.overlayVisible()) {
      this.cancelOverlay();
      return;
    }
    const selected = await this.adapter.getSelectedFiles().catch(() => null);
    if (selected?.length) return this.showRing(selected);
    await this.pickAndShowRing();
  }

  async pickAndShowRing(): Promise<void> {
    const files = await this.pickFiles();
    if (files.length) await this.showRing(files);
  }

  // ───────────────────────────── ring ─────────────────────────────

  async describeFiles(paths: string[]): Promise<FileInfo[]> {
    const out: FileInfo[] = [];
    for (const p of paths) {
      try {
        const st = await fs.stat(p);
        const ext = st.isDirectory() ? '' : extOf(p);
        out.push({ path: p, name: basename(p), ext, size: st.isDirectory() ? 0 : st.size, kind: st.isDirectory() ? 'folder' : kindForExt(ext), isDirectory: st.isDirectory() });
      } catch {
        /* skip missing */
      }
    }
    return out;
  }

  async showRing(paths: string[]): Promise<void> {
    if (this.dropReleaseTimer) clearTimeout(this.dropReleaseTimer);
    this.dropReleaseTimer = null;
    const files = await this.describeFiles(paths);
    if (!files.length) return;
    this.ringFiles = files.map((f) => f.path);
    const { title, subtitle } = describeSelection(files);
    await this.windows.showOverlay({ mode: 'select', files, items: buildRing(files), title, subtitle }, this.reducedMotion());
  }

  cancelOverlay(): void {
    this.ringFiles = [];
    this.windows.hideOverlay();
  }

  async onOverlayChoice(choice: OverlayChoice): Promise<void> {
    const inputs = choice.paths?.length ? choice.paths : this.ringFiles;
    this.windows.hideOverlay();
    this.ringFiles = [];
    if (!inputs.length) return;
    try {
      await this.queue.enqueue({ inputs, actionId: choice.actionId, options: choice.options, source: 'ring' });
    } catch (e) {
      this.notifyError((e as Error).message);
    }
  }

  /** Files handed to Orbit by Explorer/Finder/Send To/CLI. Arrives one per process on Windows, so debounce. */
  queueOpenFiles(paths: string[]): void {
    this.pendingOpen.push(...paths);
    if (this.openTimer) clearTimeout(this.openTimer);
    this.openTimer = setTimeout(() => {
      const files = [...new Set(this.pendingOpen)];
      this.pendingOpen = [];
      if (files.length) void this.showRing(files);
    }, 350);
  }

  // ───────────────────────────── jobs ─────────────────────────────

  convert(req: ConvertRequest): Promise<string[]> {
    return this.queue.enqueue(req);
  }

  async repeatHistory(id: string): Promise<string[]> {
    const h = this.history.get(id);
    if (!h) throw new Error('History entry not found');
    return this.queue.enqueue({ inputs: h.inputs, actionId: h.actionId, options: h.options, source: 'history' });
  }

  private isKnownOutput = (p: string) => this.produced.has(p) || this.history.hasOutput(p) || this.queue.hasOutput(p);

  async openOutput(p: string): Promise<boolean> {
    if (!isSafeToOpen(p, this.isKnownOutput)) return false;
    const err = await shell.openPath(p);
    return !err;
  }

  async revealOutput(p: string): Promise<boolean> {
    if (!this.isKnownOutput(p)) return false;
    this.adapter.reveal(p);
    return true;
  }

  async probeMedia(p: string): Promise<MediaInfo | null> {
    if (!toolsAvailable(this.tools)) return null;
    try {
      return toMediaInfo(await probe(this.tools, p));
    } catch {
      return null;
    }
  }

  private notifyFinished(job: { status: string; displayName: string; error?: string; source: string; actionLabel: string }): void {
    const s = this.settings.get();
    if (!s.notifications || !Notification.isSupported()) return;
    // Toast cards already show ring/app jobs. Native notifications are used for background (watch) jobs and failures while the toast is hidden.
    if (job.source === 'watch' && (job.status === 'done' || job.status === 'failed')) {
      new Notification({
        title: job.status === 'done' ? 'Orbit converted a file' : 'Orbit could not convert a file',
        body: `${job.displayName} — ${job.status === 'done' ? job.actionLabel : job.error ?? ''}`.slice(0, 200),
        silent: true
      }).show();
    }
  }

  private notifyError(message: string): void {
    if (Notification.isSupported()) new Notification({ title: 'Orbit', body: message.slice(0, 220), silent: true }).show();
  }

  // ───────────────────────────── dialogs & platform ─────────────────────────────

  async pickFiles(): Promise<string[]> {
    const parent = this.windows.main && this.windows.main.isVisible() ? this.windows.main : undefined;
    if (process.platform === 'darwin') app.focus({ steal: true });
    const opts: Electron.OpenDialogOptions = { title: 'Choose files to convert', properties: ['openFile', 'multiSelections'] };
    const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
    return r.canceled ? [] : r.filePaths;
  }

  async pickFolder(): Promise<string | null> {
    const parent = this.windows.main ?? undefined;
    const opts: Electron.OpenDialogOptions = { title: 'Choose a folder', properties: ['openDirectory', 'createDirectory'] };
    const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
    return r.canceled ? null : (r.filePaths[0] ?? null);
  }

  async requestPermission(kind: PermissionKind): Promise<PermissionState> {
    const state = await this.adapter.requestPermission(kind);
    if (kind === 'accessibility') this.applyGesture(this.settings.get());
    return state;
  }

  installIntegration() {
    return this.adapter.installIntegration();
  }

  uninstallIntegration() {
    return this.adapter.uninstallIntegration();
  }

  async platformInfo(): Promise<PlatformInfo> {
    return {
      platform: process.platform as PlatformInfo['platform'],
      arch: process.arch,
      version: app.getVersion(),
      electron: process.versions.electron ?? '',
      capabilities: this.adapter.capabilities(),
      permissions: this.adapter.permissions(),
      integrations: { contextMenuInstalled: await this.adapter.integrationInstalled() },
      shortcut: this.shortcutState,
      ffmpeg: this.ffmpegInfo
    };
  }

  async shutdown(): Promise<void> {
    globalShortcut.unregisterAll();
    this.gesture.stop();
    this.queue.cancelAll();
    await this.watcher.dispose();
    this.render.dispose();
    this.adapter.dispose();
    this.tray.destroy();
  }
}

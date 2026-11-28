import { create } from 'zustand';
import type { FileInfo, HistoryEntry, JobSnapshot, PlatformInfo, Settings, Stats, WatchFolderStatus } from '@shared/types';

export type Page = 'home' | 'convert' | 'history' | 'watch' | 'settings' | 'about';
export const PAGES: Page[] = ['home', 'convert', 'history', 'watch', 'settings', 'about'];

interface State {
  page: Page;
  settings: Settings | null;
  info: PlatformInfo | null;
  jobs: JobSnapshot[];
  history: HistoryEntry[];
  stats: Stats;
  watch: WatchFolderStatus[];
  queue: FileInfo[];
  error: string | null;
  setPage(p: Page): void;
  addFiles(paths: string[]): Promise<void>;
  removeFile(path: string): void;
  clearQueue(): void;
  updateSettings(patch: Partial<Settings>): Promise<void>;
  refreshInfo(): Promise<void>;
  setError(e: string | null): void;
}

export const useStore = create<State>((set, get) => ({
  page: 'home',
  settings: null,
  info: null,
  jobs: [],
  history: [],
  stats: { totalConversions: 0, bytesSaved: 0 },
  watch: [],
  queue: [],
  error: null,
  setPage: (page) => {
    set({ page });
    if (location.hash !== `#${page}`) history.replaceState(null, '', `#${page}`);
  },
  addFiles: async (paths) => {
    if (!paths.length) return;
    const described = await window.orbit.describeFiles(paths);
    const existing = new Set(get().queue.map((f) => f.path));
    set({ queue: [...get().queue, ...described.filter((f) => !existing.has(f.path))] });
  },
  removeFile: (path) => set({ queue: get().queue.filter((f) => f.path !== path) }),
  clearQueue: () => set({ queue: [] }),
  updateSettings: async (patch) => {
    try {
      const settings = await window.orbit.updateSettings(patch);
      set({ settings, error: null });
    } catch (e) {
      set({ error: (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
    }
  },
  refreshInfo: async () => set({ info: await window.orbit.getPlatformInfo() }),
  setError: (error) => set({ error })
}));

export async function initStore(): Promise<void> {
  const o = window.orbit;
  const [settings, info, jobs, history, stats, watch] = await Promise.all([
    o.getSettings(),
    o.getPlatformInfo(),
    o.getJobs(),
    o.getHistory(),
    o.getStats(),
    o.getWatchStatus()
  ]);
  useStore.setState({ settings, info, jobs, history, stats, watch });
  o.onSettings((s) => useStore.setState({ settings: s }));
  o.onJobs((j) => useStore.setState({ jobs: j }));
  o.onHistory(({ history: h, stats: st }) => useStore.setState({ history: h, stats: st }));
  o.onWatchStatus((w) => useStore.setState({ watch: w }));
  o.onNavigate((p) => useStore.getState().setPage(p as Page));
  const fromHash = location.hash.slice(1) as Page;
  if ((['home', 'convert', 'history', 'watch', 'settings', 'about'] as string[]).includes(fromHash)) useStore.setState({ page: fromHash });
  // Refresh FFmpeg / permission info shortly after start (hardware detection runs in the background).
  setTimeout(() => void useStore.getState().refreshInfo(), 4000);
}

/** Paths of files dropped from the OS onto a renderer element. */
export function pathsFromDrop(e: React.DragEvent): string[] {
  return Array.from(e.dataTransfer.files)
    .map((f) => window.orbit.getPathForFile(f))
    .filter(Boolean);
}

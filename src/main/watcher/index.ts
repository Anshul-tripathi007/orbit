/**
 * Watch folders: automatically convert new files.
 *
 * Guarantees:
 * - Only files added after the watcher starts are processed (ignoreInitial).
 * - A file is processed once it has stopped changing (awaitWriteFinish) and is not a partial
 *   download, temp file or Office lock file.
 * - Each (path, size, mtime) is processed at most once.
 * - Loops are impossible: Orbit's own outputs are ignored (tracked set + "Orbit Converted" output
 *   folder + action suffix check), and the output folder is never watched.
 * - Folders on removable drives go "offline" and are re-attached automatically when they return.
 * - Originals are never modified or deleted.
 */
import { promises as fs } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import { WATCH_OUTPUT_DIRNAME, TEMP_PREFIX } from '@shared/constants';
import { actionAccepts, extOf, getAction, kindForExt } from '@shared/catalog';
import type { ConvertRequest, WatchFolder, WatchFolderStatus } from '@shared/types';
import { stemOf } from '../jobs/output';

const IGNORED_EXT = new Set(['crdownload', 'part', 'partial', 'download', 'tmp', 'temp', 'opdownload', 'icloud', 'aria2', '!ut', 'filepart', 'swp', 'lock']);
const IGNORED_NAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini', '.localized']);

export function isIgnoredName(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.startsWith(TEMP_PREFIX)) return true;
  if (lower.startsWith('~$') || lower.startsWith('.~lock.') || lower.startsWith('._')) return true;
  if (IGNORED_NAMES.has(lower)) return true;
  if (IGNORED_EXT.has(extOf(lower))) return true;
  return false;
}

export interface WatcherDeps {
  enqueue(req: ConvertRequest): Promise<string[]>;
  /** True for files Orbit itself produced. */
  isProduced(path: string): boolean;
  onStatus(statuses: WatchFolderStatus[]): void;
  /** Delay before a new file counts as complete. Tests use a short value. */
  stabilityMs?: number;
  retryMs?: number;
}

interface Entry {
  folder: WatchFolder;
  watcher: FSWatcher | null;
  status: WatchFolderStatus;
  retry: NodeJS.Timeout | null;
}

export function outputDirFor(f: WatchFolder): string {
  return f.outputDir ?? join(f.path, WATCH_OUTPUT_DIRNAME);
}

export class WatchService {
  private entries = new Map<string, Entry>();
  private processed = new Map<string, number>();
  private paused = false;

  constructor(private deps: WatcherDeps) {}

  statuses(): WatchFolderStatus[] {
    return [...this.entries.values()].map((e) => ({ ...e.status }));
  }

  private emit(): void {
    this.deps.onStatus(this.statuses());
  }

  /** Reconciles running watchers with the configured folders. */
  async update(folders: WatchFolder[], paused: boolean): Promise<void> {
    this.paused = paused;
    const wanted = new Map(folders.map((f) => [f.id, f]));
    for (const [id, e] of this.entries) {
      const next = wanted.get(id);
      if (!next || JSON.stringify(next) !== JSON.stringify(e.folder) || paused || !next.enabled) {
        await this.stopEntry(e);
        this.entries.delete(id);
      }
    }
    for (const f of folders) {
      if (this.entries.has(f.id)) continue;
      const entry: Entry = { folder: f, watcher: null, retry: null, status: { id: f.id, state: 'paused', processed: 0 } };
      this.entries.set(f.id, entry);
      if (!paused && f.enabled) await this.startEntry(entry);
    }
    this.emit();
  }

  private async stopEntry(e: Entry): Promise<void> {
    if (e.retry) clearTimeout(e.retry);
    e.retry = null;
    const w = e.watcher;
    e.watcher = null;
    if (w) await w.close().catch(() => undefined);
  }

  private scheduleRetry(e: Entry): void {
    if (e.retry) return;
    e.retry = setTimeout(() => {
      e.retry = null;
      if (this.entries.get(e.folder.id) === e && !this.paused && e.folder.enabled) void this.startEntry(e);
    }, this.deps.retryMs ?? 30_000);
    e.retry.unref?.();
  }

  private async startEntry(e: Entry): Promise<void> {
    const f = e.folder;
    try {
      const st = await fs.stat(f.path);
      if (!st.isDirectory()) throw new Error('not a folder');
    } catch {
      e.status = { ...e.status, state: 'offline', message: 'Folder not found (drive disconnected?). Retrying automatically.' };
      this.emit();
      this.scheduleRetry(e);
      return;
    }
    const root = resolve(f.path);
    const outDir = resolve(outputDirFor(f));
    // When outputs go into the watched folder itself, loop protection relies on the produced-file
    // set and the suffix check instead of ignoring the output folder.
    const separateOut = outDir.toLowerCase() !== root.toLowerCase();
    const outPrefix = outDir.toLowerCase() + sep;
    const stability = this.deps.stabilityMs ?? 2000;
    const watcher = watch(f.path, {
      ignoreInitial: true,
      persistent: true,
      followSymlinks: false,
      ignorePermissionErrors: true,
      depth: f.recursive ? 8 : 0,
      awaitWriteFinish: { stabilityThreshold: stability, pollInterval: Math.min(500, Math.max(50, stability / 4)) },
      ignored: (p: string) => {
        const abs = resolve(p);
        if (abs === root) return false;
        if (separateOut && (abs.toLowerCase() === outDir.toLowerCase() || abs.toLowerCase().startsWith(outPrefix))) return true;
        return isIgnoredName(basename(abs));
      }
    });
    e.watcher = watcher;
    watcher.on('add', (p: string) => void this.onAdd(e, resolve(p)));
    watcher.on('unlinkDir', (p: string) => {
      if (resolve(p) === resolve(f.path)) {
        e.status = { ...e.status, state: 'offline', message: 'Folder disappeared. Retrying automatically.' };
        this.emit();
        void this.stopEntry(e).then(() => this.scheduleRetry(e));
      }
    });
    watcher.on('error', (err: unknown) => {
      e.status = { ...e.status, state: 'error', message: String((err as Error)?.message ?? err) };
      this.emit();
      void this.stopEntry(e).then(() => this.scheduleRetry(e));
    });
    await new Promise<void>((r) => watcher.once('ready', () => r()));
    e.status = { ...e.status, state: 'watching', message: undefined };
    this.emit();
  }

  /** Decides whether a new file should be converted, and enqueues it. */
  private async onAdd(e: Entry, path: string): Promise<void> {
    const f = e.folder;
    if (this.paused || !f.enabled) return;
    const name = basename(path);
    if (isIgnoredName(name) || this.deps.isProduced(path)) return;
    const ext = extOf(path);
    const action = getAction(f.actionId);
    if (!action) return;
    if (f.inputExtensions.length && !f.inputExtensions.includes(ext)) return;
    if (!actionAccepts(action, kindForExt(ext), ext)) return;
    // Loop guard: a file that already carries this action's suffix was produced by this rule.
    const options = { ...f.options, ...(action.compression ? { level: f.preset } : {}) };
    const suffix = action.suffix(options);
    if (suffix && stemOf(path).endsWith(suffix)) return;
    let st;
    try {
      st = await fs.stat(path);
    } catch {
      return;
    }
    if (!st.isFile() || st.size === 0) return;
    const key = `${path}|${st.size}|${st.mtimeMs}`;
    if (this.processed.has(key)) return;
    this.processed.set(key, Date.now());
    if (this.processed.size > 5000) {
      const oldest = [...this.processed.entries()].sort((a, b) => a[1] - b[1]).slice(0, 1000);
      for (const [k] of oldest) this.processed.delete(k);
    }
    try {
      await this.deps.enqueue({
        inputs: [path],
        actionId: f.actionId,
        options,
        outputDir: outputDirFor(f),
        source: 'watch',
        watchFolderId: f.id
      });
      e.status = { ...e.status, processed: e.status.processed + 1 };
      this.emit();
    } catch (err) {
      e.status = { ...e.status, message: `Skipped ${name}: ${(err as Error).message}` };
      this.emit();
    }
  }

  async dispose(): Promise<void> {
    for (const e of this.entries.values()) await this.stopEntry(e);
    this.entries.clear();
  }
}

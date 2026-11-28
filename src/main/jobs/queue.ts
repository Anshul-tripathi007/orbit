/** Job planning and execution with bounded concurrency, cancellation and progress throttling. */
import { promises as fs } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { actionAccepts, extOf, getAction, kindForExt, type ActionDef } from '@shared/catalog';
import { parseActionOptions } from '@shared/validation';
import type { ActionOptions, ConvertRequest, FileKind, JobSnapshot, Settings } from '@shared/types';
import { runEngine, type PureRunner } from '../engines';
import { CancelledError, EngineError, type EngineContext, type HwEncoders, type RenderHost, type Tools } from '../engines/types';
import { OutputAllocator, isWritableDir, stemOf } from './output';

export interface JobDeps {
  getSettings(): Settings;
  tools: Tools;
  getHw(): Promise<HwEncoders | null>;
  render: RenderHost | null;
  pureRunner?: PureRunner;
  /** Writable folder used when the destination is read-only. */
  fallbackDir(): string;
  tempRoot: string;
  onUpdate(jobs: JobSnapshot[]): void;
  onFinished(job: JobSnapshot): void;
}

interface Job {
  snap: JobSnapshot;
  action: ActionDef;
  outDir: string;
  stem: string;
  abort: AbortController;
}

export interface PlannedInput {
  path: string;
  kind: FileKind;
  ext: string;
  size: number;
  isDirectory: boolean;
}

export async function describeInput(path: string): Promise<PlannedInput> {
  const st = await fs.stat(path);
  if (st.isDirectory()) return { path, kind: 'folder', ext: '', size: 0, isDirectory: true };
  if (!st.isFile()) throw new EngineError(`Not a regular file: ${basename(path)}`, 'NOT_A_FILE');
  const ext = extOf(path);
  return { path, kind: kindForExt(ext), ext, size: st.size, isDirectory: false };
}

async function sizeOf(path: string): Promise<number> {
  try {
    const st = await fs.lstat(path);
    if (!st.isDirectory()) return st.size;
    let total = 0;
    for (const e of await fs.readdir(path)) total += await sizeOf(join(path, e));
    return total;
  } catch {
    return 0;
  }
}

function combineStem(action: ActionDef, inputs: PlannedInput[], options: ActionOptions): string {
  const first = inputs[0]!;
  const firstStem = first.isDirectory ? basename(first.path) : stemOf(first.path);
  if (inputs.length === 1) return firstStem + action.suffix(options);
  if (action.id === 'archive.create') return 'Archive';
  if (action.id === 'image.to-pdf') return 'Images';
  if (action.id === 'pdf.merge') return 'Merged';
  return firstStem + action.suffix(options);
}

export class JobQueue {
  private jobs = new Map<string, Job>();
  private order: string[] = [];
  private running = 0;
  private emitTimer: NodeJS.Timeout | null = null;

  constructor(private deps: JobDeps) {}

  /** Validates and plans a request. Returns the created job ids. */
  async enqueue(req: ConvertRequest): Promise<string[]> {
    const action = getAction(req.actionId);
    if (!action) throw new EngineError(`Unknown action ${req.actionId}`, 'BAD_REQUEST');
    const options = parseActionOptions(req.actionId, req.options);
    const kindFilter = options.kindFilter as FileKind | undefined;
    delete options.kindFilter;

    const described: PlannedInput[] = [];
    const errors: string[] = [];
    for (const p of [...new Set(req.inputs)]) {
      try {
        described.push(await describeInput(p));
      } catch (e) {
        errors.push(`${basename(p)}: ${(e as Error).message}`);
      }
    }
    const accepted = described.filter((d) => (!kindFilter || d.kind === kindFilter) && actionAccepts(action, d.kind, d.ext));
    if (!accepted.length) {
      throw new EngineError(errors[0] ?? `None of the selected files can be processed by "${action.describe(options)}"`, 'NO_INPUTS');
    }
    if (action.minInputs && accepted.length < action.minInputs) {
      throw new EngineError(`"${action.label}" needs at least ${action.minInputs} files`, 'NO_INPUTS');
    }

    const settings = this.deps.getSettings();
    const outFor = (p: PlannedInput) => req.outputDir ?? settings.outputDir ?? dirname(p.path);
    const groups: { inputs: PlannedInput[]; stem: string; outDir: string }[] =
      action.mode === 'combine'
        ? [{ inputs: accepted, stem: combineStem(action, accepted, options), outDir: outFor(accepted[0]!) }]
        : accepted.map((p) => ({ inputs: [p], stem: (p.isDirectory ? basename(p.path) : stemOf(p.path)) + action.suffix(options), outDir: outFor(p) }));

    const ids: string[] = [];
    for (const g of groups) {
      const id = randomUUID().replace(/-/g, '').slice(0, 16);
      const snap: JobSnapshot = {
        id,
        actionId: action.id,
        actionLabel: action.describe(options),
        options,
        inputs: g.inputs.map((i) => i.path),
        displayName: g.inputs.length === 1 ? basename(g.inputs[0]!.path) : `${g.inputs.length} files`,
        status: 'queued',
        progress: null,
        outputs: [],
        warnings: errors.length ? [`Skipped: ${errors.join('; ')}`] : [],
        inputSize: g.inputs.reduce((a, b) => a + b.size, 0),
        outputSize: 0,
        createdAt: Date.now(),
        source: req.source
      };
      this.jobs.set(id, { snap, action, outDir: g.outDir, stem: g.stem, abort: new AbortController() });
      this.order.push(id);
      ids.push(id);
    }
    this.emit(true);
    this.pump();
    return ids;
  }

  cancel(id: string): void {
    const job = this.jobs.get(id);
    if (!job) return;
    if (job.snap.status === 'queued') {
      job.snap.status = 'cancelled';
      job.snap.finishedAt = Date.now();
      this.deps.onFinished({ ...job.snap });
      this.emit(true);
    } else if (job.snap.status === 'running') {
      job.abort.abort();
    }
  }

  cancelAll(): void {
    for (const id of this.order) this.cancel(id);
  }

  dismiss(id: string): void {
    const job = this.jobs.get(id);
    if (!job || job.snap.status === 'running' || job.snap.status === 'queued') return;
    this.jobs.delete(id);
    this.order = this.order.filter((x) => x !== id);
    this.emit(true);
  }

  list(): JobSnapshot[] {
    return this.order.map((id) => ({ ...this.jobs.get(id)!.snap }));
  }

  hasOutput(path: string): boolean {
    for (const j of this.jobs.values()) if (j.snap.outputs.includes(path)) return true;
    return false;
  }

  activeCount(): number {
    let n = 0;
    for (const j of this.jobs.values()) if (j.snap.status === 'running' || j.snap.status === 'queued') n++;
    return n;
  }

  private emit(immediate = false): void {
    if (immediate) {
      if (this.emitTimer) clearTimeout(this.emitTimer);
      this.emitTimer = null;
      this.deps.onUpdate(this.list());
      return;
    }
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      this.deps.onUpdate(this.list());
    }, 120);
  }

  private pump(): void {
    const max = this.deps.getSettings().maxConcurrentJobs;
    while (this.running < max) {
      const next = this.order.map((id) => this.jobs.get(id)!).find((j) => j.snap.status === 'queued');
      if (!next) break;
      this.running++;
      void this.run(next).finally(() => {
        this.running--;
        this.prune();
        this.pump();
      });
    }
  }

  /** Keeps at most 50 finished jobs in memory. */
  private prune(): void {
    const finished = this.order.filter((id) => {
      const s = this.jobs.get(id)!.snap.status;
      return s !== 'queued' && s !== 'running';
    });
    for (const id of finished.slice(0, Math.max(0, finished.length - 50))) {
      this.jobs.delete(id);
      this.order = this.order.filter((x) => x !== id);
    }
  }

  private async run(job: Job): Promise<void> {
    const { snap, action } = job;
    snap.status = 'running';
    snap.startedAt = Date.now();
    snap.progress = null;
    this.emit(true);

    const outputs = new OutputAllocator();
    let scratchDir = '';
    try {
      let outDir = job.outDir;
      if (!(await isWritableDir(outDir))) {
        const fallback = this.deps.fallbackDir();
        await fs.mkdir(fallback, { recursive: true });
        snap.warnings.push(`The destination folder is not writable, so the result was saved to ${fallback}`);
        outDir = fallback;
      }
      await fs.mkdir(this.deps.tempRoot, { recursive: true });
      scratchDir = await fs.mkdtemp(join(this.deps.tempRoot, 'job-'));
      const settings = this.deps.getSettings();
      const ctx: EngineContext = {
        signal: job.abort.signal,
        settings,
        tools: this.deps.tools,
        hw: action.engine === 'video' ? await this.deps.getHw() : null,
        render: this.deps.render,
        outputs,
        scratchDir,
        progress: (fraction, stage) => {
          snap.progress = fraction === null ? null : Math.max(0, Math.min(1, fraction));
          if (stage) snap.stage = stage;
          this.emit();
        },
        warn: (m) => {
          if (!snap.warnings.includes(m)) snap.warnings.push(m);
        }
      };
      await runEngine({ action, options: snap.options, inputs: snap.inputs, outDir, stem: job.stem }, ctx, this.deps.pureRunner);
      snap.outputs = outputs.outputs();
      snap.outputSize = (await Promise.all(snap.outputs.map(sizeOf))).reduce((a, b) => a + b, 0);
      if (action.compression && snap.inputSize > 0 && snap.outputSize >= snap.inputSize) {
        await outputs.discardCommitted();
        snap.outputs = [];
        snap.status = 'ineffective';
        snap.error = 'Compression was ineffective: the result was not smaller than the original, so it was discarded.';
      } else {
        snap.status = 'done';
      }
      snap.progress = 1;
    } catch (e) {
      await outputs.discardCommitted().catch(() => undefined);
      snap.outputs = [];
      if (e instanceof CancelledError || job.abort.signal.aborted) {
        snap.status = 'cancelled';
      } else if (e instanceof EngineError && e.code === 'NOTHING_TO_DO') {
        snap.status = 'ineffective';
        snap.error = e.message;
      } else {
        snap.status = 'failed';
        snap.error = friendlyError(e);
      }
    } finally {
      await outputs.cleanup();
      if (scratchDir) await fs.rm(scratchDir, { recursive: true, force: true }).catch(() => undefined);
      snap.finishedAt = Date.now();
      this.emit(true);
      this.deps.onFinished({ ...snap });
    }
  }
}

export function friendlyError(e: unknown): string {
  const err = e as NodeJS.ErrnoException;
  switch (err?.code) {
    case 'ENOENT':
      return 'The file no longer exists or was moved.';
    case 'EACCES':
    case 'EPERM':
      return 'Permission denied while reading or writing the file.';
    case 'ENOSPC':
      return 'The disk is full.';
    case 'EBUSY':
      return 'The file is in use by another application.';
    case 'Input file is missing':
      return 'The file no longer exists.';
    default:
      return (err?.message || String(e)).slice(0, 600);
  }
}

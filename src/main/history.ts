import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { z } from 'zod';
import { MAX_HISTORY_ENTRIES } from '@shared/constants';
import { getAction, extOf } from '@shared/catalog';
import type { HistoryEntry, JobSnapshot, Stats } from '@shared/types';
import { readJsonSync, writeJsonAtomic } from './store';

const entrySchema = z.object({
  id: z.string(),
  date: z.number(),
  actionId: z.string(),
  actionLabel: z.string(),
  options: z.record(z.string(), z.any()),
  inputs: z.array(z.string()),
  outputs: z.array(z.string()),
  fileName: z.string(),
  fromFormat: z.string(),
  toFormat: z.string(),
  inputSize: z.number(),
  outputSize: z.number(),
  durationMs: z.number(),
  status: z.enum(['queued', 'running', 'done', 'failed', 'cancelled', 'ineffective']),
  error: z.string().optional()
});

const fileSchema = z.object({
  entries: z.array(z.unknown()).default([]),
  stats: z.object({ totalConversions: z.number(), bytesSaved: z.number() }).default({ totalConversions: 0, bytesSaved: 0 })
});

/** Conversion history. Removing entries never touches converted files. */
export class HistoryStore extends EventEmitter {
  private entries: HistoryEntry[] = [];
  private stats: Stats = { totalConversions: 0, bytesSaved: 0 };
  private file: string;
  private outputIndex = new Set<string>();

  constructor(dir: string, private retentionDays: () => number) {
    super();
    this.file = join(dir, 'history.json');
    const parsed = fileSchema.safeParse(readJsonSync(this.file) ?? {});
    if (parsed.success) {
      this.entries = parsed.data.entries.map((e) => entrySchema.safeParse(e)).filter((r) => r.success).map((r) => r.data as HistoryEntry);
      this.stats = parsed.data.stats;
    }
    this.prune();
    this.reindex();
  }

  private reindex(): void {
    this.outputIndex = new Set(this.entries.flatMap((e) => e.outputs));
  }

  private prune(): void {
    const days = this.retentionDays();
    if (days > 0) {
      const cutoff = Date.now() - days * 86_400_000;
      this.entries = this.entries.filter((e) => e.date >= cutoff);
    }
    if (this.entries.length > MAX_HISTORY_ENTRIES) this.entries = this.entries.slice(0, MAX_HISTORY_ENTRIES);
  }

  private persist(): void {
    void writeJsonAtomic(this.file, { entries: this.entries, stats: this.stats }).catch(() => undefined);
    this.emit('change', this.list(), this.getStats());
  }

  record(job: JobSnapshot): void {
    if (job.status === 'queued' || job.status === 'running') return;
    const action = getAction(job.actionId);
    const first = job.inputs[0] ?? '';
    const out = job.outputs[0];
    const spec = action?.output(extOf(first), job.options);
    const entry: HistoryEntry = {
      id: job.id,
      date: job.finishedAt ?? Date.now(),
      actionId: job.actionId,
      actionLabel: job.actionLabel,
      options: job.options,
      inputs: job.inputs,
      outputs: job.outputs,
      fileName: job.displayName,
      fromFormat: job.inputs.length > 1 ? 'multiple' : extOf(first).toUpperCase() || 'FOLDER',
      toFormat: out ? (extOf(out).toUpperCase() || 'FOLDER') : spec?.type === 'folder' ? 'FOLDER' : (spec && 'ext' in spec ? spec.ext.toUpperCase() : ''),
      inputSize: job.inputSize,
      outputSize: job.outputSize,
      durationMs: job.startedAt && job.finishedAt ? job.finishedAt - job.startedAt : 0,
      status: job.status,
      error: job.error
    };
    this.entries.unshift(entry);
    if (job.status === 'done') {
      this.stats.totalConversions++;
      if (job.outputSize > 0 && job.outputSize < job.inputSize) this.stats.bytesSaved += job.inputSize - job.outputSize;
    }
    this.prune();
    this.reindex();
    this.persist();
  }

  list(): HistoryEntry[] {
    return this.entries.slice();
  }

  get(id: string): HistoryEntry | undefined {
    return this.entries.find((e) => e.id === id);
  }

  remove(id: string): void {
    this.entries = this.entries.filter((e) => e.id !== id);
    this.reindex();
    this.persist();
  }

  clear(): void {
    this.entries = [];
    this.reindex();
    this.persist();
  }

  getStats(): Stats {
    return { ...this.stats };
  }

  hasOutput(path: string): boolean {
    return this.outputIndex.has(path);
  }

  applyRetention(): void {
    this.prune();
    this.reindex();
    this.persist();
  }
}

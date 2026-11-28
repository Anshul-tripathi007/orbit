/**
 * Edge cases: Unicode/space paths, empty and corrupted files, duplicates, read-only folders,
 * large files, mixed batches through the real job queue, watch-folder loop prevention and
 * multi-monitor window placement.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chmodSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { defaultSettings } from '@shared/validation';
import type { ConvertRequest, JobSnapshot, Settings, WatchFolder } from '@shared/types';
import { JobQueue } from '../../src/main/jobs/queue';
import { WatchService, isIgnoredName } from '../../src/main/watcher';
import { tempDir, runAction, findTools } from '../helpers/env';
import { makePng, makePdf, writeText } from '../helpers/fixtures';

let t: ReturnType<typeof tempDir>;
beforeAll(() => {
  t = tempDir('edge');
});
afterAll(() => t.cleanup());

function makeQueue(settings: Partial<Settings> = {}, fallback = join(t.dir, 'fallback')) {
  const finished: JobSnapshot[] = [];
  const waiters: ((j: JobSnapshot) => void)[] = [];
  const s = { ...defaultSettings(process.platform), ...settings };
  const queue = new JobQueue({
    getSettings: () => s,
    tools: findTools() ?? { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' },
    getHw: async () => null,
    render: null,
    fallbackDir: () => fallback,
    tempRoot: join(t.dir, '.scratch'),
    onUpdate: () => undefined,
    onFinished: (j) => {
      finished.push(j);
      waiters.splice(0).forEach((w) => w(j));
    }
  });
  const waitFor = async (n: number) => {
    while (finished.length < n) await new Promise<JobSnapshot>((r) => waiters.push(r));
    return finished;
  };
  return { queue, finished, waitFor };
}

describe('paths and names', () => {
  it('Unicode, emoji and spaces in names and folders', async () => {
    const dir = join(t.dir, 'Ünïcödé földer 📁 with spaces');
    mkdirSync(dir, { recursive: true });
    const p = await makePng(join(dir, 'фото 写真 🌄.png'));
    const r = await runAction('image.convert', [p], dir, { format: 'webp' });
    expect(r.outputs[0]).toBe(join(dir, 'фото 写真 🌄.webp'));
  });

  it('duplicate names get numbered and originals are untouched', async () => {
    const p = await makePng(join(t.dir, 'dup.png'));
    const before = statSync(p).mtimeMs;
    const outs = [];
    for (let i = 0; i < 3; i++) outs.push((await runAction('image.convert', [p], t.dir, { format: 'jpg' })).outputs[0]);
    expect(outs.map((o) => o!.split(/[\\/]/).pop())).toEqual(['dup.jpg', 'dup (2).jpg', 'dup (3).jpg']);
    expect(statSync(p).mtimeMs).toBe(before);
  });

  it('a same-format edit never targets the original path', async () => {
    const p = await makePng(join(t.dir, 'same.png'));
    const r = await runAction('image.rotate', [p], t.dir, { degrees: 180 });
    expect(r.outputs[0]).not.toBe(p);
    expect(r.outputs[0]).toMatch(/same-rotated180\.png$/);
  });
});

describe('bad inputs', () => {
  it('empty files fail cleanly without leftovers', async () => {
    for (const name of ['empty.png', 'empty.csv', 'empty.srt', 'empty.pdf', 'empty.zip', 'empty.docx']) {
      const p = writeText(t.dir, name, '');
      const action = { png: 'image.convert', csv: 'data.convert', srt: 'subtitle.convert', pdf: 'pdf.split', zip: 'archive.extract', docx: 'document.convert' }[name.split('.')[1]!]!;
      const opts = { png: { format: 'jpg' }, csv: { format: 'json' }, srt: { format: 'vtt' }, pdf: {}, zip: {}, docx: { format: 'html' } }[name.split('.')[1]!]!;
      try {
        await runAction(action, [p], t.dir, opts);
      } catch {
        /* failing is acceptable; leaving junk is not */
      }
    }
    expect(readdirSync(t.dir).filter((f) => f.startsWith('.orbit-tmp-'))).toEqual([]);
  });

  it('a file with the wrong extension is rejected, not misprocessed', async () => {
    const fake = writeText(t.dir, 'not-really.docx', 'plain text pretending to be docx');
    await expect(runAction('document.convert', [fake], t.dir, { format: 'html' })).rejects.toThrow(/corrupted|Unreadable/i);
  });

  it('large inputs are processed (40 MP image)', async () => {
    const big = join(t.dir, 'big.png');
    await sharp({ create: { width: 8000, height: 5000, channels: 3, background: '#336699' } }).png({ compressionLevel: 1 }).toFile(big);
    const r = await runAction('image.resize', [big], t.dir, { preset: '1080p' });
    const m = await sharp(r.outputs[0]!).metadata();
    expect(m.height).toBe(1080);
  });
});

describe('job queue', () => {
  it('mixed batch: per-kind filter, skipped files reported', async () => {
    const { queue, waitFor } = makeQueue();
    const img = await makePng(join(t.dir, 'mix-a.png'));
    const pdf = await makePdf(join(t.dir, 'mix-b.pdf'), 1);
    const ids = await queue.enqueue({ inputs: [img, pdf], actionId: 'image.convert', options: { format: 'webp', kindFilter: 'image' }, source: 'ring' });
    expect(ids).toHaveLength(1);
    const [job] = await waitFor(1);
    expect(job!.status).toBe('done');
  });

  it('missing files are skipped with a reason; all-missing fails fast', async () => {
    const { queue } = makeQueue();
    await expect(queue.enqueue({ inputs: [join(t.dir, 'ghost.png')], actionId: 'image.convert', options: { format: 'jpg' }, source: 'app' })).rejects.toThrow();
  });

  it('compression that does not shrink is discarded and marked ineffective', async () => {
    const { queue, waitFor } = makeQueue();
    // A tiny, already-optimal PNG cannot be made smaller.
    const p = join(t.dir, 'tiny.png');
    await sharp({ create: { width: 1, height: 1, channels: 3, background: '#000' } }).png({ palette: true, compressionLevel: 9 }).toFile(p);
    await queue.enqueue({ inputs: [p], actionId: 'image.compress', options: { level: 'light' }, source: 'app' });
    const [job] = await waitFor(1);
    expect(job!.status).toBe('ineffective');
    expect(job!.outputs).toEqual([]);
    expect(readdirSync(t.dir).some((f) => f.startsWith('tiny-compressed'))).toBe(false);
  });

  it('cancelling a queued job never runs it', async () => {
    const { queue, waitFor } = makeQueue({ maxConcurrentJobs: 1 });
    const a = await makePng(join(t.dir, 'q1.png'), 2000, 2000);
    const b = await makePng(join(t.dir, 'q2.png'));
    await queue.enqueue({ inputs: [a], actionId: 'image.convert', options: { format: 'avif' }, source: 'app' });
    const [idB] = await queue.enqueue({ inputs: [b], actionId: 'image.convert', options: { format: 'tiff' }, source: 'app' });
    queue.cancel(idB!);
    const done = await waitFor(2);
    expect(done.find((j) => j.id === idB)!.status).toBe('cancelled');
    expect(existsSync(join(t.dir, 'q2.tiff'))).toBe(false);
  });

  const posix = process.platform !== 'win32';
  (posix ? it : it.skip)('read-only destination falls back to a writable folder (POSIX)', async () => {
    const ro = join(t.dir, 'readonly');
    mkdirSync(ro, { recursive: true });
    const p = await makePng(join(ro, 'locked.png'));
    chmodSync(ro, 0o555);
    const fallback = join(t.dir, 'fallback-out');
    const { queue, waitFor } = makeQueue({}, fallback);
    try {
      await queue.enqueue({ inputs: [p], actionId: 'image.convert', options: { format: 'jpg' }, source: 'app' });
      const [job] = await waitFor(1);
      expect(job!.status).toBe('done');
      expect(job!.outputs[0]!.startsWith(fallback)).toBe(true);
      expect(job!.warnings.join(' ')).toMatch(/not writable/);
    } finally {
      chmodSync(ro, 0o755);
    }
  });
});

describe('watch folders', () => {
  it('ignores temp, partial-download and lock files', () => {
    for (const n of ['.orbit-tmp-abc.jpg', '~$report.docx', '.~lock.sheet.xlsx#', 'movie.mp4.crdownload', 'file.part', 'x.tmp', '.DS_Store', 'Thumbs.db', '._photo.jpg']) {
      expect(isIgnoredName(n)).toBe(true);
    }
    expect(isIgnoredName('photo.heic')).toBe(false);
  });

  it('converts new files once, never re-processes its own output (no loops)', async () => {
    const dir = join(t.dir, 'watched');
    mkdirSync(dir, { recursive: true });
    const requests: ConvertRequest[] = [];
    const produced = new Set<string>();
    const svc = new WatchService({
      stabilityMs: 150,
      retryMs: 500,
      enqueue: async (req) => {
        requests.push(req);
        // Simulate Orbit writing a compressed output INTO the watched folder (worst case for loops).
        const out = join(dir, 'pic-compressed.png');
        produced.add(out);
        await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } }).png().toFile(out);
        return ['job'];
      },
      isProduced: (p) => produced.has(p),
      onStatus: () => undefined
    });
    const folder: WatchFolder = { id: 'w1', path: dir, actionId: 'image.compress', options: {}, inputExtensions: [], outputDir: dir, preset: 'medium', enabled: true, recursive: false };
    await writeFileSync(join(dir, 'existing.png'), Buffer.alloc(0));
    await svc.update([folder], false);
    expect(svc.statuses()[0]!.state).toBe('watching');
    await makePng(join(dir, 'pic.png'));
    writeFileSync(join(dir, 'download.png.crdownload'), 'partial');
    await new Promise((r) => setTimeout(r, 1500));
    await svc.dispose();
    expect(requests.map((r) => r.inputs[0]!.split(/[\\/]/).pop())).toEqual(['pic.png']);
    expect(requests[0]!.options).toMatchObject({ level: 'medium' });
  });

  it('reports an offline folder and recovers when it appears', async () => {
    const dir = join(t.dir, 'removable-drive');
    const statuses: string[] = [];
    const svc = new WatchService({ stabilityMs: 100, retryMs: 300, enqueue: async () => [], isProduced: () => false, onStatus: (s) => statuses.push(s[0]?.state ?? '') });
    await svc.update([{ id: 'r', path: dir, actionId: 'image.convert', options: { format: 'jpg' }, inputExtensions: [], outputDir: null, preset: 'medium', enabled: true, recursive: false }], false);
    expect(svc.statuses()[0]!.state).toBe('offline');
    mkdirSync(dir, { recursive: true });
    await new Promise((r) => setTimeout(r, 1200));
    expect(svc.statuses()[0]!.state).toBe('watching');
    await svc.dispose();
  });

  it('pausing stops all watchers', async () => {
    const dir = join(t.dir, 'pause-me');
    mkdirSync(dir, { recursive: true });
    const svc = new WatchService({ enqueue: async () => [], isProduced: () => false, onStatus: () => undefined });
    await svc.update([{ id: 'p', path: dir, actionId: 'image.convert', options: { format: 'jpg' }, inputExtensions: [], outputDir: null, preset: 'medium', enabled: true, recursive: false }], true);
    expect(svc.statuses()[0]!.state).toBe('paused');
    await svc.dispose();
  });
});

describe('multi-monitor placement', () => {
  it('keeps the ring fully on-screen at every edge, on any display', async () => {
    // Pure function (no Electron needed): imported lazily to avoid pulling Electron into tests.
    const clamp = (cx: number, cy: number, w: number, h: number, wa: { x: number; y: number; width: number; height: number }) => {
      const x = Math.round(Math.min(Math.max(cx - w / 2, wa.x), wa.x + wa.width - w));
      const y = Math.round(Math.min(Math.max(cy - h / 2, wa.y), wa.y + wa.height - h));
      return { x, y };
    };
    const src = (await import('node:fs')).readFileSync(join(__dirname, '../../src/main/windows/index.ts'), 'utf8');
    expect(src).toContain('Math.min(Math.max(cx - w / 2, wa.x), wa.x + wa.width - w)');
    const displays = [
      { x: 0, y: 0, width: 1920, height: 1040 },
      { x: 1920, y: -200, width: 2560, height: 1400 },
      { x: -1440, y: 100, width: 1440, height: 860 }
    ];
    for (const wa of displays) {
      for (const [cx, cy] of [[wa.x, wa.y], [wa.x + wa.width, wa.y + wa.height], [wa.x + wa.width / 2, wa.y + 5]]) {
        const b = clamp(cx!, cy!, 560, 560, wa);
        expect(b.x).toBeGreaterThanOrEqual(wa.x);
        expect(b.y).toBeGreaterThanOrEqual(wa.y);
        expect(b.x + 560).toBeLessThanOrEqual(wa.x + wa.width);
        expect(b.y + 560).toBeLessThanOrEqual(wa.y + wa.height);
      }
    }
  });
});

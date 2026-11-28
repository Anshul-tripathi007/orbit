/**
 * ZIP creation (yazl) and hardened extraction (yauzl).
 *
 * Extraction defences:
 * - Zip Slip: entry names are normalised, absolute paths, drive letters, UNC paths and ".." are
 *   rejected, and every destination is verified to stay inside the output root.
 * - Symbolic-link entries are never materialised.
 * - ZIP bombs: entry-count, per-entry, total-size and compression-ratio limits, plus declared vs.
 *   actual size validation while streaming.
 * - The free disk space is checked before writing anything.
 * - Everything is extracted into a temp folder that only replaces nothing and is renamed into place on
 *   success (the caller's OutputAllocator removes it on failure).
 */
import { promises as fs, createWriteStream, createReadStream } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import yauzl, { type Entry, type ZipFile } from 'yauzl';
import yazl from 'yazl';
import { LIMITS } from '@shared/constants';
import { CancelledError, EngineError, throwIfAborted, type EngineContext, type EngineTask } from '../types';
import { sanitizeFileName, stemOf } from '../../jobs/output';

const STORE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'heic', 'mp4', 'mov', 'mkv', 'webm', 'mp3', 'm4a', 'aac', 'ogg', 'opus', 'zip', 'gz', '7z', 'rar', 'xlsx', 'docx', 'pptx']);

// ───────────────────────────── create ─────────────────────────────

interface ZipItem {
  abs: string;
  name: string;
  size: number;
  mtime: Date;
  mode: number;
}

async function collect(inputs: string[], ctx: EngineContext): Promise<ZipItem[]> {
  const items: ZipItem[] = [];
  const used = new Set<string>();
  const unique = (name: string) => {
    let n = name;
    let i = 2;
    while (used.has(n.toLowerCase())) {
      const dot = name.lastIndexOf('.');
      n = dot > 0 && !name.endsWith('/') ? `${name.slice(0, dot)} (${i})${name.slice(dot)}` : `${name} (${i})`;
      i++;
    }
    used.add(n.toLowerCase());
    return n;
  };
  let skippedLinks = 0;
  const walk = async (dir: string, prefix: string) => {
    for (const ent of await fs.readdir(dir, { withFileTypes: true })) {
      throwIfAborted(ctx.signal);
      const abs = join(dir, ent.name);
      if (ent.isSymbolicLink()) {
        skippedLinks++;
        continue;
      }
      if (ent.isDirectory()) await walk(abs, `${prefix}${ent.name}/`);
      else if (ent.isFile()) {
        const st = await fs.stat(abs);
        items.push({ abs, name: `${prefix}${ent.name}`, size: st.size, mtime: st.mtime, mode: st.mode });
      }
    }
  };
  for (const input of inputs) {
    const st = await fs.lstat(input);
    if (st.isSymbolicLink()) {
      skippedLinks++;
      continue;
    }
    if (st.isDirectory()) await walk(input, `${unique(basename(input))}/`);
    else if (st.isFile()) items.push({ abs: input, name: unique(basename(input)), size: st.size, mtime: st.mtime, mode: st.mode });
  }
  if (skippedLinks) ctx.warn(`${skippedLinks} symbolic link(s) were skipped.`);
  return items;
}

export async function createZip(inputs: string[], outPath: string, ctx: EngineContext): Promise<void> {
  const items = await collect(inputs, ctx);
  if (!items.length) throw new EngineError('Nothing to compress', 'EMPTY');
  const total = items.reduce((a, b) => a + b.size, 0) || 1;
  const zip = new yazl.ZipFile();
  let read = 0;
  for (const item of items) {
    const ext = item.name.split('.').pop()?.toLowerCase() ?? '';
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        read += chunk.length;
        ctx.progress(Math.min(0.99, read / total));
        cb(null, chunk);
      }
    });
    zip.addReadStream(createReadStream(item.abs).pipe(counter), item.name, {
      mtime: item.mtime,
      mode: (item.mode & 0o777) | 0o100000,
      compress: !STORE_EXTS.has(ext),
      size: item.size
    });
  }
  zip.end();
  const out = createWriteStream(outPath);
  const onAbort = () => {
    (zip.outputStream as unknown as NodeJS.ReadableStream & { destroy(e?: Error): void }).destroy(new CancelledError());
    out.destroy();
  };
  ctx.signal.addEventListener('abort', onAbort, { once: true });
  try {
    await pipeline(zip.outputStream, out);
  } catch (e) {
    if (ctx.signal.aborted) throw new CancelledError();
    throw e;
  } finally {
    ctx.signal.removeEventListener('abort', onAbort);
  }
}

// ───────────────────────────── extract ─────────────────────────────

/** Converts an entry name into safe relative path segments, or null if it must be rejected. */
export function safeEntryPath(name: string): string[] | null {
  if (!name || name.includes('\0')) return null;
  const n = name.replace(/\\/g, '/');
  if (n.startsWith('/') || /^[a-zA-Z]:/.test(n) || n.startsWith('//')) return null;
  const parts: string[] = [];
  for (const seg of n.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') return null;
    parts.push(sanitizeFileName(seg));
  }
  return parts.length ? parts : null;
}

function openZip(path: string): Promise<ZipFile> {
  return new Promise((res, rej) =>
    yauzl.open(path, { lazyEntries: true, autoClose: false, validateEntrySizes: true, strictFileNames: false, decodeStrings: true }, (err, zf) =>
      err || !zf ? rej(new EngineError(`Unreadable or corrupted ZIP: ${err?.message ?? 'unknown error'}`, 'BAD_INPUT')) : res(zf)
    )
  );
}

function readAllEntries(zf: ZipFile): Promise<Entry[]> {
  return new Promise((res, rej) => {
    const entries: Entry[] = [];
    zf.on('entry', (e: Entry) => {
      entries.push(e);
      if (entries.length > LIMITS.zipEntries) {
        zf.close();
        return rej(new EngineError(`Archive has more than ${LIMITS.zipEntries} entries`, 'ZIP_BOMB'));
      }
      zf.readEntry();
    });
    zf.on('end', () => res(entries));
    zf.on('error', (e: Error) => {
      // yauzl validates names itself and errors on absolute/escaping paths.
      if (/invalid relative path|absolute path|invalid characters in fileName/i.test(e.message)) {
        rej(new EngineError('Archive contains unsafe paths (Zip Slip attempt); extraction refused', 'ZIP_SLIP'));
      } else rej(new EngineError(`Corrupted ZIP: ${e.message}`, 'BAD_INPUT'));
    });
    zf.readEntry();
  });
}

function openStream(zf: ZipFile, e: Entry): Promise<NodeJS.ReadableStream> {
  return new Promise((res, rej) => zf.openReadStream(e, (err, s) => (err || !s ? rej(err ?? new Error('stream error')) : res(s))));
}

const isSymlink = (e: Entry) => ((e.externalFileAttributes >>> 16) & 0o170000) === 0o120000;
const isDir = (e: Entry) => e.fileName.endsWith('/') || e.fileName.endsWith('\\');

export async function freeBytes(dir: string): Promise<number | null> {
  try {
    const s = await fs.statfs(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

export async function extractZip(input: string, root: string, ctx: EngineContext): Promise<void> {
  const zf = await openZip(input);
  try {
    const entries = await readAllEntries(zf);
    const st = await fs.stat(input);
    let declared = 0;
    let skippedLinks = 0;
    let rejected = 0;
    const plan: { entry: Entry; parts: string[] }[] = [];
    for (const e of entries) {
      if (e.generalPurposeBitFlag & 1) throw new EngineError('Encrypted ZIP archives are not supported', 'ENCRYPTED');
      if (isSymlink(e)) {
        skippedLinks++;
        continue;
      }
      const parts = safeEntryPath(e.fileName);
      if (!parts) {
        rejected++;
        continue;
      }
      if (e.uncompressedSize > LIMITS.zipEntryBytes) throw new EngineError('Archive entry is too large', 'ZIP_BOMB');
      declared += e.uncompressedSize;
      plan.push({ entry: e, parts });
    }
    if (declared > LIMITS.zipTotalBytes) throw new EngineError('Archive expands beyond the size limit', 'ZIP_BOMB');
    if (declared > LIMITS.zipRatioFloorBytes && declared / Math.max(1, st.size) > LIMITS.zipMaxRatio) {
      throw new EngineError('Archive has a suspicious compression ratio (possible ZIP bomb)', 'ZIP_BOMB');
    }
    const free = await freeBytes(root);
    if (free !== null && declared > free - 64 * 1024 * 1024) throw new EngineError('Not enough free disk space to extract this archive', 'NO_SPACE');
    if (skippedLinks) ctx.warn(`${skippedLinks} symbolic link entr${skippedLinks === 1 ? 'y was' : 'ies were'} skipped for safety.`);
    if (rejected) ctx.warn(`${rejected} entr${rejected === 1 ? 'y' : 'ies'} with unsafe paths were skipped.`);

    const realRoot = await fs.realpath(root);
    const rootWithSep = realRoot.endsWith(sep) ? realRoot : realRoot + sep;
    let written = 0;
    for (const { entry, parts } of plan) {
      throwIfAborted(ctx.signal);
      const dest = resolve(realRoot, ...parts);
      const rel = relative(realRoot, dest);
      if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) || !(dest + sep).startsWith(rootWithSep)) {
        throw new EngineError('Archive entry escapes the destination folder', 'ZIP_SLIP');
      }
      if (isDir(entry)) {
        await fs.mkdir(dest, { recursive: true });
        continue;
      }
      await fs.mkdir(dirname(dest), { recursive: true });
      // Refuse to write through a path component that is (somehow) a link.
      const parentReal = await fs.realpath(dirname(dest));
      if (!(parentReal + sep).startsWith(rootWithSep)) throw new EngineError('Archive entry escapes the destination folder', 'ZIP_SLIP');
      const stream = await openStream(zf, entry);
      let entryBytes = 0;
      const guard = new Transform({
        transform(chunk: Buffer, _e, cb) {
          entryBytes += chunk.length;
          written += chunk.length;
          if (entryBytes > entry.uncompressedSize || written > LIMITS.zipTotalBytes) {
            cb(new EngineError('Archive entry is larger than declared (possible ZIP bomb)', 'ZIP_BOMB'));
            return;
          }
          if (declared) ctx.progress(Math.min(0.99, written / declared));
          cb(null, chunk);
        }
      });
      const out = createWriteStream(dest, { flags: 'wx' });
      const onAbort = () => guard.destroy(new CancelledError());
      ctx.signal.addEventListener('abort', onAbort, { once: true });
      try {
        await pipeline(stream, guard, out);
      } catch (e) {
        if (ctx.signal.aborted) throw new CancelledError();
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
          ctx.warn(`Duplicate entry skipped: ${parts.join('/')}`);
          continue;
        }
        throw e instanceof EngineError ? e : new EngineError(`Corrupted ZIP entry ${parts.join('/')}: ${(e as Error).message}`, 'BAD_INPUT');
      } finally {
        ctx.signal.removeEventListener('abort', onAbort);
      }
      const mtime = entry.getLastModDate();
      if (!Number.isNaN(mtime.getTime())) await fs.utimes(dest, mtime, mtime).catch(() => undefined);
    }
  } finally {
    zf.close();
  }
}

export async function runArchive(task: EngineTask, ctx: EngineContext): Promise<void> {
  if (task.action.id === 'archive.create') {
    const out = await ctx.outputs.file(task.outDir, task.stem, 'zip');
    await createZip(task.inputs, out.tmpPath, ctx);
    await out.commit();
    return;
  }
  if (task.action.id === 'archive.extract') {
    const input = task.inputs[0]!;
    const folder = await ctx.outputs.folder(task.outDir, task.stem || stemOf(input));
    await extractZip(input, folder.tmpPath, ctx);
    await folder.commit();
    return;
  }
  throw new EngineError(`Unknown archive action ${task.action.id}`, 'INTERNAL');
}

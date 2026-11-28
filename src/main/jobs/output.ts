/**
 * Collision-safe, atomic output allocation.
 *
 * Engines never write to a final path. They ask for a temporary path inside the destination
 * folder (".orbit-tmp-…"), write there, and then `commit()`. Commit picks a free name and
 * hard-links the temp file into place. A hard link fails if the target exists, so originals and
 * existing files can never be overwritten. On filesystems without hard links (FAT/exFAT, some
 * network shares) it falls back to an existence check + rename.
 */
import { promises as fs, constants as fsc } from 'node:fs';
import { join, parse, dirname, basename } from 'node:path';
import { randomBytes } from 'node:crypto';
import { TEMP_PREFIX } from '@shared/constants';

export interface OutputFile {
  tmpPath: string;
  commit(): Promise<string>;
}

export interface OutputFolder {
  tmpPath: string;
  commit(): Promise<string>;
}

// eslint-disable-next-line no-control-regex -- control characters are intentionally stripped
const SAFE_NAME_RE = /[<>:"/\\|?*\u0000-\u001f]/g;
const RESERVED_WIN = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** Makes a single path segment safe on both macOS and Windows. */
export function sanitizeFileName(name: string): string {
  let n = name.replace(SAFE_NAME_RE, '_').replace(/[. ]+$/, '');
  if (!n) n = 'output';
  if (RESERVED_WIN.test(parse(n).name)) n = `_${n}`;
  // Keep well under common 255-byte limits while preserving the extension.
  if (Buffer.byteLength(n) > 200) {
    const { name: stem, ext } = parse(n);
    let s = stem;
    while (Buffer.byteLength(s + ext) > 200) s = s.slice(0, -1);
    n = s + ext;
  }
  return n;
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

/** Returns "name.ext", "name (2).ext", "name (3).ext", … — the first that does not exist. */
export async function freeName(dir: string, stem: string, ext: string, reserved?: Set<string>): Promise<string> {
  const dotExt = ext ? `.${ext}` : '';
  for (let i = 1; i < 10_000; i++) {
    const candidate = join(dir, sanitizeFileName(i === 1 ? `${stem}${dotExt}` : `${stem} (${i})${dotExt}`));
    if (reserved?.has(candidate.toLowerCase())) continue;
    if (!(await exists(candidate))) return candidate;
  }
  throw new Error('Could not find a free output name');
}

export class OutputAllocator {
  private temps = new Set<string>();
  private committed: string[] = [];
  private reserved = new Set<string>();

  /** Allocates a temp file in `dir` that will become `<stem>.<ext>` (or a free variant) on commit. */
  async file(dir: string, stem: string, ext: string): Promise<OutputFile> {
    await fs.mkdir(dir, { recursive: true });
    const tmpPath = join(dir, `${TEMP_PREFIX}${randomBytes(6).toString('hex')}${ext ? `.${ext}` : ''}`);
    // Create it exclusively so we fail fast on unwritable folders.
    const fh = await fs.open(tmpPath, fsc.O_CREAT | fsc.O_EXCL | fsc.O_WRONLY, 0o644);
    await fh.close();
    this.temps.add(tmpPath);
    return {
      tmpPath,
      commit: async () => {
        const final = await this.commitFile(tmpPath, dir, stem, ext);
        this.temps.delete(tmpPath);
        this.committed.push(final);
        return final;
      }
    };
  }

  /** Allocates a temp directory in `dir` that becomes `<name>` (or "name (2)") on commit. */
  async folder(dir: string, name: string): Promise<OutputFolder> {
    await fs.mkdir(dir, { recursive: true });
    const tmpPath = join(dir, `${TEMP_PREFIX}${randomBytes(6).toString('hex')}`);
    await fs.mkdir(tmpPath);
    this.temps.add(tmpPath);
    return {
      tmpPath,
      commit: async () => {
        for (let attempt = 0; attempt < 20; attempt++) {
          const final = await freeName(dir, name, '', this.reserved);
          try {
            // mkdir is exclusive, so it reserves the name. On POSIX, rename() onto an empty dir would replace it.
            await fs.mkdir(final);
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue;
            throw e;
          }
          try {
            await fs.rmdir(final);
            await fs.rename(tmpPath, final);
          } catch (e) {
            if (await exists(final)) continue;
            throw e;
          }
          this.temps.delete(tmpPath);
          this.committed.push(final);
          return final;
        }
        throw new Error('Could not commit output folder');
      }
    };
  }

  private async commitFile(tmpPath: string, dir: string, stem: string, ext: string): Promise<string> {
    for (let attempt = 0; attempt < 50; attempt++) {
      const final = await freeName(dir, stem, ext, this.reserved);
      try {
        await fs.link(tmpPath, final);
        await fs.unlink(tmpPath).catch(() => undefined);
        this.reserved.add(final.toLowerCase());
        return final;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === 'EEXIST') continue;
        if (code === 'EPERM' || code === 'ENOTSUP' || code === 'EXDEV' || code === 'ENOSYS' || code === 'EISDIR') {
          // No hard-link support: best-effort exclusive rename.
          if (await exists(final)) continue;
          await fs.rename(tmpPath, final);
          this.reserved.add(final.toLowerCase());
          return final;
        }
        throw e;
      }
    }
    throw new Error('Could not commit output file');
  }

  outputs(): string[] {
    return this.committed.slice();
  }

  /** Removes every uncommitted temp file/folder. Safe to call more than once. */
  async cleanup(): Promise<void> {
    await Promise.all(
      [...this.temps].map(async (p) => {
        await fs.rm(p, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
        this.temps.delete(p);
      })
    );
  }

  /** Removes committed outputs too (used when compression was ineffective). */
  async discardCommitted(): Promise<void> {
    await Promise.all(this.committed.map((p) => fs.rm(p, { recursive: true, force: true }).catch(() => undefined)));
    this.committed = [];
  }
}

/** True when the process can create files in `dir`. */
export async function isWritableDir(dir: string): Promise<boolean> {
  try {
    const st = await fs.stat(dir);
    if (!st.isDirectory()) return false;
    const probe = join(dir, `${TEMP_PREFIX}probe-${randomBytes(4).toString('hex')}`);
    const fh = await fs.open(probe, fsc.O_CREAT | fsc.O_EXCL | fsc.O_WRONLY);
    await fh.close();
    await fs.unlink(probe);
    return true;
  } catch {
    return false;
  }
}

export function stemOf(path: string): string {
  const b = basename(path);
  const dot = b.lastIndexOf('.');
  return dot > 0 ? b.slice(0, dot) : b;
}

export { dirname };

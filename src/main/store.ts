/** Small JSON persistence helpers with atomic writes (write temp → rename). */
import { promises as fs, readFileSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { randomBytes } from 'node:crypto';

export function readJsonSync(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

const queues = new Map<string, Promise<void>>();

/** Serialised, atomic JSON write. Concurrent writes to the same file are applied in order. */
export function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  const prev = queues.get(path) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(async () => {
      await fs.mkdir(dirname(path), { recursive: true });
      const tmp = join(dirname(path), `.${basename(path)}.${randomBytes(4).toString('hex')}.tmp`);
      await fs.writeFile(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
      await fs.rename(tmp, path);
    });
  queues.set(path, next);
  return next;
}

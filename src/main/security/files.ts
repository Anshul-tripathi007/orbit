import { promises as fs } from 'node:fs';
import { isAbsolute, resolve, sep } from 'node:path';
import { EngineError } from '../engines/types';

/** Reads a whole file, refusing anything above `maxBytes` (protects memory from huge inputs). */
export async function readFileLimited(path: string, maxBytes: number): Promise<Buffer> {
  const st = await fs.stat(path);
  if (!st.isFile()) throw new EngineError('Input is not a regular file', 'NOT_A_FILE');
  if (st.size > maxBytes) {
    throw new EngineError(`File is too large (${Math.round(st.size / 1048576)} MB > ${Math.round(maxBytes / 1048576)} MB limit)`, 'TOO_LARGE');
  }
  return fs.readFile(path);
}

/** Decodes text as UTF-8 (BOM stripped), falling back to Windows-1252 for legacy files. */
export function decodeText(buf: Buffer): string {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) buf = buf.subarray(3);
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('windows-1252').decode(buf);
  }
}

/**
 * Resolves `target` relative to `baseDir` and returns its real path only if it stays inside
 * the real `baseDir` after following symbolic links. Returns null otherwise.
 */
export async function resolveContained(baseDir: string, target: string): Promise<string | null> {
  try {
    if (isAbsolute(target) || /^[a-zA-Z]:/.test(target) || target.startsWith('\\\\')) return null;
    const realBase = await fs.realpath(baseDir);
    const real = await fs.realpath(resolve(realBase, target));
    const baseWithSep = realBase.endsWith(sep) ? realBase : realBase + sep;
    const cmp = process.platform === 'win32' || process.platform === 'darwin'
      ? (a: string) => a.toLowerCase()
      : (a: string) => a;
    if (!cmp(real).startsWith(cmp(baseWithSep))) return null;
    return real;
  } catch {
    return null;
  }
}

/**
 * Removes references to external resources from SVG markup so librsvg cannot be used to read
 * local files or reach the network. Only same-document (#id) and data: URIs are kept.
 */
export function sanitizeSvg(svg: string): string {
  return svg
    .replace(/<!DOCTYPE[^>[]*(\[[\s\S]*?\])?>/gi, '')
    .replace(/<!ENTITY[\s\S]*?>/gi, '')
    .replace(/<\?xml-stylesheet[\s\S]*?\?>/gi, '')
    .replace(/<script[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject\s*>/gi, '')
    .replace(/\s(?:xlink:)?href\s*=\s*("([^"]*)"|'([^']*)')/gi, (m, _q, d1, d2) => {
      const v = String(d1 ?? d2 ?? '').trim();
      return v.startsWith('#') || /^data:image\/(png|jpe?g|gif|webp);base64,/i.test(v) ? m : '';
    })
    .replace(/url\(\s*(['"]?)(?!#|data:)[^)]*\1\s*\)/gi, 'none')
    .replace(/@import[^;]+;/gi, '');
}

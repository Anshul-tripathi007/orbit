/** Generates test fixtures programmatically, so the repository ships no binary test files. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { deflateRawSync } from 'node:zlib';
import sharp from 'sharp';
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import yazl from 'yazl';
import type { Tools } from '../../src/main/engines/types';

export async function makePng(path: string, w = 64, h = 48, alpha = false): Promise<string> {
  await sharp({ create: { width: w, height: h, channels: alpha ? 4 : 3, background: alpha ? { r: 200, g: 40, b: 90, alpha: 0.5 } : { r: 40, g: 120, b: 200 } } })
    .composite([{ input: Buffer.from(`<svg width="${w}" height="${h}"><circle cx="${w / 2}" cy="${h / 2}" r="${Math.min(w, h) / 3}" fill="yellow"/></svg>`), top: 0, left: 0 }])
    .png()
    .toFile(path);
  return path;
}

export async function makeJpeg(path: string, w = 120, h = 80, orientation?: number): Promise<string> {
  let img = sharp({ create: { width: w, height: h, channels: 3, background: { r: 10, g: 200, b: 60 } } }).jpeg({ quality: 95 });
  if (orientation) img = img.withMetadata({ orientation, exif: { IFD0: { Copyright: 'Orbit test' } } });
  await img.toFile(path);
  return path;
}

export async function makeAnimatedGif(path: string, frames = 3): Promise<string> {
  const w = 32;
  const h = 32;
  const pages = await Promise.all(
    Array.from({ length: frames }, (_, i) =>
      sharp({ create: { width: w, height: h, channels: 4, background: { r: i * 80, g: 50, b: 200 - i * 60, alpha: 1 } } }).raw().toBuffer()
    )
  );
  await sharp(Buffer.concat(pages), { raw: { width: w, height: h * frames, channels: 4, pageHeight: h } as never })
    .gif({ loop: 0, delay: Array(frames).fill(100) })
    .toFile(path);
  return path;
}

export async function makePdf(path: string, pages = 3, text = 'Orbit test page'): Promise<string> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([400, 300]);
    page.drawText(`${text} ${i + 1}`, { x: 40, y: 150, size: 24, font });
  }
  writeFileSync(path, await doc.save());
  return path;
}

/** Builds a ZIP with arbitrary (possibly malicious) entry names. */
export function makeZip(path: string, entries: { name: string; data: Buffer | string; mode?: number }[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile();
    for (const e of entries) {
      zip.addBuffer(Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data), e.name, { mode: e.mode });
    }
    zip.end();
    const chunks: Buffer[] = [];
    zip.outputStream.on('data', (c: Buffer) => chunks.push(c));
    zip.outputStream.on('end', () => {
      writeFileSync(path, Buffer.concat(chunks));
      resolve(path);
    });
    zip.outputStream.on('error', reject);
  });
}

/** Uses FFmpeg's lavfi sources to synthesise media. */
export function makeVideo(tools: Tools, path: string, opts: { seconds?: number; w?: number; h?: number; audio?: boolean; subs?: string } = {}): string {
  const { seconds = 1, w = 320, h = 240, audio = true } = opts;
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc=size=${w}x${h}:rate=25:duration=${seconds}`];
  if (audio) args.push('-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`);
  if (opts.subs) args.push('-i', opts.subs);
  args.push('-map', '0:v');
  if (audio) args.push('-map', '1:a');
  if (opts.subs) args.push('-map', `${audio ? 2 : 1}:s`, '-c:s', path.endsWith('.mkv') ? 'srt' : 'mov_text');
  args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p');
  if (audio) args.push('-c:a', 'aac', '-b:a', '96k');
  args.push(path);
  execFileSync(tools.ffmpeg, args, { windowsHide: true });
  return path;
}

export function makeAudio(tools: Tools, path: string, seconds = 1, codecArgs: string[] = []): string {
  execFileSync(
    tools.ffmpeg,
    ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=330:duration=${seconds}`, '-metadata', 'title=Orbit Tone', ...codecArgs, path],
    { windowsHide: true }
  );
  return path;
}

export const SAMPLE_SRT = `1
00:00:00,500 --> 00:00:02,000
Hello <i>world</i>

2
00:00:02,500 --> 00:00:04,250
Second line
with a break
`;

export function writeText(dir: string, name: string, text: string): string {
  const p = join(dir, name);
  writeFileSync(p, text, 'utf8');
  return p;
}

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

/**
 * Hand-builds a ZIP with arbitrary entry names, modes and (optionally false) declared sizes.
 * Used to reproduce malicious archives that normal ZIP writers refuse to create.
 */
export function rawZip(entries: { name: string; data: Buffer; declaredSize?: number; mode?: number }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const data = deflateRawSync(e.data);
    const fn = Buffer.from(e.name);
    const crc = crc32(e.data);
    const size = e.declaredSize ?? e.data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(fn.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4); // made by Unix, so external attrs carry the mode
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(fn.length, 28);
    central.writeUInt32LE(((e.mode ?? 0o100644) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, fn, data);
    centrals.push(central, fn);
    offset += local.length + fn.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

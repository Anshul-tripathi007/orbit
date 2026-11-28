/** ICO container codec. Entries may hold PNG data (Vista+) or a DIB (classic). */
import { decodeDib, type RawImage } from './bmp';

export interface IcoEntry {
  width: number;
  height: number;
  offset: number;
  size: number;
}

export function parseIcoDirectory(buf: Buffer): IcoEntry[] {
  if (buf.length < 6) throw new Error('Not an ICO file');
  const reserved = buf.readUInt16LE(0);
  const type = buf.readUInt16LE(2);
  const count = buf.readUInt16LE(4);
  if (reserved !== 0 || (type !== 1 && type !== 2) || count === 0 || count > 256) throw new Error('Malformed ICO header');
  if (buf.length < 6 + count * 16) throw new Error('Truncated ICO directory');
  const entries: IcoEntry[] = [];
  for (let i = 0; i < count; i++) {
    const o = 6 + i * 16;
    const size = buf.readUInt32LE(o + 8);
    const offset = buf.readUInt32LE(o + 12);
    if (offset + size > buf.length || size < 8) throw new Error('Malformed ICO entry');
    entries.push({ width: buf[o] || 256, height: buf[o + 1] || 256, offset, size });
  }
  return entries;
}

export type IcoImage = { kind: 'png'; data: Buffer } | { kind: 'raw'; image: RawImage };

/** Returns the largest image in the icon. */
export function decodeIco(buf: Buffer): IcoImage {
  const entries = parseIcoDirectory(buf).sort((a, b) => b.width * b.height - a.width * a.height);
  const best = entries[0]!;
  const data = buf.subarray(best.offset, best.offset + best.size);
  if (data.readUInt32BE(0) === 0x89504e47) return { kind: 'png', data: Buffer.from(data) };
  return { kind: 'raw', image: decodeDib(Buffer.from(data), 0, null, true) };
}

/** Builds an ICO from PNG-encoded square images (one per size). */
export function encodeIco(images: { size: number; png: Buffer }[]): Buffer {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach((img, i) => {
    const o = 6 + i * 16;
    header[o] = img.size >= 256 ? 0 : img.size;
    header[o + 1] = img.size >= 256 ? 0 : img.size;
    header[o + 2] = 0;
    header[o + 3] = 0;
    header.writeUInt16LE(1, o + 4);
    header.writeUInt16LE(32, o + 6);
    header.writeUInt32LE(img.png.length, o + 8);
    header.writeUInt32LE(offset, o + 12);
    offset += img.png.length;
  });
  return Buffer.concat([header, ...images.map((i) => i.png)]);
}

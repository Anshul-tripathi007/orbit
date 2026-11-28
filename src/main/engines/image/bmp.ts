/**
 * Minimal, defensive BMP/DIB codec. libvips (as shipped with sharp) cannot read or write BMP.
 *
 * Decode: BITMAPINFOHEADER and later (V4/V5) headers. 1/4/8-bit palettes, 16-bit (5-5-5 or bitfields),
 * 24-bit, 32-bit (BI_RGB / BI_BITFIELDS). Uncompressed only. RLE and embedded JPEG/PNG are rejected.
 * Encode: 24-bit BI_RGB, or 32-bit BI_BITFIELDS with alpha (BITMAPV4HEADER).
 */
import { LIMITS } from '@shared/constants';

export interface RawImage {
  width: number;
  height: number;
  /** RGBA, top-down. */
  data: Buffer;
}

class BmpError extends Error {}

function maskShift(mask: number): { shift: number; bits: number } {
  if (mask === 0) return { shift: 0, bits: 0 };
  let shift = 0;
  while (((mask >>> shift) & 1) === 0) shift++;
  let bits = 0;
  while (((mask >>> (shift + bits)) & 1) === 1) bits++;
  return { shift, bits };
}

function scale(value: number, bits: number): number {
  if (bits === 0) return 0;
  if (bits >= 8) return value >>> (bits - 8);
  return Math.round((value * 255) / ((1 << bits) - 1));
}

/**
 * Decodes a DIB starting at `dibOffset` (the info header). `pixelOffset` is where pixel data starts
 * (null = right after header + masks + palette). `icoMode` halves the height and applies the AND mask.
 */
export function decodeDib(buf: Buffer, dibOffset: number, pixelOffset: number | null, icoMode = false): RawImage {
  if (buf.length < dibOffset + 40) throw new BmpError('Truncated BMP header');
  const headerSize = buf.readUInt32LE(dibOffset);
  if (headerSize < 40 || headerSize > 124) throw new BmpError('Unsupported BMP header');
  const width = buf.readInt32LE(dibOffset + 4);
  let height = buf.readInt32LE(dibOffset + 8);
  const planes = buf.readUInt16LE(dibOffset + 12);
  const bpp = buf.readUInt16LE(dibOffset + 14);
  const compression = buf.readUInt32LE(dibOffset + 16);
  let colorsUsed = buf.readUInt32LE(dibOffset + 32);
  if (planes !== 1) throw new BmpError('Malformed BMP (planes)');
  if (icoMode) height = height / 2;
  const topDown = height < 0;
  const h = Math.abs(height);
  if (width <= 0 || h <= 0 || !Number.isInteger(h)) throw new BmpError('Malformed BMP dimensions');
  if (width * h > LIMITS.imagePixels) throw new BmpError('Image exceeds the pixel limit');
  if (![1, 4, 8, 16, 24, 32].includes(bpp)) throw new BmpError(`Unsupported BMP bit depth ${bpp}`);
  if (compression !== 0 && compression !== 3 && compression !== 6) throw new BmpError('Compressed BMP (RLE/JPEG/PNG) is not supported');

  let masks = { r: 0x00ff0000, g: 0x0000ff00, b: 0x000000ff, a: 0 };
  if (bpp === 16) masks = { r: 0x7c00, g: 0x03e0, b: 0x001f, a: 0 };
  let cursor = dibOffset + headerSize;
  if (compression === 3 || compression === 6) {
    if (headerSize >= 52) {
      masks = {
        r: buf.readUInt32LE(dibOffset + 40),
        g: buf.readUInt32LE(dibOffset + 44),
        b: buf.readUInt32LE(dibOffset + 48),
        a: headerSize >= 56 ? buf.readUInt32LE(dibOffset + 52) : 0
      };
    } else {
      if (buf.length < cursor + 12) throw new BmpError('Truncated BMP masks');
      masks = { r: buf.readUInt32LE(cursor), g: buf.readUInt32LE(cursor + 4), b: buf.readUInt32LE(cursor + 8), a: 0 };
      cursor += compression === 6 ? 16 : 12;
    }
  } else if (bpp === 32 && headerSize >= 56) {
    // Some writers set an alpha mask even with BI_RGB.
    const am = buf.readUInt32LE(dibOffset + 52);
    if (am) masks.a = am;
  }

  let palette: number[][] = [];
  if (bpp <= 8) {
    if (colorsUsed === 0 || colorsUsed > 1 << bpp) colorsUsed = 1 << bpp;
    if (buf.length < cursor + colorsUsed * 4) throw new BmpError('Truncated BMP palette');
    palette = Array.from({ length: colorsUsed }, (_, i) => {
      const o = cursor + i * 4;
      return [buf[o + 2]!, buf[o + 1]!, buf[o]!];
    });
    cursor += colorsUsed * 4;
  }
  const start = pixelOffset ?? cursor;
  const rowSize = Math.floor((bpp * width + 31) / 32) * 4;
  if (start + rowSize * h > buf.length) throw new BmpError('Truncated BMP pixel data');

  const out = Buffer.alloc(width * h * 4);
  const mr = maskShift(masks.r), mg = maskShift(masks.g), mb = maskShift(masks.b), ma = maskShift(masks.a);
  let anyAlpha = false;
  for (let y = 0; y < h; y++) {
    const srcRow = start + (topDown ? y : h - 1 - y) * rowSize;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      let r: number, g: number, b: number;
      let a = 255;
      if (bpp <= 8) {
        const bitPos = x * bpp;
        const byte = buf[srcRow + (bitPos >> 3)]!;
        const idx = (byte >> (8 - bpp - (bitPos & 7))) & ((1 << bpp) - 1);
        const c = palette[idx] ?? [0, 0, 0];
        [r, g, b] = c as [number, number, number];
      } else if (bpp === 24) {
        const p = srcRow + x * 3;
        b = buf[p]!; g = buf[p + 1]!; r = buf[p + 2]!;
      } else {
        const v = bpp === 16 ? buf.readUInt16LE(srcRow + x * 2) : buf.readUInt32LE(srcRow + x * 4);
        r = scale((v & masks.r) >>> mr.shift, mr.bits);
        g = scale((v & masks.g) >>> mg.shift, mg.bits);
        b = scale((v & masks.b) >>> mb.shift, mb.bits);
        if (masks.a) {
          a = scale((v & masks.a) >>> ma.shift, ma.bits);
          if (a !== 0) anyAlpha = true;
        }
      }
      out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = a;
    }
  }
  // A 32-bit image whose alpha channel is entirely zero is almost always "unused alpha".
  if (masks.a && !anyAlpha) for (let i = 3; i < out.length; i += 4) out[i] = 255;

  if (icoMode) {
    // AND mask follows the XOR bitmap: 1 bit per pixel, rows padded to 32 bits.
    const maskRow = Math.floor((width + 31) / 32) * 4;
    const maskStart = start + rowSize * h;
    const hasMask = maskStart + maskRow * h <= buf.length;
    if (hasMask && !(bpp === 32 && anyAlpha)) {
      for (let y = 0; y < h; y++) {
        const row = maskStart + (h - 1 - y) * maskRow;
        for (let x = 0; x < width; x++) {
          const bit = (buf[row + (x >> 3)]! >> (7 - (x & 7))) & 1;
          if (bit) out[(y * width + x) * 4 + 3] = 0;
        }
      }
    }
  }
  return { width, height: h, data: out };
}

export function decodeBmp(buf: Buffer): RawImage {
  if (buf.length < 54 || buf.toString('latin1', 0, 2) !== 'BM') throw new BmpError('Not a BMP file');
  const pixelOffset = buf.readUInt32LE(10);
  if (pixelOffset >= buf.length) throw new BmpError('Malformed BMP (pixel offset)');
  return decodeDib(buf, 14, pixelOffset);
}

/** Encodes RGBA (top-down) as BMP. Uses 32-bit with alpha only when some pixel is not opaque. */
export function encodeBmp(img: RawImage): Buffer {
  const { width, height, data } = img;
  let hasAlpha = false;
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) { hasAlpha = true; break; }
  const bpp = hasAlpha ? 32 : 24;
  const headerSize = hasAlpha ? 108 : 40;
  const rowSize = Math.floor((bpp * width + 31) / 32) * 4;
  const pixelBytes = rowSize * height;
  const offset = 14 + headerSize;
  const out = Buffer.alloc(offset + pixelBytes);
  out.write('BM', 0, 'latin1');
  out.writeUInt32LE(out.length, 2);
  out.writeUInt32LE(offset, 10);
  out.writeUInt32LE(headerSize, 14);
  out.writeInt32LE(width, 18);
  out.writeInt32LE(height, 22); // bottom-up
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(bpp, 28);
  out.writeUInt32LE(hasAlpha ? 3 : 0, 30);
  out.writeUInt32LE(pixelBytes, 34);
  out.writeInt32LE(2835, 38); // 72 DPI
  out.writeInt32LE(2835, 42);
  if (hasAlpha) {
    out.writeUInt32LE(0x00ff0000, 54);
    out.writeUInt32LE(0x0000ff00, 58);
    out.writeUInt32LE(0x000000ff, 62);
    out.writeUInt32LE(0xff000000, 66);
    out.write('BGRs', 70, 'latin1'); // LCS_sRGB (stored little-endian as 'sRGB')
  }
  for (let y = 0; y < height; y++) {
    const dst = offset + (height - 1 - y) * rowSize;
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4;
      const d = dst + x * (bpp / 8);
      out[d] = data[s + 2]!;
      out[d + 1] = data[s + 1]!;
      out[d + 2] = data[s]!;
      if (hasAlpha) out[d + 3] = data[s + 3]!;
    }
  }
  return out;
}

export { BmpError };

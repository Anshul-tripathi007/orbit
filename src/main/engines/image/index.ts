import { promises as fs } from 'node:fs';
import sharp, { type Sharp, type Metadata } from 'sharp';
import { PDFDocument } from '@cantoo/pdf-lib';
import { LIMITS, RESIZE_PRESETS, type ResizePreset } from '@shared/constants';
import { extOf } from '@shared/catalog';
import type { ActionOptions, Settings } from '@shared/types';
import { EngineError, throwIfAborted, type EngineContext, type EngineTask } from '../types';
import { decodeBmp, encodeBmp } from './bmp';
import { decodeIco, encodeIco } from './ico';
import { readFileLimited, sanitizeSvg } from '../../security/files';

sharp.cache(false); // no unbounded in-process cache for a long-running background app
sharp.concurrency(Math.max(1, Math.min(4, (sharp.concurrency() as number) || 4)));

const ANIMATED_SOURCE = new Set(['gif', 'webp']);
const ANIMATED_TARGET = new Set(['gif', 'webp']);
const ALPHA_FORMATS = new Set(['png', 'webp', 'avif', 'tiff', 'gif', 'ico', 'bmp']);

export interface LoadedImage {
  img: Sharp;
  meta: Metadata;
  width: number;
  height: number;
  animated: boolean;
  pages: number;
  hasAlpha: boolean;
  /** Metadata was lost while decoding (HEIC/BMP/ICO go through raw pixels). */
  metadataLost: boolean;
}

const baseOpts = { limitInputPixels: LIMITS.imagePixels, failOn: 'error' as const, sequentialRead: true };

function isHeifBrand(buf: Buffer): 'heic' | 'avif' | null {
  if (buf.length < 12 || buf.toString('latin1', 4, 8) !== 'ftyp') return null;
  const brand = buf.toString('latin1', 8, 12);
  if (brand === 'avif' || brand === 'avis') return 'avif';
  if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1', 'heim', 'heis'].includes(brand)) return 'heic';
  return null;
}

async function decodeHeic(buf: Buffer): Promise<Sharp> {
  const decode = (await import('heic-decode')).default;
  const images = await decode.all({ buffer: buf });
  try {
    const first = images[0];
    if (!first) throw new EngineError('HEIC file contains no image', 'BAD_INPUT');
    if (first.width * first.height > LIMITS.imagePixels) throw new EngineError('Image exceeds the pixel limit', 'TOO_LARGE');
    const { width, height, data } = await first.decode();
    return sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), {
      ...baseOpts,
      raw: { width, height, channels: 4 }
    });
  } finally {
    images.dispose();
  }
}

/** Opens any supported image as a sharp pipeline with validated metadata. */
export async function loadImage(path: string, wantAnimation: boolean): Promise<LoadedImage> {
  const ext = extOf(path);
  let img: Sharp;
  let metadataLost = false;
  try {
    if (ext === 'heic' || ext === 'heif') {
      const buf = await readFileLimited(path, 512 * 1024 * 1024);
      const brand = isHeifBrand(buf);
      if (brand === 'avif') img = sharp(buf, baseOpts);
      else if (brand === 'heic') {
        img = await decodeHeic(buf);
        metadataLost = true;
      } else throw new EngineError('Not a valid HEIC/HEIF file', 'BAD_INPUT');
    } else if (ext === 'bmp') {
      const raw = decodeBmp(await readFileLimited(path, 1024 * 1024 * 1024));
      img = sharp(raw.data, { ...baseOpts, raw: { width: raw.width, height: raw.height, channels: 4 } });
      metadataLost = true;
    } else if (ext === 'ico') {
      const ico = decodeIco(await readFileLimited(path, 64 * 1024 * 1024));
      img =
        ico.kind === 'png'
          ? sharp(ico.data, baseOpts)
          : sharp(ico.image.data, { ...baseOpts, raw: { width: ico.image.width, height: ico.image.height, channels: 4 } });
      metadataLost = true;
    } else if (ext === 'svg') {
      const text = (await readFileLimited(path, LIMITS.svgBytes)).toString('utf8');
      img = sharp(Buffer.from(sanitizeSvg(text)), { ...baseOpts, density: 144 });
    } else {
      const animated = wantAnimation && ANIMATED_SOURCE.has(ext);
      img = sharp(path, { ...baseOpts, animated, pages: animated ? -1 : 1 });
    }
    const meta = await img.metadata();
    if (!meta.width || !meta.height) throw new EngineError('Could not read image dimensions', 'BAD_INPUT');
    const pages = meta.pages ?? 1;
    const animated = wantAnimation && pages > 1 && ANIMATED_SOURCE.has(ext);
    const pageHeight = animated ? (meta.pageHeight ?? meta.height) : meta.height;
    // EXIF orientations 5-8 swap width and height.
    const swap = (meta.orientation ?? 1) >= 5;
    return {
      img: img.autoOrient(),
      meta,
      width: swap ? pageHeight : meta.width,
      height: swap ? meta.width : pageHeight,
      animated,
      pages,
      hasAlpha: !!meta.hasAlpha,
      metadataLost
    };
  } catch (e) {
    if (e instanceof EngineError) throw e;
    const msg = (e as Error).message || String(e);
    if (/pixel limit/i.test(msg)) throw new EngineError('Image exceeds the pixel limit (possible decompression bomb)', 'TOO_LARGE');
    throw new EngineError(`Unreadable or corrupted image: ${msg}`, 'BAD_INPUT');
  }
}

export function ratioValue(r: string): number {
  const [a, b] = r.split(':').map(Number);
  if (!a || !b) throw new EngineError(`Invalid aspect ratio ${r}`, 'BAD_OPTION');
  return a / b;
}

/** Largest crop of the given ratio that fits inside w×h (never upscales). */
export function cropBox(w: number, h: number, ratio: number): { width: number; height: number } {
  if (w / h > ratio) return { width: Math.max(1, Math.round(h * ratio)), height: h };
  return { width: w, height: Math.max(1, Math.round(w / ratio)) };
}

/** Smallest canvas of the given ratio that contains w×h. */
export function fitCanvas(w: number, h: number, ratio: number): { width: number; height: number } {
  if (w / h > ratio) return { width: w, height: Math.max(1, Math.round(w / ratio)) };
  return { width: Math.max(1, Math.round(h * ratio)), height: h };
}

/** Target box for a resize preset: the preset applies to the short side, never upscaling. */
export function resizeTarget(w: number, h: number, options: ActionOptions): { width?: number; height?: number; fit: 'inside' | 'fill' } {
  if (options.preset === 'custom') {
    const width = typeof options.width === 'number' ? options.width : undefined;
    const height = typeof options.height === 'number' ? options.height : undefined;
    if (!width && !height) throw new EngineError('Custom resize needs a width or height', 'BAD_OPTION');
    const keep = options.keepAspect !== false || !width || !height;
    return { width, height, fit: keep ? 'inside' : 'fill' };
  }
  const short = RESIZE_PRESETS[(options.preset as ResizePreset) ?? '1080p'] ?? 1080;
  if (Math.min(w, h) <= short) return { width: w, height: h, fit: 'inside' };
  return w <= h ? { width: short, fit: 'inside' } : { height: short, fit: 'inside' };
}

function parseHex(hex: string): { r: number; g: number; b: number; alpha: number } {
  const n = parseInt(hex.slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, alpha: 1 };
}

function compressionQuality(format: string, level: string): number {
  const table: Record<string, [number, number, number]> = {
    jpg: [84, 72, 58],
    webp: [82, 70, 55],
    avif: [62, 50, 38],
    tiff: [85, 72, 58],
    png: [95, 80, 62],
    gif: [100, 80, 60]
  };
  const t = table[format] ?? [80, 70, 55];
  return level === 'light' ? t[0] : level === 'strong' ? t[2] : t[1];
}

interface EncodeOptions {
  format: string;
  quality: number;
  keepMetadata: boolean;
  /** Compression level when this is a "compress" action. */
  level?: string;
  animated: boolean;
}

/** Applies the output encoder and writes the result to `path`. */
export async function encodeTo(img: Sharp, path: string, o: EncodeOptions): Promise<void> {
  let p = o.keepMetadata ? img.keepMetadata() : img;
  const q = o.level ? compressionQuality(o.format, o.level) : o.quality;
  switch (o.format) {
    case 'jpg':
    case 'jpeg':
      p = p.flatten({ background: '#ffffff' }).jpeg({ quality: q, mozjpeg: true, chromaSubsampling: q >= 90 ? '4:4:4' : '4:2:0' });
      break;
    case 'png':
      p = o.level && o.level !== 'light'
        ? p.png({ palette: true, quality: q, effort: 8, compressionLevel: 9, colours: o.level === 'strong' ? 128 : 256 })
        : p.png({ compressionLevel: 9, adaptiveFiltering: true, effort: 8 });
      break;
    case 'webp':
      p = p.webp({ quality: q, effort: 5, smartSubsample: true });
      break;
    case 'avif':
      p = p.avif({ quality: Math.min(q, o.level ? q : Math.round(q * 0.75)), effort: 4 });
      break;
    case 'tiff':
      p = o.level ? p.tiff({ compression: 'jpeg', quality: q }) : p.tiff({ compression: 'lzw', predictor: 'horizontal' });
      break;
    case 'gif':
      p = p.gif({ effort: 7, colours: o.level === 'strong' ? 64 : o.level === 'medium' ? 128 : 256, dither: 1 });
      break;
    case 'bmp': {
      const { data, info } = await p.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      await fs.writeFile(path, encodeBmp({ width: info.width, height: info.height, data }));
      return;
    }
    case 'ico': {
      const { width, height } = await p.clone().png().toBuffer({ resolveWithObject: true }).then((r) => r.info);
      const max = Math.min(256, Math.max(width, height));
      const sizes = [16, 24, 32, 48, 64, 128, 256].filter((s) => s <= Math.max(16, max));
      const pngs = await Promise.all(
        sizes.map(async (size) => ({
          size,
          png: await p
            .clone()
            .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
            .png()
            .toBuffer()
        }))
      );
      await fs.writeFile(path, encodeIco(pngs));
      return;
    }
    default:
      throw new EngineError(`Unsupported image output ${o.format}`, 'BAD_OPTION');
  }
  await p.toFile(path);
}

const PAPER: Record<Settings['paperSize'], [number, number]> = { A4: [595.28, 841.89], Letter: [612, 792] };

/** Places each image on its own paper-sized page (orientation follows the image). */
export async function imagesToPdf(paths: string[], outPath: string, ctx: EngineContext): Promise<void> {
  const doc = await PDFDocument.create();
  doc.setProducer('Orbit');
  doc.setCreator('Orbit');
  const [pw, ph] = PAPER[ctx.settings.paperSize];
  const margin = 24;
  for (let i = 0; i < paths.length; i++) {
    throwIfAborted(ctx.signal);
    const loaded = await loadImage(paths[i]!, false);
    if (loaded.animated || loaded.pages > 1) ctx.warn(`${paths[i]}: only the first frame was used`);
    const opaque = !loaded.hasAlpha;
    const buf = opaque
      ? await loaded.img.flatten({ background: '#ffffff' }).jpeg({ quality: 92, mozjpeg: true }).toBuffer()
      : await loaded.img.png({ compressionLevel: 6 }).toBuffer();
    const embedded = opaque ? await doc.embedJpg(buf) : await doc.embedPng(buf);
    const landscape = embedded.width > embedded.height;
    const [w, h] = landscape ? [ph, pw] : [pw, ph];
    const page = doc.addPage([w, h]);
    const s = Math.min((w - margin * 2) / embedded.width, (h - margin * 2) / embedded.height);
    const dw = embedded.width * s;
    const dh = embedded.height * s;
    page.drawImage(embedded, { x: (w - dw) / 2, y: (h - dh) / 2, width: dw, height: dh });
    ctx.progress((i + 1) / paths.length, `Page ${i + 1} of ${paths.length}`);
  }
  await fs.writeFile(outPath, await doc.save({ useObjectStreams: true }));
}

async function applyFit(loaded: LoadedImage, ratio: number, background: string, color: string, outFormat: string): Promise<Sharp> {
  const canvas = fitCanvas(loaded.width, loaded.height, ratio);
  const left = Math.floor((canvas.width - loaded.width) / 2);
  const top = Math.floor((canvas.height - loaded.height) / 2);
  if (background === 'blur') {
    const { data, info } = await loaded.img.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const raw = { width: info.width, height: info.height, channels: 4 as const };
    const sigma = Math.max(8, Math.round(Math.max(canvas.width, canvas.height) / 40));
    const bg = await sharp(data, { raw })
      .resize(canvas.width, canvas.height, { fit: 'cover' })
      .blur(sigma)
      .modulate({ brightness: 0.85 })
      .raw()
      .toBuffer();
    return sharp(bg, { raw: { width: canvas.width, height: canvas.height, channels: 4 } }).composite([
      { input: data, raw, left, top }
    ]);
  }
  let bgColor: { r: number; g: number; b: number; alpha: number };
  if (background === 'transparent') {
    bgColor = ALPHA_FORMATS.has(outFormat) ? { r: 0, g: 0, b: 0, alpha: 0 } : { r: 255, g: 255, b: 255, alpha: 1 };
  } else if (background === 'white') bgColor = { r: 255, g: 255, b: 255, alpha: 1 };
  else if (background === 'custom') bgColor = parseHex(color);
  else bgColor = { r: 0, g: 0, b: 0, alpha: 1 };
  return loaded.img.extend({
    left,
    top,
    right: canvas.width - loaded.width - left,
    bottom: canvas.height - loaded.height - top,
    background: bgColor
  });
}

export async function runImage(task: EngineTask, ctx: EngineContext): Promise<void> {
  const { action, options, inputs, outDir, stem } = task;
  const s = ctx.settings;

  if (action.id === 'image.to-pdf' || (action.id === 'image.convert' && options.format === 'pdf')) {
    const out = await ctx.outputs.file(outDir, stem, 'pdf');
    await imagesToPdf(inputs, out.tmpPath, ctx);
    await out.commit();
    return;
  }

  const input = inputs[0]!;
  const inExt = extOf(input);
  const spec = action.output(inExt, options);
  if (spec.type !== 'file') throw new EngineError('Unexpected output type', 'INTERNAL');
  const outFormat = spec.ext;
  const animationAware = ['image.convert', 'image.resize', 'image.compress', 'image.grayscale', 'image.strip-metadata'].includes(action.id);
  const wantAnimation = animationAware && ANIMATED_TARGET.has(outFormat);

  ctx.progress(null, 'Decoding');
  const loaded = await loadImage(input, wantAnimation);
  throwIfAborted(ctx.signal);
  if (loaded.pages > 1 && !loaded.animated && ANIMATED_SOURCE.has(inExt)) {
    ctx.warn('Animation was not preserved. Only the first frame was used.');
  }

  const keepMetadata = action.id !== 'image.strip-metadata' && s.preserveMetadata;
  if (keepMetadata && loaded.metadataLost) ctx.warn('Metadata could not be preserved for this input format.');

  let img = loaded.img;
  ctx.progress(0.3, 'Processing');
  switch (action.id) {
    case 'image.convert':
    case 'image.strip-metadata':
      break;
    case 'image.resize': {
      const t = resizeTarget(loaded.width, loaded.height, options);
      img = img.resize({ width: t.width, height: t.height, fit: t.fit, withoutEnlargement: true });
      break;
    }
    case 'image.compress': {
      // Strong compression also caps very large images at 4096 px on the long edge.
      if (options.level === 'strong' && Math.max(loaded.width, loaded.height) > 4096) {
        img = img.resize({ width: 4096, height: 4096, fit: 'inside', withoutEnlargement: true });
      }
      break;
    }
    case 'image.crop': {
      const ratio = ratioValue(String(options.ratio));
      const box = cropBox(loaded.width, loaded.height, ratio);
      const mode = options.mode && options.mode !== 'auto' ? options.mode : s.cropMode;
      img = img.resize(box.width, box.height, {
        fit: 'cover',
        position: mode === 'smart' ? sharp.strategy.attention : 'centre',
        withoutEnlargement: true
      });
      break;
    }
    case 'image.fit': {
      const bg = options.background && options.background !== 'auto' ? String(options.background) : s.fitBackground;
      const color = typeof options.color === 'string' ? options.color : s.fitColor;
      if (bg === 'transparent' && !ALPHA_FORMATS.has(outFormat)) ctx.warn(`${outFormat.toUpperCase()} has no transparency; used white instead.`);
      img = await applyFit(loaded, ratioValue(String(options.ratio)), bg, color, outFormat);
      break;
    }
    case 'image.rotate':
      img = img.rotate(Number(options.degrees ?? 90));
      break;
    case 'image.grayscale':
      img = img.grayscale();
      break;
    default:
      throw new EngineError(`Unknown image action ${action.id}`, 'INTERNAL');
  }

  throwIfAborted(ctx.signal);
  ctx.progress(0.6, 'Encoding');
  const out = await ctx.outputs.file(outDir, stem, outFormat);
  await encodeTo(img, out.tmpPath, {
    format: outFormat,
    quality: s.imageQuality,
    keepMetadata,
    level: action.id === 'image.compress' ? String(options.level ?? 'medium') : undefined,
    animated: loaded.animated
  });
  await out.commit();
}

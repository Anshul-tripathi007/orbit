import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { PDFDocument } from '@cantoo/pdf-lib';
import { LIMITS } from '@shared/constants';
import { EngineError, throwIfAborted, type EngineContext, type EngineTask } from '../types';
import { assertNotEncrypted, compressPdfLossless, loadPdf, parsePageRange, readPdf } from './ops';

export { parsePageRange, mergePdfs, splitPdf, compressPdfLossless, loadPdf } from './ops';

// ───────────────────────────── rendering operations (need Chromium) ─────────────────────────────

async function encodePage(png: Buffer, format: string, quality: number): Promise<Buffer> {
  const img = sharp(png, { limitInputPixels: LIMITS.imagePixels });
  if (format === 'jpg') return img.flatten({ background: '#ffffff' }).jpeg({ quality, mozjpeg: true }).toBuffer();
  if (format === 'webp') return img.webp({ quality, effort: 4 }).toBuffer();
  return img.png({ compressionLevel: 8, adaptiveFiltering: true }).toBuffer();
}

async function pdfToImages(task: EngineTask, ctx: EngineContext): Promise<void> {
  if (!ctx.render) throw new EngineError('PDF rendering is unavailable in this context', 'NO_RENDERER');
  const format = String(task.options.format ?? 'png');
  const dpi = Number(task.options.dpi) || ctx.settings.pdfDpi;
  const bytes = await readPdf(task.inputs[0]!);
  ctx.progress(null, 'Opening PDF');
  const total = await ctx.render.pdfPageCount(bytes.slice(), ctx.signal);
  if (total > LIMITS.pdfPages) throw new EngineError(`PDF has more than ${LIMITS.pdfPages} pages`, 'TOO_LARGE');
  const pages = parsePageRange(typeof task.options.pages === 'string' ? task.options.pages : '', total);
  const width = String(total).length;
  const single = pages.length === 1;
  const folder = single ? null : await ctx.outputs.folder(task.outDir, `${task.stem} (${format.toUpperCase()})`);
  let done = 0;
  await ctx.render.rasterizePdf(bytes, { pages, dpi, signal: ctx.signal }, async ({ page, png }) => {
    throwIfAborted(ctx.signal);
    const data = await encodePage(png, format, ctx.settings.imageQuality);
    if (single) {
      const out = await ctx.outputs.file(task.outDir, task.stem, format);
      await fs.writeFile(out.tmpPath, data);
      await out.commit();
    } else {
      await fs.writeFile(join(folder!.tmpPath, `page-${String(page).padStart(Math.max(3, width), '0')}.${format}`), data);
    }
    done++;
    ctx.progress(done / pages.length, `Page ${done} of ${pages.length}`);
  });
  if (folder) await folder.commit();
}

const RASTER_COMPRESS: Record<string, { dpi: number; quality: number }> = {
  medium: { dpi: 150, quality: 70 },
  strong: { dpi: 110, quality: 55 }
};

async function compressPdfRaster(task: EngineTask, ctx: EngineContext, level: string): Promise<void> {
  if (!ctx.render) throw new EngineError('PDF rendering is unavailable in this context', 'NO_RENDERER');
  const cfg = RASTER_COMPRESS[level] ?? RASTER_COMPRESS.medium!;
  const src = await loadPdf(task.inputs[0]!);
  assertNotEncrypted(src);
  const sizes = src.getPages().map((p) => p.getSize());
  const bytes = await readPdf(task.inputs[0]!);
  ctx.warn('Medium and Strong PDF compression rasterise pages: text will no longer be selectable or searchable.');
  const out = await PDFDocument.create();
  out.setProducer('Orbit');
  const images = new Map<number, Buffer>();
  await ctx.render.rasterizePdf(bytes, { pages: null, dpi: cfg.dpi, signal: ctx.signal }, async ({ page, total, png }) => {
    images.set(page, await encodePage(png, 'jpg', cfg.quality));
    ctx.progress((page / total) * 0.9, `Page ${page} of ${total}`);
  });
  for (let i = 0; i < sizes.length; i++) {
    const jpg = images.get(i + 1);
    const { width, height } = sizes[i]!;
    const page = out.addPage([width, height]);
    if (jpg) {
      const img = await out.embedJpg(jpg);
      page.drawImage(img, { x: 0, y: 0, width, height });
    }
  }
  const target = await ctx.outputs.file(task.outDir, task.stem, 'pdf');
  await fs.writeFile(target.tmpPath, await out.save({ useObjectStreams: true }));
  await target.commit();
}

export async function runPdfRender(task: EngineTask, ctx: EngineContext): Promise<void> {
  if (task.action.id === 'pdf.to-image') return pdfToImages(task, ctx);
  if (task.action.id === 'pdf.compress') {
    const level = String(task.options.level ?? 'light');
    if (level === 'light') {
      const out = await ctx.outputs.file(task.outDir, task.stem, 'pdf');
      await compressPdfLossless(task.inputs[0]!, out.tmpPath, { progress: (f) => ctx.progress(f), warn: (m) => ctx.warn(m) });
      await out.commit();
      return;
    }
    return compressPdfRaster(task, ctx, level);
  }
  throw new EngineError(`Unknown PDF action ${task.action.id}`, 'INTERNAL');
}

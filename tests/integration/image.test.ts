import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { join } from 'node:path';
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import sharp from 'sharp';
import { PDFDocument } from '@cantoo/pdf-lib';
import { tempDir, runAction } from '../helpers/env';
import { makePng, makeJpeg, makeAnimatedGif } from '../helpers/fixtures';
import { decodeBmp, encodeBmp } from '../../src/main/engines/image/bmp';
import { decodeIco } from '../../src/main/engines/image/ico';
import { cropBox, fitCanvas, resizeTarget } from '../../src/main/engines/image';

let t: ReturnType<typeof tempDir>;
let png: string;
let alphaPng: string;
let jpg: string;
let gif: string;

beforeAll(async () => {
  t = tempDir('image');
  png = await makePng(join(t.dir, 'photo.png'), 200, 100);
  alphaPng = await makePng(join(t.dir, 'alpha.png'), 64, 64, true);
  jpg = await makeJpeg(join(t.dir, 'rotated.jpg'), 120, 80, 6);
  gif = await makeAnimatedGif(join(t.dir, 'anim.gif'), 3);
});
afterAll(() => t.cleanup());

describe('image.convert', () => {
  for (const format of ['jpg', 'png', 'webp', 'avif', 'tiff', 'gif', 'bmp', 'ico', 'pdf']) {
    it(`PNG → ${format.toUpperCase()}`, async () => {
      const r = await runAction('image.convert', [png], t.dir, { format });
      expect(r.outputs).toHaveLength(1);
      expect(r.outputs[0]!.endsWith(`.${format}`)).toBe(true);
      expect(statSync(r.outputs[0]!).size).toBeGreaterThan(0);
      if (format === 'bmp') {
        const raw = decodeBmp(readFileSync(r.outputs[0]!));
        expect([raw.width, raw.height]).toEqual([200, 100]);
      } else if (format === 'ico') {
        const ico = decodeIco(readFileSync(r.outputs[0]!));
        expect(ico.kind).toBe('png');
      } else if (format === 'pdf') {
        const doc = await PDFDocument.load(readFileSync(r.outputs[0]!));
        expect(doc.getPageCount()).toBe(1);
      } else {
        const meta = await sharp(r.outputs[0]!).metadata();
        expect(meta.width).toBe(200);
      }
    });
  }

  it('preserves transparency for PNG → WEBP and flattens for JPG', async () => {
    const webp = await runAction('image.convert', [alphaPng], t.dir, { format: 'webp' });
    expect((await sharp(webp.outputs[0]!).metadata()).hasAlpha).toBe(true);
    const jpgOut = await runAction('image.convert', [alphaPng], t.dir, { format: 'jpg' });
    expect((await sharp(jpgOut.outputs[0]!).metadata()).hasAlpha).toBe(false);
  });

  it('applies EXIF orientation (orientation 6 swaps width/height)', async () => {
    const r = await runAction('image.convert', [jpg], t.dir, { format: 'png' });
    const meta = await sharp(r.outputs[0]!).metadata();
    expect([meta.width, meta.height]).toEqual([80, 120]);
  });

  it('keeps animation for GIF → WEBP', async () => {
    const r = await runAction('image.convert', [gif], t.dir, { format: 'webp' });
    const meta = await sharp(r.outputs[0]!, { animated: true }).metadata();
    expect(meta.pages).toBe(3);
  });

  it('warns and uses the first frame for GIF → JPG', async () => {
    const r = await runAction('image.convert', [gif], t.dir, { format: 'jpg' });
    expect(r.warnings.join(' ')).toMatch(/first frame/i);
  });

  it('never overwrites: converting twice creates "name (2)"', async () => {
    const a = await runAction('image.convert', [png], t.dir, { format: 'webp' });
    const b = await runAction('image.convert', [png], t.dir, { format: 'webp' });
    expect(a.outputs[0]).not.toBe(b.outputs[0]);
    expect(b.outputs[0]).toMatch(/photo \(\d+\)\.webp$/);
  });
});

describe('image edits', () => {
  it('resize to a preset never upscales', async () => {
    const r = await runAction('image.resize', [png], t.dir, { preset: '1080p' });
    expect((await sharp(r.outputs[0]!).metadata()).width).toBe(200);
  });

  it('custom resize keeps aspect ratio', async () => {
    const r = await runAction('image.resize', [png], t.dir, { preset: 'custom', width: 100 });
    const m = await sharp(r.outputs[0]!).metadata();
    expect([m.width, m.height]).toEqual([100, 50]);
  });

  for (const ratio of ['1:1', '4:5', '3:4', '9:16', '16:9', '4:3', '3:2']) {
    it(`crop ${ratio}`, async () => {
      const r = await runAction('image.crop', [png], t.dir, { ratio, mode: 'smart' });
      const m = await sharp(r.outputs[0]!).metadata();
      const [a, b] = ratio.split(':').map(Number);
      expect(Math.abs(m.width! / m.height! - a! / b!)).toBeLessThan(0.03);
      expect(m.width! <= 200 && m.height! <= 100).toBe(true);
    });
  }

  for (const background of ['blur', 'black', 'white', 'transparent', 'custom']) {
    it(`fit 1:1 with ${background} background`, async () => {
      const r = await runAction('image.fit', [png], t.dir, { ratio: '1:1', background, color: '#ff00aa' });
      const m = await sharp(r.outputs[0]!).metadata();
      expect([m.width, m.height]).toEqual([200, 200]);
      if (background === 'transparent') expect(m.hasAlpha).toBe(true);
    });
  }

  it('rotate 90', async () => {
    const r = await runAction('image.rotate', [png], t.dir, { degrees: 90 });
    const m = await sharp(r.outputs[0]!).metadata();
    expect([m.width, m.height]).toEqual([100, 200]);
  });

  it('grayscale', async () => {
    const r = await runAction('image.grayscale', [png], t.dir);
    const stats = await sharp(r.outputs[0]!).stats();
    expect(stats.isOpaque).toBe(true);
    const { data } = await sharp(r.outputs[0]!).raw().toBuffer({ resolveWithObject: true });
    expect(data[0]).toBe(data[1]);
  });

  it('remove EXIF strips metadata', async () => {
    const r = await runAction('image.strip-metadata', [jpg], t.dir);
    const m = await sharp(r.outputs[0]!).metadata();
    expect(m.exif).toBeUndefined();
  });

  it('preserve metadata keeps EXIF when enabled', async () => {
    const r = await runAction('image.convert', [jpg], t.dir, { format: 'webp' }, { preserveMetadata: true });
    const m = await sharp(r.outputs[0]!).metadata();
    expect(m.exif).toBeDefined();
  });

  for (const level of ['light', 'medium', 'strong']) {
    it(`compress ${level}`, async () => {
      const big = await makeJpeg(join(t.dir, `big-${level}.jpg`), 800, 600);
      const r = await runAction('image.compress', [big], t.dir, { level });
      expect(r.outputs[0]).toMatch(/-compressed\.jpg$/);
    });
  }

  it('combines multiple images into one PDF', async () => {
    const r = await runAction('image.to-pdf', [png, alphaPng, jpg], t.dir);
    const doc = await PDFDocument.load(readFileSync(r.outputs[0]!));
    expect(doc.getPageCount()).toBe(3);
  });
});

describe('BMP / ICO / SVG inputs', () => {
  it('reads BMP written by the encoder', async () => {
    const raw = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const bmpPath = join(t.dir, 'in.bmp');
    writeFileSync(bmpPath, encodeBmp({ width: raw.info.width, height: raw.info.height, data: raw.data }));
    const r = await runAction('image.convert', [bmpPath], t.dir, { format: 'png' });
    expect((await sharp(r.outputs[0]!).metadata()).width).toBe(200);
  });

  it('reads ICO', async () => {
    const ico = await runAction('image.convert', [alphaPng], t.dir, { format: 'ico' });
    const r = await runAction('image.convert', [ico.outputs[0]!], t.dir, { format: 'png' });
    expect((await sharp(r.outputs[0]!).metadata()).width).toBe(64);
  });

  it('renders SVG and ignores external references', async () => {
    const svg = join(t.dir, 'logo.svg');
    writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="40" height="40"><image xlink:href="file:///etc/passwd" width="10" height="10"/><rect width="40" height="40" fill="red"/></svg>');
    const r = await runAction('image.convert', [svg], t.dir, { format: 'png' });
    expect(statSync(r.outputs[0]!).size).toBeGreaterThan(0);
  });
});

describe('HEIC / HEIF', () => {
  it('decodes an AV1-coded .heif container (libvips path)', async () => {
    const heif = join(t.dir, 'photo.heif');
    await sharp(png).heif({ compression: 'av1', quality: 60 }).toFile(heif);
    const r = await runAction('image.convert', [heif], t.dir, { format: 'jpg' });
    expect((await sharp(r.outputs[0]!).metadata()).width).toBe(200);
  });

  it('rejects a corrupted .heic with a clear error', async () => {
    const bad = join(t.dir, 'broken.heic');
    writeFileSync(bad, Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(64, 7)]));
    await expect(runAction('image.convert', [bad], t.dir, { format: 'jpg' })).rejects.toThrow(/HEIC|corrupted|Unreadable/i);
  });

  it('rejects a .heic that is not ISO-BMFF at all', async () => {
    const fake = join(t.dir, 'fake.heic');
    writeFileSync(fake, 'not an image');
    await expect(runAction('image.convert', [fake], t.dir, { format: 'png' })).rejects.toThrow(/Not a valid HEIC/);
  });
  // Note: a real HEVC-coded iPhone HEIC cannot be generated offline (no HEVC encoder ships with sharp or
  // FFmpeg here), so true HEIC decoding through libheif-js needs a manual check with a sample photo.
});

describe('geometry helpers', () => {
  it('cropBox / fitCanvas', () => {
    expect(cropBox(1920, 1080, 1)).toEqual({ width: 1080, height: 1080 });
    expect(cropBox(1080, 1920, 16 / 9)).toEqual({ width: 1080, height: 608 });
    expect(fitCanvas(1920, 1080, 9 / 16)).toEqual({ width: 1920, height: 3413 });
    expect(fitCanvas(1080, 1080, 16 / 9)).toEqual({ width: 1920, height: 1080 });
  });
  it('resizeTarget applies presets to the short side', () => {
    expect(resizeTarget(4000, 3000, { preset: '1080p' })).toMatchObject({ height: 1080 });
    expect(resizeTarget(3000, 4000, { preset: '720p' })).toMatchObject({ width: 720 });
    expect(resizeTarget(640, 480, { preset: '720p' })).toMatchObject({ width: 640, height: 480 });
  });
});

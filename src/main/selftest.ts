/**
 * `npm run selftest`: runs the conversions that need Electron/Chromium (document → PDF, PDF
 * rasterisation, raster PDF compression), the bundled FFmpeg, the worker thread, and verifies that
 * rendering performs no network access. Prints a report and exits non-zero on failure.
 */
import { app } from 'electron';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import yazl from 'yazl';
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import { defaultSettings } from '@shared/validation';
import type { JobSnapshot, Settings } from '@shared/types';
import { JobQueue } from './jobs/queue';
import { ElectronRenderHost } from './windows/render-host';
import { toolPaths, toolsAvailable } from './paths';
import { detectHardwareEncoders, ffmpegVersion } from './engines/video/ffmpeg';
import type { PureRunner } from './engines';

interface Result {
  name: string;
  ok: boolean;
  detail: string;
  ms: number;
}

function minimalDocx(path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile();
    zip.addBuffer(
      Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
      ),
      '[Content_Types].xml'
    );
    zip.addBuffer(
      Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
      ),
      '_rels/.rels'
    );
    zip.addBuffer(
      Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Orbit DOCX heading</w:t></w:r></w:p><w:p><w:r><w:t>Paragraph with </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>'
      ),
      'word/document.xml'
    );
    zip.end();
    const chunks: Buffer[] = [];
    zip.outputStream.on('data', (c: Buffer) => chunks.push(c));
    zip.outputStream.on('end', () => {
      writeFileSync(path, Buffer.concat(chunks));
      resolve();
    });
    zip.outputStream.on('error', reject);
  });
}

export async function runSelftest(pureRunner: PureRunner): Promise<number> {
  console.log('Orbit self-test starting');
  const results: Result[] = [];
  const dir = mkdtempSync(join(tmpdir(), 'orbit-selftest-'));
  const settings: Settings = { ...defaultSettings(process.platform), maxConcurrentJobs: 2 };
  const tools = toolPaths();
  const render = new ElectronRenderHost();
  const finished = new Map<string, JobSnapshot>();
  const waiters = new Map<string, (j: JobSnapshot) => void>();
  const queue = new JobQueue({
    getSettings: () => settings,
    tools,
    getHw: async () => null,
    render,
    pureRunner,
    fallbackDir: () => join(dir, 'fallback'),
    tempRoot: join(dir, '.tmp'),
    onUpdate: () => undefined,
    onFinished: (j) => {
      finished.set(j.id, j);
      waiters.get(j.id)?.(j);
    }
  });
  const runJob = async (actionId: string, inputs: string[], options: Record<string, string | number | boolean> = {}): Promise<JobSnapshot> => {
    const [id] = await queue.enqueue({ inputs, actionId, options, source: 'app' });
    const done = finished.get(id!);
    if (done) return done;
    return new Promise((r) => waiters.set(id!, r));
  };
  const check = async (name: string, fn: () => Promise<string>) => {
    const t0 = Date.now();
    console.log(`…     ${name}`);
    try {
      const detail = await fn();
      results.push({ name, ok: true, detail, ms: Date.now() - t0 });
    } catch (e) {
      results.push({ name, ok: false, detail: (e as Error).message, ms: Date.now() - t0 });
    }
  };
  const expectDone = (j: JobSnapshot) => {
    if (j.status !== 'done') throw new Error(`${j.status}: ${j.error ?? ''}`);
    return j;
  };

  // A local HTTP server that must never be contacted by the document renderer.
  let hits = 0;
  const server = createServer((_req, res) => {
    hits++;
    res.end('x');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;

  // Fixtures
  const md = join(dir, 'Notes ünïcode.md');
  await sharp({ create: { width: 40, height: 40, channels: 3, background: '#4f46e5' } }).png().toFile(join(dir, 'logo.png'));
  writeFileSync(md, `# Orbit self-test\n\n- list item\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n\`\`\`\ncode block\n\`\`\`\n\n![logo](logo.png)\n\n## Second heading\n\nText.\n`);
  const html = join(dir, 'page.html');
  writeFileSync(
    html,
    `<html><head><link rel="stylesheet" href="http://127.0.0.1:${port}/a.css"></head><body><h1>Hi</h1><img src="http://127.0.0.1:${port}/img.png"><script>fetch('http://127.0.0.1:${port}/js')</script><iframe src="http://127.0.0.1:${port}/frame"></iframe><p style="background:url(http://127.0.0.1:${port}/bg.png)">x</p></body></html>`
  );
  const txt = join(dir, 'plain.txt');
  writeFileSync(txt, 'Plain text\n<b>not html</b>\n');
  const docx = join(dir, 'report.docx');
  await minimalDocx(docx);
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 3; i++) pdfDoc.addPage([300, 200]).drawText(`Page ${i + 1}`, { x: 30, y: 100, size: 28, font });
  const pdf = join(dir, 'three pages.pdf');
  writeFileSync(pdf, await pdfDoc.save());
  const enc = await PDFDocument.create();
  enc.addPage([100, 100]);
  enc.encrypt({ userPassword: 'secret', ownerPassword: 'owner' });
  const encPdf = join(dir, 'locked.pdf');
  writeFileSync(encPdf, await enc.save());

  for (const [name, input] of [
    ['Markdown → PDF', md],
    ['DOCX → PDF', docx],
    ['HTML → PDF (network blocked)', html],
    ['TXT → PDF', txt]
  ] as const) {
    await check(name, async () => {
      const j = expectDone(await runJob('document.convert', [input], { format: 'pdf' }));
      const out = await PDFDocument.load(readFileSync(j.outputs[0]!));
      return `${out.getPageCount()} page(s), ${j.outputSize} bytes${j.warnings.length ? `; warnings: ${j.warnings.join(' | ')}` : ''}`;
    });
  }
  await check('No network requests during document rendering', async () => {
    if (hits > 0) throw new Error(`${hits} request(s) reached the local server`);
    return '0 requests';
  });
  for (const format of ['png', 'jpg', 'webp']) {
    await check(`PDF → ${format.toUpperCase()} (all pages)`, async () => {
      const j = expectDone(await runJob('pdf.to-image', [pdf], { format, dpi: 96 }));
      const files = readdirSync(j.outputs[0]!);
      if (files.length !== 3) throw new Error(`expected 3 pages, got ${files.length}`);
      return files.join(', ');
    });
  }
  await check('PDF → PNG (page range "2", 200 DPI)', async () => {
    const j = expectDone(await runJob('pdf.to-image', [pdf], { format: 'png', dpi: 200, pages: '2' }));
    const meta = await sharp(j.outputs[0]!).metadata();
    return `${meta.width}×${meta.height}`;
  });
  await check('PDF compress (medium, rasterised)', async () => {
    const j = await runJob('pdf.compress', [pdf], { level: 'medium' });
    if (j.status !== 'done' && j.status !== 'ineffective') throw new Error(j.error);
    return `${j.status}: ${j.inputSize} → ${j.outputSize} bytes`;
  });
  await check('Password-protected PDF is rejected clearly', async () => {
    const j = await runJob('pdf.to-image', [encPdf], { format: 'png' });
    if (j.status !== 'failed' || !/password/i.test(j.error ?? '')) throw new Error(`unexpected: ${j.status} ${j.error}`);
    return j.error!;
  });
  await check('Worker thread: PDF merge', async () => {
    const second = join(dir, 'second.pdf');
    writeFileSync(second, readFileSync(pdf));
    const j = expectDone(await runJob('pdf.merge', [pdf, second]));
    return `${(await PDFDocument.load(readFileSync(j.outputs[0]!))).getPageCount()} pages`;
  });
  await check('Worker thread: CSV → XLSX', async () => {
    const csv = join(dir, 'data.csv');
    writeFileSync(csv, 'id,zip\n1,00123\n');
    const j = expectDone(await runJob('data.convert', [csv], { format: 'xlsx' }));
    return `${j.outputSize} bytes`;
  });
  await check('Bundled FFmpeg', async () => {
    if (!toolsAvailable(tools)) throw new Error(`missing at ${tools.ffmpeg}`);
    const v = await ffmpegVersion(tools);
    if (!v) throw new Error('ffmpeg did not run');
    return `ffmpeg ${v}`;
  });
  await check('Hardware encoders (informational)', async () => {
    if (!toolsAvailable(tools)) return 'skipped (no ffmpeg)';
    const hw = await detectHardwareEncoders(tools);
    return hw.h264.length ? `available: ${[...hw.h264, ...hw.hevc].join(', ')}` : 'none usable on this machine (software fallback)';
  });
  server.close();
  render.dispose();
  rmSync(dir, { recursive: true, force: true });

  const failed = results.filter((r) => !r.ok);
  console.log(`\nOrbit self-test (${process.platform}-${process.arch}, Electron ${process.versions.electron}, app ${app.getVersion()})\n`);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  (${r.ms} ms)\n      ${r.detail}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  return failed.length ? 1 : 0;
}

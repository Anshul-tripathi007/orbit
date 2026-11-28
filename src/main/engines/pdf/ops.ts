/** PDF operations that need no native modules (safe to run in a worker thread). */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument } from '@cantoo/pdf-lib';
import { LIMITS } from '@shared/constants';
import { EngineError } from '../types';
import type { PureReporter } from '../pure-types';

const MAX_PDF_BYTES = 2 * 1024 * 1024 * 1024;

/** Parses "1-3, 5, 9-10" into sorted unique 1-based page numbers within [1, total]. Empty = all pages. */
export function parsePageRange(spec: string | undefined | null, total: number): number[] {
  const all = Array.from({ length: total }, (_, i) => i + 1);
  if (!spec || !spec.trim()) return all;
  const out = new Set<number>();
  for (const part of spec.split(',')) {
    const t = part.trim();
    if (!t) continue;
    const m = /^(\d+)\s*(?:-\s*(\d+))?$/.exec(t);
    if (!m) throw new EngineError(`Invalid page range "${t}"`, 'BAD_OPTION');
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b < a) throw new EngineError(`Invalid page range "${t}"`, 'BAD_OPTION');
    for (let p = a; p <= Math.min(b, total); p++) out.add(p);
  }
  if (!out.size) throw new EngineError(`Page range is outside the document (1-${total})`, 'BAD_OPTION');
  return [...out].sort((x, y) => x - y);
}

export async function readPdf(path: string): Promise<Uint8Array> {
  const st = await fs.stat(path);
  if (st.size === 0) throw new EngineError('The PDF file is empty', 'BAD_INPUT');
  if (st.size > MAX_PDF_BYTES) throw new EngineError('PDF is too large', 'TOO_LARGE');
  const buf = await fs.readFile(path);
  if (buf.subarray(0, 1024).indexOf('%PDF-') < 0) throw new EngineError('Not a PDF file (missing %PDF header)', 'BAD_INPUT');
  return buf;
}

/** Loads a PDF with pdf-lib, translating encryption/corruption into friendly errors. */
export async function loadPdf(path: string): Promise<PDFDocument> {
  const bytes = await readPdf(path);
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
    if (doc.getPageCount() > LIMITS.pdfPages) throw new EngineError(`PDF has more than ${LIMITS.pdfPages} pages`, 'TOO_LARGE');
    return doc;
  } catch (e) {
    if (e instanceof EngineError) throw e;
    const msg = (e as Error).message ?? String(e);
    if (/encrypt/i.test(msg) || (e as Error).name === 'EncryptedPDFError') {
      throw new EngineError('This PDF is password-protected or encrypted. Remove the password first, then try again.', 'ENCRYPTED');
    }
    throw new EngineError(`Unreadable or corrupted PDF: ${msg}`, 'BAD_INPUT');
  }
}

function isEncrypted(doc: PDFDocument): boolean {
  return Boolean((doc as unknown as { isEncrypted?: boolean }).isEncrypted);
}

export function assertNotEncrypted(doc: PDFDocument): void {
  if (isEncrypted(doc)) {
    throw new EngineError('This PDF is password-protected or encrypted. Remove the password first, then try again.', 'ENCRYPTED');
  }
}

// ───────────────────────────── pure operations (worker-safe) ─────────────────────────────

export async function mergePdfs(inputs: string[], outPath: string, r: PureReporter): Promise<void> {
  const out = await PDFDocument.create();
  out.setProducer('Orbit');
  for (let i = 0; i < inputs.length; i++) {
    const src = await loadPdf(inputs[i]!);
    assertNotEncrypted(src);
    const pages = await out.copyPages(src, src.getPageIndices());
    for (const p of pages) out.addPage(p);
    r.progress((i + 1) / inputs.length);
  }
  await fs.writeFile(outPath, await out.save({ useObjectStreams: true }));
}

export async function splitPdf(input: string, folder: string, stem: string, r: PureReporter): Promise<void> {
  const src = await loadPdf(input);
  assertNotEncrypted(src);
  const n = src.getPageCount();
  const width = String(n).length;
  for (let i = 0; i < n; i++) {
    const doc = await PDFDocument.create();
    doc.setProducer('Orbit');
    const [page] = await doc.copyPages(src, [i]);
    doc.addPage(page!);
    await fs.writeFile(join(folder, `${stem} - page ${String(i + 1).padStart(Math.max(2, width), '0')}.pdf`), await doc.save());
    r.progress((i + 1) / n);
  }
}

/** Lossless re-save: object streams, deduplicated structure, metadata trimmed. */
export async function compressPdfLossless(input: string, outPath: string, r: PureReporter): Promise<void> {
  const doc = await loadPdf(input);
  assertNotEncrypted(doc);
  doc.setProducer('Orbit');
  r.progress(0.5);
  await fs.writeFile(outPath, await doc.save({ useObjectStreams: true, addDefaultPage: false, objectsPerTick: 200 }));
  r.progress(1);
}


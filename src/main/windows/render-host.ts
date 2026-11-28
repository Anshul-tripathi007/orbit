/**
 * Chromium-backed rendering for engines:
 *  - htmlToPdf: a throwaway, hidden, JavaScript-disabled view in an in-memory partition that may only
 *    load the single scratch HTML file. Every other request (network, other local files) is cancelled.
 *  - rasterizePdf: a hidden pdf.js worker page (network-blocked) that receives PDF bytes over IPC and
 *    streams back PNG pages. It is created lazily and closed after a minute of inactivity.
 */
import { app, BrowserWindow, ipcMain, session, type IpcMainEvent } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { LIMITS } from '@shared/constants';
import type { RasterMessage, RasterTask } from '@shared/ipc';
import { CancelledError, EngineError, type RenderHost } from '../engines/types';
import { blockNetwork, handleAppProtocol, rendererUrl } from '../security/electron';

const PDF_PARTITION = 'orbit-pdf-worker';

const FOOTER = `<div style="font-family:-apple-system,'Segoe UI',sans-serif;font-size:8px;color:#8e8e93;width:100%;text-align:center;"><span class="pageNumber"></span> / <span class="totalPages"></span></div>`;

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new EngineError(msg, 'TIMEOUT')), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e))
    );
  });
}

export class ElectronRenderHost implements RenderHost {
  private worker: BrowserWindow | null = null;
  private workerReady: Promise<void> | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private handlers = new Map<string, (m: RasterMessage) => void>();
  private active = 0;

  constructor() {
    ipcMain.on('raster:msg', (e: IpcMainEvent, msg: RasterMessage) => {
      if (!this.worker || e.sender.id !== this.worker.webContents.id) return;
      if (!msg || typeof msg !== 'object' || typeof msg.id !== 'string') return;
      if (process.env.ORBIT_DEBUG) console.log('[raster]', msg.type, msg.id.slice(0, 8), 'page' in msg ? msg.page : '', this.handlers.has(msg.id));
      this.handlers.get(msg.id)?.(msg);
    });
    ipcMain.on('raster:ready', (e) => {
      if (this.worker && e.sender.id === this.worker.webContents.id) this.resolveReady?.();
    });
  }

  private resolveReady: (() => void) | null = null;

  async htmlToPdf(htmlPath: string, opts: { pageSize: 'A4' | 'Letter'; title: string; signal: AbortSignal }): Promise<Buffer> {
    if (opts.signal.aborted) throw new CancelledError();
    const fileUrl = pathToFileURL(htmlPath).toString();
    const ses = session.fromPartition(`orbit-doc-${randomUUID()}`, { cache: false });
    blockNetwork(ses, (u) => u === fileUrl);
    const win = new BrowserWindow({
      show: false,
      width: 900,
      height: 1200,
      webPreferences: {
        session: ses,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        javascript: false,
        webgl: false,
        plugins: false,
        spellcheck: false,
        images: true,
        navigateOnDragDrop: false,
        disableDialogs: true
      }
    });
    const onAbort = () => {
      if (!win.isDestroyed()) win.destroy();
    };
    opts.signal.addEventListener('abort', onAbort, { once: true });
    try {
      await withTimeout(win.loadURL(fileUrl), 60_000, 'Timed out while rendering the document');
      if (opts.signal.aborted) throw new CancelledError();
      const pdf = await withTimeout(
        win.webContents.printToPDF({
          pageSize: opts.pageSize,
          printBackground: true,
          displayHeaderFooter: true,
          headerTemplate: '<span></span>',
          footerTemplate: FOOTER,
          margins: { top: 0.6, bottom: 0.7, left: 0.6, right: 0.6 },
          generateDocumentOutline: true,
          generateTaggedPDF: true
        }),
        120_000,
        'Timed out while creating the PDF'
      );
      return pdf;
    } catch (e) {
      if (opts.signal.aborted) throw new CancelledError();
      throw e instanceof EngineError ? e : new EngineError(`Document rendering failed: ${(e as Error).message}`, 'RENDER_FAILED');
    } finally {
      opts.signal.removeEventListener('abort', onAbort);
      if (!win.isDestroyed()) win.destroy();
      void ses.clearStorageData().catch(() => undefined);
    }
  }

  private ensureWorker(): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (this.worker && !this.worker.isDestroyed() && this.workerReady) return this.workerReady;
    const ses = session.fromPartition(PDF_PARTITION, { cache: false });
    if (!(ses as unknown as { __orbitHardened?: boolean }).__orbitHardened) {
      handleAppProtocol(ses);
      blockNetwork(ses);
      (ses as unknown as { __orbitHardened?: boolean }).__orbitHardened = true;
    }
    this.worker = new BrowserWindow({
      show: false,
      width: 400,
      height: 400,
      webPreferences: {
        session: ses,
        preload: join(app.getAppPath(), 'out', 'preload', 'worker.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webgl: false,
        spellcheck: false,
        backgroundThrottling: false
      }
    });
    if (process.env.ORBIT_DEBUG) {
      const wc = this.worker.webContents;
      wc.on('console-message', (e) => console.log('[pdf-worker]', e.level, e.message));
      wc.on('did-fail-load', (_e, code, desc, url) => console.log('[pdf-worker] fail', code, desc, url));
      wc.on('did-finish-load', () => {
        console.log('[pdf-worker] loaded', wc.getURL());
        void wc
          .executeJavaScript(`JSON.stringify({ scripts: [...document.scripts].map(s => s.src + ' ' + s.type), bridge: typeof window.orbitWorker, html: document.documentElement.outerHTML.slice(0, 400) })`)
          .then((r) => console.log('[pdf-worker] state', r))
          .catch((e) => console.log('[pdf-worker] exec error', e));
        const src = [...(wc.getURL().match(/x/) ?? [])];
        void src;
        void ses.fetch('app://bundle/worker.html').then(async (r) => console.log('[pdf-worker] fetch html', r.status, (await r.text()).slice(0, 600)));
      });
      wc.on('preload-error', (_e, p, err) => console.log('[pdf-worker] preload-error', p, err));
      wc.on('render-process-gone', (_e, d) => console.log('[pdf-worker] gone', d.reason, d.exitCode));
    }
    this.worker.on('closed', () => {
      this.worker = null;
      this.workerReady = null;
      for (const h of this.handlers.values()) h({ id: '', type: 'error', message: 'PDF renderer closed unexpectedly' });
    });
    this.workerReady = new Promise<void>((resolve) => {
      this.resolveReady = resolve;
    });
    void this.worker.loadURL(rendererUrl('worker'));
    return withTimeout(this.workerReady, 30_000, 'PDF renderer failed to start');
  }

  private scheduleIdleClose(): void {
    if (this.active > 0) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.active === 0 && this.worker && !this.worker.isDestroyed()) this.worker.destroy();
    }, 60_000);
  }

  private async runTask(
    task: Omit<RasterTask, 'id' | 'maxPixels'>,
    signal: AbortSignal,
    onMsg: (m: RasterMessage) => Promise<void> | void
  ): Promise<void> {
    if (signal.aborted) throw new CancelledError();
    await this.ensureWorker();
    const id = randomUUID();
    this.active++;
    try {
      await new Promise<void>((resolve, reject) => {
        let chain = Promise.resolve();
        let finished = false;
        const finish = (err?: Error) => {
          if (finished) return;
          finished = true;
          this.handlers.delete(id);
          signal.removeEventListener('abort', onAbort);
          if (err) reject(err);
          else resolve();
        };
        const onAbort = () => {
          this.worker?.webContents.send('raster:cancel', id);
          finish(new CancelledError());
        };
        signal.addEventListener('abort', onAbort, { once: true });
        this.handlers.set(id, (m) => {
          if (m.type === 'error') {
            const code = m.code === 'PASSWORD' ? 'ENCRYPTED' : 'BAD_INPUT';
            const message = m.code === 'PASSWORD' ? 'This PDF is password-protected. Remove the password first, then try again.' : `Could not render PDF: ${m.message}`;
            chain = chain.then(() => finish(new EngineError(message, code)));
            return;
          }
          chain = chain
            .then(() => (finished ? undefined : onMsg(m)))
            .then(() => {
              if (m.type === 'done') finish();
            })
            .catch((e: Error) => {
              this.worker?.webContents.send('raster:cancel', id);
              finish(e);
            });
        });
        const full: RasterTask = { ...task, id, maxPixels: LIMITS.pdfRasterPixels };
        this.worker!.webContents.send('raster:task', full);
      });
    } finally {
      this.active--;
      this.scheduleIdleClose();
    }
  }

  async pdfPageCount(data: Uint8Array, signal: AbortSignal): Promise<number> {
    let count = 0;
    await this.runTask({ data, pages: null, dpi: 72, countOnly: true }, signal, (m) => {
      if (m.type === 'meta') count = m.pageCount;
    });
    return count;
  }

  async rasterizePdf(
    data: Uint8Array,
    opts: { pages: number[] | null; dpi: number; signal: AbortSignal },
    onPage: (page: { page: number; total: number; png: Buffer }) => Promise<void>
  ): Promise<number> {
    let total = 0;
    await this.runTask({ data, pages: opts.pages, dpi: opts.dpi }, opts.signal, async (m) => {
      if (m.type === 'meta') total = opts.pages?.length ?? m.pageCount;
      if (m.type === 'page') await onPage({ page: m.page, total, png: Buffer.from(m.png) });
    });
    return total;
  }

  dispose(): void {
    if (this.worker && !this.worker.isDestroyed()) this.worker.destroy();
  }
}

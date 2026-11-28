/**
 * Hidden PDF rasteriser. Receives PDF bytes from the main process, renders pages with pdf.js into
 * an OffscreenCanvas and returns PNG bytes. The window's session blocks all network access, and
 * pdf.js runs with eval disabled and no scripting.
 */
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { RasterTask } from '@shared/ipc';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const cancelled = new Set<string>();
const api = window.orbitWorker;
let chain = Promise.resolve();

async function run(task: RasterTask): Promise<void> {
  const { id } = task;
  let loadingTask: ReturnType<typeof pdfjs.getDocument> | null = null;
  try {
    const loading = (loadingTask = pdfjs.getDocument({
      data: task.data,
      enableXfa: false,
      disableAutoFetch: true,
      standardFontDataUrl: new URL('pdfjs/standard_fonts/', location.href).toString(),
      cMapUrl: new URL('pdfjs/cmaps/', location.href).toString(),
      cMapPacked: true,
      useSystemFonts: false
    }));
    // Never prompt: a password-protected file is reported back as an error.
    loading.onPassword = () => {
      void loading.destroy();
      api.send({ id, type: 'error', message: 'password required', code: 'PASSWORD' });
    };
    console.log('getDocument issued');
    const doc = await loading.promise;
    console.log('doc loaded', doc.numPages);
    api.send({ id, type: 'meta', pageCount: doc.numPages });
    if (task.countOnly) {
      api.send({ id, type: 'done' });
      return;
    }
    const pages = task.pages ?? Array.from({ length: doc.numPages }, (_, i) => i + 1);
    for (const n of pages) {
      if (cancelled.has(id)) return;
      if (n < 1 || n > doc.numPages) continue;
      const page = await doc.getPage(n);
      let viewport = page.getViewport({ scale: task.dpi / 72 });
      const pixels = viewport.width * viewport.height;
      if (pixels > task.maxPixels) viewport = page.getViewport({ scale: (task.dpi / 72) * Math.sqrt(task.maxPixels / pixels) });
      const w = Math.max(1, Math.floor(viewport.width));
      const h = Math.max(1, Math.floor(viewport.height));
      console.log('render page', n, w, h);
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      await page.render({ canvasContext: ctx, canvas: canvas as unknown as HTMLCanvasElement, viewport, background: 'rgb(255,255,255)' }).promise;
      console.log('rendered', n);
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      const png = new Uint8Array(await blob.arrayBuffer());
      page.cleanup();
      if (cancelled.has(id)) return;
      api.send({ id, type: 'page', page: n, width: w, height: h, png });
    }
    api.send({ id, type: 'done' });
  } catch (e) {
    const err = e as Error;
    if (err?.name === 'PasswordException') api.send({ id, type: 'error', message: 'password required', code: 'PASSWORD' });
    else api.send({ id, type: 'error', message: err?.message ?? String(e) });
  } finally {
    cancelled.delete(id);
    await loadingTask?.destroy().catch(() => undefined);
  }
}

api.onTask((task) => {
  console.log('task', task.id.slice(0, 8), task.countOnly ? 'count' : 'render', task.data?.byteLength);
  chain = chain.then(() => run(task));
});
api.onCancel((id) => cancelled.add(id));
console.log('worker script ready');
api.ready();

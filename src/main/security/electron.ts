/**
 * Electron hardening: the app:// protocol (with CSP), network blocking for every session,
 * permission denial and navigation/window-open locks.
 */
import { app, protocol, session, shell, type Session, type WebContents } from 'electron';
import { promises as fs } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import { APP_HOST, APP_PROTOCOL } from '@shared/constants';
import { RENDERER_CSP } from '@shared/csp';

export const DEV_URL = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;

/** Must run before app 'ready'. */
export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: APP_PROTOCOL, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true, codeCache: true } }
  ]);
}

export function rendererRoot(): string {
  return join(app.getAppPath(), 'out', 'renderer');
}

export function rendererUrl(page: string): string {
  return DEV_URL ? `${DEV_URL}/${page}.html` : `${APP_PROTOCOL}://${APP_HOST}/${page}.html`;
}

export function isAppUrl(url: string): boolean {
  if (DEV_URL && url.startsWith(DEV_URL)) return true;
  return url.startsWith(`${APP_PROTOCOL}://${APP_HOST}/`);
}

const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', json: 'application/json',
  woff2: 'font/woff2', wasm: 'application/wasm', ico: 'image/x-icon', bcmap: 'application/octet-stream', pfb: 'application/octet-stream', ttf: 'font/ttf'
};

/** Serves the built renderer from app://bundle/ with strict headers. Path traversal is rejected. */
export function handleAppProtocol(ses: Session): void {
  const root = rendererRoot();
  ses.protocol.handle(APP_PROTOCOL, async (req) => {
    const url = new URL(req.url);
    if (url.host !== APP_HOST) return new Response('Not found', { status: 404 });
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
    const file = normalize(join(root, rel));
    if (!file.startsWith(root + sep)) return new Response('Forbidden', { status: 403 });
    try {
      // Read from disk directly: a net.fetch(file://) would be cancelled by our own network block.
      const body = await fs.readFile(file);
      const ext = file.split('.').pop()?.toLowerCase() ?? '';
      return new Response(new Uint8Array(body), {
        status: 200,
        headers: {
          'Content-Type': MIME[ext] ?? 'application/octet-stream',
          'Content-Security-Policy': RENDERER_CSP,
          'X-Content-Type-Options': 'nosniff',
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Cache-Control': 'no-store'
        }
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

/**
 * Cancels every request that is not local app content. `extraAllowed` lets a session (the document
 * print view) load exactly one local file.
 */
export function blockNetwork(ses: Session, extraAllowed?: (url: string) => boolean): void {
  ses.webRequest.onBeforeRequest((details, cb) => {
    const u = details.url;
    const ok =
      u.startsWith(`${APP_PROTOCOL}://`) ||
      u.startsWith('data:') ||
      u.startsWith('blob:') ||
      u.startsWith('devtools://') ||
      (DEV_URL !== undefined && (u.startsWith(DEV_URL) || u.startsWith(DEV_URL.replace(/^http/, 'ws')))) ||
      (extraAllowed?.(u) ?? false);
    cb({ cancel: !ok });
  });
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.setSpellCheckerEnabled(false);
}

export function hardenSession(ses: Session): void {
  handleAppProtocol(ses);
  blockNetwork(ses);
}

export function hardenDefaultSession(): void {
  hardenSession(session.defaultSession);
}

/** Every WebContents: no new windows, no navigation away from the app, no webviews. */
export function hardenWebContents(): void {
  app.on('web-contents-created', (_e, wc: WebContents) => {
    wc.setWindowOpenHandler(({ url }) => {
      // External links from About/Settings open in the user's browser after explicit click.
      if (/^https:\/\//.test(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    wc.on('will-navigate', (e, url) => {
      if (!isAppUrl(url)) e.preventDefault();
    });
    wc.on('will-redirect', (e, url) => {
      if (!isAppUrl(url)) e.preventDefault();
    });
    wc.on('will-attach-webview', (e) => e.preventDefault());
  });
}

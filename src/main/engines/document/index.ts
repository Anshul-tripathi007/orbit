/**
 * Document conversion: DOCX, Markdown, TXT and HTML into PDF, HTML or TXT.
 *
 * All HTML is sanitised. Local images referenced by Markdown/HTML are inlined only after a realpath
 * check confirms they live inside the document's own folder (symlinks cannot escape). Remote images
 * are never fetched. PDF rendering happens in a sandboxed, JavaScript-disabled, network-blocked
 * Chromium view (see main/windows/render-host.ts).
 */
import { promises as fs } from 'node:fs';
import { dirname, basename } from 'node:path';
import sanitizeHtml from 'sanitize-html';
import MarkdownIt from 'markdown-it';
import { LIMITS } from '@shared/constants';
import { extOf, normaliseExt } from '@shared/catalog';
import { decodeText, readFileLimited, resolveContained } from '../../security/files';
import { EngineError, throwIfAborted, type EngineContext, type EngineTask } from '../types';

export interface HtmlDoc {
  title: string;
  body: string;
  warnings: string[];
}

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', avif: 'image/avif', bmp: 'image/bmp'
};

export const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Resolves <img src> values to data: URIs (local, contained files only). */
async function inlineLocalImages(html: string, baseDir: string, warnings: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const srcs = new Set<string>();
  for (const m of html.matchAll(/<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    srcs.add((m[1] ?? m[2] ?? m[3] ?? '').trim());
  }
  let remote = 0;
  let blocked = 0;
  for (const src of srcs) {
    if (!src || src.startsWith('data:')) continue;
    if (/^[a-z][a-z0-9+.-]*:/i.test(src) && !/^[a-zA-Z]:[\\/]/.test(src)) {
      if (/^https?:/i.test(src)) remote++;
      else blocked++;
      continue;
    }
    let rel: string;
    try {
      rel = decodeURIComponent(src.split(/[?#]/)[0]!);
    } catch {
      rel = src;
    }
    const real = await resolveContained(baseDir, rel);
    const mime = IMAGE_MIME[extOf(rel)];
    if (!real || !mime) {
      blocked++;
      continue;
    }
    try {
      const st = await fs.stat(real);
      if (!st.isFile() || st.size > LIMITS.docImageBytes) {
        blocked++;
        continue;
      }
      map.set(src, `data:${mime};base64,${(await fs.readFile(real)).toString('base64')}`);
    } catch {
      blocked++;
    }
  }
  if (remote) warnings.push(`${remote} remote image(s) were not downloaded. Orbit works offline.`);
  if (blocked) warnings.push(`${blocked} image(s) outside the document folder or unreadable were skipped.`);
  return map;
}

/** Strict HTML allow-list. No scripts, styles, frames, forms, event handlers or remote resources. */
export function sanitize(html: string, images: Map<string, string> = new Map()): string {
  return sanitizeHtml(html, {
    allowedTags: [
      'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'kbd', 'samp',
      'em', 'strong', 'b', 'i', 'u', 's', 'del', 'ins', 'sub', 'sup', 'mark', 'small', 'abbr', 'cite', 'q', 'a', 'img',
      'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col', 'figure', 'figcaption',
      'dl', 'dt', 'dd', 'div', 'span', 'section', 'article', 'header', 'footer', 'aside', 'main', 'details', 'summary', 'time'
    ],
    disallowedTagsMode: 'discard',
    nonTextTags: ['script', 'style', 'textarea', 'noscript', 'title', 'template', 'iframe', 'object', 'embed', 'svg', 'math'],
    allowedAttributes: {
      a: ['href', 'name', 'title', 'id'],
      img: ['src', 'alt', 'title', 'width', 'height'],
      th: ['colspan', 'rowspan', 'align', 'scope'],
      td: ['colspan', 'rowspan', 'align'],
      ol: ['start', 'type', 'reversed'],
      col: ['span'],
      '*': ['id', 'class', 'style', 'lang', 'dir']
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: { img: ['data'] },
    allowedSchemesAppliedToAttributes: ['href', 'src'],
    allowProtocolRelative: false,
    allowedStyles: {
      '*': {
        'text-align': [/^(left|right|center|justify)$/],
        color: [/^#[0-9a-f]{3,8}$/i, /^rgba?\([\d\s.,%]+\)$/i],
        'background-color': [/^#[0-9a-f]{3,8}$/i, /^rgba?\([\d\s.,%]+\)$/i],
        'font-weight': [/^(bold|bolder|normal|[1-9]00)$/],
        'font-style': [/^(italic|normal)$/],
        'text-decoration': [/^(underline|line-through|none)$/],
        'vertical-align': [/^(top|middle|bottom|baseline)$/],
        width: [/^\d+(\.\d+)?(px|%|em)$/]
      }
    },
    transformTags: {
      img: (tagName, attribs) => {
        const src = attribs.src ?? '';
        const data = src.startsWith('data:image/') ? src : images.get(src.trim());
        if (!data) {
          const missing: sanitizeHtml.Attributes = { class: 'missing-image' };
          return { tagName: 'span', attribs: missing, text: attribs.alt ? `[${attribs.alt}]` : '' };
        }
        const next: sanitizeHtml.Attributes = { ...attribs, src: data };
        return { tagName, attribs: next };
      },
      a: (tagName, attribs) => ({ tagName, attribs: { ...attribs, rel: 'noopener noreferrer' } })
    }
  });
}

function titleFrom(html: string, fallback: string): string {
  const m = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html) ?? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const t = m ? m[1]!.replace(/<[^>]+>/g, '').trim() : '';
  return t || fallback;
}

export async function loadDocument(path: string, warnings: string[] = []): Promise<HtmlDoc> {
  const ext = normaliseExt(extOf(path));
  const name = basename(path);
  const baseDir = dirname(path);
  if (ext === 'docx') {
    const buf = await readFileLimited(path, 100 * 1024 * 1024);
    const mammoth = (await import('mammoth')).default;
    let result: { value: string; messages: { type: string; message: string }[] };
    try {
      result = await mammoth.convertToHtml({ buffer: buf });
    } catch (e) {
      throw new EngineError(`Unreadable or corrupted DOCX: ${(e as Error).message}`, 'BAD_INPUT');
    }
    const issues = result.messages.filter((m) => m.type === 'warning' || m.type === 'error');
    if (issues.length) warnings.push(`${issues.length} DOCX element(s) could not be converted exactly.`);
    return { title: titleFrom(result.value, name), body: sanitize(result.value), warnings };
  }
  const text = decodeText(await readFileLimited(path, LIMITS.textBytes));
  if (ext === 'md') {
    const md = new MarkdownIt({ html: true, linkify: true, typographer: false, breaks: false });
    const raw = md.render(text);
    const images = await inlineLocalImages(raw, baseDir, warnings);
    return { title: titleFrom(raw, name), body: sanitize(raw, images), warnings };
  }
  if (ext === 'html') {
    const bodyMatch = /<body[^>]*>([\s\S]*)<\/body>/i.exec(text);
    const raw = bodyMatch ? bodyMatch[1]! : text;
    const images = await inlineLocalImages(raw, baseDir, warnings);
    if (/<script\b/i.test(text)) warnings.push('Scripts were removed from the HTML document.');
    return { title: titleFrom(text, name), body: sanitize(raw, images), warnings };
  }
  if (ext === 'txt') {
    return { title: name, body: `<pre class="plain">${escapeHtml(text)}</pre>`, warnings };
  }
  throw new EngineError(`Unsupported document format ${ext}`, 'BAD_INPUT');
}

const BASE_CSS = `
:root { color-scheme: light; }
html { -webkit-text-size-adjust: 100%; }
body { font: 11pt/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, Roboto, "Helvetica Neue", Arial, sans-serif; color: #1d1d1f; margin: 0; overflow-wrap: break-word; }
main { max-width: 46rem; margin: 0 auto; padding: 2.5rem 1.5rem; }
@media print { main { max-width: none; padding: 0; } }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 1.6em 0 .6em; break-after: avoid; page-break-after: avoid; }
h1 { font-size: 1.9em; margin-top: 0; } h2 { font-size: 1.45em; border-bottom: 1px solid #e5e5ea; padding-bottom: .25em; } h3 { font-size: 1.2em; }
p, ul, ol, dl, blockquote, table, pre, figure { margin: 0 0 1em; }
a { color: #4f46e5; text-decoration: none; }
img { max-width: 100%; height: auto; break-inside: avoid; }
blockquote { border-left: 3px solid #c7c7cc; padding: .2em 1em; color: #555; margin-left: 0; }
code, kbd, samp, pre { font-family: ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace; font-size: .9em; }
:not(pre) > code { background: #f2f2f7; border-radius: 4px; padding: .1em .35em; }
pre { background: #f6f6f8; border: 1px solid #e5e5ea; border-radius: 8px; padding: .9em 1em; white-space: pre-wrap; break-inside: avoid; }
pre.plain { background: none; border: 0; padding: 0; font-size: 10pt; }
table { border-collapse: collapse; width: 100%; font-size: .95em; }
th, td { border: 1px solid #d1d1d6; padding: .4em .6em; text-align: left; vertical-align: top; }
th { background: #f2f2f7; font-weight: 600; }
tr { break-inside: avoid; }
hr { border: 0; border-top: 1px solid #e5e5ea; margin: 2em 0; }
.missing-image { color: #8e8e93; font-style: italic; }
`;

export function htmlPage(doc: HtmlDoc, paperSize: 'A4' | 'Letter'): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="Orbit">
<title>${escapeHtml(doc.title)}</title>
<style>${BASE_CSS}
@page { size: ${paperSize}; margin: 18mm 16mm 20mm; }
</style>
</head>
<body><main>
${doc.body}
</main></body>
</html>
`;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

export function htmlToText(html: string): string {
  let s = html
    .replace(/<(script|style|head|title)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<\/(td|th)>/gi, '\t')
    .replace(/<\/?(p|div|h[1-6]|ul|ol|table|tr|blockquote|pre|section|article|header|footer|figure|dl|dt|dd|hr)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  s = s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*|#39);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
  return s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

export async function runDocument(task: EngineTask, ctx: EngineContext): Promise<void> {
  const input = task.inputs[0]!;
  const inExt = normaliseExt(extOf(input));
  const format = String(task.options.format ?? 'pdf');
  ctx.progress(null, 'Reading document');

  if (format === 'txt' && inExt === 'docx') {
    const mammoth = (await import('mammoth')).default;
    const buf = await readFileLimited(input, 100 * 1024 * 1024);
    let value: string;
    try {
      value = (await mammoth.extractRawText({ buffer: buf })).value;
    } catch (e) {
      throw new EngineError(`Unreadable or corrupted DOCX: ${(e as Error).message}`, 'BAD_INPUT');
    }
    const out = await ctx.outputs.file(task.outDir, task.stem, 'txt');
    await fs.writeFile(out.tmpPath, value.replace(/\n{3,}/g, '\n\n'), 'utf8');
    await out.commit();
    return;
  }

  const warnings: string[] = [];
  const doc = await loadDocument(input, warnings);
  throwIfAborted(ctx.signal);
  if (inExt === 'docx' && format !== 'txt') warnings.push("DOCX conversion is semantic: Word's exact pagination and layout are not reproduced.");
  for (const w of warnings) ctx.warn(w);
  const page = htmlPage(doc, ctx.settings.paperSize);

  if (format === 'html') {
    const out = await ctx.outputs.file(task.outDir, task.stem, 'html');
    await fs.writeFile(out.tmpPath, page, 'utf8');
    await out.commit();
    return;
  }
  if (format === 'txt') {
    const out = await ctx.outputs.file(task.outDir, task.stem, 'txt');
    await fs.writeFile(out.tmpPath, inExt === 'txt' ? decodeText(await readFileLimited(input, LIMITS.textBytes)) : htmlToText(doc.body), 'utf8');
    await out.commit();
    return;
  }
  if (format === 'pdf') {
    if (!ctx.render) throw new EngineError('PDF rendering is unavailable in this context', 'NO_RENDERER');
    // The page is rendered from a private scratch file, the only resource the render view may load.
    const htmlPath = `${ctx.scratchDir}/document.html`;
    await fs.writeFile(htmlPath, page, 'utf8');
    ctx.progress(0.4, 'Rendering PDF');
    const pdf = await ctx.render.htmlToPdf(htmlPath, { pageSize: ctx.settings.paperSize, title: doc.title, signal: ctx.signal });
    const out = await ctx.outputs.file(task.outDir, task.stem, 'pdf');
    await fs.writeFile(out.tmpPath, pdf);
    await out.commit();
    return;
  }
  throw new EngineError(`Unsupported document output ${format}`, 'BAD_OPTION');
}

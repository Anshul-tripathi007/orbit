import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { join } from 'node:path';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { PDFDocument } from '@cantoo/pdf-lib';
import ExcelJS from 'exceljs';
import YAML from 'yaml';
import * as TOML from 'smol-toml';
import { tempDir, runAction } from '../helpers/env';
import { makePdf, makeZip, writeText, SAMPLE_SRT, makePng } from '../helpers/fixtures';

let t: ReturnType<typeof tempDir>;
beforeAll(() => {
  t = tempDir('docs');
});
afterAll(() => t.cleanup());

describe('PDF (pure operations)', () => {
  it('merges PDFs in order', async () => {
    const a = await makePdf(join(t.dir, 'a.pdf'), 2);
    const b = await makePdf(join(t.dir, 'b.pdf'), 3);
    const r = await runAction('pdf.merge', [a, b], t.dir);
    const doc = await PDFDocument.load(readFileSync(r.outputs[0]!));
    expect(doc.getPageCount()).toBe(5);
  });

  it('splits into one PDF per page inside a folder', async () => {
    const a = await makePdf(join(t.dir, 'report.pdf'), 3);
    const r = await runAction('pdf.split', [a], t.dir);
    const files = readdirSync(r.outputs[0]!);
    expect(files).toHaveLength(3);
    expect(files[0]).toMatch(/report - page 01\.pdf/);
  });

  it('light compression re-saves losslessly', async () => {
    const a = await makePdf(join(t.dir, 'compress.pdf'), 5);
    const r = await runAction('pdf.compress', [a], t.dir, { level: 'light' });
    const doc = await PDFDocument.load(readFileSync(r.outputs[0]!));
    expect(doc.getPageCount()).toBe(5);
  });

  it('rejects a non-PDF and an empty PDF', async () => {
    const fake = writeText(t.dir, 'fake.pdf', 'hello');
    await expect(runAction('pdf.split', [fake], t.dir)).rejects.toThrow(/Not a PDF/);
    const empty = writeText(t.dir, 'empty.pdf', '');
    await expect(runAction('pdf.split', [empty], t.dir)).rejects.toThrow(/empty/);
  });

  it('rejects an encrypted PDF with a clear message', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    doc.encrypt({ userPassword: 'secret', ownerPassword: 'owner' });
    const encPath = join(t.dir, 'locked.pdf');
    writeFileSync(encPath, await doc.save());
    await expect(runAction('pdf.split', [encPath], t.dir)).rejects.toThrow(/password|encrypt|corrupt/i);
  });

  it('requires a renderer for PDF → image outside the app', async () => {
    const a = await makePdf(join(t.dir, 'r.pdf'), 1);
    await expect(runAction('pdf.to-image', [a], t.dir, { format: 'png' })).rejects.toThrow(/rendering is unavailable/);
  });
});

describe('data conversions', () => {
  const csv = 'id,zip,name,amount,ok,big\n1,00123,"Smith, J",12.50,true,12345678901234567890\n2,04567,=HYPERLINK("x"),-3,false,1\n';
  let csvPath: string;
  beforeAll(() => {
    csvPath = writeText(t.dir, 'people.csv', csv);
  });

  it('CSV → JSON preserves leading zeros and long identifiers', async () => {
    const r = await runAction('data.convert', [csvPath], t.dir, { format: 'json' });
    const data = JSON.parse(readFileSync(r.outputs[0]!, 'utf8'));
    expect(data[0]).toMatchObject({ id: 1, zip: '00123', name: 'Smith, J', amount: '12.50', ok: true, big: '12345678901234567890' });
    expect(data[1].amount).toBe(-3);
  });

  it('JSON → CSV flattens nested objects and escapes formulas', async () => {
    const json = writeText(t.dir, 'nested.json', '[{"user":{"name":"=cmd|calc","tags":["a","b"]},"id":12345678901234567890}]');
    const r = await runAction('data.convert', [json], t.dir, { format: 'csv' });
    const text = readFileSync(r.outputs[0]!, 'utf8');
    expect(text).toContain('user.name,user.tags[0],user.tags[1],id');
    expect(text).toContain("'=cmd|calc");
    expect(text).toContain('12345678901234567890');
  });

  it('CSV → JSON → CSV round-trips nested columns', async () => {
    const flat = writeText(t.dir, 'flat.csv', 'a.b,a.c[0]\n1,x\n');
    const r = await runAction('data.convert', [flat], t.dir, { format: 'json' });
    expect(JSON.parse(readFileSync(r.outputs[0]!, 'utf8'))).toEqual([{ a: { b: 1, c: ['x'] } }]);
  });

  it('CSV → XLSX keeps text cells as text and escapes formulas', async () => {
    const r = await runAction('data.convert', [csvPath], t.dir, { format: 'xlsx' });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(r.outputs[0]!);
    const ws = wb.worksheets[0]!;
    expect(ws.getCell('B2').value).toBe('00123');
    expect(ws.getCell('C3').value).toBe('\'=HYPERLINK("x")');
    expect(ws.getCell('F2').value).toBe('12345678901234567890');
    expect(ws.getCell('A2').value).toBe(1);
  });

  it('XLSX → CSV', async () => {
    const x = await runAction('data.convert', [csvPath], t.dir, { format: 'xlsx' });
    const r = await runAction('data.convert', [x.outputs[0]!], t.dir, { format: 'csv' });
    expect(readFileSync(r.outputs[0]!, 'utf8')).toContain('00123');
  });

  it('YAML ↔ TOML ↔ JSON', async () => {
    const y = writeText(t.dir, 'conf.yaml', 'server:\n  host: localhost\n  port: 8080\nfeatures: [a, b]\n');
    const toml = await runAction('data.convert', [y], t.dir, { format: 'toml' });
    expect(TOML.parse(readFileSync(toml.outputs[0]!, 'utf8'))).toEqual({ server: { host: 'localhost', port: 8080 }, features: ['a', 'b'] });
    const back = await runAction('data.convert', [toml.outputs[0]!], t.dir, { format: 'yaml' });
    expect(YAML.parse(readFileSync(back.outputs[0]!, 'utf8')).server.port).toBe(8080);
  });

  it('TSV → JSON', async () => {
    const tsv = writeText(t.dir, 'x.tsv', 'a\tb\n1\t02\n');
    const r = await runAction('data.convert', [tsv], t.dir, { format: 'json' });
    expect(JSON.parse(readFileSync(r.outputs[0]!, 'utf8'))).toEqual([{ a: 1, b: '02' }]);
  });

  it('warns about nulls when writing TOML', async () => {
    const j = writeText(t.dir, 'nulls.json', '{"a":null,"b":1}');
    const r = await runAction('data.convert', [j], t.dir, { format: 'toml' });
    expect(r.warnings.join(' ')).toMatch(/null/);
  });

  it('rejects invalid JSON and YAML alias bombs', async () => {
    const bad = writeText(t.dir, 'bad.json', '{"a":');
    await expect(runAction('data.convert', [bad], t.dir, { format: 'csv' })).rejects.toThrow(/Invalid JSON/);
    const bomb = ['a: &a ["x","x","x","x","x","x","x","x","x"]'];
    for (let i = 0; i < 12; i++) bomb.push(`${String.fromCharCode(98 + i)}: &${String.fromCharCode(98 + i)} [${Array(9).fill(`*${String.fromCharCode(97 + i)}`).join(',')}]`);
    const bombPath = writeText(t.dir, 'bomb.yaml', bomb.join('\n'));
    await expect(runAction('data.convert', [bombPath], t.dir, { format: 'json' })).rejects.toThrow();
  });
});

describe('subtitles', () => {
  it('SRT → VTT → ASS → SSA → SRT keeps timing and text', async () => {
    const srt = writeText(t.dir, 'movie.srt', SAMPLE_SRT);
    const vtt = await runAction('subtitle.convert', [srt], t.dir, { format: 'vtt' });
    expect(readFileSync(vtt.outputs[0]!, 'utf8')).toMatch(/^WEBVTT/);
    const ass = await runAction('subtitle.convert', [vtt.outputs[0]!], t.dir, { format: 'ass' });
    expect(readFileSync(ass.outputs[0]!, 'utf8')).toContain('Second line\\Nwith a break');
    const ssa = await runAction('subtitle.convert', [ass.outputs[0]!], t.dir, { format: 'ssa' });
    const back = await runAction('subtitle.convert', [ssa.outputs[0]!], t.dir, { format: 'srt' });
    const text = readFileSync(back.outputs[0]!, 'utf8');
    expect(text).toContain('00:00:02,500 --> 00:00:04,250');
    expect(text).toContain('Second line\nwith a break');
  });

  it('warns when ASS styling is dropped', async () => {
    const ass = writeText(
      t.dir,
      'styled.ass',
      '[Script Info]\nScriptType: v4.00+\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\b1}Bold{\\b0} text\n'
    );
    const r = await runAction('subtitle.convert', [ass], t.dir, { format: 'srt' });
    expect(r.warnings.join(' ')).toMatch(/styling/i);
    expect(readFileSync(r.outputs[0]!, 'utf8')).toContain('Bold text');
  });

  it('rejects a corrupted subtitle file', async () => {
    const bad = writeText(t.dir, 'bad.srt', 'not a subtitle file');
    await expect(runAction('subtitle.convert', [bad], t.dir, { format: 'vtt' })).rejects.toThrow(/No subtitle cues/);
  });
});

describe('documents (HTML/TXT outputs)', () => {
  it('Markdown → HTML keeps headings, tables, lists, code and contained images', async () => {
    await makePng(join(t.dir, 'pic.png'), 10, 10);
    const md = writeText(
      t.dir,
      'readme.md',
      '# Title\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\nconsole.log(1)\n```\n\n[link](https://example.com)\n\n![pic](pic.png)\n\n![remote](https://example.com/x.png)\n\n<script>alert(1)</script>\n'
    );
    const r = await runAction('document.convert', [md], t.dir, { format: 'html' });
    const html = readFileSync(r.outputs[0]!, 'utf8');
    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain('<table>');
    expect(html).toContain('<li>one</li>');
    expect(html).toContain('console.log(1)');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('src="data:image/png;base64,');
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('https://example.com/x.png');
    expect(r.warnings.join(' ')).toMatch(/remote image/);
  });

  it('HTML → TXT', async () => {
    const h = writeText(t.dir, 'page.html', '<html><body><h1>Hi</h1><p>A &amp; B</p><ul><li>x</li></ul></body></html>');
    const r = await runAction('document.convert', [h], t.dir, { format: 'txt' });
    const txt = readFileSync(r.outputs[0]!, 'utf8');
    expect(txt).toContain('Hi');
    expect(txt).toContain('A & B');
    expect(txt).toContain('• x');
  });

  it('TXT → HTML escapes content', async () => {
    const p = writeText(t.dir, 'notes.txt', '<b>not bold</b>');
    const r = await runAction('document.convert', [p], t.dir, { format: 'html' });
    expect(readFileSync(r.outputs[0]!, 'utf8')).toContain('&lt;b&gt;not bold&lt;/b&gt;');
  });

  it('PDF output requires the Chromium render host', async () => {
    const p = writeText(t.dir, 'n.md', '# x');
    await expect(runAction('document.convert', [p], t.dir, { format: 'pdf' })).rejects.toThrow(/rendering is unavailable/);
  });
});

describe('archives', () => {
  it('creates a ZIP from files and folders and extracts it again', async () => {
    const a = writeText(t.dir, 'one.txt', 'one');
    const b = await makePng(join(t.dir, 'two.png'));
    const zip = await runAction('archive.create', [a, b], t.dir);
    expect(zip.outputs[0]).toMatch(/Combined\.zip$/);
    const ex = await runAction('archive.extract', [zip.outputs[0]!], t.dir);
    expect(readdirSync(ex.outputs[0]!).sort()).toEqual(['one.txt', 'two.png']);
  });

  it('extracts Unicode names', async () => {
    const z = await makeZip(join(t.dir, 'unicode.zip'), [{ name: 'dossier/résumé 日本.txt', data: 'ok' }]);
    const r = await runAction('archive.extract', [z], t.dir);
    expect(readFileSync(join(r.outputs[0]!, 'dossier', 'résumé 日本.txt'), 'utf8')).toBe('ok');
  });
});

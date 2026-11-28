import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { join } from 'node:path';
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import sharp from 'sharp';
import { tempDir, runAction, findTools } from '../helpers/env';
import { rawZip, writeText } from '../helpers/fixtures';
import { safeEntryPath } from '../../src/main/engines/archive';
import { sanitize } from '../../src/main/engines/document';
import { resolveContained, sanitizeSvg } from '../../src/main/security/files';
import { escapeFormula } from '../../src/main/engines/data';
import { encodeBmp } from '../../src/main/engines/image/bmp';
import { OutputAllocator } from '../../src/main/jobs/output';
import { INPUT_GUARD, filePath, probe } from '../../src/main/engines/video/ffmpeg';
import { convertRequestSchema } from '@shared/validation';
import { isSafeToOpen } from '../../src/main/security/open';

let t: ReturnType<typeof tempDir>;
beforeAll(() => {
  t = tempDir('security');
});
afterAll(() => t.cleanup());

describe('ZIP Slip', () => {
  it('rejects traversal, absolute, drive-letter and UNC entry names', () => {
    for (const bad of ['../evil.txt', 'a/../../evil.txt', '/etc/passwd', 'C:\\Windows\\evil.dll', 'C:evil', '\\\\server\\share\\x', '..\\..\\evil.txt', 'a/\0b']) {
      expect(safeEntryPath(bad)).toBeNull();
    }
    expect(safeEntryPath('folder/./file.txt')).toEqual(['folder', 'file.txt']);
    expect(safeEntryPath('con.txt')).toEqual(['_con.txt']);
  });

  for (const bad of ['../../escaped.txt', '/abs/escaped.txt', 'C:/escaped.txt', String.raw`..\..\escaped.txt`]) {
    it(`refuses or neutralises the entry "${bad}" and writes nothing outside the target`, async () => {
      const p = join(t.dir, 'slip.zip');
      writeFileSync(p, rawZip([{ name: 'ok.txt', data: Buffer.from('fine') }, { name: bad, data: Buffer.from('evil') }]));
      const before = readdirSync(join(t.dir, '..'));
      try {
        const r = await runAction('archive.extract', [p], t.dir);
        // Either the entry was skipped, or (backslash names) it was neutralised into a plain file inside the folder.
        const files = readdirSync(r.outputs[0]!);
        expect(files).toContain('ok.txt');
        expect(files.every((f) => !f.includes('/') && !f.includes('\\'))).toBe(true);
      } catch (e) {
        expect((e as Error).message).toMatch(/unsafe path|Zip Slip/i);
      }
      expect(readdirSync(join(t.dir, '..'))).toEqual(before);
      expect(existsSync(join(t.dir, 'escaped.txt'))).toBe(false);
      expect(readdirSync(t.dir).some((f) => f.startsWith('.orbit-tmp-'))).toBe(false);
    });
  }

  it('never materialises symbolic-link entries', async () => {
    const p = join(t.dir, 'link.zip');
    writeFileSync(p, rawZip([{ name: 'link', data: Buffer.from('/etc/passwd'), mode: 0o120777 }, { name: 'real.txt', data: Buffer.from('x') }]));
    const r = await runAction('archive.extract', [p], t.dir);
    expect(readdirSync(r.outputs[0]!)).toEqual(['real.txt']);
    expect(r.warnings.join(' ')).toMatch(/symbolic link/);
  });
});

describe('ZIP bombs', () => {
  it('rejects an entry that inflates beyond its declared size', async () => {
    const p = join(t.dir, 'liar.zip');
    writeFileSync(p, rawZip([{ name: 'big.bin', data: Buffer.alloc(5 * 1024 * 1024), declaredSize: 1024 }]));
    await expect(runAction('archive.extract', [p], t.dir)).rejects.toThrow(/declared|bomb|corrupt/i);
    expect(readdirSync(t.dir).some((f) => f.startsWith('.orbit-tmp-'))).toBe(false);
  });

  it('rejects archives with an extreme declared compression ratio', async () => {
    const p = join(t.dir, 'ratio.zip');
    writeFileSync(p, rawZip([{ name: 'huge.bin', data: Buffer.alloc(1024), declaredSize: 0xfffffff0 }]));
    await expect(runAction('archive.extract', [p], t.dir)).rejects.toThrow(/ratio|size limit|bomb|disk space/i);
  });

  it('rejects a corrupted archive', async () => {
    const p = writeText(t.dir, 'broken.zip', 'PK\u0003\u0004 garbage');
    await expect(runAction('archive.extract', [p], t.dir)).rejects.toThrow(/corrupt/i);
  });
});

describe('Image decompression bombs and malformed headers', () => {
  it('rejects images above the pixel limit', async () => {
    // A tiny PNG header claiming 100000×100000 pixels.
    const png = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#000' } }).png().toBuffer();
    const ihdr = png.indexOf('IHDR');
    png.writeUInt32BE(100000, ihdr + 4);
    png.writeUInt32BE(100000, ihdr + 8);
    const p = join(t.dir, 'bomb.png');
    writeFileSync(p, png);
    await expect(runAction('image.convert', [p], t.dir, { format: 'jpg' })).rejects.toThrow(/pixel limit|corrupt|Unreadable/i);
  });

  it('rejects a BMP with a malformed header', async () => {
    const good = encodeBmp({ width: 2, height: 2, data: Buffer.alloc(16, 255) });
    good.writeInt32LE(-5, 18);
    const p = join(t.dir, 'bad.bmp');
    writeFileSync(p, good);
    await expect(runAction('image.convert', [p], t.dir, { format: 'png' })).rejects.toThrow(/Malformed|corrupt/i);
  });

  it('rejects a truncated JPEG', async () => {
    const p = writeText(t.dir, 'trunc.jpg', '\xff\xd8\xff\xe0 not really');
    await expect(runAction('image.convert', [p], t.dir, { format: 'png' })).rejects.toThrow(/corrupt|Unreadable/i);
  });

  it('strips external references and scripts from SVG', () => {
    const out = sanitizeSvg('<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><svg><script>alert(1)</script><image href="https://evil/x.png"/><use xlink:href="#ok"/><rect style="fill:url(http://evil/a)"/></svg>');
    expect(out).not.toMatch(/ENTITY|script|https:\/\/evil|http:\/\/evil/);
    expect(out).toContain('xlink:href="#ok"');
  });
});

describe('HTML sanitisation', () => {
  it('removes scripts, handlers, iframes, forms, styles and remote/file resources', () => {
    const out = sanitize(
      '<p onclick="x()">hi</p><script>alert(1)</script><iframe src="https://evil"></iframe><img src="file:///etc/passwd"><img src="https://evil/p.png"><a href="javascript:alert(1)">j</a><style>body{background:url(http://x)}</style><form action="https://evil"><input></form><svg onload="x"></svg>'
    );
    expect(out).not.toMatch(/onclick|<script|<iframe|file:|https:\/\/evil|javascript:|<style|<form|<svg/);
    expect(out).toContain('<p>hi</p>');
  });

  it('keeps safe links and inline data images', () => {
    const out = sanitize('<a href="https://example.com">x</a><img src="data:image/png;base64,AAAA" alt="a">');
    expect(out).toContain('href="https://example.com"');
    expect(out).toContain('data:image/png;base64,AAAA');
  });
});

describe('Local resource containment', () => {
  it('blocks traversal and absolute references from documents', async () => {
    mkdirSync(join(t.dir, 'doc'), { recursive: true });
    writeFileSync(join(t.dir, 'secret.txt'), 'x');
    expect(await resolveContained(join(t.dir, 'doc'), '../secret.txt')).toBeNull();
    expect(await resolveContained(join(t.dir, 'doc'), join(t.dir, 'secret.txt'))).toBeNull();
  });

  it('blocks symlinks that point outside the document folder', async () => {
    const dir = join(t.dir, 'linkdoc');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(t.dir, 'outside.png'), 'x');
    try {
      symlinkSync(join(t.dir, 'outside.png'), join(dir, 'inside.png'));
    } catch {
      console.warn('Symlink creation not permitted on this machine (Windows without Developer Mode): symlink containment test SKIPPED');
      return;
    }
    expect(await resolveContained(dir, 'inside.png')).toBeNull();
  });
});

describe('Spreadsheet formula injection', () => {
  it('prefixes dangerous leading characters', () => {
    for (const v of ['=1+1', '+cmd', '-2+3', '@SUM(A1)', '\tx', '\rx']) expect(escapeFormula(v)).toBe(`'${v}`);
    expect(escapeFormula('hello')).toBe('hello');
  });
});

describe('Output safety', () => {
  it('never overwrites an existing file on commit', async () => {
    const existing = writeText(t.dir, 'keep.txt', 'original');
    const alloc = new OutputAllocator();
    const out = await alloc.file(t.dir, 'keep', 'txt');
    writeFileSync(out.tmpPath, 'new');
    const final = await out.commit();
    expect(final).not.toBe(existing);
    expect(final).toMatch(/keep \(2\)\.txt$/);
  });

  it('cleans up uncommitted temp files', async () => {
    const alloc = new OutputAllocator();
    const out = await alloc.file(t.dir, 'temp', 'bin');
    expect(existsSync(out.tmpPath)).toBe(true);
    await alloc.cleanup();
    expect(existsSync(out.tmpPath)).toBe(false);
  });

  it('refuses to open executables or non-Orbit outputs', () => {
    expect(isSafeToOpen('/x/evil.exe', () => true)).toBe(false);
    expect(isSafeToOpen('/x/run.command', () => true)).toBe(false);
    expect(isSafeToOpen('/x/photo.png', () => false)).toBe(false);
    expect(isSafeToOpen('/x/photo.png', () => true)).toBe(true);
  });
});

describe('FFmpeg invocation', () => {
  it('prefixes paths with file: and whitelists local protocols', () => {
    expect(filePath('http://evil/x.mp4')).toBe('file:http://evil/x.mp4');
    expect(INPUT_GUARD).toEqual(['-protocol_whitelist', 'file,pipe']);
  });

  const tools = findTools();
  (tools ? it : it.skip)('cannot be tricked into reading a URL', async () => {
    // A file literally named like a URL is treated as a (missing) local file, never fetched.
    await expect(probe(tools!, 'https://example.com/video.mp4')).rejects.toThrow();
  });
});

describe('IPC payload validation', () => {
  it('rejects relative paths, unknown actions and oversized requests', () => {
    expect(convertRequestSchema.safeParse({ inputs: ['relative.png'], actionId: 'image.convert', source: 'app' }).success).toBe(false);
    expect(convertRequestSchema.safeParse({ inputs: ['/abs.png'], actionId: 'shell.exec', source: 'app' }).success).toBe(false);
    expect(convertRequestSchema.safeParse({ inputs: Array(501).fill('/a.png'), actionId: 'image.convert', source: 'app' }).success).toBe(false);
    expect(convertRequestSchema.safeParse({ inputs: ['/abs.png'], actionId: 'image.convert', source: 'app' }).success).toBe(true);
    expect(convertRequestSchema.safeParse({ inputs: ['C:\\x\\a.png'], actionId: 'image.convert', source: 'ring' }).success).toBe(true);
  });
});

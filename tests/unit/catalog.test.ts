import { describe, it, expect } from 'vitest';
import { ACTIONS, actionAccepts, allActions, buildRing, describeSelection, extOf, kindForExt, kindForMime, EXTENSIONS } from '@shared/catalog';
import { hasOptionSchema, parseActionOptions } from '@shared/validation';
import type { FileInfo, FileKind, RingItem } from '@shared/types';

const file = (name: string, kind?: FileKind): FileInfo => {
  const ext = extOf(name);
  return { path: `/tmp/${name}`, name, ext, size: 10, kind: kind ?? kindForExt(ext), isDirectory: false };
};

const leaves = (items: RingItem[]) => items.flatMap((i) => (i.type === 'action' ? [i] : i.children));

describe('file kinds', () => {
  it('maps every supported extension', () => {
    for (const [kind, exts] of Object.entries(EXTENSIONS)) for (const e of exts) expect(kindForExt(e)).toBe(kind);
    expect(kindForExt('exe')).toBe('other');
    expect(kindForExt('.JPG')).toBe('image');
  });
  it('extracts extensions safely', () => {
    expect(extOf('C:\\a b\\Photo.HEIC')).toBe('heic');
    expect(extOf('/x/.bashrc')).toBe('');
    expect(extOf('/x/archive.tar.gz')).toBe('gz');
  });
  it('maps MIME types for drop mode', () => {
    expect(kindForMime('image/heic')).toBe('image');
    expect(kindForMime('application/pdf')).toBe('pdf');
    expect(kindForMime('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')).toBe('data');
    expect(kindForMime('application/x-msdownload')).toBe('other');
  });
});

describe('action catalog', () => {
  it('every action has an option schema and valid defaults', () => {
    for (const a of allActions()) {
      expect(hasOptionSchema(a.id)).toBe(true);
      expect(() => parseActionOptions(a.id, {})).not.toThrow();
    }
  });
  it('rejects unknown actions and invalid options', () => {
    expect(() => parseActionOptions('nope', {})).toThrow();
    expect(() => parseActionOptions('image.convert', { format: 'exe' })).toThrow();
    expect(() => parseActionOptions('image.convert', { format: 'png', evil: 1 })).toThrow();
    expect(() => parseActionOptions('pdf.to-image', { format: 'png', pages: '1-3; rm -rf' })).toThrow();
    expect(parseActionOptions('pdf.to-image', { format: 'png', pages: '1-3, 5' }).pages).toBe('1-3, 5');
  });
  it('enforces input kinds', () => {
    expect(actionAccepts(ACTIONS.get('image.convert')!, 'video', 'mp4')).toBe(false);
    expect(actionAccepts(ACTIONS.get('image.compress')!, 'image', 'svg')).toBe(false);
    expect(actionAccepts(ACTIONS.get('archive.create')!, 'folder', '')).toBe(true);
  });
  it('output naming rules', () => {
    const resize = ACTIONS.get('image.resize')!;
    expect(resize.suffix({ preset: '720p' })).toBe('-720p');
    expect(resize.output('heic', {})).toEqual({ type: 'file', ext: 'jpg' });
    expect(ACTIONS.get('audio.compress')!.output('wav', { level: 'light' })).toEqual({ type: 'file', ext: 'flac' });
    expect(ACTIONS.get('video.crop')!.output('avi', { ratio: '1:1' })).toEqual({ type: 'file', ext: 'mp4' });
  });
});

describe('ring layouts', () => {
  it('image ring has the documented slices and omits the input format', () => {
    const ring = buildRing([file('a.png')]);
    expect(ring.map((i) => i.label)).toEqual(['JPG', 'WEBP', 'PDF', 'Crop', 'Fit', 'Resize', 'Shrink', 'More']);
    const crop = ring.find((i) => i.label === 'Crop');
    expect(crop?.type === 'group' && crop.children.map((c) => c.label)).toEqual(['1:1', '4:5', '3:4', '9:16', '16:9', '4:3', '3:2']);
  });
  it('multiple images offer a combined PDF', () => {
    const ring = buildRing([file('a.jpg'), file('b.png')]);
    const pdf = ring.find((i) => i.label === 'PDF');
    expect(pdf?.type === 'action' && pdf.actionId).toBe('image.to-pdf');
  });
  it('multiple PDFs offer merge', () => {
    expect(leaves(buildRing([file('a.pdf'), file('b.pdf')])).some((l) => l.actionId === 'pdf.merge')).toBe(true);
    expect(leaves(buildRing([file('a.pdf')])).some((l) => l.actionId === 'pdf.merge')).toBe(false);
  });
  it('mixed selections get per-kind groups with a kind filter plus ZIP', () => {
    const ring = buildRing([file('a.jpg'), file('b.mp4'), file('c.pdf')]);
    expect(ring.map((i) => i.label)).toEqual(['Images', 'Videos', 'PDFs', 'ZIP']);
    const vids = ring[1]!;
    expect(vids.type === 'group' && vids.children.every((c) => c.options.kindFilter === 'video')).toBe(true);
  });
  it('every leaf passes option validation', () => {
    const samples = ['a.png', 'a.mp4', 'a.wav', 'a.pdf', 'a.docx', 'a.csv', 'a.srt', 'a.zip', 'a.bin'];
    for (const s of samples) {
      for (const l of leaves(buildRing([file(s)]))) expect(() => parseActionOptions(l.actionId, l.options)).not.toThrow();
    }
    for (const l of leaves(buildRing([file('a.jpg'), file('b.mov')]))) expect(() => parseActionOptions(l.actionId, l.options)).not.toThrow();
  });
  it('ring sizes stay within a usable number of slices', () => {
    for (const s of ['a.png', 'a.mp4', 'a.wav', 'a.pdf', 'a.docx', 'a.json', 'a.vtt', 'a.zip']) {
      const ring = buildRing([file(s)]);
      expect(ring.length).toBeGreaterThan(0);
      expect(ring.length).toBeLessThanOrEqual(10);
      for (const g of ring) if (g.type === 'group') expect(g.children.length).toBeLessThanOrEqual(10);
    }
  });
  it('describes selections', () => {
    expect(describeSelection([file('x.png')])).toEqual({ title: 'x.png', subtitle: 'PNG' });
    expect(describeSelection([file('x.png'), file('y.mp4')]).subtitle).toBe('Mixed');
  });
});

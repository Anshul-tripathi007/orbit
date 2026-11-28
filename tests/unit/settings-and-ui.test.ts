import { describe, it, expect } from 'vitest';
import { defaultSettings, isValidAccelerator, parseSettings, settingsPatchSchema } from '@shared/validation';
import { MAX_WATCH_FOLDERS } from '@shared/constants';
import { hitTest, innerLayout, outerLayout, sectorPath, C, R_INNER_IN, R_INNER_OUT, R_OUTER_IN } from '../../src/renderer/overlay/geometry';
import { acceleratorFromEvent, formatBytes, prettyAccelerator, percentSaved } from '../../src/renderer/lib/format';
import { parsePageRange } from '../../src/main/engines/pdf/ops';
import { formatTime, parseSubtitles, parseTime } from '../../src/main/engines/subtitle';
import { inferScalar, flatten, unflatten } from '../../src/main/engines/data';
import { sanitizeFileName } from '../../src/main/jobs/output';

describe('settings validation', () => {
  it('platform defaults', () => {
    expect(defaultSettings('darwin').shortcut).toBe('Command+Shift+O');
    expect(defaultSettings('darwin').dragGesture).toEqual({ enabled: false, modifier: 'alt' });
    expect(defaultSettings('win32').shortcut).toBe('Super+Shift+O');
    expect(defaultSettings('win32').dragGesture).toEqual({ enabled: true, modifier: 'ctrl' });
  });
  it('recovers field-by-field from a corrupted file', () => {
    const s = parseSettings({ theme: 'neon', imageQuality: 70, maxConcurrentJobs: 99, watchFolders: [{ bad: true }, { id: 'ok', path: '/x', actionId: 'image.convert' }] }, 'win32');
    expect(s.theme).toBe('system');
    expect(s.imageQuality).toBe(70);
    expect(s.maxConcurrentJobs).toBe(2);
    expect(s.watchFolders).toHaveLength(1);
    expect(parseSettings('garbage', 'win32')).toEqual(defaultSettings('win32'));
    expect(parseSettings(null, 'darwin')).toEqual(defaultSettings('darwin'));
  });
  it('caps watch folders and rejects relative paths', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `w${i}`, path: `/f${i}`, actionId: 'image.convert' }));
    expect(parseSettings({ watchFolders: many }, 'darwin').watchFolders).toHaveLength(MAX_WATCH_FOLDERS);
    expect(settingsPatchSchema.safeParse({ outputDir: 'relative/dir' }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ unknownKey: 1 }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ fitColor: 'red' }).success).toBe(false);
  });
  it('validates accelerators (shortcut conflicts with bare keys are rejected)', () => {
    expect(isValidAccelerator('CommandOrControl+Shift+O')).toBe(true);
    expect(isValidAccelerator('Super+Shift+O')).toBe(true);
    expect(isValidAccelerator('Shift+O')).toBe(false);
    expect(isValidAccelerator('O')).toBe(false);
    expect(isValidAccelerator('Ctrl+Ctrl+O')).toBe(false);
    expect(isValidAccelerator('Ctrl+Shift+F13')).toBe(true);
  });
});

describe('ring geometry', () => {
  it('first slice is centred at 12 o’clock', () => {
    const l = innerLayout(8);
    expect(l.span).toBe(45);
    expect(hitTest(C, C - (R_INNER_IN + R_INNER_OUT) / 2, 8, null)).toEqual({ zone: 'inner', index: 0 });
    expect(hitTest(C + (R_INNER_IN + R_INNER_OUT) / 2, C, 8, null)).toEqual({ zone: 'inner', index: 2 });
  });
  it('centre is the cancel zone, far away is outside', () => {
    expect(hitTest(C, C, 8, null).zone).toBe('cancel');
    expect(hitTest(0, 0, 8, null).zone).toBe('outside');
  });
  it('submenu arc is centred on its parent', () => {
    const o = outerLayout(3, -90);
    expect(o.start + (o.end - o.start) / 2).toBe(-90);
    expect(hitTest(C, C - (R_OUTER_IN + 30), 8, { parent: 0, count: 3 })).toEqual({ zone: 'outer', index: 1 });
  });
  it('produces valid SVG paths', () => {
    expect(sectorPath(50, 100, 0, 45)).toMatch(/^M[\d.]+,[\d.]+A100,100 0 0 1/);
    expect(sectorPath(50, 100, 0, 360)).toContain('A100,100 0 1 1');
  });
});

describe('formatting & shortcuts', () => {
  it('formats sizes and savings', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(percentSaved(1000, 250)).toBe(75);
  });
  it('renders accelerators per platform', () => {
    expect(prettyAccelerator('Command+Shift+O', 'darwin')).toBe('⌘⇧O');
    expect(prettyAccelerator('Super+Shift+O', 'win32')).toBe('Win + Shift + O');
  });
  it('records accelerators from key events', () => {
    const ev = (o: Partial<KeyboardEvent>) => ({ metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, key: '', code: '', ...o }) as KeyboardEvent;
    expect(acceleratorFromEvent(ev({ ctrlKey: true, shiftKey: true, key: 'k', code: 'KeyK' }), 'win32')).toBe('Control+Shift+K');
    expect(acceleratorFromEvent(ev({ metaKey: true, key: 'o', code: 'KeyO' }), 'darwin')).toBe('Command+O');
    expect(acceleratorFromEvent(ev({ key: 'o', code: 'KeyO' }), 'win32')).toBeNull();
    expect(acceleratorFromEvent(ev({ ctrlKey: true, key: 'Control' }), 'win32')).toBeNull();
  });
});

describe('engine helpers', () => {
  it('page ranges', () => {
    expect(parsePageRange('', 3)).toEqual([1, 2, 3]);
    expect(parsePageRange('3, 1-2, 2', 5)).toEqual([1, 2, 3]);
    expect(parsePageRange('2-99', 4)).toEqual([2, 3, 4]);
    expect(() => parsePageRange('9', 4)).toThrow(/outside/);
    expect(() => parsePageRange('3-1', 4)).toThrow();
  });
  it('subtitle timestamps', () => {
    expect(parseTime('01:02:03,456')).toBe(3723456);
    expect(parseTime('02:03.5')).toBe(123500);
    expect(formatTime(3723456, 'srt')).toBe('01:02:03,456');
    expect(formatTime(3723456, 'vtt')).toBe('01:02:03.456');
    expect(formatTime(3723456, 'ass')).toBe('1:02:03.45');
    expect(parseSubtitles('WEBVTT\n\nNOTE x\n\n00:01.000 --> 00:02.000 align:start\n<b>Hi</b>\n', 'vtt').cues[0]).toEqual({ start: 1000, end: 2000, text: 'Hi' });
  });
  it('type inference preserves identifiers', () => {
    expect(inferScalar('42')).toBe(42);
    expect(inferScalar('007')).toBe('007');
    expect(inferScalar('12345678901234567890')).toBe('12345678901234567890');
    expect(inferScalar('1.50')).toBe('1.50');
    expect(inferScalar('1.5')).toBe(1.5);
    expect(inferScalar('+44 20')).toBe('+44 20');
    expect(inferScalar('true')).toBe(true);
  });
  it('flatten / unflatten round trip and prototype-pollution guard', () => {
    const tree = { a: { b: [1, { c: 'x' }] }, d: null };
    expect(unflatten(flatten(tree) as never)).toEqual(tree);
    expect(unflatten({ '__proto__.polluted': 'yes' } as never)).toBeNull();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it('sanitises output file names for both platforms', () => {
    expect(sanitizeFileName('a<b>:c"d|e?f*.png')).toBe('a_b__c_d_e_f_.png');
    expect(sanitizeFileName('CON.txt')).toBe('_CON.txt');
    expect(sanitizeFileName('trailing. ')).toBe('trailing');
    expect(Buffer.byteLength(sanitizeFileName('é'.repeat(300) + '.jpg'))).toBeLessThanOrEqual(200);
    expect(sanitizeFileName('x'.repeat(300) + '.jpg').endsWith('.jpg')).toBe(true);
  });
});

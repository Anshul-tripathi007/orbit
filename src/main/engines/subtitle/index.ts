/** Text subtitle conversion between SRT, WebVTT, ASS and SSA. */
import { promises as fs } from 'node:fs';
import { LIMITS } from '@shared/constants';
import { extOf, normaliseExt } from '@shared/catalog';
import { decodeText, readFileLimited } from '../../security/files';
import { EngineError } from '../types';
import type { PureReporter } from '../pure-types';

export interface Cue {
  start: number; // ms
  end: number; // ms
  text: string; // plain text, "\n" for line breaks
}

export interface ParsedSubs {
  cues: Cue[];
  /** Styling information that cannot be represented in every format was present. */
  hadStyling: boolean;
}

const TIME_RE = /(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})/;

export function parseTime(t: string): number {
  const m = TIME_RE.exec(t.trim());
  if (!m) throw new EngineError(`Invalid timestamp "${t}"`, 'BAD_INPUT');
  const h = Number(m[1] ?? 0);
  const frac = m[4]!.padEnd(3, '0');
  return ((h * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + Number(frac);
}

function pad(n: number, w = 2): string {
  return String(n).padStart(w, '0');
}

export function formatTime(ms: number, style: 'srt' | 'vtt' | 'ass'): string {
  ms = Math.max(0, Math.round(ms));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const f = ms % 1000;
  if (style === 'ass') return `${h}:${pad(m)}:${pad(s)}.${pad(Math.floor(f / 10))}`;
  return `${pad(h)}:${pad(m)}:${pad(s)}${style === 'srt' ? ',' : '.'}${pad(f, 3)}`;
}

const stripTags = (s: string) => s.replace(/<\/?(b|i|u|s|font|c|v|lang|ruby|rt)(\s[^>]*)?>/gi, '').replace(/<[\d:.]+>/g, '');

function parseSrtLike(text: string, vtt: boolean): ParsedSubs {
  const blocks = text.replace(/\r\n?/g, '\n').split(/\n{2,}/);
  const cues: Cue[] = [];
  let hadStyling = false;
  for (const block of blocks) {
    const lines = block.split('\n').filter((l, i) => i > 0 || l.trim() !== '');
    if (!lines.length) continue;
    if (vtt && /^(WEBVTT|NOTE|STYLE|REGION)\b/.test(lines[0]!)) {
      if (/^STYLE/.test(lines[0]!)) hadStyling = true;
      continue;
    }
    const ti = lines.findIndex((l) => l.includes('-->'));
    if (ti < 0) continue;
    const [a, rest] = lines[ti]!.split('-->');
    const b = rest!.trim().split(/\s+/)[0]!;
    if (vtt && rest!.trim().split(/\s+/).length > 1) hadStyling = true;
    const body = lines.slice(ti + 1).join('\n');
    if (/<\/?(b|i|u|font|c)[\s>.]/i.test(body)) hadStyling = true;
    cues.push({ start: parseTime(a!), end: parseTime(b), text: stripTags(body).trim() });
  }
  return { cues, hadStyling };
}

function parseAss(text: string): ParsedSubs {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let section = '';
  let format: string[] = [];
  const cues: Cue[] = [];
  let hadStyling = false;
  let styleCount = 0;
  for (const raw of lines) {
    const line = raw.trim();
    const sec = /^\[(.+)\]$/.exec(line);
    if (sec) {
      section = sec[1]!.toLowerCase();
      format = [];
      continue;
    }
    if (section.includes('styles') && /^Style:/i.test(line)) styleCount++;
    if (section !== 'events') continue;
    if (/^Format:/i.test(line)) {
      format = line.slice(7).split(',').map((s) => s.trim().toLowerCase());
      continue;
    }
    if (!/^Dialogue:/i.test(line)) continue;
    if (!format.length) format = ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
    const parts = line.slice(line.indexOf(':') + 1).split(',');
    const textIdx = format.indexOf('text');
    const fields = parts.slice(0, textIdx);
    const body = parts.slice(textIdx).join(',');
    const start = fields[format.indexOf('start')];
    const end = fields[format.indexOf('end')];
    if (!start || !end) continue;
    if (/\{\\[^}]*\}/.test(body)) hadStyling = true;
    const plain = body.replace(/\{[^}]*\}/g, '').replace(/\\N/g, '\n').replace(/\\n/g, '\n').replace(/\\h/g, ' ');
    cues.push({ start: parseTime(start), end: parseTime(end), text: plain.trim() });
  }
  if (styleCount > 1) hadStyling = true;
  return { cues, hadStyling };
}

export function parseSubtitles(text: string, format: string): ParsedSubs {
  const f = normaliseExt(format);
  let parsed: ParsedSubs;
  if (f === 'srt') parsed = parseSrtLike(text, false);
  else if (f === 'vtt') {
    if (!/^\s*WEBVTT/.test(text)) throw new EngineError('Not a WebVTT file (missing WEBVTT header)', 'BAD_INPUT');
    parsed = parseSrtLike(text, true);
  } else if (f === 'ass' || f === 'ssa') parsed = parseAss(text);
  else throw new EngineError(`Unsupported subtitle format ${format}`, 'BAD_INPUT');
  if (!parsed.cues.length && text.trim()) throw new EngineError('No subtitle cues found. The file may be corrupted.', 'BAD_INPUT');
  parsed.cues.sort((a, b) => a.start - b.start);
  return parsed;
}

const assEscape = (t: string) => t.replace(/\{/g, '(').replace(/\}/g, ')').replace(/\n/g, '\\N');

export function serializeSubtitles(cues: Cue[], format: string): string {
  const f = normaliseExt(format);
  if (f === 'srt') {
    return cues.map((c, i) => `${i + 1}\n${formatTime(c.start, 'srt')} --> ${formatTime(c.end, 'srt')}\n${c.text}\n`).join('\n');
  }
  if (f === 'vtt') {
    const esc = (t: string) => t.replace(/-->/g, '→').replace(/&/g, '&amp;').replace(/</g, '&lt;');
    return `WEBVTT\n\n${cues.map((c) => `${formatTime(c.start, 'vtt')} --> ${formatTime(c.end, 'vtt')}\n${esc(c.text)}\n`).join('\n')}`;
  }
  if (f === 'ass') {
    return [
      '[Script Info]',
      'ScriptType: v4.00+',
      'PlayResX: 1920',
      'PlayResY: 1080',
      'WrapStyle: 0',
      '',
      '[V4+ Styles]',
      'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
      'Style: Default,Arial,64,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,3,1,2,40,40,50,1',
      '',
      '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
      ...cues.map((c) => `Dialogue: 0,${formatTime(c.start, 'ass')},${formatTime(c.end, 'ass')},Default,,0,0,0,,${assEscape(c.text)}`),
      ''
    ].join('\n');
  }
  if (f === 'ssa') {
    return [
      '[Script Info]',
      'ScriptType: v4.00',
      'PlayResX: 1920',
      'PlayResY: 1080',
      '',
      '[V4 Styles]',
      'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, TertiaryColour, BackColour, Bold, Italic, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, AlphaLevel, Encoding',
      'Style: Default,Arial,64,16777215,255,0,0,0,0,1,3,1,2,40,40,50,0,1',
      '',
      '[Events]',
      'Format: Marked, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
      ...cues.map((c) => `Dialogue: Marked=0,${formatTime(c.start, 'ass')},${formatTime(c.end, 'ass')},Default,,0,0,0,,${assEscape(c.text)}`),
      ''
    ].join('\n');
  }
  throw new EngineError(`Unsupported subtitle format ${format}`, 'BAD_OPTION');
}

export async function convertSubtitleFile(input: string, format: string, outPath: string, r: PureReporter): Promise<void> {
  const text = decodeText(await readFileLimited(input, LIMITS.textBytes));
  const from = normaliseExt(extOf(input));
  const parsed = parseSubtitles(text, from);
  r.progress(0.5);
  const to = normaliseExt(format);
  if (parsed.hadStyling && (from === 'ass' || from === 'ssa' || from === 'vtt') && to !== from) {
    r.warn('Some styling (fonts, colours, positioning) could not be preserved in the target format.');
  }
  const out = serializeSubtitles(parsed.cues, to);
  await fs.writeFile(outPath, (to === 'ass' || to === 'ssa' ? '﻿' : '') + out, 'utf8');
  r.progress(1);
}

import { promises as fs } from 'node:fs';
import { RESIZE_PRESETS, type ResizePreset } from '@shared/constants';
import { extOf } from '@shared/catalog';
import type { Settings } from '@shared/types';
import { EngineError, throwIfAborted, type EngineContext, type EngineTask } from '../types';
import { INPUT_GUARD, filePath, probe, runFfmpeg, toMediaInfo, type ProbeResult } from './ffmpeg';
import { cropBox, fitCanvas, ratioValue } from '../image';

// ───────────────────────────── container compatibility ─────────────────────────────

const VIDEO_COPY: Record<string, Set<string>> = {
  mp4: new Set(['h264', 'hevc', 'av1', 'mpeg4']),
  m4v: new Set(['h264', 'hevc', 'mpeg4']),
  mov: new Set(['h264', 'hevc', 'prores', 'mpeg4', 'mjpeg']),
  mkv: new Set(['h264', 'hevc', 'vp8', 'vp9', 'av1', 'mpeg4', 'mpeg2video', 'prores', 'mjpeg', 'theora']),
  webm: new Set(['vp8', 'vp9', 'av1']),
  avi: new Set(['mpeg4', 'h264', 'mjpeg', 'msmpeg4v3'])
};
const AUDIO_COPY: Record<string, Set<string>> = {
  mp4: new Set(['aac', 'mp3', 'ac3', 'eac3', 'alac']),
  m4v: new Set(['aac', 'ac3', 'alac']),
  mov: new Set(['aac', 'alac', 'mp3', 'ac3', 'pcm_s16le', 'pcm_s24le']),
  mkv: new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac', 'ac3', 'eac3', 'dts', 'alac', 'pcm_s16le', 'pcm_s24le', 'truehd']),
  webm: new Set(['opus', 'vorbis']),
  avi: new Set(['mp3', 'ac3', 'pcm_s16le'])
};

export function canCopyVideo(container: string, codec?: string): boolean {
  return !!codec && !!VIDEO_COPY[container]?.has(codec);
}
export function canCopyAudio(container: string, codec?: string): boolean {
  return !!codec && !!AUDIO_COPY[container]?.has(codec);
}

// ───────────────────────────── quality mapping ─────────────────────────────

const CONVERT_CRF: Record<Settings['videoQuality'], number> = { high: 20, balanced: 23, small: 27 };
const COMPRESS_CRF: Record<string, number> = { light: 24, medium: 28, strong: 32 };
const COMPRESS_MAX_SHORT_SIDE: Record<string, number | null> = { light: null, medium: 1080, strong: 720 };
const COMPRESS_AUDIO: Record<string, string> = { light: '160k', medium: '128k', strong: '96k' };

/** Encoder arguments for H.264 at a CRF-equivalent quality. */
export function h264Args(encoder: string, crf: number): string[] {
  switch (encoder) {
    case 'h264_videotoolbox':
      return ['-c:v', encoder, '-q:v', String(Math.max(1, Math.min(100, Math.round(100 - (crf - 12) * 2.6)))), '-allow_sw', '1'];
    case 'h264_nvenc':
      return ['-c:v', encoder, '-preset', 'p5', '-rc', 'vbr', '-cq', String(crf), '-b:v', '0'];
    case 'h264_qsv':
      return ['-c:v', encoder, '-global_quality', String(crf), '-look_ahead', '0'];
    case 'h264_amf':
      return ['-c:v', encoder, '-quality', 'balanced', '-rc', 'cqp', '-qp_i', String(crf), '-qp_p', String(crf + 2), '-qp_b', String(crf + 4)];
    default:
      return ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(crf)];
  }
}

function vp9Args(crf: number): string[] {
  return ['-c:v', 'libvpx-vp9', '-crf', String(crf + 9), '-b:v', '0', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '3'];
}

function pickH264(ctx: EngineContext): string {
  const s = ctx.settings;
  if (s.hardwareAcceleration && !s.qualityFirstSoftware && ctx.hw?.h264.length) return ctx.hw.h264[0]!;
  return 'libx264';
}

const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);

function hexToFfmpeg(hex: string): string {
  return `0x${hex.replace('#', '').toUpperCase()}`;
}

interface Plan {
  filter?: string;
  complex?: boolean;
  forceVideoEncode: boolean;
  crf: number;
  audioBitrate?: string;
  audioMode: 'auto' | 'none';
}

function shortSideScale(w: number, h: number, target: number): string | null {
  if (Math.min(w, h) <= target) return null;
  return w >= h ? `scale=-2:${even(target)}:flags=lanczos` : `scale=${even(target)}:-2:flags=lanczos`;
}

function buildPlan(task: EngineTask, p: ProbeResult, ctx: EngineContext): Plan {
  const { action, options } = task;
  const s = ctx.settings;
  const v = p.video;
  const plan: Plan = { forceVideoEncode: false, crf: CONVERT_CRF[s.videoQuality], audioMode: 'auto' };
  if (!v) throw new EngineError('No video stream found', 'BAD_INPUT');
  const W = v.displayWidth;
  const H = v.displayHeight;
  switch (action.id) {
    case 'video.resize': {
      const target = RESIZE_PRESETS[options.preset as ResizePreset] ?? 1080;
      const f = shortSideScale(W, H, target);
      if (!f) throw new EngineError(`Video is already ${Math.min(W, H)}p, at or below ${String(options.preset)}. Nothing to do.`, 'NOTHING_TO_DO');
      plan.filter = f;
      plan.forceVideoEncode = true;
      break;
    }
    case 'video.compress': {
      const level = String(options.level ?? 'medium');
      plan.crf = COMPRESS_CRF[level] ?? 28;
      const cap = COMPRESS_MAX_SHORT_SIDE[level];
      if (cap) plan.filter = shortSideScale(W, H, cap) ?? undefined;
      plan.forceVideoEncode = true;
      plan.audioBitrate = COMPRESS_AUDIO[level];
      break;
    }
    case 'video.crop': {
      const box = cropBox(W, H, ratioValue(String(options.ratio)));
      const cw = even(box.width);
      const ch = even(box.height);
      plan.filter = `crop=${cw}:${ch}:(iw-${cw})/2:(ih-${ch})/2`;
      plan.forceVideoEncode = true;
      break;
    }
    case 'video.fit': {
      const canvas = fitCanvas(W, H, ratioValue(String(options.ratio)));
      const cw = even(canvas.width);
      const ch = even(canvas.height);
      let bg = options.background && options.background !== 'auto' ? String(options.background) : s.fitBackground;
      if (bg === 'transparent') {
        ctx.warn('Video output has no transparency; used black instead.');
        bg = 'black';
      }
      if (bg === 'blur') {
        plan.complex = true;
        plan.filter =
          `[0:v:0]split=2[bgsrc][fg];` +
          `[bgsrc]scale=${cw}:${ch}:force_original_aspect_ratio=increase,crop=${cw}:${ch},boxblur=luma_radius=min(h\\,w)/20:luma_power=2,eq=brightness=-0.06[bg];` +
          `[fg]scale=${even(W)}:${even(H)}[fgs];[bg][fgs]overlay=(W-w)/2:(H-h)/2,format=yuv420p[v]`;
      } else {
        const color =
          bg === 'white' ? '0xFFFFFF' : bg === 'custom' ? hexToFfmpeg(typeof options.color === 'string' ? options.color : s.fitColor) : '0x000000';
        plan.filter = `scale=${even(W)}:${even(H)},pad=${cw}:${ch}:(ow-iw)/2:(oh-ih)/2:color=${color}`;
      }
      plan.forceVideoEncode = true;
      break;
    }
    case 'video.remove-audio':
      plan.audioMode = 'none';
      break;
    default:
      break;
  }
  return plan;
}

async function encodeVideo(task: EngineTask, p: ProbeResult, ctx: EngineContext, container: string, outPath: string): Promise<void> {
  const plan = buildPlan(task, p, ctx);
  const v = p.video!;
  const a = p.audio;
  const vCopy = !plan.forceVideoEncode && canCopyVideo(container, v.codec_name);
  const aCopy = !plan.audioBitrate && canCopyAudio(container, a?.codec_name);
  const input = task.inputs[0]!;

  const build = (encoder: string): string[] => {
    const args = [...INPUT_GUARD, '-i', filePath(input)];
    if (plan.complex && plan.filter) args.push('-filter_complex', plan.filter, '-map', '[v]');
    else args.push('-map', '0:v:0');
    if (plan.audioMode !== 'none' && a) args.push('-map', '0:a?');
    if (vCopy) {
      args.push('-c:v', 'copy');
      if (v.codec_name === 'hevc' && (container === 'mp4' || container === 'mov')) args.push('-tag:v', 'hvc1');
    } else {
      if (!plan.complex && plan.filter) args.push('-vf', plan.filter);
      if (container === 'webm') args.push(...vp9Args(plan.crf));
      else if (container === 'avi') args.push('-c:v', 'mpeg4', '-q:v', String(Math.max(2, Math.round((plan.crf - 14) / 3))), '-vtag', 'xvid');
      else args.push(...h264Args(encoder, plan.crf));
      args.push('-pix_fmt', 'yuv420p');
    }
    if (plan.audioMode === 'none' || !a) args.push('-an');
    else if (aCopy) args.push('-c:a', 'copy');
    else if (container === 'webm') args.push('-c:a', 'libopus', '-b:a', plan.audioBitrate ?? '128k');
    else if (container === 'avi') args.push('-c:a', 'libmp3lame', '-b:a', plan.audioBitrate ?? '192k');
    else args.push('-c:a', 'aac', '-b:a', plan.audioBitrate ?? '192k');
    args.push('-sn', '-map_metadata', '0');
    if (container === 'mp4' || container === 'mov' || container === 'm4v') args.push('-movflags', '+faststart');
    args.push(filePath(outPath));
    return args;
  };

  const software = container === 'webm' || container === 'avi';
  const encoder = software ? 'libx264' : pickH264(ctx);
  const hw = !vCopy && !software && encoder !== 'libx264';
  ctx.progress(0, vCopy ? 'Remuxing (no re-encode)' : hw ? `Encoding (${encoder})` : 'Encoding');
  const onProgress = (f: number) => ctx.progress(f);
  try {
    await runFfmpeg(ctx.tools, build(encoder), { signal: ctx.signal, duration: p.duration, onProgress });
  } catch (e) {
    if (ctx.signal.aborted || !hw) throw e;
    // The hardware encoder failed on this input: retry in software with the same quality target.
    ctx.warn(`Hardware encoder ${encoder} failed; used software encoding instead.`);
    ctx.progress(0, 'Encoding (software)');
    await runFfmpeg(ctx.tools, build('libx264'), { signal: ctx.signal, duration: p.duration, onProgress });
  }
}

async function toGif(task: EngineTask, p: ProbeResult, ctx: EngineContext, outPath: string): Promise<void> {
  if (!p.video) throw new EngineError('No video stream found', 'BAD_INPUT');
  if ((p.duration ?? 0) > 30) ctx.warn('GIFs longer than 30 seconds become very large. Consider trimming first.');
  const width = Math.min(480, even(p.video.displayWidth));
  const filter = `fps=12,scale=${width}:-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`;
  ctx.progress(0, 'Rendering GIF');
  await runFfmpeg(ctx.tools, [...INPUT_GUARD, '-i', filePath(task.inputs[0]!), '-filter_complex', filter, '-loop', '0', filePath(outPath)], {
    signal: ctx.signal,
    duration: p.duration,
    onProgress: (f) => ctx.progress(f)
  });
}

export async function extractAudio(input: string, p: ProbeResult, format: string, outPath: string, ctx: EngineContext): Promise<void> {
  if (!p.audio) throw new EngineError('This file has no audio track', 'NO_AUDIO');
  const args = [...INPUT_GUARD, '-i', filePath(input), '-map', '0:a:0', '-vn', '-sn', '-map_metadata', '0'];
  if (format === 'mp3') args.push('-c:a', 'libmp3lame', '-q:a', '2');
  else if (format === 'wav') args.push('-c:a', 'pcm_s16le');
  else if (format === 'm4a') args.push(...(p.audio.codec_name === 'aac' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']));
  else throw new EngineError(`Unsupported audio format ${format}`, 'BAD_OPTION');
  args.push(filePath(outPath));
  ctx.progress(0, 'Extracting audio');
  await runFfmpeg(ctx.tools, args, { signal: ctx.signal, duration: p.duration, onProgress: (f) => ctx.progress(f) });
}

const TEXT_SUB_CODECS = new Set(['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text']);

async function extractSubtitles(task: EngineTask, p: ProbeResult, ctx: EngineContext): Promise<void> {
  const subs = p.streams.filter((s) => s.codec_type === 'subtitle');
  const text = subs.filter((s) => TEXT_SUB_CODECS.has(s.codec_name ?? ''));
  if (!text.length) {
    throw new EngineError(
      subs.length
        ? 'Only image-based subtitle tracks (e.g. PGS/VobSub) were found; these cannot be converted to text.'
        : 'No subtitle tracks found',
      'NO_SUBTITLES'
    );
  }
  if (text.length < subs.length) ctx.warn(`${subs.length - text.length} image-based subtitle track(s) were skipped.`);
  if (text.some((s) => s.codec_name === 'ass' || s.codec_name === 'ssa')) ctx.warn('ASS/SSA styling is not preserved in SRT output.');
  for (let i = 0; i < text.length; i++) {
    throwIfAborted(ctx.signal);
    const s = text[i]!;
    const lang = (s.tags?.language ?? '').replace(/[^a-zA-Z-]/g, '').slice(0, 12);
    const label = text.length === 1 && !lang ? '' : `.${lang || `track${i + 1}`}`;
    const out = await ctx.outputs.file(task.outDir, `${task.stem}${label}`, 'srt');
    await runFfmpeg(
      ctx.tools,
      [...INPUT_GUARD, '-i', filePath(task.inputs[0]!), '-map', `0:${s.index}`, '-c:s', 'srt', '-f', 'srt', filePath(out.tmpPath)],
      { signal: ctx.signal }
    );
    await out.commit();
    ctx.progress((i + 1) / text.length);
  }
}

export async function writeInfo(task: EngineTask, p: ProbeResult, ctx: EngineContext): Promise<void> {
  const out = await ctx.outputs.file(task.outDir, task.stem, 'json');
  await fs.writeFile(out.tmpPath, JSON.stringify({ file: task.inputs[0], ...toMediaInfo(p) }, null, 2), 'utf8');
  await out.commit();
}

export async function runVideo(task: EngineTask, ctx: EngineContext): Promise<void> {
  const input = task.inputs[0]!;
  ctx.progress(null, 'Reading media');
  const p = await probe(ctx.tools, input, ctx.signal);
  throwIfAborted(ctx.signal);
  const { action, options } = task;
  if (action.id === 'media.inspect') return writeInfo(task, p, ctx);
  if (action.id === 'video.subtitles') return extractSubtitles(task, p, ctx);
  if (action.id === 'video.extract-audio') {
    const fmt = String(options.format ?? 'mp3');
    const out = await ctx.outputs.file(task.outDir, task.stem, fmt);
    await extractAudio(input, p, fmt, out.tmpPath, ctx);
    await out.commit();
    return;
  }
  if (action.id === 'video.convert' && options.format === 'gif') {
    const out = await ctx.outputs.file(task.outDir, task.stem, 'gif');
    await toGif(task, p, ctx, out.tmpPath);
    await out.commit();
    return;
  }
  const spec = action.output(extOf(input), options);
  if (spec.type !== 'file') throw new EngineError('Unexpected output type', 'INTERNAL');
  const out = await ctx.outputs.file(task.outDir, task.stem, spec.ext);
  await encodeVideo(task, p, ctx, spec.ext, out.tmpPath);
  await out.commit();
}

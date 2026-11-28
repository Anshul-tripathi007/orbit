import { extOf, normaliseExt } from '@shared/catalog';
import { EngineError, throwIfAborted, type EngineContext, type EngineTask } from '../types';
import { INPUT_GUARD, filePath, probe, runFfmpeg } from '../video/ffmpeg';

const LOSSY_DEFAULT_BITRATE: Record<string, string> = { mp3: '192k', m4a: '192k', aac: '192k', ogg: '', opus: '128k' };
const COMPRESS_BITRATE: Record<string, string> = { light: '192k', medium: '128k', strong: '96k' };

/** Codec arguments for a target audio format. `bitrate` 'auto' uses a sensible default. */
export function audioCodecArgs(format: string, bitrate: string | undefined, sourceCodec?: string): string[] {
  const br = bitrate && bitrate !== 'auto' ? bitrate : LOSSY_DEFAULT_BITRATE[format];
  switch (format) {
    case 'mp3':
      return bitrate && bitrate !== 'auto' ? ['-c:a', 'libmp3lame', '-b:a', bitrate] : ['-c:a', 'libmp3lame', '-q:a', '2'];
    case 'wav':
      return ['-c:a', 'pcm_s16le'];
    case 'flac':
      return ['-c:a', 'flac', '-compression_level', '8'];
    case 'm4a':
    case 'aac':
      if (sourceCodec === 'aac' && (!bitrate || bitrate === 'auto')) return ['-c:a', 'copy'];
      return ['-c:a', 'aac', '-b:a', br || '192k'];
    case 'ogg':
      return br ? ['-c:a', 'libvorbis', '-b:a', br] : ['-c:a', 'libvorbis', '-q:a', '5'];
    case 'opus':
      return ['-c:a', 'libopus', '-b:a', br || '128k', '-vbr', 'on'];
    default:
      throw new EngineError(`Unsupported audio format ${format}`, 'BAD_OPTION');
  }
}

export async function runAudio(task: EngineTask, ctx: EngineContext): Promise<void> {
  const input = task.inputs[0]!;
  ctx.progress(null, 'Reading audio');
  const p = await probe(ctx.tools, input, ctx.signal);
  throwIfAborted(ctx.signal);
  if (!p.audio) throw new EngineError('No audio stream found', 'NO_AUDIO');
  const spec = task.action.output(extOf(input), task.options);
  if (spec.type !== 'file') throw new EngineError('Unexpected output type', 'INTERNAL');
  const format = spec.ext;

  let codecArgs: string[];
  if (task.action.id === 'audio.compress') {
    const level = String(task.options.level ?? 'medium');
    codecArgs = format === 'flac' ? audioCodecArgs('flac', undefined) : audioCodecArgs(format, COMPRESS_BITRATE[level]);
    if (format !== normaliseExt(extOf(input))) ctx.warn(`Lossless input was compressed to ${format.toUpperCase()}.`);
  } else {
    codecArgs = audioCodecArgs(format, typeof task.options.bitrate === 'string' ? task.options.bitrate : undefined, p.audio.codec_name);
  }

  const args = [...INPUT_GUARD, '-i', filePath(input), '-map', '0:a:0'];
  // Keep embedded cover art where the target container supports it.
  const cover = p.streams.find((s) => s.disposition?.attached_pic);
  if (cover && (format === 'mp3' || format === 'm4a' || format === 'flac')) {
    args.push('-map', `0:${cover.index}`, '-c:v', format === 'm4a' ? 'copy' : 'mjpeg', '-disposition:v:0', 'attached_pic');
  } else {
    args.push('-vn');
  }
  args.push(...codecArgs, '-map_metadata', '0');
  if (format === 'mp3') args.push('-id3v2_version', '3');
  const out = await ctx.outputs.file(task.outDir, task.stem, format);
  args.push(filePath(out.tmpPath));
  ctx.progress(0, 'Encoding');
  try {
    await runFfmpeg(ctx.tools, args, { signal: ctx.signal, duration: p.duration, onProgress: (f) => ctx.progress(f) });
  } catch (e) {
    if (ctx.signal.aborted || !cover) throw e;
    // Some cover art cannot be carried over. Retry without it rather than failing the conversion.
    ctx.warn('Cover art could not be preserved.');
    const noCover = [...INPUT_GUARD, '-i', filePath(input), '-map', '0:a:0', '-vn', ...codecArgs, '-map_metadata', '0', filePath(out.tmpPath)];
    await runFfmpeg(ctx.tools, noCover, { signal: ctx.signal, duration: p.duration, onProgress: (f) => ctx.progress(f) });
  }
  await out.commit();
}

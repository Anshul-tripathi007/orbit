/**
 * FFmpeg / FFprobe process helpers.
 * - Arguments are always arrays (no shell), input/output paths are prefixed with "file:" so a
 *   filename can never be interpreted as a protocol, and inputs are restricted with
 *   -protocol_whitelist.
 * - Processes are killed when the job's AbortSignal fires.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import type { MediaInfo } from '@shared/ipc';
import { CancelledError, EngineError, type HwEncoders, type Tools } from '../types';

export function filePath(p: string): string {
  return `file:${p}`;
}

/** Options placed before every -i. */
export const INPUT_GUARD = ['-protocol_whitelist', 'file,pipe'];

interface RunOptions {
  signal?: AbortSignal;
  /** Total duration (seconds) used to turn out_time into a fraction. */
  duration?: number | null;
  onProgress?: (fraction: number) => void;
  timeoutMs?: number;
}

function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.killed) return;
  try {
    child.kill('SIGKILL');
  } catch {
    /* already gone */
  }
}

/** Runs ffmpeg with the given arguments. Rejects with the tail of stderr on failure. */
export function runFfmpeg(tools: Tools, args: string[], opts: RunOptions = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new CancelledError());
    const full = ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', '-progress', 'pipe:1', '-nostats', ...args];
    const child = spawn(tools.ffmpeg, full, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], shell: false });
    let stderr = '';
    let buf = '';
    const onAbort = () => killTree(child);
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = opts.timeoutMs ? setTimeout(() => killTree(child), opts.timeoutMs) : null;
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (opts.duration && opts.onProgress && line.startsWith('out_time_us=')) {
          const us = Number(line.slice(12));
          if (Number.isFinite(us) && us >= 0) opts.onProgress(Math.min(0.999, us / 1e6 / opts.duration));
        }
      }
    });
    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (c: string) => {
      stderr = (stderr + c).slice(-8000);
    });
    child.on('error', (err) => {
      opts.signal?.removeEventListener('abort', onAbort);
      if (timer) clearTimeout(timer);
      reject(new EngineError(`Could not start FFmpeg: ${err.message}`, 'FFMPEG_MISSING'));
    });
    child.on('close', (code) => {
      opts.signal?.removeEventListener('abort', onAbort);
      if (timer) clearTimeout(timer);
      if (opts.signal?.aborted) return reject(new CancelledError());
      if (code === 0) return resolve();
      const msg = stderr.trim().split('\n').slice(-4).join(' | ') || `FFmpeg exited with code ${code}`;
      reject(new EngineError(msg, 'FFMPEG_FAILED'));
    });
  });
}

/** Runs a command and collects stdout (bounded). */
export function capture(cmd: string, args: string[], opts: { signal?: AbortSignal; timeoutMs?: number; maxBytes?: number } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], shell: false });
    let stdout = '';
    let stderr = '';
    const max = opts.maxBytes ?? 16 * 1024 * 1024;
    const onAbort = () => killTree(child);
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => killTree(child), opts.timeoutMs ?? 60_000);
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (c: string) => {
      if (stdout.length < max) stdout += c;
    });
    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (c: string) => {
      stderr = (stderr + c).slice(-8000);
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      if (opts.signal?.aborted) return reject(new CancelledError());
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

interface ProbeStream {
  index: number;
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  channels?: number;
  sample_rate?: string;
  disposition?: Record<string, number>;
  tags?: Record<string, string>;
  side_data_list?: { rotation?: number }[];
}

export interface ProbeResult {
  duration: number | null;
  formatName: string;
  bitRate: number | null;
  size: number;
  streams: ProbeStream[];
  tags: Record<string, string>;
  video?: ProbeStream & { displayWidth: number; displayHeight: number; rotation: number };
  audio?: ProbeStream;
}

function fps(rate?: string): number | undefined {
  if (!rate) return undefined;
  const [n, d] = rate.split('/').map(Number);
  return n && d ? Math.round((n / d) * 100) / 100 : undefined;
}

export async function probe(tools: Tools, path: string, signal?: AbortSignal): Promise<ProbeResult> {
  const { code, stdout, stderr } = await capture(
    tools.ffprobe,
    ['-v', 'error', ...INPUT_GUARD, '-print_format', 'json', '-show_format', '-show_streams', filePath(path)],
    { signal, timeoutMs: 60_000 }
  ).catch((e: Error) => {
    if (e instanceof CancelledError) throw e;
    throw new EngineError(`Could not start FFprobe: ${e.message}`, 'FFMPEG_MISSING');
  });
  if (code !== 0) throw new EngineError(`Unreadable or corrupted media file: ${stderr.trim().split('\n').pop() ?? ''}`, 'BAD_INPUT');
  let json: { format?: { duration?: string; format_name?: string; bit_rate?: string; size?: string; tags?: Record<string, string> }; streams?: ProbeStream[] };
  try {
    json = JSON.parse(stdout);
  } catch {
    throw new EngineError('Could not read media information', 'BAD_INPUT');
  }
  const streams = json.streams ?? [];
  const duration = Number(json.format?.duration);
  const v = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const a = streams.find((s) => s.codec_type === 'audio');
  let video: ProbeResult['video'];
  if (v?.width && v?.height) {
    const rotTag = Number(v.tags?.rotate ?? 0);
    const rotSide = Number(v.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0);
    const rotation = ((Math.round(rotSide || rotTag) % 360) + 360) % 360;
    const swap = rotation === 90 || rotation === 270;
    video = { ...v, rotation, displayWidth: swap ? v.height : v.width, displayHeight: swap ? v.width : v.height };
  }
  return {
    duration: Number.isFinite(duration) && duration > 0 ? duration : null,
    formatName: json.format?.format_name ?? '',
    bitRate: json.format?.bit_rate ? Number(json.format.bit_rate) : null,
    size: Number(json.format?.size ?? 0),
    streams,
    tags: json.format?.tags ?? {},
    video,
    audio: a
  };
}

export function toMediaInfo(p: ProbeResult): MediaInfo {
  return {
    duration: p.duration,
    format: p.formatName,
    bitRate: p.bitRate,
    size: p.size,
    tags: p.tags,
    streams: p.streams.map((s) => ({
      index: s.index,
      type: s.codec_type ?? 'unknown',
      codec: s.codec_name ?? 'unknown',
      width: s.width,
      height: s.height,
      fps: s.codec_type === 'video' ? fps(s.avg_frame_rate || s.r_frame_rate) : undefined,
      channels: s.channels,
      sampleRate: s.sample_rate ? Number(s.sample_rate) : undefined,
      language: s.tags?.language,
      title: s.tags?.title
    }))
  };
}

// ───────────────────────────── encoder detection ─────────────────────────────

let encoderCache: Promise<Set<string>> | null = null;

export function listEncoders(tools: Tools): Promise<Set<string>> {
  if (!encoderCache) {
    encoderCache = capture(tools.ffmpeg, ['-hide_banner', '-encoders'], { timeoutMs: 20_000 })
      .then(({ stdout }) => {
        const set = new Set<string>();
        for (const line of stdout.split('\n')) {
          const m = /^\s*[VAS][.A-Z]{5}\s+(\S+)/.exec(line);
          if (m) set.add(m[1]!);
        }
        return set;
      })
      .catch(() => new Set<string>());
  }
  return encoderCache;
}

export async function ffmpegVersion(tools: Tools): Promise<string | null> {
  try {
    const { stdout } = await capture(tools.ffmpeg, ['-hide_banner', '-version'], { timeoutMs: 10_000 });
    return /ffmpeg version (\S+)/.exec(stdout)?.[1] ?? null;
  } catch {
    return null;
  }
}

const HW_CANDIDATES: Record<string, { h264: string[]; hevc: string[] }> = {
  darwin: { h264: ['h264_videotoolbox'], hevc: ['hevc_videotoolbox'] },
  win32: { h264: ['h264_nvenc', 'h264_qsv', 'h264_amf'], hevc: ['hevc_nvenc', 'hevc_qsv', 'hevc_amf'] },
  linux: { h264: ['h264_nvenc', 'h264_vaapi'], hevc: ['hevc_nvenc'] }
};

/** An encoder is only "available" if it is compiled in AND a tiny test encode succeeds on this machine. */
async function testEncoder(tools: Tools, encoder: string): Promise<boolean> {
  try {
    const { code } = await capture(
      tools.ffmpeg,
      ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=256x256:d=0.2:r=25', '-c:v', encoder, '-frames:v', '5', '-f', 'null', '-'],
      { timeoutMs: 15_000 }
    );
    return code === 0;
  } catch {
    return false;
  }
}

let hwCache: Promise<HwEncoders> | null = null;

export function detectHardwareEncoders(tools: Tools, platform: string = process.platform): Promise<HwEncoders> {
  if (!hwCache) {
    hwCache = (async () => {
      const compiled = await listEncoders(tools);
      const c = HW_CANDIDATES[platform] ?? { h264: [], hevc: [] };
      const h264: string[] = [];
      for (const e of c.h264) if (compiled.has(e) && (await testEncoder(tools, e))) h264.push(e);
      const hevc: string[] = [];
      for (const e of c.hevc) if (compiled.has(e) && (await testEncoder(tools, e))) hevc.push(e);
      return { h264, hevc };
    })();
  }
  return hwCache;
}

/** Test hook. */
export function resetFfmpegCaches(): void {
  encoderCache = null;
  hwCache = null;
}

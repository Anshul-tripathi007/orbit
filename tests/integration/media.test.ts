import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { join } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { tempDir, runAction, findTools } from '../helpers/env';
import { makeVideo, makeAudio, writeText, SAMPLE_SRT } from '../helpers/fixtures';
import { probe, listEncoders } from '../../src/main/engines/video/ffmpeg';
import { canCopyAudio, canCopyVideo, h264Args } from '../../src/main/engines/video';

const tools = findTools();
const d = tools ? describe : describe.skip;
if (!tools) console.warn('FFmpeg binaries missing: run `npm run binaries`. Media tests are SKIPPED.');

d('video engine', () => {
  let t: ReturnType<typeof tempDir>;
  let mp4: string;
  let portrait: string;
  let mkvSubs: string;
  let silent: string;

  beforeAll(() => {
    t = tempDir('video');
    mp4 = makeVideo(tools!, join(t.dir, 'clip.mp4'), { seconds: 1, w: 320, h: 240 });
    portrait = makeVideo(tools!, join(t.dir, 'portrait clip.mp4'), { seconds: 1, w: 480, h: 854 });
    const srt = writeText(t.dir, 'subs.srt', SAMPLE_SRT);
    mkvSubs = makeVideo(tools!, join(t.dir, 'with subs.mkv'), { seconds: 1, subs: srt });
    silent = makeVideo(tools!, join(t.dir, 'silent.mp4'), { seconds: 1, audio: false });
  });
  afterAll(() => t?.cleanup());

  it('probes duration and streams', async () => {
    const p = await probe(tools!, mp4);
    expect(p.duration).toBeGreaterThan(0.9);
    expect(p.video?.codec_name).toBe('h264');
    expect(p.audio?.codec_name).toBe('aac');
  });

  it('remuxes MP4 → MOV/MKV without re-encoding', async () => {
    for (const format of ['mov', 'mkv']) {
      const r = await runAction('video.convert', [mp4], t.dir, { format });
      const p = await probe(tools!, r.outputs[0]!);
      expect(p.video?.codec_name).toBe('h264');
    }
  });

  it('re-encodes to WEBM (VP9 + Opus)', async () => {
    const r = await runAction('video.convert', [mp4], t.dir, { format: 'webm' });
    const p = await probe(tools!, r.outputs[0]!);
    expect(p.video?.codec_name).toBe('vp9');
    expect(p.audio?.codec_name).toBe('opus');
  });

  it('converts to AVI', async () => {
    const r = await runAction('video.convert', [mp4], t.dir, { format: 'avi' });
    expect((await probe(tools!, r.outputs[0]!)).video).toBeDefined();
  });

  it('makes an animated GIF', async () => {
    const r = await runAction('video.convert', [mp4], t.dir, { format: 'gif' });
    expect(readFileSync(r.outputs[0]!).subarray(0, 3).toString()).toBe('GIF');
  });

  for (const format of ['mp3', 'wav', 'm4a']) {
    it(`extracts audio to ${format}`, async () => {
      const r = await runAction('video.extract-audio', [mp4], t.dir, { format });
      const p = await probe(tools!, r.outputs[0]!);
      expect(p.audio).toBeDefined();
      expect(p.video).toBeUndefined();
    });
  }

  it('fails clearly when extracting audio from a silent video', async () => {
    await expect(runAction('video.extract-audio', [silent], t.dir, { format: 'mp3' })).rejects.toThrow(/no audio/i);
  });

  it('removes audio by stream copy', async () => {
    const r = await runAction('video.remove-audio', [mp4], t.dir);
    const p = await probe(tools!, r.outputs[0]!);
    expect(p.audio).toBeUndefined();
    expect(p.video?.codec_name).toBe('h264');
  });

  it('resize refuses to upscale', async () => {
    await expect(runAction('video.resize', [mp4], t.dir, { preset: '720p' })).rejects.toThrow(/Nothing to do/);
  });

  it('resizes a portrait video by its short side', async () => {
    const r = await runAction('video.resize', [portrait], t.dir, { preset: '360p' });
    const p = await probe(tools!, r.outputs[0]!);
    expect(p.video!.width).toBe(360);
    expect(p.video!.height).toBeGreaterThan(600);
  });

  it('crops to 1:1 and 9:16', async () => {
    const sq = await runAction('video.crop', [mp4], t.dir, { ratio: '1:1' });
    const p = await probe(tools!, sq.outputs[0]!);
    expect([p.video!.width, p.video!.height]).toEqual([240, 240]);
    const tall = await runAction('video.crop', [mp4], t.dir, { ratio: '9:16' });
    const q = await probe(tools!, tall.outputs[0]!);
    expect(q.video!.height).toBe(240);
  });

  for (const background of ['blur', 'black', 'custom']) {
    it(`fits into 9:16 with ${background}`, async () => {
      const r = await runAction('video.fit', [mp4], t.dir, { ratio: '9:16', background, color: '#112233' });
      const p = await probe(tools!, r.outputs[0]!);
      expect(p.video!.width).toBe(320);
      expect(p.video!.height).toBe(568);
    });
  }

  it('compresses (strong)', async () => {
    const r = await runAction('video.compress', [mp4], t.dir, { level: 'strong' });
    expect(r.outputs[0]).toMatch(/-compressed\.mp4$/);
  });

  it('extracts text subtitles to SRT', async () => {
    const r = await runAction('video.subtitles', [mkvSubs], t.dir);
    expect(r.outputs.length).toBe(1);
    expect(readFileSync(r.outputs[0]!, 'utf8')).toContain('Second line');
  });

  it('writes media info JSON', async () => {
    const r = await runAction('media.inspect', [mp4], t.dir);
    const info = JSON.parse(readFileSync(r.outputs[0]!, 'utf8'));
    expect(info.streams.length).toBe(2);
  });

  it('handles Unicode and spaces in paths', async () => {
    const odd = makeVideo(tools!, join(t.dir, 'vidéo 日本 – test.mp4'), { seconds: 1 });
    const r = await runAction('video.convert', [odd], t.dir, { format: 'mkv' });
    expect(r.outputs[0]).toContain('vidéo 日本 – test');
  });

  it('cancels and leaves no partial output', async () => {
    const long = makeVideo(tools!, join(t.dir, 'long.mp4'), { seconds: 20, w: 1280, h: 720 });
    const ac = new AbortController();
    const p = runAction('video.convert', [long], t.dir, { format: 'webm' }, {}, { signal: ac.signal });
    setTimeout(() => ac.abort(), 400);
    await expect(p).rejects.toThrow(/Cancel/);
    expect(readdirSync(t.dir).some((f) => f.startsWith('.orbit-tmp-'))).toBe(false);
    expect(readdirSync(t.dir).some((f) => f === 'long.webm')).toBe(false);
  });

  it('lists compiled encoders', async () => {
    const enc = await listEncoders(tools!);
    expect(enc.has('libx264')).toBe(true);
  });
});

d('audio engine', () => {
  let a: ReturnType<typeof tempDir>;
  let wav: string;
  let mp3: string;
  beforeAll(() => {
    a = tempDir('audio');
    wav = makeAudio(tools!, join(a.dir, 'tone.wav'), 2);
    mp3 = makeAudio(tools!, join(a.dir, 'tone.mp3'), 2, ['-c:a', 'libmp3lame', '-b:a', '320k']);
  });
  afterAll(() => a?.cleanup());

  for (const format of ['mp3', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wav']) {
    it(`WAV → ${format}`, async () => {
      const r = await runAction('audio.convert', [wav], a.dir, { format });
      const p = await probe(tools!, r.outputs[0]!);
      expect(p.audio).toBeDefined();
      expect(p.duration).toBeGreaterThan(1.5);
    });
  }

  it('applies a selected bitrate', async () => {
    const r = await runAction('audio.convert', [wav], a.dir, { format: 'mp3', bitrate: '128k' });
    const p = await probe(tools!, r.outputs[0]!);
    expect(Number(p.bitRate)).toBeLessThan(160_000);
  });

  it('preserves metadata tags', async () => {
    const r = await runAction('audio.convert', [mp3], a.dir, { format: 'm4a' });
    const p = await probe(tools!, r.outputs[0]!);
    expect(p.tags.title ?? p.tags.TITLE).toBe('Orbit Tone');
  });

  it('compresses MP3 (strong)', async () => {
    const r = await runAction('audio.compress', [mp3], a.dir, { level: 'strong' });
    expect(r.outputs[0]).toMatch(/-compressed\.mp3$/);
  });

  it('compresses lossless WAV to M4A (medium)', async () => {
    const r = await runAction('audio.compress', [wav], a.dir, { level: 'medium' });
    expect(r.outputs[0]).toMatch(/\.m4a$/);
  });

  it('rejects a corrupted audio file', async () => {
    const bad = writeText(a.dir, 'broken.mp3', 'this is not audio');
    await expect(runAction('audio.convert', [bad], a.dir, { format: 'wav' })).rejects.toThrow(/corrupted|Unreadable/i);
  });
});

describe('container rules', () => {
  it('copy compatibility tables', () => {
    expect(canCopyVideo('mp4', 'h264')).toBe(true);
    expect(canCopyVideo('webm', 'h264')).toBe(false);
    expect(canCopyAudio('webm', 'opus')).toBe(true);
    expect(canCopyAudio('mp4', 'opus')).toBe(false);
  });
  it('maps CRF to hardware encoder quality parameters', () => {
    expect(h264Args('h264_videotoolbox', 23)).toContain('-q:v');
    expect(h264Args('h264_nvenc', 23)).toEqual(expect.arrayContaining(['-cq', '23']));
    expect(h264Args('libx264', 23)).toEqual(expect.arrayContaining(['-crf', '23']));
  });
});

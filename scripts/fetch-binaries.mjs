#!/usr/bin/env node
// Downloads the FFmpeg + FFprobe binaries Orbit bundles for a target platform/arch.
// Source: https://github.com/eugeneware/ffmpeg-static releases (GPL-3.0 static builds).
// Usage: node scripts/fetch-binaries.mjs [--platform darwin|win32] [--arch arm64|x64] [--force]
import { createWriteStream, existsSync, mkdirSync, chmodSync, renameSync, rmSync, statSync, readFileSync } from 'node:fs';
import { createGunzip } from 'node:zlib';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const RELEASE = 'b6.1.1';
const BASE = `https://github.com/eugeneware/ffmpeg-static/releases/download/${RELEASE}`;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const platform = opt('platform', process.platform);
const arch = opt('arch', process.arch);
const force = args.includes('--force');

// FFmpeg static builds are not published for win32-arm64. Windows 11 on ARM runs the
// x64 build through its built-in x64 emulation, so the x64 binary is bundled there.
const sourceArch = platform === 'win32' && arch === 'arm64' ? 'x64' : arch;
const supported = new Set(['darwin-arm64', 'darwin-x64', 'win32-x64']);
if (!supported.has(`${platform}-${sourceArch}`)) {
  console.error(`Unsupported target ${platform}-${arch}`);
  process.exit(1);
}

const osName = platform === 'darwin' ? 'mac' : 'win';
const outDir = join(root, 'resources', 'binaries', `${osName}-${arch}`);
mkdirSync(outDir, { recursive: true });
const ext = platform === 'win32' ? '.exe' : '';

async function fetchOne(asset, target, gz) {
  if (!force && existsSync(target) && statSync(target).size > 0) {
    console.log(`cached  ${target}`);
    return;
  }
  const url = `${BASE}/${asset}${gz ? '.gz' : ''}`;
  console.log(`fetch   ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`Download failed ${res.status} ${url}`);
  const tmp = `${target}.part`;
  rmSync(tmp, { force: true });
  const body = Readable.fromWeb(res.body);
  if (gz) await pipeline(body, createGunzip(), createWriteStream(tmp));
  else await pipeline(body, createWriteStream(tmp));
  renameSync(tmp, target);
  if (platform !== 'win32') chmodSync(target, 0o755);
  const sha = createHash('sha256').update(readFileSync(target)).digest('hex');
  console.log(`saved   ${target}  sha256=${sha}`);
}

const key = `${platform}-${sourceArch}`;
await fetchOne(`ffmpeg-${key}`, join(outDir, `ffmpeg${ext}`), true);
await fetchOne(`ffprobe-${key}`, join(outDir, `ffprobe${ext}`), true);
await fetchOne(`${key}.LICENSE`, join(outDir, 'FFMPEG_LICENSE.txt'), false);
await fetchOne(`${key}.README`, join(outDir, 'FFMPEG_README.txt'), false);

import { app } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { FALLBACK_OUTPUT_DIRNAME } from '@shared/constants';
import type { Tools } from './engines/types';

const exe = process.platform === 'win32' ? '.exe' : '';
const osName = process.platform === 'darwin' ? 'mac' : 'win';

/** Location of bundled FFmpeg/FFprobe (packaged: Resources/binaries, dev: resources/binaries/<os>-<arch>). */
export function toolPaths(): Tools {
  const dir = app.isPackaged
    ? join(process.resourcesPath, 'binaries')
    : join(app.getAppPath(), 'resources', 'binaries', `${osName}-${process.arch}`);
  return { ffmpeg: join(dir, `ffmpeg${exe}`), ffprobe: join(dir, `ffprobe${exe}`) };
}

export function toolsAvailable(t: Tools): boolean {
  return existsSync(t.ffmpeg) && existsSync(t.ffprobe);
}

/** Native helper scripts and templates (packaged: Resources/native). */
export function nativeDir(): string {
  return app.isPackaged ? join(process.resourcesPath, 'native') : join(app.getAppPath(), 'native', process.platform === 'darwin' ? 'macos' : 'windows');
}

export function assetPath(...p: string[]): string {
  return app.isPackaged ? join(process.resourcesPath, 'assets', ...p) : join(app.getAppPath(), 'assets', ...p);
}

export function dataDir(): string {
  return app.getPath('userData');
}

export function fallbackOutputDir(): string {
  return join(app.getPath('documents'), FALLBACK_OUTPUT_DIRNAME);
}

export function tempRoot(): string {
  return join(app.getPath('temp'), 'Orbit');
}

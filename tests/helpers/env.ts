/** Shared test utilities: temp folders, an engine context, and FFmpeg binary discovery. */
import { mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { defaultSettings } from '@shared/validation';
import { getAction } from '@shared/catalog';
import type { ActionOptions, Settings } from '@shared/types';
import { OutputAllocator, stemOf } from '../../src/main/jobs/output';
import { runEngine } from '../../src/main/engines';
import type { EngineContext, Tools } from '../../src/main/engines/types';
import { parseActionOptions } from '@shared/validation';

export const ROOT = resolve(__dirname, '..', '..');

export function tempDir(label = 'orbit'): { dir: string; cleanup(): void } {
  const base = join(ROOT, 'tests', '.tmp');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, `${label}-`));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export function systemTempDir(label = 'orbit'): { dir: string; cleanup(): void } {
  const dir = mkdtempSync(join(tmpdir(), `${label}-`));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export function findTools(): Tools | null {
  const os = process.platform === 'darwin' ? 'mac' : 'win';
  const ext = process.platform === 'win32' ? '.exe' : '';
  const dir = join(ROOT, 'resources', 'binaries', `${os}-${process.arch}`);
  const ffmpeg = join(dir, `ffmpeg${ext}`);
  const ffprobe = join(dir, `ffprobe${ext}`);
  return existsSync(ffmpeg) && existsSync(ffprobe) ? { ffmpeg, ffprobe } : null;
}

export interface RunResult {
  outputs: string[];
  warnings: string[];
  progress: number[];
}

/** Runs one engine action exactly the way the job queue does, minus the queue. */
export async function runAction(
  actionId: string,
  inputs: string[],
  outDir: string,
  options: ActionOptions = {},
  overrides: Partial<Settings> = {},
  extra: Partial<EngineContext> = {}
): Promise<RunResult> {
  const action = getAction(actionId);
  if (!action) throw new Error(`unknown action ${actionId}`);
  const parsed = parseActionOptions(actionId, options);
  const outputs = new OutputAllocator();
  const warnings: string[] = [];
  const progress: number[] = [];
  const scratch = mkdtempSync(join(tmpdir(), 'orbit-scratch-'));
  const ctx: EngineContext = {
    signal: new AbortController().signal,
    settings: { ...defaultSettings(process.platform), ...overrides },
    tools: findTools() ?? { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' },
    hw: null,
    render: null,
    outputs,
    scratchDir: scratch,
    progress: (f) => {
      if (f !== null) progress.push(f);
    },
    warn: (m) => warnings.push(m),
    ...extra
  };
  const stem = action.mode === 'combine' && inputs.length > 1 ? 'Combined' : stemOf(inputs[0]!) + action.suffix(parsed);
  try {
    await runEngine({ action, options: parsed, inputs, outDir, stem }, ctx);
    return { outputs: outputs.outputs(), warnings, progress };
  } catch (e) {
    await outputs.discardCommitted();
    throw e;
  } finally {
    await outputs.cleanup();
    rmSync(scratch, { recursive: true, force: true });
  }
}

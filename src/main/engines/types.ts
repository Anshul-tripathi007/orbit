import type { ActionDef } from '@shared/catalog';
import type { ActionOptions, Settings } from '@shared/types';
import type { OutputAllocator } from '../jobs/output';

export interface Tools {
  ffmpeg: string;
  ffprobe: string;
}

export interface HwEncoders {
  /** Hardware H.264 encoders that passed a test encode, in preference order. */
  h264: string[];
  hevc: string[];
}

/** Rendering services that need Chromium (provided by the Electron main process). */
export interface RenderHost {
  htmlToPdf(htmlPath: string, opts: { pageSize: 'A4' | 'Letter'; title: string; signal: AbortSignal }): Promise<Buffer>;
  rasterizePdf(
    data: Uint8Array,
    opts: { pages: number[] | null; dpi: number; signal: AbortSignal },
    onPage: (page: { page: number; total: number; png: Buffer }) => Promise<void>
  ): Promise<number>;
  pdfPageCount(data: Uint8Array, signal: AbortSignal): Promise<number>;
}

export interface EngineContext {
  signal: AbortSignal;
  settings: Settings;
  tools: Tools;
  hw: HwEncoders | null;
  render: RenderHost | null;
  outputs: OutputAllocator;
  /** Private scratch folder for this job (deleted afterwards). */
  scratchDir: string;
  progress(fraction: number | null, stage?: string): void;
  warn(message: string): void;
}

export interface EngineTask {
  action: ActionDef;
  options: ActionOptions;
  inputs: string[];
  /** Folder where outputs must be committed. */
  outDir: string;
  /** Output stem chosen by the planner (without extension). */
  stem: string;
}

export type EngineRun = (task: EngineTask, ctx: EngineContext) => Promise<void>;

export class EngineError extends Error {
  constructor(
    message: string,
    public readonly code: string = 'ENGINE_ERROR'
  ) {
    super(message);
    this.name = 'EngineError';
  }
}

export class CancelledError extends Error {
  constructor() {
    super('Cancelled');
    this.name = 'CancelledError';
  }
}

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new CancelledError();
}

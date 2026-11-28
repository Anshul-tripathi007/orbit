import type { ActionOptions, Settings } from '@shared/types';

export interface PureReporter {
  progress(fraction: number): void;
  warn(message: string): void;
}

/** A CPU-bound, dependency-free job that may run in a worker thread. */
export interface PureJob {
  actionId: string;
  options: ActionOptions;
  inputs: string[];
  /** Temp file (or temp folder for folder outputs) allocated by the main process. */
  target: string;
  stem: string;
  settings: Pick<Settings, 'paperSize'>;
}

export type WorkerMessage =
  | { type: 'progress'; fraction: number }
  | { type: 'warn'; message: string }
  | { type: 'done' }
  | { type: 'error'; message: string; code?: string };

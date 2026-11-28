/** Dispatcher for CPU-bound, pure-JS actions. Runs inline (tests) or inside a worker thread (app). */
import { EngineError } from './types';
import type { PureJob, PureReporter } from './pure-types';
import { mergePdfs, splitPdf } from './pdf/ops';
import { convertDataFile } from './data';
import { convertSubtitleFile } from './subtitle';
import { stemOf } from '../jobs/output';

export const PURE_ACTIONS = new Set(['pdf.merge', 'pdf.split', 'data.convert', 'subtitle.convert']);

export async function runPure(job: PureJob, r: PureReporter): Promise<void> {
  switch (job.actionId) {
    case 'pdf.merge':
      return mergePdfs(job.inputs, job.target, r);
    case 'pdf.split':
      return splitPdf(job.inputs[0]!, job.target, stemOf(job.inputs[0]!), r);
    case 'data.convert':
      return convertDataFile(job.inputs[0]!, String(job.options.format ?? 'json'), job.target, r);
    case 'subtitle.convert':
      return convertSubtitleFile(job.inputs[0]!, String(job.options.format ?? 'srt'), job.target, r);
    default:
      throw new EngineError(`Action ${job.actionId} cannot run in the worker`, 'INTERNAL');
  }
}

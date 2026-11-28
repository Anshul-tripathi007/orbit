/** Worker-thread entry for pure engine jobs. Communicates only through structured messages. */
import { parentPort, workerData } from 'node:worker_threads';
import { runPure } from './pure';
import type { PureJob, WorkerMessage } from './pure-types';

const post = (m: WorkerMessage) => parentPort?.postMessage(m);
const job = workerData as PureJob;

runPure(job, {
  progress: (fraction) => post({ type: 'progress', fraction }),
  warn: (message) => post({ type: 'warn', message })
})
  .then(() => post({ type: 'done' }))
  .catch((e: Error & { code?: string }) => post({ type: 'error', message: e.message || String(e), code: e.code }));

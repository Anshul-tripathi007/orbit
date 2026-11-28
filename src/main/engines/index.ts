/** Engine dispatch. Heavy engines are imported lazily so idle memory stays low. */
import type { EngineContext, EngineTask } from './types';
import { EngineError } from './types';
import { PURE_ACTIONS } from './pure';
import type { PureJob } from './pure-types';

/** Runs a pure job. The app passes a worker launcher; tests run it inline. */
export type PureRunner = (job: PureJob, ctx: EngineContext) => Promise<void>;

export const inlinePureRunner: PureRunner = async (job, ctx) => {
  const { runPure } = await import('./pure');
  await runPure(job, { progress: (f) => ctx.progress(f), warn: (m) => ctx.warn(m) });
};

export async function runEngine(task: EngineTask, ctx: EngineContext, pure: PureRunner = inlinePureRunner): Promise<void> {
  const { action } = task;
  if (PURE_ACTIONS.has(action.id)) {
    const spec = action.output(task.inputs[0]?.split('.').pop()?.toLowerCase() ?? '', task.options);
    const job: Omit<PureJob, 'target'> = {
      actionId: action.id,
      options: task.options,
      inputs: task.inputs,
      stem: task.stem,
      settings: { paperSize: ctx.settings.paperSize }
    };
    if (spec.type === 'folder') {
      const folder = await ctx.outputs.folder(task.outDir, task.stem);
      await pure({ ...job, target: folder.tmpPath }, ctx);
      await folder.commit();
    } else {
      const ext = spec.ext;
      const out = await ctx.outputs.file(task.outDir, task.stem, ext);
      await pure({ ...job, target: out.tmpPath }, ctx);
      await out.commit();
    }
    return;
  }
  switch (action.engine) {
    case 'image':
      return (await import('./image')).runImage(task, ctx);
    case 'video':
      return (await import('./video')).runVideo(task, ctx);
    case 'audio':
      return (await import('./audio')).runAudio(task, ctx);
    case 'pdf':
      return (await import('./pdf')).runPdfRender(task, ctx);
    case 'document':
      return (await import('./document')).runDocument(task, ctx);
    case 'archive':
      return (await import('./archive')).runArchive(task, ctx);
    default:
      throw new EngineError(`No engine for ${action.id}`, 'INTERNAL');
  }
}

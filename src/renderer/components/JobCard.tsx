import type { JobSnapshot } from '@shared/types';
import { Icon } from './Icon';
import { formatBytes, formatDuration, percentSaved } from '../lib/format';

const STATUS_LABEL: Record<JobSnapshot['status'], string> = {
  queued: 'Waiting…',
  running: 'Converting',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
  ineffective: 'Not smaller'
};

export function ProgressBar({ value, tone = 'accent' }: { value: number | null; tone?: 'accent' | 'success' | 'danger' }) {
  const color = tone === 'success' ? 'bg-success' : tone === 'danger' ? 'bg-danger' : 'bg-accent';
  return (
    <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={value === null ? undefined : Math.round(value * 100)}>
      {value === null ? (
        <div className={`progress-indeterminate absolute inset-y-0 w-2/5 rounded-full ${color}`} />
      ) : (
        <div className={`h-full rounded-full ${color} transition-[width] duration-200`} style={{ width: `${Math.max(2, value * 100)}%` }} />
      )}
    </div>
  );
}

export function JobCard({ job, compact = false }: { job: JobSnapshot; compact?: boolean }) {
  const active = job.status === 'running' || job.status === 'queued';
  const saved = percentSaved(job.inputSize, job.outputSize);
  const out = job.outputs[0];
  const tone = job.status === 'done' ? 'success' : job.status === 'failed' ? 'danger' : 'accent';
  const statusIcon = job.status === 'done' ? 'check' : job.status === 'failed' || job.status === 'ineffective' ? 'alert' : job.status === 'cancelled' ? 'x' : 'convert';
  const iconTone =
    job.status === 'done' ? 'text-success bg-success-soft' : job.status === 'failed' ? 'text-danger bg-danger-soft' : job.status === 'ineffective' ? 'text-warn bg-warn-soft' : 'text-accent-text bg-accent-soft';
  return (
    <div className={`animate-fade-up rounded-xl border border-border bg-surface ${compact ? 'p-3' : 'p-3.5'} shadow-[var(--shadow-card)]`}>
      <div className="flex items-start gap-3">
        <div className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${iconTone}`}>
          <Icon name={statusIcon} size={16} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <div className="truncate font-medium" title={job.inputs.join('\n')}>{job.displayName}</div>
            <div className="shrink-0 text-[11px] text-muted">
              {job.status === 'running' && job.progress !== null ? `${Math.round(job.progress * 100)}%` : STATUS_LABEL[job.status]}
            </div>
          </div>
          <div className="truncate text-[12px] text-muted">
            {job.actionLabel}
            {job.stage && active ? ` · ${job.stage}` : ''}
            {job.status === 'done' && job.outputSize > 0 ? ` · ${formatBytes(job.inputSize)} → ${formatBytes(job.outputSize)}${saved !== null && saved > 0 ? ` (−${saved}%)` : ''}` : ''}
            {job.status === 'done' && job.startedAt && job.finishedAt ? ` · ${formatDuration(job.finishedAt - job.startedAt)}` : ''}
          </div>
          {active && (
            <div className="mt-2">
              <ProgressBar value={job.status === 'queued' ? 0 : job.progress} tone={tone} />
            </div>
          )}
          {job.error && <div className={`mt-1.5 text-[12px] ${job.status === 'ineffective' ? 'text-warn' : 'text-danger'} line-clamp-3 select-text`}>{job.error}</div>}
          {job.warnings.length > 0 && job.status === 'done' && (
            <div className="mt-1.5 text-[11.5px] text-warn line-clamp-2" title={job.warnings.join('\n')}>{job.warnings[0]}{job.warnings.length > 1 ? ` (+${job.warnings.length - 1} more)` : ''}</div>
          )}
          <div className="mt-2 flex flex-wrap gap-1.5">
            {active && (
              <button className="btn-ghost" onClick={() => void window.orbit.cancelJob(job.id)}>
                <Icon name="x" size={13} /> Cancel
              </button>
            )}
            {job.status === 'done' && out && (
              <>
                <button className="btn-ghost" onClick={() => void window.orbit.openPath(out)}>
                  <Icon name="open" size={13} /> Open
                </button>
                <button className="btn-ghost" onClick={() => void window.orbit.revealPath(out)}>
                  <Icon name="reveal" size={13} /> {window.orbit.platform === 'darwin' ? 'Show in Finder' : 'Show in Explorer'}
                </button>
              </>
            )}
            {!active && (
              <button className="btn-ghost ml-auto" onClick={() => void window.orbit.dismissJob(job.id)} aria-label="Dismiss">
                Dismiss
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

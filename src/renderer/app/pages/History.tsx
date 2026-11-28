import { useState } from 'react';
import type { HistoryEntry } from '@shared/types';
import { Icon } from '../../components/Icon';
import { Empty, PageHeader } from '../../components/controls';
import { formatBytes, formatDate, percentSaved } from '../../lib/format';
import { useStore } from '../store';

const STATUS: Record<HistoryEntry['status'], { label: string; cls: string }> = {
  done: { label: 'Done', cls: 'bg-success-soft text-success' },
  failed: { label: 'Failed', cls: 'bg-danger-soft text-danger' },
  cancelled: { label: 'Cancelled', cls: 'bg-surface-2 text-muted' },
  ineffective: { label: 'Not smaller', cls: 'bg-warn-soft text-warn' },
  queued: { label: 'Queued', cls: 'bg-surface-2 text-muted' },
  running: { label: 'Running', cls: 'bg-accent-soft text-accent-text' }
};

export function History() {
  const { history, setError } = useStore();
  const [confirmClear, setConfirmClear] = useState(false);
  const [filter, setFilter] = useState('');
  const shown = history.filter((h) => !filter || h.fileName.toLowerCase().includes(filter.toLowerCase()) || h.actionLabel.toLowerCase().includes(filter.toLowerCase()));
  const reveal = window.orbit.platform === 'darwin' ? 'Show in Finder' : 'Show in Explorer';

  return (
    <>
      <PageHeader
        title="History"
        subtitle="Removing entries never deletes your converted files."
        actions={
          history.length > 0 &&
          (confirmClear ? (
            <>
              <button className="btn-secondary" onClick={() => setConfirmClear(false)}>Keep</button>
              <button
                className="btn-danger"
                onClick={async () => {
                  await window.orbit.clearHistory();
                  setConfirmClear(false);
                }}
              >
                Clear all history
              </button>
            </>
          ) : (
            <button className="btn-secondary" onClick={() => setConfirmClear(true)}>
              <Icon name="trash" size={14} /> Clear history
            </button>
          ))
        }
      />
      {history.length > 0 && (
        <input className="field mb-4 max-w-xs" placeholder="Filter by name or action" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter history" />
      )}
      <div className="card overflow-hidden">
        {shown.length === 0 ? (
          <Empty icon={<Icon name="history" size={20} />} title={history.length ? 'No matches' : 'No conversions yet'}>
            Conversions you run from the ring, the app or watch folders are listed here.
          </Empty>
        ) : (
          <table className="w-full text-left text-[12.5px]">
            <thead className="border-b border-border bg-surface-2 text-[11px] uppercase tracking-wider text-faint">
              <tr>
                <th className="px-4 py-2 font-semibold">File</th>
                <th className="px-2 py-2 font-semibold">From → To</th>
                <th className="px-2 py-2 text-right font-semibold">Size</th>
                <th className="px-2 py-2 font-semibold">Date</th>
                <th className="px-2 py-2 font-semibold">Status</th>
                <th className="w-[148px]" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {shown.map((h) => {
                const saved = percentSaved(h.inputSize, h.outputSize);
                const out = h.outputs[0];
                return (
                  <tr key={h.id} className="group">
                    <td className="max-w-0 px-4 py-2.5">
                      <div className="truncate font-medium" title={h.inputs.join('\n')}>{h.fileName}</div>
                      <div className="truncate text-[11px] text-faint" title={h.error}>{h.error ?? h.actionLabel}</div>
                    </td>
                    <td className="whitespace-nowrap px-2 py-2.5">
                      <span className="chip">{h.fromFormat}</span> <span className="text-faint">→</span> <span className="chip">{h.toFormat || '—'}</span>
                    </td>
                    <td className="whitespace-nowrap px-2 py-2.5 text-right text-muted">
                      {formatBytes(h.inputSize)}
                      {h.outputSize > 0 && (
                        <>
                          {' → '}
                          {formatBytes(h.outputSize)}
                          {saved !== null && saved > 0 && <span className="ml-1 text-success">−{saved}%</span>}
                        </>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2.5 text-muted">{formatDate(h.date)}</td>
                    <td className="px-2 py-2.5">
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS[h.status].cls}`}>{STATUS[h.status].label}</span>
                    </td>
                    <td className="px-2 py-2.5">
                      <div className="flex justify-end gap-0.5 opacity-70 group-hover:opacity-100">
                        {out && (
                          <>
                            <button className="btn-ghost" title="Open result" aria-label="Open result" onClick={() => void window.orbit.openPath(out)}>
                              <Icon name="open" size={14} />
                            </button>
                            <button className="btn-ghost" title={reveal} aria-label={reveal} onClick={() => void window.orbit.revealPath(out)}>
                              <Icon name="reveal" size={14} />
                            </button>
                          </>
                        )}
                        <button
                          className="btn-ghost"
                          title="Repeat conversion"
                          aria-label="Repeat conversion"
                          onClick={async () => {
                            try {
                              await window.orbit.repeatHistory(h.id);
                            } catch (e) {
                              setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
                            }
                          }}
                        >
                          <Icon name="repeat" size={14} />
                        </button>
                        <button className="btn-ghost" title="Remove entry" aria-label="Remove history entry" onClick={() => void window.orbit.removeHistory(h.id)}>
                          <Icon name="x" size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

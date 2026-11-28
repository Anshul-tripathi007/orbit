import { useEffect, useMemo, useState } from 'react';
import { buildRing, getAction, OPTION_VALUES } from '@shared/catalog';
import type { MediaInfo } from '@shared/ipc';
import type { ActionOptions, RingLeaf } from '@shared/types';
import { Icon } from '../../components/Icon';
import { JobCard } from '../../components/JobCard';
import { Empty, PageHeader, Select } from '../../components/controls';
import { baseName, dirName, formatBytes, formatDuration } from '../../lib/format';
import { pathsFromDrop, useStore } from '../store';

interface Choice {
  group: string;
  leaf: RingLeaf;
}

function flattenChoices(files: ReturnType<typeof useStore.getState>['queue']): Choice[] {
  const out: Choice[] = [];
  for (const item of buildRing(files)) {
    if (item.type === 'action') out.push({ group: 'Quick actions', leaf: item });
    else for (const c of item.children) out.push({ group: item.label, leaf: c });
  }
  return out;
}

const describeLeaf = (l: RingLeaf) => l.hint ?? getAction(l.actionId)?.describe(l.options) ?? l.label;

export function Convert() {
  const { queue, removeFile, clearQueue, addFiles, jobs, settings, setError } = useStore();
  const choices = useMemo(() => flattenChoices(queue), [queue]);
  const [choiceId, setChoiceId] = useState<string>('');
  const [extra, setExtra] = useState<ActionOptions>({});
  const [outputMode, setOutputMode] = useState<'next' | 'folder'>('next');
  const [folder, setFolder] = useState<string | null>(null);
  const [media, setMedia] = useState<MediaInfo | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [over, setOver] = useState(false);

  const choice = choices.find((c) => c.leaf.id === choiceId) ?? choices[0];
  const action = choice ? getAction(choice.leaf.actionId) : undefined;
  const options: ActionOptions = useMemo(() => ({ ...(choice?.leaf.options ?? {}), ...extra }), [choice, extra]);

  useEffect(() => setExtra({}), [choiceId]);
  useEffect(() => {
    setMedia(null);
    const single = queue.length === 1 ? queue[0] : null;
    if (single && (single.kind === 'video' || single.kind === 'audio')) void window.orbit.probeMedia(single.path).then(setMedia);
  }, [queue]);

  const applicable = useMemo(
    () => (action ? queue.filter((f) => action.kinds.includes(f.kind) && (!options.kindFilter || f.kind === options.kindFilter)) : []),
    [action, queue, options]
  );
  const preview = useMemo(() => {
    if (!action || !applicable.length) return null;
    const f = applicable[0]!;
    const spec = action.output(f.ext, options);
    const stem = f.isDirectory ? f.name : f.name.replace(/\.[^.]+$/, '');
    if (action.mode === 'combine' && applicable.length > 1) return `${action.id === 'archive.create' ? 'Archive' : action.id === 'pdf.merge' ? 'Merged' : 'Images'}.${'ext' in spec ? spec.ext : ''}`;
    if (spec.type === 'folder') return `${stem}${action.suffix(options)}/ (folder)`;
    return `${stem}${action.suffix(options)}.${spec.ext}${spec.type === 'files' ? ' (one file per page/track)' : ''}`;
  }, [action, applicable, options]);

  const convert = async () => {
    if (!choice || !applicable.length) return;
    setSubmitting(true);
    try {
      await window.orbit.convert({
        inputs: applicable.map((f) => f.path),
        actionId: choice.leaf.actionId,
        options,
        outputDir: outputMode === 'folder' ? folder : null,
        source: 'app'
      });
    } catch (e) {
      setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    } finally {
      setSubmitting(false);
    }
  };

  const appJobs = jobs.filter((j) => j.source !== 'watch').slice().reverse();

  return (
    <>
      <PageHeader
        title="Convert"
        subtitle="Choose files, pick an output and convert in the background."
        actions={
          <>
            {queue.length > 0 && (
              <button className="btn-secondary" onClick={clearQueue}>
                Clear
              </button>
            )}
            <button className="btn-secondary" onClick={async () => addFiles(await window.orbit.pickFiles())}>
              <Icon name="plus" size={14} /> Add files
            </button>
          </>
        }
      />

      <div
        className={`card mb-5 overflow-hidden ${over ? 'ring-2 ring-accent' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void addFiles(pathsFromDrop(e));
        }}
      >
        {queue.length === 0 ? (
          <Empty icon={<Icon name="upload" size={20} />} title="No files selected">
            Drop files here or use <b>Add files</b>.
          </Empty>
        ) : (
          <table className="w-full text-left text-[12.5px]">
            <thead className="border-b border-border bg-surface-2 text-[11px] uppercase tracking-wider text-faint">
              <tr>
                <th className="px-4 py-2 font-semibold">File</th>
                <th className="px-2 py-2 font-semibold">Type</th>
                <th className="px-2 py-2 text-right font-semibold">Size</th>
                <th className="w-10" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {queue.map((f) => (
                <tr key={f.path} className={action && !applicable.includes(f) ? 'opacity-45' : ''}>
                  <td className="max-w-0 px-4 py-2">
                    <div className="truncate font-medium" title={f.path}>{f.name}</div>
                    <div className="truncate text-[11px] text-faint">{dirName(f.path)}</div>
                  </td>
                  <td className="px-2 py-2">
                    <span className="chip">{f.isDirectory ? 'Folder' : f.ext.toUpperCase() || f.kind}</span>
                  </td>
                  <td className="whitespace-nowrap px-2 py-2 text-right text-muted">{f.isDirectory ? '—' : formatBytes(f.size)}</td>
                  <td className="px-2">
                    <button className="btn-ghost" aria-label={`Remove ${f.name}`} onClick={() => removeFile(f.path)}>
                      <Icon name="x" size={14} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {media && (
        <div className="card mb-5 flex flex-wrap gap-x-6 gap-y-1 px-5 py-3 text-[12px] text-muted">
          <span>Duration: <b className="text-text">{media.duration ? formatDuration(media.duration * 1000) : '—'}</b></span>
          {media.streams.filter((s) => s.type === 'video').slice(0, 1).map((s) => (
            <span key={s.index}>Video: <b className="text-text">{s.codec} {s.width}×{s.height}{s.fps ? ` · ${s.fps} fps` : ''}</b></span>
          ))}
          {media.streams.filter((s) => s.type === 'audio').slice(0, 1).map((s) => (
            <span key={s.index}>Audio: <b className="text-text">{s.codec}{s.channels ? ` · ${s.channels} ch` : ''}{s.sampleRate ? ` · ${s.sampleRate / 1000} kHz` : ''}</b></span>
          ))}
          {media.streams.some((s) => s.type === 'subtitle') && <span>Subtitles: <b className="text-text">{media.streams.filter((s) => s.type === 'subtitle').length} track(s)</b></span>}
          {media.bitRate && <span>Bitrate: <b className="text-text">{Math.round(media.bitRate / 1000)} kb/s</b></span>}
        </div>
      )}

      {queue.length > 0 && choice && (
        <div className="card mb-6 p-5">
          <div className="grid grid-cols-2 gap-5">
            <label className="flex flex-col gap-1.5">
              <span className="label">Output</span>
              <select className="field" value={choice.leaf.id} onChange={(e) => setChoiceId(e.target.value)} aria-label="Conversion">
                {[...new Set(choices.map((c) => c.group))].map((g) => (
                  <optgroup key={g} label={g}>
                    {choices.filter((c) => c.group === g).map((c) => (
                      <option key={c.leaf.id} value={c.leaf.id}>{describeLeaf(c.leaf)}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>

            <div className="flex flex-col gap-1.5">
              <span className="label">Output location</span>
              <div className="flex items-center gap-2">
                <Select
                  label="Output location"
                  value={outputMode}
                  onChange={async (v) => {
                    if (v === 'folder') {
                      const f = await window.orbit.pickFolder();
                      if (!f) return;
                      setFolder(f);
                    }
                    setOutputMode(v);
                  }}
                  options={[
                    { value: 'next', label: settings?.outputDir ? 'Default folder' : 'Next to original' },
                    { value: 'folder', label: folder ? baseName(folder) : 'Choose folder…' }
                  ]}
                />
              </div>
            </div>

            <ExtraOptions actionId={choice.leaf.actionId} options={options} setExtra={(patch) => setExtra((x) => ({ ...x, ...patch }))} />
          </div>

          {choice.leaf.actionId === 'document.convert' && queue.some((f) => f.ext === 'docx') && (
            <p className="mt-4 rounded-lg bg-surface-2 px-3 py-2 text-[12px] text-muted">
              DOCX conversion is semantic: headings, lists, tables, links and images are kept, but Word's exact pagination and layout are not reproduced.
            </p>
          )}

          <div className="mt-5 flex items-center justify-between gap-4 border-t border-border pt-4">
            <div className="min-w-0 text-[12px] text-muted">
              {applicable.length === 0 ? (
                <span className="text-warn">None of the selected files can be converted with this action.</span>
              ) : (
                <>
                  {applicable.length} file{applicable.length > 1 ? 's' : ''} → <span className="font-mono text-text">{preview}</span>
                  {applicable.length < queue.length && ` · ${queue.length - applicable.length} skipped`}
                </>
              )}
            </div>
            <button className="btn-primary px-5" disabled={!applicable.length || submitting} onClick={() => void convert()} data-testid="convert-button">
              <Icon name="convert" size={14} /> Convert
            </button>
          </div>
        </div>
      )}

      {appJobs.length > 0 && (
        <section>
          <h2 className="mb-2 px-1 text-[11px] font-semibold uppercase tracking-wider text-faint">Queue</h2>
          <div className="grid gap-2">
            {appJobs.map((j) => (
              <JobCard key={j.id} job={j} />
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function ExtraOptions({ actionId, options, setExtra }: { actionId: string; options: ActionOptions; setExtra: (p: ActionOptions) => void }) {
  const num = (v: string) => (v === '' ? undefined : Math.max(1, Math.min(32768, Math.round(Number(v)) || 1)));
  switch (actionId) {
    case 'pdf.to-image':
      return (
        <>
          <label className="flex flex-col gap-1.5">
            <span className="label">Pages (e.g. 1-3, 5; empty = all)</span>
            <input className="field" value={String(options.pages ?? '')} onChange={(e) => setExtra({ pages: e.target.value.replace(/[^0-9,\-\s]/g, '') })} placeholder="All pages" />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="label">Resolution (DPI)</span>
            <Select label="DPI" value={Number(options.dpi) || 0} onChange={(v) => setExtra({ dpi: v })} options={[{ value: 0, label: 'Default (Settings)' }, ...[72, 96, 150, 200, 300, 600].map((d) => ({ value: d, label: `${d} DPI` }))]} />
          </label>
        </>
      );
    case 'image.resize':
      return (
        <>
          <label className="flex flex-col gap-1.5">
            <span className="label">Size</span>
            <Select label="Resize preset" value={String(options.preset ?? '1080p')} onChange={(v) => setExtra({ preset: v })} options={OPTION_VALUES.preset.map((p) => ({ value: p, label: p === 'custom' ? 'Custom…' : p === '4k' ? '4K (2160 short side)' : `${p} (short side)` }))} />
          </label>
          {options.preset === 'custom' && (
            <div className="flex items-end gap-2">
              <label className="flex flex-1 flex-col gap-1.5">
                <span className="label">Width</span>
                <input className="field" inputMode="numeric" value={String(options.width ?? '')} onChange={(e) => setExtra({ width: num(e.target.value) })} />
              </label>
              <label className="flex flex-1 flex-col gap-1.5">
                <span className="label">Height</span>
                <input className="field" inputMode="numeric" value={String(options.height ?? '')} onChange={(e) => setExtra({ height: num(e.target.value) })} />
              </label>
              <label className="mb-2 flex items-center gap-1.5 text-[12px] text-muted">
                <input type="checkbox" checked={options.keepAspect !== false} onChange={(e) => setExtra({ keepAspect: e.target.checked })} /> Keep ratio
              </label>
            </div>
          )}
        </>
      );
    case 'audio.convert':
      return (
        <label className="flex flex-col gap-1.5">
          <span className="label">Bitrate</span>
          <Select label="Bitrate" value={String(options.bitrate ?? 'auto')} onChange={(v) => setExtra({ bitrate: v })} options={OPTION_VALUES.bitrate.map((b) => ({ value: b, label: b === 'auto' ? 'Automatic' : `${b}bps` }))} />
        </label>
      );
    case 'image.fit':
    case 'video.fit':
      return (
        <div className="flex items-end gap-2">
          <label className="flex flex-1 flex-col gap-1.5">
            <span className="label">Background</span>
            <Select label="Background" value={String(options.background ?? 'auto')} onChange={(v) => setExtra({ background: v })} options={OPTION_VALUES.background.map((b) => ({ value: b, label: b === 'auto' ? 'Default (Settings)' : b[0]!.toUpperCase() + b.slice(1) }))} />
          </label>
          {options.background === 'custom' && <input type="color" aria-label="Background colour" className="h-[34px] w-12 rounded-lg border border-border" value={String(options.color ?? '#000000')} onChange={(e) => setExtra({ color: e.target.value })} />}
        </div>
      );
    case 'image.crop':
      return (
        <label className="flex flex-col gap-1.5">
          <span className="label">Crop focus</span>
          <Select label="Crop mode" value={String(options.mode ?? 'auto')} onChange={(v) => setExtra({ mode: v })} options={[{ value: 'auto', label: 'Default (Settings)' }, { value: 'smart', label: 'Smart (subject-aware)' }, { value: 'center', label: 'Center' }]} />
        </label>
      );
    default:
      return null;
  }
}

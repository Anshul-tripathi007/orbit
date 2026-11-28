import { useState } from 'react';
import { MAX_WATCH_FOLDERS, WATCH_OUTPUT_DIRNAME } from '@shared/constants';
import { getAction } from '@shared/catalog';
import type { ActionOptions, CompressionLevel, WatchFolder, WatchFolderStatus } from '@shared/types';
import { Icon } from '../../components/Icon';
import { Empty, PageHeader, Segmented, Toggle } from '../../components/controls';
import { useStore } from '../store';

interface Preset {
  id: string;
  label: string;
  actionId: string;
  options: ActionOptions;
  exts: string[];
}

const PRESETS: Preset[] = [
  { id: 'heic-jpg', label: 'HEIC photos → JPG', actionId: 'image.convert', options: { format: 'jpg' }, exts: ['heic', 'heif'] },
  { id: 'png-webp', label: 'Images → WEBP', actionId: 'image.convert', options: { format: 'webp' }, exts: ['png', 'jpg', 'jpeg'] },
  { id: 'img-compress', label: 'Compress images', actionId: 'image.compress', options: {}, exts: [] },
  { id: 'vid-compress', label: 'Compress videos', actionId: 'video.compress', options: {}, exts: [] },
  { id: 'vid-mp4', label: 'Videos → MP4', actionId: 'video.convert', options: { format: 'mp4' }, exts: ['mov', 'mkv', 'avi', 'webm', 'm4v'] },
  { id: 'wav-mp3', label: 'WAV recordings → MP3', actionId: 'audio.convert', options: { format: 'mp3' }, exts: ['wav', 'aiff', 'aif'] },
  { id: 'audio-compress', label: 'Compress audio', actionId: 'audio.compress', options: {}, exts: [] },
  { id: 'md-pdf', label: 'Markdown → PDF', actionId: 'document.convert', options: { format: 'pdf' }, exts: ['md', 'markdown'] },
  { id: 'docx-pdf', label: 'Word (DOCX) → PDF', actionId: 'document.convert', options: { format: 'pdf' }, exts: ['docx'] },
  { id: 'csv-xlsx', label: 'CSV → XLSX', actionId: 'data.convert', options: { format: 'xlsx' }, exts: ['csv'] },
  { id: 'pdf-compress', label: 'Compress PDFs (lossless)', actionId: 'pdf.compress', options: {}, exts: [] },
  { id: 'zip-extract', label: 'Extract ZIP archives', actionId: 'archive.extract', options: {}, exts: [] }
];

const STATE_STYLE: Record<WatchFolderStatus['state'], string> = {
  watching: 'bg-success-soft text-success',
  paused: 'bg-surface-2 text-muted',
  offline: 'bg-warn-soft text-warn',
  error: 'bg-danger-soft text-danger'
};

const newId = () => Math.random().toString(36).slice(2, 12);

export function Watch() {
  const { settings, watch, updateSettings } = useStore();
  const [editing, setEditing] = useState<WatchFolder | null>(null);
  if (!settings) return null;
  const folders = settings.watchFolders;

  const save = async (f: WatchFolder) => {
    const exists = folders.some((x) => x.id === f.id);
    await updateSettings({ watchFolders: exists ? folders.map((x) => (x.id === f.id ? f : x)) : [...folders, f] });
    setEditing(null);
  };

  const add = async () => {
    const path = await window.orbit.pickFolder();
    if (!path) return;
    const p = PRESETS[0]!;
    setEditing({ id: newId(), path, actionId: p.actionId, options: p.options, inputExtensions: p.exts, outputDir: null, preset: 'medium', enabled: true, recursive: false });
  };

  return (
    <>
      <PageHeader
        title="Watch folders"
        subtitle="New files in these folders are converted automatically. Originals are never changed or deleted."
        actions={
          <>
            {folders.length > 0 && (
              <button className="btn-secondary" onClick={() => void updateSettings({ pausedWatchFolders: !settings.pausedWatchFolders })}>
                <Icon name={settings.pausedWatchFolders ? 'play' : 'pause'} size={14} /> {settings.pausedWatchFolders ? 'Resume all' : 'Pause all'}
              </button>
            )}
            <button className="btn-primary" disabled={folders.length >= MAX_WATCH_FOLDERS} onClick={() => void add()}>
              <Icon name="plus" size={14} /> Add folder
            </button>
          </>
        }
      />

      {editing && <Editor folder={editing} onCancel={() => setEditing(null)} onSave={(f) => void save(f)} />}

      {folders.length === 0 && !editing ? (
        <div className="card">
          <Empty icon={<Icon name="watch" size={20} />} title="No watch folders">
            For example: convert iPhone HEIC photos in Downloads to JPG, or turn WAV recordings into MP3 as they arrive. Up to {MAX_WATCH_FOLDERS} folders.
          </Empty>
        </div>
      ) : (
        <div className="grid gap-3">
          {folders.map((f) => {
            const st = watch.find((w) => w.id === f.id);
            const state = settings.pausedWatchFolders || !f.enabled ? 'paused' : (st?.state ?? 'paused');
            const action = getAction(f.actionId);
            return (
              <div key={f.id} className="card flex items-center gap-4 p-4">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-text">
                  <Icon name="folder" size={18} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium" title={f.path}>{f.path}</span>
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium capitalize ${STATE_STYLE[state]}`}>{state}</span>
                  </div>
                  <div className="truncate text-[12px] text-muted">
                    {PRESETS.find((p) => p.actionId === f.actionId && JSON.stringify(p.options) === JSON.stringify(f.options))?.label ?? action?.describe(f.options)}
                    {action?.compression ? ` · ${f.preset}` : ''}
                    {f.inputExtensions.length ? ` · ${f.inputExtensions.map((e) => `.${e}`).join(' ')}` : ''}
                    {' · '}to {f.outputDir ?? `${WATCH_OUTPUT_DIRNAME}/`}
                    {f.recursive ? ' · includes subfolders' : ''}
                    {st?.processed ? ` · ${st.processed} converted this session` : ''}
                  </div>
                  {st?.message && <div className="mt-0.5 truncate text-[11.5px] text-warn">{st.message}</div>}
                </div>
                <Toggle label={`Enable ${f.path}`} checked={f.enabled} onChange={(v) => void updateSettings({ watchFolders: folders.map((x) => (x.id === f.id ? { ...x, enabled: v } : x)) })} />
                <button className="btn-ghost" onClick={() => setEditing(f)}>Edit</button>
                <button className="btn-ghost" aria-label={`Remove ${f.path}`} onClick={() => void updateSettings({ watchFolders: folders.filter((x) => x.id !== f.id) })}>
                  <Icon name="trash" size={14} />
                </button>
              </div>
            );
          })}
        </div>
      )}
      <p className="mt-4 px-1 text-[11.5px] text-faint">
        Orbit waits until a file stops changing, ignores partial downloads (.crdownload, .part, …), temporary and Office lock files, and never re-processes its own output. Outputs go to “{WATCH_OUTPUT_DIRNAME}” inside the watched folder by default, which is never watched.
      </p>
    </>
  );
}

function Editor({ folder, onSave, onCancel }: { folder: WatchFolder; onSave: (f: WatchFolder) => void; onCancel: () => void }) {
  const [f, setF] = useState(folder);
  const presetId = PRESETS.find((p) => p.actionId === f.actionId && JSON.stringify(p.options) === JSON.stringify(f.options))?.id ?? PRESETS[0]!.id;
  const action = getAction(f.actionId);
  return (
    <div className="card mb-5 p-5">
      <div className="mb-4 flex items-center gap-2 font-medium">
        <Icon name="folder" size={16} /> <span className="truncate">{f.path}</span>
        <button className="btn-ghost ml-auto" onClick={async () => {
          const p = await window.orbit.pickFolder();
          if (p) setF({ ...f, path: p });
        }}>Change…</button>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <label className="flex flex-col gap-1.5">
          <span className="label">Action</span>
          <select
            className="field"
            value={presetId}
            onChange={(e) => {
              const p = PRESETS.find((x) => x.id === e.target.value)!;
              setF({ ...f, actionId: p.actionId, options: p.options, inputExtensions: p.exts });
            }}
          >
            {PRESETS.map((p) => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="label">Only these extensions (optional)</span>
          <input
            className="field"
            value={f.inputExtensions.join(', ')}
            placeholder="All supported"
            onChange={(e) => setF({ ...f, inputExtensions: e.target.value.split(/[\s,;.]+/).map((x) => x.toLowerCase().replace(/[^a-z0-9]/g, '')).filter(Boolean).slice(0, 50) })}
          />
        </label>
        <div className="flex flex-col gap-1.5">
          <span className="label">Output folder</span>
          <div className="flex items-center gap-2">
            <span className="field truncate text-muted">{f.outputDir ?? `${WATCH_OUTPUT_DIRNAME} (inside the watched folder)`}</span>
            <button className="btn-secondary shrink-0" onClick={async () => {
              const p = await window.orbit.pickFolder();
              if (p) setF({ ...f, outputDir: p });
            }}>Choose…</button>
            {f.outputDir && <button className="btn-ghost" onClick={() => setF({ ...f, outputDir: null })}>Reset</button>}
          </div>
        </div>
        {action?.compression ? (
          <div className="flex flex-col gap-1.5">
            <span className="label">Quality preset</span>
            <Segmented<CompressionLevel> label="Quality preset" value={f.preset} onChange={(v) => setF({ ...f, preset: v })} options={[{ value: 'light', label: 'Light' }, { value: 'medium', label: 'Medium' }, { value: 'strong', label: 'Strong' }]} />
          </div>
        ) : <div />}
        <label className="flex items-center gap-2 text-[12.5px]">
          <Toggle label="Include subfolders" checked={f.recursive} onChange={(v) => setF({ ...f, recursive: v })} /> Include subfolders
        </label>
        <label className="flex items-center gap-2 text-[12.5px]">
          <Toggle label="Enabled" checked={f.enabled} onChange={(v) => setF({ ...f, enabled: v })} /> Enabled
        </label>
      </div>
      <div className="mt-5 flex justify-end gap-2 border-t border-border pt-4">
        <button className="btn-secondary" onClick={onCancel}>Cancel</button>
        <button className="btn-primary" onClick={() => onSave(f)}>Save</button>
      </div>
    </div>
  );
}

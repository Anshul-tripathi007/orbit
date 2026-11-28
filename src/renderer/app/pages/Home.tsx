import { useState } from 'react';
import type { ActionOptions } from '@shared/types';
import { Icon } from '../../components/Icon';
import { JobCard } from '../../components/JobCard';
import { PageHeader } from '../../components/controls';
import { formatBytes, formatDate, prettyAccelerator } from '../../lib/format';
import { pathsFromDrop, useStore } from '../store';

const PRESETS: { label: string; hint: string; icon: string; actionId: string; options: ActionOptions }[] = [
  { label: 'HEIC → JPG', hint: 'iPhone photos', icon: 'image', actionId: 'image.convert', options: { format: 'jpg' } },
  { label: 'Images → PDF', hint: 'One combined document', icon: 'pdf', actionId: 'image.to-pdf', options: {} },
  { label: 'Compress video', hint: 'Balanced quality', icon: 'film', actionId: 'video.compress', options: { level: 'medium' } },
  { label: 'Video → MP3', hint: 'Extract the audio', icon: 'audio', actionId: 'video.extract-audio', options: { format: 'mp3' } },
  { label: 'Markdown → PDF', hint: 'With page numbers', icon: 'doc', actionId: 'document.convert', options: { format: 'pdf' } },
  { label: 'CSV → XLSX', hint: 'Safe from formula injection', icon: 'table', actionId: 'data.convert', options: { format: 'xlsx' } }
];

export function Home() {
  const { stats, history, jobs, settings, info, addFiles, setPage, setError } = useStore();
  const [over, setOver] = useState(false);
  const mac = window.orbit.platform === 'darwin';
  const recent = history.filter((h) => h.status === 'done').slice(0, 5);
  const activeJobs = jobs.filter((j) => j.status === 'running' || j.status === 'queued');

  const onFiles = async (paths: string[]) => {
    await addFiles(paths);
    setPage('convert');
  };

  const runPreset = async (p: (typeof PRESETS)[number]) => {
    const paths = await window.orbit.pickFiles();
    if (!paths.length) return;
    try {
      await window.orbit.convert({ inputs: paths, actionId: p.actionId, options: p.options, source: 'app' });
    } catch (e) {
      setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    }
  };

  return (
    <>
      <PageHeader title="Home" subtitle="Convert anything, locally. Nothing leaves your computer." />

      <div
        className={`card mb-6 flex flex-col items-center justify-center gap-3 border-2 border-dashed px-6 py-12 text-center transition-colors ${
          over ? 'border-accent bg-accent-soft' : 'border-border-strong'
        }`}
        onDragEnter={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void onFiles(pathsFromDrop(e));
        }}
        data-testid="home-dropzone"
      >
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-soft text-accent-text">
          <Icon name="upload" size={22} />
        </div>
        <div className="text-[15px] font-semibold">Drop files here</div>
        <div className="max-w-md text-muted">
          Images, video, audio, PDFs, documents, data files, subtitles and ZIP archives. Or select files in {mac ? 'Finder' : 'File Explorer'} and press{' '}
          <span className="kbd">{settings ? prettyAccelerator(settings.shortcut, window.orbit.platform) : '…'}</span>
        </div>
        <button className="btn-primary mt-1" onClick={async () => onFiles(await window.orbit.pickFiles())}>
          Choose files…
        </button>
      </div>

      <div className="mb-6 grid grid-cols-3 gap-4">
        <Stat label="Total conversions" value={stats.totalConversions.toLocaleString()} icon="convert" />
        <Stat label="Storage saved" value={formatBytes(stats.bytesSaved)} icon="shrink" />
        <Stat label="Engines" value={info?.ffmpeg.available ? 'All ready' : 'Media engine missing'} icon="bolt" tone={info?.ffmpeg.available ? undefined : 'warn'} />
      </div>

      {activeJobs.length > 0 && (
        <section className="mb-6">
          <h2 className="mb-2 px-1 text-[11px] font-semibold uppercase tracking-wider text-faint">In progress</h2>
          <div className="grid gap-2">
            {activeJobs.map((j) => (
              <JobCard key={j.id} job={j} />
            ))}
          </div>
        </section>
      )}

      <div className="grid grid-cols-5 gap-6">
        <section className="col-span-3">
          <h2 className="mb-2 px-1 text-[11px] font-semibold uppercase tracking-wider text-faint">Quick presets</h2>
          <div className="grid grid-cols-2 gap-2.5">
            {PRESETS.map((p) => (
              <button key={p.label} className="card flex items-center gap-3 p-3 text-left transition-colors hover:border-accent/40 hover:bg-surface-2" onClick={() => void runPreset(p)}>
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-accent-text">
                  <Icon name={p.icon} size={17} />
                </div>
                <div className="min-w-0">
                  <div className="font-medium">{p.label}</div>
                  <div className="truncate text-[12px] text-muted">{p.hint}</div>
                </div>
              </button>
            ))}
          </div>

          <h2 className="mb-2 mt-6 px-1 text-[11px] font-semibold uppercase tracking-wider text-faint">Recently converted</h2>
          <div className="card divide-y divide-border">
            {recent.length === 0 && <div className="px-4 py-6 text-center text-muted">Your converted files will appear here.</div>}
            {recent.map((h) => (
              <div key={h.id} className="flex items-center gap-3 px-4 py-2.5">
                <span className="chip">{h.toFormat || '—'}</span>
                <div className="min-w-0 flex-1">
                  <div className="truncate">{h.fileName}</div>
                  <div className="text-[11.5px] text-muted">
                    {h.actionLabel} · {formatDate(h.date)}
                  </div>
                </div>
                {h.outputs[0] && (
                  <button className="btn-ghost" onClick={() => void window.orbit.revealPath(h.outputs[0]!)} aria-label="Show converted file">
                    <Icon name="reveal" size={14} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>

        <section className="col-span-2">
          <h2 className="mb-2 px-1 text-[11px] font-semibold uppercase tracking-wider text-faint">Keyboard & gestures</h2>
          <div className="card divide-y divide-border text-[12.5px]">
            <Shortcut label="Open the ring for selected files" keys={settings ? prettyAccelerator(settings.shortcut, window.orbit.platform) : ''} />
            <Shortcut
              label="Drag files with modifier held"
              keys={settings?.dragGesture.enabled ? (mac ? (settings.dragGesture.modifier === 'alt' ? '⌥ + drag' : 'modifier + drag') : `${settings.dragGesture.modifier === 'ctrl' ? 'Ctrl' : settings.dragGesture.modifier} + drag`) : 'Off'}
            />
            <Shortcut label="Choose an action" keys="← → Enter" />
            <Shortcut label="Open a submenu" keys="→" />
            <Shortcut label="Quick-pick slice" keys="1 – 9" />
            <Shortcut label="Cancel" keys="Esc" />
            <div className="px-4 py-3 text-muted">
              {mac ? 'Right-click files in Finder → Quick Actions → Convert with Orbit.' : 'Right-click files in Explorer → Convert with Orbit (Windows 11: Show more options).'}{' '}
              <button className="text-accent-text hover:underline" onClick={() => setPage('settings')}>
                Set up
              </button>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}

function Stat({ label, value, icon, tone }: { label: string; value: string; icon: string; tone?: 'warn' }) {
  return (
    <div className="card flex items-center gap-3 p-4">
      <div className={`flex h-10 w-10 items-center justify-center rounded-xl ${tone === 'warn' ? 'bg-warn-soft text-warn' : 'bg-accent-soft text-accent-text'}`}>
        <Icon name={icon} size={18} />
      </div>
      <div>
        <div className="text-[12px] text-muted">{label}</div>
        <div className="text-[18px] font-semibold tracking-tight">{value}</div>
      </div>
    </div>
  );
}

function Shortcut({ label, keys }: { label: string; keys: string }) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2.5">
      <span className="text-muted">{label}</span>
      <span className="kbd whitespace-nowrap">{keys}</span>
    </div>
  );
}

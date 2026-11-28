import { Icon } from '../../components/Icon';
import { PageHeader, Section } from '../../components/controls';
import { useStore } from '../store';
import { OrbitMark } from '../App';

const LIBS: [string, string][] = [
  ['Electron', 'MIT'],
  ['React', 'MIT'],
  ['sharp / libvips', 'Apache-2.0 / LGPL-3.0'],
  ['FFmpeg (bundled binary)', 'GPL-3.0'],
  ['libheif-js (HEIC decoding)', 'LGPL-3.0'],
  ['pdf.js', 'Apache-2.0'],
  ['pdf-lib (@cantoo fork)', 'MIT'],
  ['mammoth', 'BSD-2-Clause'],
  ['markdown-it', 'MIT'],
  ['sanitize-html', 'MIT'],
  ['ExcelJS', 'MIT'],
  ['yaml / smol-toml / PapaParse', 'ISC / BSD-3 / MIT'],
  ['yauzl / yazl', 'MIT'],
  ['chokidar', 'MIT'],
  ['uiohook-napi', 'MIT'],
  ['zod / zustand / Tailwind CSS', 'MIT']
];

export function About() {
  const info = useStore((s) => s.info);
  return (
    <>
      <PageHeader title="About" />
      <div className="card mb-6 flex items-center gap-5 p-6">
        <OrbitMark size={56} />
        <div>
          <div className="text-[20px] font-semibold tracking-tight">Orbit</div>
          <div className="text-muted">
            Version {info?.version ?? '…'} · {info?.platform === 'darwin' ? 'macOS' : 'Windows'} {info?.arch} · Electron {info?.electron}
          </div>
          <div className="mt-1 text-[12px] text-muted">
            Media engine: {info?.ffmpeg.available ? `FFmpeg ${info.ffmpeg.version}` : 'not found. Video and audio conversions are unavailable.'}
          </div>
        </div>
      </div>

      <Section title="Privacy">
        <div className="space-y-2 p-5 text-[12.5px] leading-relaxed text-muted">
          <p className="flex gap-2"><Icon name="shield" size={15} className="mt-0.5 shrink-0 text-success" /> Every conversion runs on this computer. Orbit has no servers, accounts, telemetry, analytics or automatic update checks, and its windows are blocked from making network requests.</p>
          <p className="flex gap-2"><Icon name="check" size={15} className="mt-0.5 shrink-0 text-success" /> Originals are never modified or overwritten. Results are written to a temporary file and then moved into place under a new, collision-free name.</p>
          <p className="flex gap-2"><Icon name="check" size={15} className="mt-0.5 shrink-0 text-success" /> Image metadata (EXIF/GPS) is removed by default unless you enable “Preserve metadata”.</p>
        </div>
      </Section>

      <Section title="Open-source components" footer="Full license texts are included with the app (THIRD_PARTY_NOTICES.md and FFmpeg's LICENSE in the resources folder).">
        <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 p-5 text-[12.5px]">
          {LIBS.map(([n, l]) => (
            <div key={n} className="flex justify-between gap-3 border-b border-border/60 py-1">
              <span>{n}</span>
              <span className="text-muted">{l}</span>
            </div>
          ))}
        </div>
      </Section>
    </>
  );
}

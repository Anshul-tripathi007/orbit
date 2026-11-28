import { useEffect } from 'react';
import { Icon } from '../components/Icon';
import { applyTheme, watchSystemTheme } from '../lib/theme';
import { useStore, type Page } from './store';
import { Home } from './pages/Home';
import { Convert } from './pages/Convert';
import { History } from './pages/History';
import { Watch } from './pages/Watch';
import { SettingsPage } from './pages/Settings';
import { About } from './pages/About';

const NAV: { page: Page; label: string; icon: string }[] = [
  { page: 'home', label: 'Home', icon: 'home' },
  { page: 'convert', label: 'Convert', icon: 'convert' },
  { page: 'history', label: 'History', icon: 'history' },
  { page: 'watch', label: 'Watch folders', icon: 'watch' },
  { page: 'settings', label: 'Settings', icon: 'settings' },
  { page: 'about', label: 'About', icon: 'info' }
];

export function App() {
  const page = useStore((s) => s.page);
  const setPage = useStore((s) => s.setPage);
  const settings = useStore((s) => s.settings);
  const jobs = useStore((s) => s.jobs);
  const queueLen = useStore((s) => s.queue.length);
  const error = useStore((s) => s.error);
  const setError = useStore((s) => s.setError);
  const active = jobs.filter((j) => j.status === 'running' || j.status === 'queued').length;
  const mac = window.orbit.platform === 'darwin';

  useEffect(() => {
    if (!settings) return;
    applyTheme(settings.theme, settings.reducedMotion);
    return watchSystemTheme(() => useStore.getState().settings?.theme ?? 'system');
  }, [settings?.theme, settings?.reducedMotion, settings]);

  useEffect(() => {
    // Prevent the window from navigating to files dropped outside a drop zone.
    const stop = (e: DragEvent) => e.preventDefault();
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => {
      window.removeEventListener('dragover', stop);
      window.removeEventListener('drop', stop);
    };
  }, []);

  return (
    <div className="flex h-full">
      <aside className="flex w-[216px] shrink-0 flex-col border-r border-border bg-sidebar">
        <div className={`drag flex items-center gap-2 px-4 ${mac ? 'h-[52px] pl-[84px]' : 'h-[52px]'}`}>
          {!mac && <OrbitMark />}
          <span className="text-[14px] font-semibold tracking-tight">Orbit</span>
        </div>
        <nav className="flex flex-1 flex-col gap-0.5 px-2.5 py-2" aria-label="Main">
          {NAV.map((n) => (
            <button
              key={n.page}
              onClick={() => setPage(n.page)}
              aria-current={page === n.page ? 'page' : undefined}
              className={`no-drag flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-left text-[13px] transition-colors ${
                page === n.page ? 'bg-accent-soft font-medium text-accent-text' : 'text-text/80 hover:bg-surface-2'
              }`}
            >
              <Icon name={n.icon} size={16} />
              <span className="flex-1">{n.label}</span>
              {n.page === 'convert' && (active > 0 || queueLen > 0) && (
                <span className="rounded-full bg-accent px-1.5 text-[10.5px] font-semibold text-white">{active || queueLen}</span>
              )}
            </button>
          ))}
        </nav>
        <div className="px-4 pb-4 text-[11px] text-faint">
          <div className="flex items-center gap-1.5">
            <Icon name="shield" size={12} /> Offline · No telemetry
          </div>
        </div>
      </aside>
      <main className="relative flex min-w-0 flex-1 flex-col bg-bg">
        <div className="drag h-[44px] shrink-0" />
        {error && (
          <div className="mx-8 mb-3 flex items-center gap-2 rounded-lg border border-border bg-danger-soft px-3 py-2 text-[12px] text-danger" role="alert">
            <Icon name="alert" size={14} />
            <span className="flex-1 select-text">{error}</span>
            <button className="btn-ghost" onClick={() => setError(null)}>
              Dismiss
            </button>
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto px-8 pb-10" key={page}>
          <div className="animate-fade-up mx-auto max-w-[920px]">
            {page === 'home' && <Home />}
            {page === 'convert' && <Convert />}
            {page === 'history' && <History />}
            {page === 'watch' && <Watch />}
            {page === 'settings' && <SettingsPage />}
            {page === 'about' && <About />}
          </div>
        </div>
      </main>
    </div>
  );
}

export function OrbitMark({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="om" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#7c77ff" />
          <stop offset="1" stopColor="#4f46e5" />
        </linearGradient>
      </defs>
      <circle cx="16" cy="16" r="15" fill="url(#om)" />
      <circle cx="16" cy="16" r="9" fill="none" stroke="#fff" strokeWidth="2.4" strokeDasharray="38 8" strokeLinecap="round" transform="rotate(-50 16 16)" />
      <circle cx="16" cy="16" r="3" fill="#fff" />
    </svg>
  );
}

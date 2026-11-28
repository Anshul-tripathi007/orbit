import { StrictMode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { JobSnapshot } from '@shared/types';
import { JobCard } from '../components/JobCard';
import { applyTheme } from '../lib/theme';
import '../styles.css';

const AUTO_HIDE_MS = 8000;
const MAX_CARDS = 4;

function Toasts() {
  const [jobs, setJobs] = useState<JobSnapshot[]>([]);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [hovered, setHovered] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    void window.orbit.getSettings().then((s) => applyTheme(s.theme, s.reducedMotion));
    const offT = window.orbit.onTheme((t) => applyTheme(t));
    const offJ = window.orbit.onJobs(setJobs);
    void window.orbit.getJobs().then(setJobs);
    return () => {
      offT();
      offJ();
    };
  }, []);

  // Finished cards fade away after a while unless the pointer is over the stack.
  useEffect(() => {
    if (hovered) return;
    const timers = jobs
      .filter((j) => j.finishedAt && !hidden.has(j.id))
      .map((j) =>
        window.setTimeout(() => setHidden((h) => new Set(h).add(j.id)), Math.max(0, AUTO_HIDE_MS + (j.status === 'failed' ? 6000 : 0) - (Date.now() - j.finishedAt!)))
      );
    return () => timers.forEach(clearTimeout);
  }, [jobs, hidden, hovered]);

  const visible = jobs.filter((j) => !hidden.has(j.id)).slice(-MAX_CARDS);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const report = () => void window.orbit.toast.resize(visible.length ? el.scrollHeight : 0);
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [visible.length]);

  return (
    <div ref={ref} className="flex flex-col gap-2 p-2" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)} role="status" aria-live="polite">
      {visible.map((j) => (
        <div key={j.id} className="shadow-[var(--shadow-pop)] rounded-xl">
          <JobCard job={j} compact />
        </div>
      ))}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Toasts />
  </StrictMode>
);

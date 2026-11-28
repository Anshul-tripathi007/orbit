import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Icon } from '../components/Icon';
import { applyTheme } from '../lib/theme';
import '../styles.css';

/** Floating drop target: drop files here to open the ring at the cursor. The outer ring is a drag handle. */
function Dropzone() {
  const [over, setOver] = useState(false);
  useEffect(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    void window.orbit.getSettings().then((s) => applyTheme(s.theme));
    return window.orbit.onTheme((t) => applyTheme(t));
  }, []);
  return (
    <div className="flex h-screen w-screen items-center justify-center">
      <div className="drag flex h-[88px] w-[88px] items-center justify-center rounded-full" title="Drag to move">
        <div
          className={`no-drag flex h-[68px] w-[68px] flex-col items-center justify-center rounded-full border text-[10px] font-medium shadow-[var(--shadow-pop)] transition-all duration-150 ${
            over ? 'scale-110 border-accent bg-accent text-white' : 'border-border bg-surface/95 text-muted'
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
            const paths = Array.from(e.dataTransfer.files).map((f) => window.orbit.getPathForFile(f)).filter(Boolean);
            if (paths.length) void window.orbit.dropzone.drop(paths);
          }}
          onDoubleClick={() => void window.orbit.openMainWindow()}
          role="button"
          aria-label="Orbit drop target: drop files to convert"
        >
          <Icon name="sparkle" size={20} />
          <span className="mt-0.5">Orbit</span>
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Dropzone />
  </StrictMode>
);

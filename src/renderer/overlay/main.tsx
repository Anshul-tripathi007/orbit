import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { OverlayPayload, RingLeaf } from '@shared/types';
import { RadialMenu } from './RadialMenu';
import '../styles.css';
import './overlay.css';

function Overlay() {
  const [payload, setPayload] = useState<OverlayPayload | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    const off1 = window.orbit.overlay.onShow((p) => {
      document.documentElement.classList.toggle('dark', p.theme === 'dark');
      setPayload(p);
      setNonce((n) => n + 1);
    });
    const off2 = window.orbit.overlay.onHide(() => setPayload(null));
    void window.orbit.overlay.ready();
    return () => {
      off1();
      off2();
    };
  }, []);

  const onChoose = useCallback((leaf: RingLeaf, paths?: string[]) => {
    void window.orbit.overlay.choose({ actionId: leaf.actionId, options: leaf.options, paths });
  }, []);
  const onCancel = useCallback(() => void window.orbit.overlay.cancel(), []);
  const onDropFiles = useCallback((paths: string[]) => void window.orbit.showRingForFiles(paths), []);

  if (!payload) return null;
  return <RadialMenu key={nonce} payload={payload} onChoose={onChoose} onCancel={onCancel} onDropFiles={onDropFiles} />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Overlay />
  </StrictMode>
);

import type { Settings } from '@shared/types';

/** Applies light/dark + platform classes to <html>. Follows the OS when the setting is "system". */
export function applyTheme(theme: Settings['theme'] | 'light' | 'dark', reducedMotion?: Settings['reducedMotion']): void {
  const root = document.documentElement;
  const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  root.classList.toggle('dark', dark);
  root.classList.toggle('mac', window.orbit?.platform === 'darwin');
  root.classList.toggle('win', window.orbit?.platform === 'win32');
  if (reducedMotion) root.classList.toggle('reduce-motion', reducedMotion === 'on');
}

export function watchSystemTheme(get: () => Settings['theme']): () => void {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const fn = () => applyTheme(get());
  mq.addEventListener('change', fn);
  return () => mq.removeEventListener('change', fn);
}

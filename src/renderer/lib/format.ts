export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / 1024 ** i;
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${Math.round(s % 60)} s`;
}

export function percentSaved(input: number, output: number): number | null {
  if (!input || !output) return null;
  return Math.round((1 - output / input) * 100);
}

export function formatDate(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

export function baseName(p: string): string {
  return p.split(/[\\/]/).pop() ?? p;
}

export function dirName(p: string): string {
  const parts = p.split(/[\\/]/);
  parts.pop();
  return parts.join(p.includes('\\') ? '\\' : '/');
}

/** Human-friendly rendering of an Electron accelerator for the current platform. */
export function prettyAccelerator(acc: string, platform: string): string {
  const mac = platform === 'darwin';
  return acc
    .split('+')
    .map((k) => {
      switch (k) {
        case 'CommandOrControl':
        case 'CmdOrCtrl':
          return mac ? '⌘' : 'Ctrl';
        case 'Command':
        case 'Cmd':
          return '⌘';
        case 'Control':
        case 'Ctrl':
          return mac ? '⌃' : 'Ctrl';
        case 'Alt':
        case 'Option':
          return mac ? '⌥' : 'Alt';
        case 'Shift':
          return mac ? '⇧' : 'Shift';
        case 'Super':
        case 'Meta':
          return mac ? '⌘' : 'Win';
        default:
          return k;
      }
    })
    .join(mac ? '' : ' + ');
}

/** Converts a keydown event into an Electron accelerator string, or null if incomplete. */
export function acceleratorFromEvent(e: KeyboardEvent, platform: string): string | null {
  const mods: string[] = [];
  if (e.metaKey) mods.push(platform === 'darwin' ? 'Command' : 'Super');
  if (e.ctrlKey) mods.push('Control');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  const k = e.key;
  if (['Meta', 'Control', 'Alt', 'Shift', 'OS'].includes(k)) return null;
  let key: string | null;
  if (/^[a-z0-9]$/i.test(k)) key = k.toUpperCase();
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(k)) key = k;
  else if (k === ' ') key = 'Space';
  else if (e.code.startsWith('Key')) key = e.code.slice(3);
  else if (e.code.startsWith('Digit')) key = e.code.slice(5);
  else key = ({ ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Enter: 'Enter', Tab: 'Tab', Escape: 'Escape' } as Record<string, string>)[k] ?? null;
  if (!key || mods.length === 0) return null;
  return [...mods, key].join('+');
}

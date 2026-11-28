import type { PlatformAdapter } from './adapter';

export async function createAdapter(): Promise<PlatformAdapter> {
  if (process.platform === 'darwin') {
    const { MacAdapter } = await import('./macos');
    return new MacAdapter();
  }
  const { WindowsAdapter } = await import('./windows');
  return new WindowsAdapter();
}

export type { PlatformAdapter };

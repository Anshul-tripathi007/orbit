import { extOf } from '@shared/catalog';
import { EXECUTABLE_EXTENSIONS } from '@shared/constants';

/**
 * shell.openPath() would execute programs, so renderers may only open files Orbit itself produced,
 * and never anything with an executable extension.
 */
export function isSafeToOpen(path: string, isKnownOutput: (p: string) => boolean): boolean {
  if (!path || path.includes('\0')) return false;
  if (EXECUTABLE_EXTENSIONS.has(extOf(path))) return false;
  return isKnownOutput(path);
}

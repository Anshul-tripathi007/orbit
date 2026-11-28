import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { defaultSettings, parseSettings, settingsPatchSchema } from '@shared/validation';
import type { Settings } from '@shared/types';
import { readJsonSync, writeJsonAtomic } from './store';

/** Validated settings stored in <userData>/settings.json. */
export class SettingsStore extends EventEmitter {
  private value: Settings;
  private readonly file: string;

  constructor(dir: string, private platform: string = process.platform) {
    super();
    this.file = join(dir, 'settings.json');
    this.value = parseSettings(readJsonSync(this.file), platform);
  }

  get(): Settings {
    return this.value;
  }

  /** Applies a validated partial update. Throws a readable error on invalid input. */
  async update(patch: unknown): Promise<Settings> {
    const parsed = settingsPatchSchema.safeParse(patch);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new Error(`Invalid setting ${issue?.path.join('.') ?? ''}: ${issue?.message ?? 'invalid value'}`);
    }
    const prev = this.value;
    this.value = parseSettings({ ...prev, ...parsed.data }, this.platform);
    await writeJsonAtomic(this.file, this.value);
    this.emit('change', this.value, prev);
    return this.value;
  }

  async reset(): Promise<Settings> {
    const prev = this.value;
    // Watch folders survive a settings reset; they are managed separately in the UI.
    this.value = { ...defaultSettings(this.platform), watchFolders: prev.watchFolders, onboarded: true };
    await writeJsonAtomic(this.file, this.value);
    this.emit('change', this.value, prev);
    return this.value;
  }
}

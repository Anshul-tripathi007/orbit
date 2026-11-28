import { z } from 'zod';
import { MAX_INPUTS_PER_REQUEST, MAX_WATCH_FOLDERS } from './constants';
import { ACTIONS, OPTION_VALUES } from './catalog';
import type { ActionOptions, Settings } from './types';

// ───────────────────────────── settings ─────────────────────────────

/** Electron accelerator: modifiers + one key, e.g. "CommandOrControl+Shift+O". */
const ACCELERATOR_RE =
  /^((CommandOrControl|CmdOrCtrl|Command|Cmd|Control|Ctrl|Alt|Option|AltGr|Shift|Super|Meta)\+){1,4}([A-Z0-9]|F([1-9]|1[0-9]|2[0-4])|Space|Tab|Backspace|Delete|Insert|Return|Enter|Up|Down|Left|Right|Home|End|PageUp|PageDown|Escape|Esc|Plus|[`\-=[\];',./\\])$/;

export function isValidAccelerator(acc: string): boolean {
  if (!ACCELERATOR_RE.test(acc)) return false;
  const parts = acc.split('+');
  const mods = parts.slice(0, -1);
  if (new Set(mods).size !== mods.length) return false;
  // Shift alone is not a usable global shortcut modifier.
  return mods.some((m) => m !== 'Shift');
}

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const absolutePath = z
  .string()
  .min(1)
  .max(4096)
  .refine((p) => /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(p), 'must be an absolute path')
  .refine((p) => !p.includes('\0'), 'invalid path');

export const watchFolderSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  path: absolutePath,
  actionId: z.string().refine((id) => ACTIONS.has(id), 'unknown action'),
  options: z.record(z.string(), z.union([z.string().max(256), z.number(), z.boolean(), z.null()])).default({}),
  inputExtensions: z.array(z.string().regex(/^[a-z0-9]{1,10}$/)).max(50).default([]),
  outputDir: absolutePath.nullable().default(null),
  preset: z.enum(['light', 'medium', 'strong']).default('medium'),
  enabled: z.boolean().default(true),
  recursive: z.boolean().default(false)
});

export const settingsSchema = z.object({
  version: z.literal(1).default(1),
  theme: z.enum(['system', 'light', 'dark']).default('system'),
  shortcut: z.string().refine(isValidAccelerator, 'invalid shortcut').default('CommandOrControl+Shift+O'),
  dragGesture: z
    .object({ enabled: z.boolean(), modifier: z.enum(['ctrl', 'alt', 'shift', 'meta']) })
    .default({ enabled: true, modifier: 'ctrl' }),
  outputDir: absolutePath.nullable().default(null),
  imageQuality: z.number().int().min(1).max(100).default(85),
  videoQuality: z.enum(['high', 'balanced', 'small']).default('balanced'),
  hardwareAcceleration: z.boolean().default(true),
  qualityFirstSoftware: z.boolean().default(false),
  cropMode: z.enum(['center', 'smart']).default('smart'),
  fitBackground: z.enum(['blur', 'black', 'white', 'transparent', 'custom']).default('blur'),
  fitColor: hexColor.default('#000000'),
  preserveMetadata: z.boolean().default(false),
  paperSize: z.enum(['A4', 'Letter']).default('A4'),
  pdfDpi: z.number().int().min(36).max(600).default(150),
  maxConcurrentJobs: z.number().int().min(1).max(8).default(2),
  startAtLogin: z.boolean().default(false),
  backgroundMode: z.boolean().default(true),
  notifications: z.boolean().default(true),
  reducedMotion: z.enum(['system', 'on', 'off']).default('system'),
  historyRetentionDays: z.number().int().min(0).max(3650).default(90),
  showDropTarget: z.boolean().default(false),
  watchFolders: z.array(watchFolderSchema).max(MAX_WATCH_FOLDERS).default([]),
  pausedWatchFolders: z.boolean().default(false),
  onboarded: z.boolean().default(false)
});

export function platformDefaults(platform: string): Partial<Settings> {
  if (platform === 'darwin') {
    return { shortcut: 'Command+Shift+O', dragGesture: { enabled: false, modifier: 'alt' } };
  }
  return { shortcut: 'Super+Shift+O', dragGesture: { enabled: true, modifier: 'ctrl' } };
}

const hostPlatform = (): string => (globalThis as { process?: { platform?: string } }).process?.platform ?? 'unknown';

export function defaultSettings(platform: string = hostPlatform()): Settings {
  return settingsSchema.parse(platformDefaults(platform)) as Settings;
}

/**
 * Parses untrusted settings (from disk). Invalid fields fall back to defaults individually
 * instead of discarding the whole file.
 */
export function parseSettings(raw: unknown, platform: string = hostPlatform()): Settings {
  const defaults = defaultSettings(platform);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaults;
  const merged: Record<string, unknown> = { ...defaults };
  const shape = settingsSchema.shape as Record<string, z.ZodType>;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const fieldSchema = shape[key];
    if (!fieldSchema) continue;
    if (key === 'watchFolders' && Array.isArray(value)) {
      merged[key] = value
        .map((w) => watchFolderSchema.safeParse(w))
        .filter((r) => r.success)
        .map((r) => r.data)
        .slice(0, MAX_WATCH_FOLDERS);
      continue;
    }
    const r = fieldSchema.safeParse(value);
    if (r.success) merged[key] = r.data;
  }
  return settingsSchema.parse(merged) as Settings;
}

export const settingsPatchSchema = settingsSchema.partial().strict();

// ───────────────────────────── action options ─────────────────────────────

const e = <T extends readonly (string | number)[]>(vals: T) => z.enum(vals.map(String) as [string, ...string[]]);
const dims = z.number().int().min(1).max(32768);
const pageRange = z
  .string()
  .max(200)
  .regex(/^\s*(\d+(\s*-\s*\d+)?)?(\s*,\s*\d+(\s*-\s*\d+)?)*\s*$/, 'invalid page range');
const kindFilter = z.enum(['image', 'video', 'audio', 'pdf', 'document', 'data', 'archive', 'subtitle', 'folder', 'other']);

const optionSchemas: Record<string, z.ZodType> = {
  'image.convert': z.object({ format: e(OPTION_VALUES.imageFormat) }),
  'image.resize': z.object({
    preset: e(OPTION_VALUES.preset),
    width: dims.optional(),
    height: dims.optional(),
    keepAspect: z.boolean().optional()
  }),
  'image.compress': z.object({ level: e(OPTION_VALUES.level) }),
  'image.crop': z.object({ ratio: e(OPTION_VALUES.ratio), mode: e(OPTION_VALUES.cropMode).optional() }),
  'image.fit': z.object({
    ratio: e(OPTION_VALUES.ratio),
    background: e(OPTION_VALUES.background).optional(),
    color: hexColor.optional()
  }),
  'image.rotate': z.object({ degrees: z.union([z.literal(90), z.literal(180), z.literal(270)]) }),
  'image.grayscale': z.object({}),
  'image.strip-metadata': z.object({}),
  'image.to-pdf': z.object({}),
  'video.convert': z.object({ format: e(OPTION_VALUES.videoFormat) }),
  'video.extract-audio': z.object({ format: e(OPTION_VALUES.videoAudioFormat) }),
  'video.remove-audio': z.object({}),
  'video.resize': z.object({ preset: e(OPTION_VALUES.preset.filter((p) => p !== 'custom')) }),
  'video.compress': z.object({ level: e(OPTION_VALUES.level) }),
  'video.crop': z.object({ ratio: e(OPTION_VALUES.ratio) }),
  'video.fit': z.object({
    ratio: e(OPTION_VALUES.ratio),
    background: e(OPTION_VALUES.background).optional(),
    color: hexColor.optional()
  }),
  'video.subtitles': z.object({}),
  'media.inspect': z.object({}),
  'audio.convert': z.object({ format: e(OPTION_VALUES.audioFormat), bitrate: e(OPTION_VALUES.bitrate).optional() }),
  'audio.compress': z.object({ level: e(OPTION_VALUES.level) }),
  'pdf.to-image': z.object({
    format: e(OPTION_VALUES.pdfImageFormat),
    dpi: z.number().int().min(0).max(600).optional(),
    pages: pageRange.optional()
  }),
  'pdf.merge': z.object({}),
  'pdf.split': z.object({}),
  'pdf.compress': z.object({ level: e(OPTION_VALUES.level) }),
  'document.convert': z.object({ format: e(OPTION_VALUES.documentFormat) }),
  'data.convert': z.object({ format: e(OPTION_VALUES.dataFormat) }),
  'subtitle.convert': z.object({ format: e(OPTION_VALUES.subtitleFormat) }),
  'archive.create': z.object({}),
  'archive.extract': z.object({})
};

/** Validates options for an action, filling in defaults. Throws on unknown actions or bad values. */
export function parseActionOptions(actionId: string, raw: ActionOptions | undefined): ActionOptions {
  const action = ACTIONS.get(actionId);
  const schema = optionSchemas[actionId];
  if (!action || !schema) throw new Error(`Unknown action: ${actionId}`);
  const { kindFilter: kf, ...rest } = raw ?? {};
  const merged = { ...action.defaults, ...rest };
  const parsed = (schema as z.ZodObject).strict().parse(merged) as ActionOptions;
  if (kf !== undefined && kf !== null) parsed.kindFilter = kindFilter.parse(kf);
  return parsed;
}

export function hasOptionSchema(actionId: string): boolean {
  return actionId in optionSchemas;
}

// ───────────────────────────── IPC payloads ─────────────────────────────

const optionValue = z.union([z.string().max(512), z.number().finite(), z.boolean(), z.null()]);

export const convertRequestSchema = z.object({
  inputs: z.array(absolutePath).min(1).max(MAX_INPUTS_PER_REQUEST),
  actionId: z.string().refine((id) => ACTIONS.has(id), 'unknown action'),
  options: z.record(z.string().max(64), optionValue).optional(),
  outputDir: absolutePath.nullable().optional(),
  source: z.enum(['ring', 'app', 'watch', 'cli', 'history']),
  watchFolderId: z.string().max(64).optional()
});

export const pathListSchema = z.array(absolutePath).min(1).max(MAX_INPUTS_PER_REQUEST);
export const idSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
export const pathSchema = absolutePath;
export const acceleratorSchema = z.string().max(64).refine(isValidAccelerator, 'invalid shortcut');

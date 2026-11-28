/**
 * The conversion catalog: the single source of truth for which actions exist, which inputs
 * they accept, what they produce and how they are laid out in the radial menu.
 * Imported by the main process (validation, job planning) and every renderer (ring, UI).
 */
import { ASPECT_RATIOS, COMPRESSION_LEVELS, RESIZE_PRESETS } from './constants';
import type { ActionOptions, EngineName, FileInfo, FileKind, RingGroup, RingItem, RingLeaf } from './types';

export const EXTENSIONS: Record<Exclude<FileKind, 'folder' | 'other'>, readonly string[]> = {
  image: ['jpg', 'jpeg', 'png', 'webp', 'avif', 'heic', 'heif', 'tif', 'tiff', 'bmp', 'ico', 'svg', 'gif'],
  video: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'mpeg', 'mpg', 'm4v', 'wmv', 'flv', '3gp', 'ts', 'mts', 'm2ts', 'ogv'],
  audio: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'opus', 'wma', 'aiff', 'aif'],
  pdf: ['pdf'],
  document: ['docx', 'md', 'markdown', 'txt', 'html', 'htm'],
  data: ['json', 'csv', 'tsv', 'yaml', 'yml', 'toml', 'xlsx'],
  archive: ['zip'],
  subtitle: ['srt', 'vtt', 'ass', 'ssa']
};

const EXT_TO_KIND = new Map<string, FileKind>();
for (const [kind, exts] of Object.entries(EXTENSIONS)) for (const e of exts) EXT_TO_KIND.set(e, kind as FileKind);

export function extOf(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

export function kindForExt(ext: string): FileKind {
  return EXT_TO_KIND.get(ext.toLowerCase().replace(/^\./, '')) ?? 'other';
}

const MIME_PREFIX: [RegExp, FileKind][] = [
  [/^image\//, 'image'],
  [/^video\//, 'video'],
  [/^audio\//, 'audio'],
  [/^application\/pdf$/, 'pdf'],
  [/^application\/(zip|x-zip-compressed)$/, 'archive'],
  [/^text\/(markdown|plain|html)$/, 'document'],
  [/wordprocessingml/, 'document'],
  [/^(application\/json|text\/csv|text\/tab-separated-values|application\/(x-)?yaml|application\/toml)$/, 'data'],
  [/spreadsheetml/, 'data'],
  [/^(application\/x-subrip|text\/vtt)$/, 'subtitle']
];

/** Used in drop mode, where only the MIME type is known until the drop happens. */
export function kindForMime(mime: string): FileKind {
  for (const [re, kind] of MIME_PREFIX) if (re.test(mime)) return kind;
  return 'other';
}

// ───────────────────────────── action definitions ─────────────────────────────

export type OutputSpec = { type: 'file'; ext: string } | { type: 'folder' } | { type: 'files'; ext: string };

export interface ActionDef {
  id: string;
  label: string;
  engine: EngineName;
  kinds: FileKind[];
  /** Further restricts accepted extensions within the kinds. */
  inputExts?: readonly string[];
  /** 'each' = one job per input. 'combine' = one job for all inputs. */
  mode: 'each' | 'combine';
  minInputs?: number;
  /** Output must be smaller than the input or it is discarded. */
  compression?: boolean;
  /** Runs in the background worker thread (pure JS, CPU bound). */
  worker?: boolean;
  defaults: ActionOptions;
  output(inputExt: string, options: ActionOptions): OutputSpec;
  /** Suffix appended to the output stem. Format-only conversions return ''. */
  suffix(options: ActionOptions): string;
  describe(options: ActionOptions): string;
}

export const IMAGE_OUTPUTS = ['jpg', 'png', 'webp', 'avif', 'tiff', 'bmp', 'ico', 'gif', 'pdf'] as const;
export const VIDEO_OUTPUTS = ['mp4', 'mov', 'mkv', 'webm', 'avi', 'gif'] as const;
export const VIDEO_AUDIO_OUTPUTS = ['mp3', 'wav', 'm4a'] as const;
export const AUDIO_OUTPUTS = ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus'] as const;
export const PDF_IMAGE_OUTPUTS = ['png', 'jpg', 'webp'] as const;
export const DOCUMENT_OUTPUTS = ['pdf', 'html', 'txt'] as const;
export const DATA_OUTPUTS = ['json', 'csv', 'tsv', 'yaml', 'toml', 'xlsx'] as const;
export const SUBTITLE_OUTPUTS = ['srt', 'vtt', 'ass', 'ssa'] as const;

const str = (v: unknown, d: string): string => (typeof v === 'string' && v ? v : d);
const up = (s: string) => s.toUpperCase();
const ratioSlug = (r: string) => r.replace(':', 'x');

/** Normalised "same format" output for edit operations on images. */
export function imageEditOutputExt(inputExt: string): string {
  switch (inputExt) {
    case 'jpeg':
    case 'jpg':
    case 'heic':
    case 'heif':
      return 'jpg';
    case 'tif':
    case 'tiff':
      return 'tiff';
    case 'svg':
    case 'ico':
    case 'bmp':
      return 'png';
    default:
      return inputExt;
  }
}

/** Format kept by audio compression: lossy formats stay, lossless ones become FLAC (light) or M4A. */
export function audioCompressOutputExt(inputExt: string, level: string): string {
  if (['mp3', 'm4a', 'aac', 'ogg', 'opus'].includes(inputExt)) return inputExt === 'oga' ? 'ogg' : inputExt;
  return level === 'light' ? 'flac' : 'm4a';
}

export function videoEditOutputExt(inputExt: string): string {
  return ['mp4', 'mov', 'mkv', 'webm'].includes(inputExt) ? inputExt : 'mp4';
}

const defs: ActionDef[] = [
  // ── image ──
  {
    id: 'image.convert', label: 'Convert image', engine: 'image', kinds: ['image'], mode: 'each',
    defaults: { format: 'png' },
    output: (_e, o) => ({ type: 'file', ext: str(o.format, 'png') }),
    suffix: () => '',
    describe: (o) => `To ${up(str(o.format, 'png'))}`
  },
  {
    id: 'image.resize', label: 'Resize image', engine: 'image', kinds: ['image'], mode: 'each',
    defaults: { preset: '1080p', keepAspect: true },
    output: (e) => ({ type: 'file', ext: imageEditOutputExt(e) }),
    suffix: (o) => (o.preset === 'custom' ? `-${o.width ?? 'auto'}x${o.height ?? 'auto'}` : `-${str(o.preset, '1080p')}`),
    describe: (o) => (o.preset === 'custom' ? `Resize ${o.width ?? 'auto'}×${o.height ?? 'auto'}` : `Resize ${str(o.preset, '1080p')}`)
  },
  {
    id: 'image.compress', label: 'Compress image', engine: 'image', kinds: ['image'], mode: 'each', compression: true,
    inputExts: EXTENSIONS.image.filter((e) => e !== 'svg'),
    defaults: { level: 'medium' },
    output: (e) => ({ type: 'file', ext: imageEditOutputExt(e) }),
    suffix: () => '-compressed',
    describe: (o) => `Compress (${str(o.level, 'medium')})`
  },
  {
    id: 'image.crop', label: 'Crop image', engine: 'image', kinds: ['image'], mode: 'each',
    defaults: { ratio: '1:1', mode: 'auto' },
    output: (e) => ({ type: 'file', ext: imageEditOutputExt(e) }),
    suffix: (o) => `-${ratioSlug(str(o.ratio, '1:1'))}`,
    describe: (o) => `Crop ${str(o.ratio, '1:1')}`
  },
  {
    id: 'image.fit', label: 'Fit image', engine: 'image', kinds: ['image'], mode: 'each',
    defaults: { ratio: '1:1', background: 'auto' },
    output: (e) => ({ type: 'file', ext: imageEditOutputExt(e) }),
    suffix: (o) => `-fit-${ratioSlug(str(o.ratio, '1:1'))}`,
    describe: (o) => `Fit ${str(o.ratio, '1:1')}`
  },
  {
    id: 'image.rotate', label: 'Rotate image', engine: 'image', kinds: ['image'], mode: 'each',
    defaults: { degrees: 90 },
    output: (e) => ({ type: 'file', ext: imageEditOutputExt(e) }),
    suffix: (o) => `-rotated${o.degrees ?? 90}`,
    describe: (o) => `Rotate ${o.degrees ?? 90}°`
  },
  {
    id: 'image.grayscale', label: 'Grayscale', engine: 'image', kinds: ['image'], mode: 'each',
    defaults: {},
    output: (e) => ({ type: 'file', ext: imageEditOutputExt(e) }),
    suffix: () => '-grayscale',
    describe: () => 'Grayscale'
  },
  {
    id: 'image.strip-metadata', label: 'Remove EXIF', engine: 'image', kinds: ['image'], mode: 'each',
    inputExts: EXTENSIONS.image.filter((e) => e !== 'svg'),
    defaults: {},
    output: (e) => ({ type: 'file', ext: imageEditOutputExt(e) }),
    suffix: () => '-clean',
    describe: () => 'Remove EXIF'
  },
  {
    id: 'image.to-pdf', label: 'Combine into PDF', engine: 'image', kinds: ['image'], mode: 'combine', minInputs: 1,
    defaults: {},
    output: () => ({ type: 'file', ext: 'pdf' }),
    suffix: () => '',
    describe: () => 'Combine into one PDF'
  },
  // ── video ──
  {
    id: 'video.convert', label: 'Convert video', engine: 'video', kinds: ['video'], mode: 'each',
    defaults: { format: 'mp4' },
    output: (_e, o) => ({ type: 'file', ext: str(o.format, 'mp4') }),
    suffix: () => '',
    describe: (o) => `To ${up(str(o.format, 'mp4'))}`
  },
  {
    id: 'video.extract-audio', label: 'Extract audio', engine: 'video', kinds: ['video'], mode: 'each',
    defaults: { format: 'mp3' },
    output: (_e, o) => ({ type: 'file', ext: str(o.format, 'mp3') }),
    suffix: () => '',
    describe: (o) => `Extract audio (${up(str(o.format, 'mp3'))})`
  },
  {
    id: 'video.remove-audio', label: 'Remove audio', engine: 'video', kinds: ['video'], mode: 'each',
    defaults: {},
    output: (e) => ({ type: 'file', ext: videoEditOutputExt(e) }),
    suffix: () => '-muted',
    describe: () => 'Remove audio'
  },
  {
    id: 'video.resize', label: 'Resize video', engine: 'video', kinds: ['video'], mode: 'each',
    defaults: { preset: '1080p' },
    output: (e) => ({ type: 'file', ext: videoEditOutputExt(e) }),
    suffix: (o) => `-${str(o.preset, '1080p')}`,
    describe: (o) => `Resize ${str(o.preset, '1080p')}`
  },
  {
    id: 'video.compress', label: 'Compress video', engine: 'video', kinds: ['video'], mode: 'each', compression: true,
    defaults: { level: 'medium' },
    output: (e) => ({ type: 'file', ext: videoEditOutputExt(e) }),
    suffix: () => '-compressed',
    describe: (o) => `Compress (${str(o.level, 'medium')})`
  },
  {
    id: 'video.crop', label: 'Crop video', engine: 'video', kinds: ['video'], mode: 'each',
    defaults: { ratio: '9:16' },
    output: (e) => ({ type: 'file', ext: videoEditOutputExt(e) }),
    suffix: (o) => `-${ratioSlug(str(o.ratio, '9:16'))}`,
    describe: (o) => `Crop ${str(o.ratio, '9:16')}`
  },
  {
    id: 'video.fit', label: 'Fit video', engine: 'video', kinds: ['video'], mode: 'each',
    defaults: { ratio: '9:16', background: 'auto' },
    output: (e) => ({ type: 'file', ext: videoEditOutputExt(e) }),
    suffix: (o) => `-fit-${ratioSlug(str(o.ratio, '9:16'))}`,
    describe: (o) => `Fit ${str(o.ratio, '9:16')}`
  },
  {
    id: 'video.subtitles', label: 'Extract subtitles', engine: 'video', kinds: ['video'], mode: 'each',
    defaults: {},
    output: () => ({ type: 'files', ext: 'srt' }),
    suffix: () => '',
    describe: () => 'Extract subtitles'
  },
  {
    id: 'media.inspect', label: 'Media info', engine: 'video', kinds: ['video', 'audio'], mode: 'each',
    defaults: {},
    output: () => ({ type: 'file', ext: 'json' }),
    suffix: () => '.info',
    describe: () => 'Media info'
  },
  // ── audio ──
  {
    id: 'audio.convert', label: 'Convert audio', engine: 'audio', kinds: ['audio'], mode: 'each',
    defaults: { format: 'mp3', bitrate: 'auto' },
    output: (_e, o) => ({ type: 'file', ext: str(o.format, 'mp3') }),
    suffix: () => '',
    describe: (o) => `To ${up(str(o.format, 'mp3'))}`
  },
  {
    id: 'audio.compress', label: 'Compress audio', engine: 'audio', kinds: ['audio'], mode: 'each', compression: true,
    defaults: { level: 'medium' },
    output: (e, o) => ({ type: 'file', ext: audioCompressOutputExt(e, str(o.level, 'medium')) }),
    suffix: () => '-compressed',
    describe: (o) => `Compress (${str(o.level, 'medium')})`
  },
  // ── pdf ──
  {
    id: 'pdf.to-image', label: 'PDF to images', engine: 'pdf', kinds: ['pdf'], mode: 'each',
    defaults: { format: 'png', dpi: 0, pages: '' },
    output: (_e, o) => ({ type: 'files', ext: str(o.format, 'png') }),
    suffix: () => '',
    describe: (o) => `To ${up(str(o.format, 'png'))}`
  },
  {
    id: 'pdf.merge', label: 'Merge PDFs', engine: 'pdf', kinds: ['pdf'], mode: 'combine', minInputs: 2, worker: true,
    defaults: {},
    output: () => ({ type: 'file', ext: 'pdf' }),
    suffix: () => '-merged',
    describe: () => 'Merge PDFs'
  },
  {
    id: 'pdf.split', label: 'Split PDF', engine: 'pdf', kinds: ['pdf'], mode: 'each', worker: true,
    defaults: {},
    output: () => ({ type: 'folder' }),
    suffix: () => ' pages',
    describe: () => 'Split into pages'
  },
  {
    id: 'pdf.compress', label: 'Compress PDF', engine: 'pdf', kinds: ['pdf'], mode: 'each', compression: true,
    defaults: { level: 'light' },
    output: () => ({ type: 'file', ext: 'pdf' }),
    suffix: () => '-compressed',
    describe: (o) => `Compress (${str(o.level, 'light')})`
  },
  // ── documents ──
  {
    id: 'document.convert', label: 'Convert document', engine: 'document', kinds: ['document'], mode: 'each',
    defaults: { format: 'pdf' },
    output: (_e, o) => ({ type: 'file', ext: str(o.format, 'pdf') }),
    suffix: () => '',
    describe: (o) => `To ${up(str(o.format, 'pdf'))}`
  },
  // ── data ──
  {
    id: 'data.convert', label: 'Convert data', engine: 'data', kinds: ['data'], mode: 'each', worker: true,
    defaults: { format: 'json' },
    output: (_e, o) => ({ type: 'file', ext: str(o.format, 'json') }),
    suffix: () => '',
    describe: (o) => `To ${up(str(o.format, 'json'))}`
  },
  // ── subtitles ──
  {
    id: 'subtitle.convert', label: 'Convert subtitles', engine: 'subtitle', kinds: ['subtitle'], mode: 'each', worker: true,
    defaults: { format: 'srt' },
    output: (_e, o) => ({ type: 'file', ext: str(o.format, 'srt') }),
    suffix: () => '',
    describe: (o) => `To ${up(str(o.format, 'srt'))}`
  },
  // ── archives ──
  {
    id: 'archive.create', label: 'Create ZIP', engine: 'archive', mode: 'combine', minInputs: 1,
    kinds: ['image', 'video', 'audio', 'pdf', 'document', 'data', 'archive', 'subtitle', 'folder', 'other'],
    defaults: {},
    output: () => ({ type: 'file', ext: 'zip' }),
    suffix: () => '',
    describe: () => 'Compress to ZIP'
  },
  {
    id: 'archive.extract', label: 'Extract ZIP', engine: 'archive', kinds: ['archive'], mode: 'each',
    defaults: {},
    output: () => ({ type: 'folder' }),
    suffix: () => '',
    describe: () => 'Extract ZIP'
  }
];

export const ACTIONS: ReadonlyMap<string, ActionDef> = new Map(defs.map((d) => [d.id, d]));

export function getAction(id: string): ActionDef | undefined {
  return ACTIONS.get(id);
}

export function allActions(): ActionDef[] {
  return defs.slice();
}

/** Whether `action` can process a file with this kind/extension. */
export function actionAccepts(action: ActionDef, kind: FileKind, ext: string): boolean {
  if (!action.kinds.includes(kind)) return false;
  if (action.inputExts && kind !== 'folder' && !action.inputExts.includes(ext)) return false;
  return true;
}

/** Allowed values for each action option, used by validation and the Convert screen. */
export const OPTION_VALUES = {
  imageFormat: IMAGE_OUTPUTS,
  videoFormat: VIDEO_OUTPUTS,
  videoAudioFormat: VIDEO_AUDIO_OUTPUTS,
  audioFormat: AUDIO_OUTPUTS,
  pdfImageFormat: PDF_IMAGE_OUTPUTS,
  documentFormat: DOCUMENT_OUTPUTS,
  dataFormat: DATA_OUTPUTS,
  subtitleFormat: SUBTITLE_OUTPUTS,
  ratio: ASPECT_RATIOS,
  level: COMPRESSION_LEVELS,
  preset: [...Object.keys(RESIZE_PRESETS), 'custom'] as const,
  background: ['auto', 'blur', 'black', 'white', 'transparent', 'custom'] as const,
  cropMode: ['auto', 'center', 'smart'] as const,
  bitrate: ['auto', '96k', '128k', '160k', '192k', '256k', '320k'] as const,
  degrees: [90, 180, 270] as const
};

// ───────────────────────────── ring layouts ─────────────────────────────

const leaf = (actionId: string, label: string, icon: string, options: ActionOptions = {}, hint?: string): RingLeaf => ({
  type: 'action',
  id: `${actionId}:${JSON.stringify(options)}`,
  label,
  icon,
  actionId,
  options,
  hint
});
const group = (id: string, label: string, icon: string, children: RingLeaf[]): RingGroup => ({
  type: 'group',
  id,
  label,
  icon,
  children
});

const fmt = (actionId: string, format: string, extra: ActionOptions = {}) =>
  leaf(actionId, up(format), 'format', { format, ...extra }, `Convert to ${up(format)}`);

const ratioLeaves = (actionId: string) => ASPECT_RATIOS.map((r) => leaf(actionId, r, 'ratio', { ratio: r }));
const resizeLeaves = (actionId: string) =>
  (Object.keys(RESIZE_PRESETS) as (keyof typeof RESIZE_PRESETS)[]).map((p) =>
    leaf(actionId, p === '4k' ? '4K' : p, 'resize', { preset: p })
  );
const shrinkLeaves = (actionId: string) =>
  COMPRESSION_LEVELS.map((l) => leaf(actionId, l[0]!.toUpperCase() + l.slice(1), 'shrink', { level: l }));

const zipLeaf = () => leaf('archive.create', 'ZIP', 'zip', {}, 'Compress to ZIP');

function commonExt(files: FileInfo[]): string | null {
  const exts = new Set(files.map((f) => normaliseExt(f.ext)));
  return exts.size === 1 ? [...exts][0]! : null;
}

export function normaliseExt(ext: string): string {
  const e = ext.toLowerCase();
  if (e === 'jpeg') return 'jpg';
  if (e === 'tif') return 'tiff';
  if (e === 'yml') return 'yaml';
  if (e === 'htm') return 'html';
  if (e === 'markdown') return 'md';
  if (e === 'heif') return 'heic';
  if (e === 'oga') return 'ogg';
  return e;
}

function withoutSelf(items: RingLeaf[], self: string | null): RingLeaf[] {
  if (!self) return items;
  return items.filter((i) => !(i.options.format && normaliseExt(String(i.options.format)) === self));
}

function ringForKind(kind: FileKind, files: FileInfo[]): RingItem[] {
  const self = commonExt(files);
  const many = files.length > 1;
  switch (kind) {
    case 'image': {
      const top = withoutSelf([fmt('image.convert', 'png'), fmt('image.convert', 'jpg'), fmt('image.convert', 'webp')], self);
      const pdf = many
        ? leaf('image.to-pdf', 'PDF', 'pdf', {}, `Combine ${files.length} images into one PDF`)
        : fmt('image.convert', 'pdf');
      const more = withoutSelf(
        [
          fmt('image.convert', 'avif'),
          fmt('image.convert', 'tiff'),
          fmt('image.convert', 'gif'),
          fmt('image.convert', 'bmp'),
          fmt('image.convert', 'ico'),
          ...(many ? [fmt('image.convert', 'pdf')] : [])
        ],
        self
      );
      return [
        ...top,
        pdf,
        group('crop', 'Crop', 'crop', ratioLeaves('image.crop')),
        group('fit', 'Fit', 'fit', ratioLeaves('image.fit')),
        group('resize', 'Resize', 'resize', resizeLeaves('image.resize')),
        group('shrink', 'Shrink', 'shrink', shrinkLeaves('image.compress')),
        group('more', 'More', 'more', [
          ...more,
          leaf('image.rotate', 'Rotate', 'rotate', { degrees: 90 }, 'Rotate 90° clockwise'),
          leaf('image.grayscale', 'Gray', 'gray', {}, 'Grayscale'),
          leaf('image.strip-metadata', 'No EXIF', 'strip', {}, 'Remove EXIF / metadata'),
          zipLeaf()
        ])
      ];
    }
    case 'video':
      return [
        ...withoutSelf(
          [fmt('video.convert', 'mp4'), fmt('video.convert', 'mov'), fmt('video.convert', 'webm')],
          self
        ),
        leaf('video.convert', 'GIF', 'gif', { format: 'gif' }, 'Animated GIF'),
        group('audio', 'Audio', 'audio', [
          fmt('video.extract-audio', 'mp3'),
          fmt('video.extract-audio', 'wav'),
          fmt('video.extract-audio', 'm4a')
        ]),
        group('crop', 'Crop', 'crop', ratioLeaves('video.crop')),
        group('fit', 'Fit', 'fit', ratioLeaves('video.fit')),
        group('resize', 'Resize', 'resize', resizeLeaves('video.resize')),
        group('shrink', 'Shrink', 'shrink', shrinkLeaves('video.compress')),
        group('more', 'More', 'more', [
          ...withoutSelf([fmt('video.convert', 'mkv'), fmt('video.convert', 'avi')], self),
          leaf('video.remove-audio', 'Mute', 'mute', {}, 'Remove audio track'),
          leaf('video.subtitles', 'Subs', 'captions', {}, 'Extract subtitle tracks'),
          leaf('media.inspect', 'Info', 'info', {}, 'Save media info'),
          zipLeaf()
        ])
      ];
    case 'audio':
      return [
        ...withoutSelf(AUDIO_OUTPUTS.map((f) => fmt('audio.convert', f)), self),
        group('shrink', 'Shrink', 'shrink', shrinkLeaves('audio.compress')),
        group('more', 'More', 'more', [leaf('media.inspect', 'Info', 'info', {}, 'Save media info'), zipLeaf()])
      ];
    case 'pdf':
      return [
        ...PDF_IMAGE_OUTPUTS.map((f) => fmt('pdf.to-image', f)),
        ...(many ? [leaf('pdf.merge', 'Merge', 'merge', {}, `Merge ${files.length} PDFs`)] : []),
        leaf('pdf.split', 'Split', 'split', {}, 'Split into single pages'),
        group('shrink', 'Shrink', 'shrink', shrinkLeaves('pdf.compress')),
        zipLeaf()
      ];
    case 'document':
      return [...withoutSelf(DOCUMENT_OUTPUTS.map((f) => fmt('document.convert', f)), self), zipLeaf()];
    case 'data':
      return [...withoutSelf(DATA_OUTPUTS.map((f) => fmt('data.convert', f)), self), zipLeaf()];
    case 'subtitle':
      return [...withoutSelf(SUBTITLE_OUTPUTS.map((f) => fmt('subtitle.convert', f)), self), zipLeaf()];
    case 'archive':
      return [leaf('archive.extract', 'Extract', 'extract', {}, 'Extract ZIP'), zipLeaf()];
    default:
      return [zipLeaf()];
  }
}

const KIND_LABEL: Record<FileKind, string> = {
  image: 'Images', video: 'Videos', audio: 'Audio', pdf: 'PDFs', document: 'Docs', data: 'Data',
  archive: 'ZIPs', subtitle: 'Subs', folder: 'Folders', other: 'Files'
};
const KIND_ICON: Record<FileKind, string> = {
  image: 'image', video: 'film', audio: 'audio', pdf: 'pdf', document: 'doc', data: 'table',
  archive: 'zip', subtitle: 'captions', folder: 'folder', other: 'file'
};

/** Flattens a kind's ring into leaves (used for per-kind groups in mixed selections). */
function flattenLeaves(items: RingItem[]): RingLeaf[] {
  const out: RingLeaf[] = [];
  for (const i of items) {
    if (i.type === 'action') {
      if (i.actionId !== 'archive.create') out.push(i);
    } else if (i.id !== 'more') out.push(...i.children.slice(0, 3));
  }
  return out.slice(0, 9);
}

/** Builds the radial menu for a selection. Mixed selections get one group per file kind plus ZIP. */
export function buildRing(files: FileInfo[]): RingItem[] {
  if (files.length === 0) return [];
  const kinds = [...new Set(files.map((f) => f.kind))];
  if (kinds.length === 1) return ringForKind(kinds[0]!, files);
  const groups: RingItem[] = [];
  for (const kind of kinds) {
    if (kind === 'folder' || kind === 'other') continue;
    const subset = files.filter((f) => f.kind === kind);
    const children = flattenLeaves(ringForKind(kind, subset)).map((l) => ({
      ...l,
      id: `${kind}:${l.id}`,
      options: { ...l.options, kindFilter: kind }
    }));
    if (children.length) groups.push(group(`kind-${kind}`, KIND_LABEL[kind], KIND_ICON[kind], children));
  }
  groups.push(zipLeaf());
  return groups;
}

export function describeSelection(files: FileInfo[]): { title: string; subtitle: string } {
  if (files.length === 0) return { title: 'Drop files', subtitle: 'Release over an action' };
  if (files.length === 1) {
    const f = files[0]!;
    return { title: f.name, subtitle: f.isDirectory ? 'Folder' : f.ext.toUpperCase() || 'File' };
  }
  const kinds = [...new Set(files.map((f) => f.kind))];
  return {
    title: `${files.length} files`,
    subtitle: kinds.length === 1 ? KIND_LABEL[kinds[0]!] : 'Mixed'
  };
}

export function kindLabel(kind: FileKind): string {
  return KIND_LABEL[kind];
}
export function kindIcon(kind: FileKind): string {
  return KIND_ICON[kind];
}

/** Human description of a planned action. */
export function describeAction(actionId: string, options: ActionOptions): string {
  const a = ACTIONS.get(actionId);
  return a ? a.describe(options) : actionId;
}

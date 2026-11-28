export const APP_NAME = 'Orbit';
export const APP_ID = 'com.orbit.desktop';
export const APP_PROTOCOL = 'app';
export const APP_HOST = 'bundle';

/** Prefix for in-progress output files. Watchers and the UI ignore anything starting with it. */
export const TEMP_PREFIX = '.orbit-tmp-';
/** Default sub-folder used by watch folders so outputs never land in the watched folder itself. */
export const WATCH_OUTPUT_DIRNAME = 'Orbit Converted';
/** Fallback folder name (inside Documents) when the source folder is not writable. */
export const FALLBACK_OUTPUT_DIRNAME = 'Orbit Converted';

export const MAX_WATCH_FOLDERS = 20;
export const MAX_HISTORY_ENTRIES = 2000;
export const MAX_INPUTS_PER_REQUEST = 500;

export const LIMITS = {
  /** libvips pixel limit (≈ 16384 × 16384). Rejects decompression bombs. */
  imagePixels: 268_402_689,
  /** Maximum bytes read into memory for text-like inputs (documents, data, subtitles). */
  textBytes: 200 * 1024 * 1024,
  svgBytes: 20 * 1024 * 1024,
  docImageBytes: 25 * 1024 * 1024,
  pdfPages: 5000,
  pdfRasterPixels: 120_000_000,
  zipEntries: 100_000,
  zipTotalBytes: 20 * 1024 * 1024 * 1024,
  zipEntryBytes: 8 * 1024 * 1024 * 1024,
  /** Compression ratio above which (once past zipRatioFloorBytes) an archive is treated as a bomb. */
  zipMaxRatio: 1000,
  zipRatioFloorBytes: 512 * 1024 * 1024,
  dataRows: 2_000_000,
  xlsxCells: 20_000_000
} as const;

export const ASPECT_RATIOS = ['1:1', '4:5', '3:4', '9:16', '16:9', '4:3', '3:2'] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

export const RESIZE_PRESETS = {
  '4k': 2160,
  '1440p': 1440,
  '1080p': 1080,
  '720p': 720,
  '480p': 480,
  '360p': 360
} as const;
export type ResizePreset = keyof typeof RESIZE_PRESETS;

export const COMPRESSION_LEVELS = ['light', 'medium', 'strong'] as const;
export type CompressionLevel = (typeof COMPRESSION_LEVELS)[number];

/** Extensions Orbit never opens with shell.openPath (would execute code). */
export const EXECUTABLE_EXTENSIONS = new Set([
  'exe', 'bat', 'cmd', 'com', 'msi', 'msp', 'ps1', 'psm1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh',
  'scr', 'pif', 'lnk', 'reg', 'hta', 'cpl', 'jar', 'app', 'command', 'sh', 'pkg', 'dmg', 'workflow',
  'scpt', 'applescript', 'url', 'webloc', 'inetloc', 'terminal', 'tool', 'action'
]);

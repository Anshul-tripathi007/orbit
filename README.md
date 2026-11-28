# Orbit

**A fast, private file converter that lives at your cursor.** Select files, press a shortcut (or hold a modifier while dragging), and a radial menu appears. Pick an output and Orbit converts in the background. Results are saved next to the original. Everything runs locally: no cloud, no accounts, no telemetry, no watermarks.

Orbit ships as **two apps built from one codebase**: a native-feeling **macOS** app (Apple Silicon and Intel) and a **Windows** app (x64 and ARM64).

---

## Using Orbit

| | macOS | Windows |
|---|---|---|
| Open the ring for selected files | **⌘⇧O** in Finder | **Win+Shift+O** in File Explorer / on the desktop |
| Drag gesture | **Option + drag** files, drop on a slice (needs Accessibility permission, off by default) | **Ctrl + drag** files, drop on a slice |
| Right-click | Finder → Quick Actions → **Convert with Orbit** | **Convert with Orbit** (Win 11: *Show more options*) and **Send to → Orbit** |
| Other ways | Drop on the menu-bar icon or the floating drop target, or use the app window | Floating drop target, tray menu, or the app window |

Install the right-click integration from **Settings → Finder / File Explorer integration**.

**In the ring:** hover or click a slice. Slices with a little arc (Crop, Fit, Resize, Shrink, More) open a second ring. You can also press, drag and release. **← →** or **Tab** move between slices, **Enter** selects, **→** opens a submenu, **1–9** pick a slice directly, **Esc** or the centre cancels, and clicking outside cancels.

**Originals are never modified.** Results go next to the original as `photo.jpg`, then `photo (2).jpg`, and so on. Edits add a suffix (`photo-1080p.png`, `clip-compressed.mp4`). If the folder is read-only, results go to `Documents/Orbit Converted`.

### What it converts

| Type | Inputs | Outputs and operations |
|---|---|---|
| Images | JPG, PNG, WEBP, AVIF, HEIC/HEIF, TIFF, BMP, ICO, SVG, GIF | JPG, PNG, WEBP, AVIF, TIFF, BMP, ICO, GIF, PDF. Resize (4K…360p, custom), crop (smart or centre), fit (blur, colour or transparent background), rotate, grayscale, remove EXIF, compress, combine into one PDF |
| Video | MP4, MOV, MKV, WEBM, AVI, MPEG, M4V, WMV, … | MP4, MOV, MKV, WEBM, AVI, GIF. Extract audio (MP3/WAV/M4A), remove audio, resize, compress, crop, fit, extract text subtitles, media info. Lossless remux when possible. |
| Audio | MP3, WAV, M4A, AAC, FLAC, OGG, OPUS, … | All of these, with bitrate choice, compression and metadata/cover art kept |
| PDF | PDF | PNG/JPG/WEBP (page range + DPI), merge, split, compress (lossless or rasterised) |
| Documents | DOCX, Markdown, TXT, HTML | PDF (page numbers, bookmarks), HTML, TXT |
| Data | JSON, CSV, TSV, YAML, TOML, XLSX | Any of these. Leading zeros and long IDs preserved, nested JSON flattened, formula injection neutralised. |
| Subtitles | SRT, VTT, ASS, SSA | Any of these, with a warning when styling can't be kept |
| Archives | ZIP, any files/folders | Create ZIP, extract ZIP safely |

Compression has three presets (**Light / Medium / Strong**). If the result isn't smaller than the original, Orbit deletes it and tells you. Watch folders (up to 20) convert new files automatically, for example *HEIC in Downloads → JPG* or *WAV recordings → MP3*.

### Privacy and security

- All processing is local. Every Orbit window is blocked from network access, and Orbit makes no update checks or analytics calls.
- Renderers are sandboxed with context isolation, a strict CSP and validated IPC, and have no Node.js access.
- Documents are sanitised and rendered with JavaScript disabled. Images in documents load only from the document's own folder (no symlink escapes) and are never fetched remotely.
- ZIP extraction blocks Zip Slip, symlinks and ZIP bombs. Images have a pixel limit, and SVGs are stripped of external references.
- FFmpeg is called with argument arrays and a `file,pipe` protocol whitelist, and is killed on cancel.

---

## Development

Requirements: **Node.js 22.12+** (24 recommended). That's all: FFmpeg and all native modules come prebuilt. Users of the packaged app need nothing installed.

```bash
npm install          # also fetches FFmpeg for your platform and pdf.js fonts
npm run dev          # Electron + Vite with hot reload
npm run build        # production bundle into out/
npm start            # run the production bundle
```

### Quality checks

```bash
npm run typecheck    # strict TypeScript (main + renderer)
npm run lint         # ESLint
npm run test         # unit + integration + security (Vitest, real sharp/FFmpeg)
npm run edgetest     # edge cases: Unicode, empty/corrupted, duplicates, read-only, watch loops, multi-monitor
npm run selftest     # in-Electron: DOCX/MD/HTML→PDF, PDF→images, worker thread, network blocking, FFmpeg, HW encoders
npm run test:e2e     # Playwright drives the real app: pages, ring (keyboard + submenu), queue, toasts, IPC hardening
npm run test:all     # everything above
```

### Packaging

```bash
npm run dist:mac     # on macOS: DMG + ZIP for arm64 and x64
npm run dist:win     # on Windows: NSIS for x64 and arm64, portable x64
```

See [docs/DISTRIBUTION.md](docs/DISTRIBUTION.md) for unsigned builds, code signing, notarization and releases.

### Project layout

```
src/
  shared/        catalog.ts (single source of truth for actions + ring), types, zod validation, IPC contract, CSP
  main/
    app.ts       OrbitApp: wires everything together
    engines/     image · video · audio · pdf · document · data · archive · subtitle (+ worker thread for pure JS)
    jobs/        queue (concurrency, cancel, ineffective-compression check) and atomic, no-clobber output
    watcher/     watch folders (stability, loop guards, offline recovery)
    platform/    adapter.ts → macos.ts / windows.ts, gesture.ts
    windows/     main, ring overlay, toasts, drop target, Chromium render host
    security/    app:// protocol + CSP, network blocking, path/SVG/HTML safety
    ipc/         sender-checked, zod-validated handlers
  preload/       contextBridge APIs (window.orbit, window.orbitWorker)
  renderer/      app/ (React UI), overlay/ (SVG radial menu), toast/, dropzone/, worker/ (pdf.js)
native/
  macos/         Finder Quick Action (Automator workflow template)
  windows/       Explorer selection helper (PowerShell + C# COM shim)
tests/           unit · integration · security · edge · e2e
scripts/         fetch-binaries, prepare-dist, copy-pdfjs-assets, generate-icons
```

Further reading: [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) (architecture and dependency review), [PLATFORM_SUPPORT.md](PLATFORM_SUPPORT.md) (compatibility matrix and known limitations), [TASKS.md](TASKS.md) (milestones and test status), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

Orbit is MIT-licensed. The bundled FFmpeg binary is GPL-3.0. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

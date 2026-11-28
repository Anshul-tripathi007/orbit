# Orbit — Implementation Plan

Orbit is an offline file converter. It runs in the background, and a radial menu appears at the cursor when you activate it. One Electron + TypeScript codebase produces **two builds**: a macOS app (DMG/ZIP for Apple Silicon and Intel) and a Windows app (NSIS installer and portable exe for x64, plus an NSIS installer for ARM64).

## 0. Starting point

- The repository was empty and no reference README was attached, so the specification in the build request is the only functional reference. Nothing existed to reuse.
- Development host for this first pass: Windows 11 x64. The Windows build is built and tested locally. The macOS build uses the same code. It must be built on a Mac (`npm run dist:mac`) or on the GitHub Actions `macos-14` runner, because DMG creation, codesign and Finder/AppKit behaviour need macOS.

## 1. Architecture

```
┌──────────────────────────── main process (Node) ────────────────────────────┐
│ index.ts      lifecycle, single-instance lock, argv/open-file intake        │
│ settings.ts   zod-validated JSON store (atomic writes)                       │
│ history.ts    history + lifetime stats                                       │
│ jobs/         queue (concurrency, cancel), output allocator (no-clobber)     │
│ engines/      image · video · audio · pdf · document · data · archive · sub  │
│ watcher/      chokidar watch folders with stability + loop guards            │
│ platform/     adapter.ts → macos.ts / windows.ts, gesture.ts (uiohook)       │
│ windows/      main, overlay (ring), toast, dropzone, render host (hidden)    │
│ security/     path validation, limits, protocol + CSP, network blocking      │
└──────────────────────────────────────────────────────────────────────────────┘
           ▲ typed, zod-validated IPC (sender-checked) │
┌──────────┴───────── preload (contextBridge, sandboxed) ─────────────────────┐
│ window.orbit API — no Node, no fs, no shell exposed                          │
└──────────────────────────────────────────────────────────────────────────────┘
┌───────────────────────── renderers (React + Tailwind) ──────────────────────┐
│ app/      main window: Home, Convert, History, Watch folders, Settings, About│
│ overlay/  SVG radial menu (keyboard, pointer, drag-drop, reduced motion)     │
│ toast/    progress cards                                                     │
│ dropzone/ floating drop target                                               │
│ worker/   pdf.js rasteriser (hidden, network-blocked)                        │
└──────────────────────────────────────────────────────────────────────────────┘
```

`src/shared/catalog.ts` is the single source of truth. It maps file kinds to actions and actions to ring layouts, and both the renderers and the main process import it. Engines never depend on the operating system. Anything OS-specific goes through `PlatformAdapter`.

## 2. Dependency review

| Purpose | Package | License | Status / notes |
|---|---|---|---|
| Shell | electron 45 | MIT | current stable |
| Build | electron-vite 6, vite 8, electron-builder 26 | MIT | maintained |
| UI | react 19, zustand 5, tailwindcss 4 | MIT | maintained |
| Images | sharp 0.35 (libvips 8.18) | Apache-2.0 (libvips LGPL-3.0) | prebuilt for darwin/win32 x64+arm64, N-API (no Electron rebuild) |
| HEIC decode | heic-decode → libheif-js (WASM) | ISC / LGPL-3.0 | sharp's prebuilt libheif decodes AVIF only. HEVC decoding is not shipped in sharp because of patents. |
| Video/audio | FFmpeg 6.1.1 static (ffmpeg-static release b6.1.1) | GPL-3.0 | fetched per target by `scripts/fetch-binaries.mjs`. No win-arm64 build exists, so the x64 binary runs under Windows-on-ARM emulation. |
| PDF edit | @cantoo/pdf-lib | MIT | maintained fork; upstream `pdf-lib` unpublished since 2022 |
| PDF render | pdfjs-dist 6 | Apache-2.0 | runs in a hidden sandboxed renderer |
| DOCX | mammoth | BSD-2 | semantic conversion |
| Markdown | markdown-it | MIT | |
| HTML sanitise | sanitize-html | MIT | |
| YAML / TOML / CSV | yaml, smol-toml, papaparse | ISC / BSD-3 / MIT | yaml has alias-count limits (billion-laughs safe) |
| XLSX | exceljs | MIT | last release Dec 2024; acceptable, isolated behind data engine |
| ZIP | yauzl (read), yazl (write) | MIT | streaming, entry-size validation |
| Watch | chokidar 6 | MIT | |
| Global input | uiohook-napi | MIT | N-API prebuilds for mac/win x64+arm64 |
| Validation | zod 4 | MIT | |

Third-party notices are listed in `THIRD_PARTY_NOTICES.md`. FFmpeg is GPL-3.0, so distributing Orbit with the bundled binary carries GPL obligations. Orbit runs FFmpeg as a separate process (it is not linked) and ships FFmpeg's license, README and source pointer.

## 3. Platform limitations identified up front

1. **macOS global drag payloads.** A global mouse hook cannot read dragged file paths. Orbit therefore uses the hook only to notice an Option+drag. It then shows the ring as a real drop target, and the OS delivers file paths through normal drag-and-drop when you release over a slice. This needs Accessibility permission. The floating drop target, the menu-bar icon drop, the Quick Action and the global shortcut all work without it.
2. **Windows Ctrl+drag** works the same way: hook to detect, real OLE drop to deliver the paths.
3. **Finder selection** is read via AppleScript and needs Automation permission for Finder, which macOS prompts for automatically. It is used only when `lsappinfo` reports Finder as the frontmost app. Otherwise Orbit opens a file picker.
4. **Explorer selection** is read through Shell COM (`Shell.Application` windows matched by HWND, plus `IShellWindows.FindWindowSW(SWC_DESKTOP)` for the desktop). A persistent, warm PowerShell helper runs it, and paths are returned as JSON (never interpolated into a command).
5. **Windows 11 context menu**: classic `HKCU\Software\Classes\*\shell` verbs appear under "Show more options". A top-level Windows 11 entry needs a signed sparse MSIX package with an `IExplorerCommand` COM server. That is out of scope for an unsigned build and documented.
6. **Frosted glass**: Chromium cannot blur the desktop behind a transparent window, and macOS vibrancy and Windows acrylic are rectangular. The ring therefore uses a tinted translucent "glass" style rather than true background blur.
7. **HEIC** decoding uses WASM, so it is slower than native.

## 4. Security model (summary)

- `contextIsolation`, `sandbox`, `nodeIntegration: false`, `webSecurity` on every window. Windows cannot be opened or navigated.
- The production renderers are served from a custom `app://` protocol with a strict CSP header plus a build-time CSP meta tag. Every network request from any session is cancelled, except the Vite dev server during development.
- IPC: every handler checks that the sender frame belongs to one of Orbit's own windows, and parses its payload with zod.
- `openPath` and `reveal` only accept files Orbit produced (job and history outputs) and refuse executable extensions.
- Documents are sanitised, rendered with JavaScript disabled in a throwaway partition that only allows the single temp file, and have local images inlined only after a realpath containment check.
- FFmpeg: argument arrays only, `-protocol_whitelist file,pipe`, `file:` prefixed paths, and the process is killed on cancel.
- ZIP: path normalisation (Zip Slip), symlink rejection, entry, size and ratio limits, a free-space check, and a temp directory that is swapped in on success and removed on failure.
- Images: `limitInputPixels`, SVG external references stripped, header validation for the custom BMP and ICO decoders.
- Outputs: written to `.orbit-tmp-*` in the destination folder, then hard-link committed (atomic, no clobber). There is a fallback for filesystems without hard links and a fallback folder when the destination is read-only.

## 5. Milestones

Detailed checklists live in `TASKS.md`:

1. Foundation: scaffolding, IPC, settings, windows, tray, platform detection.
2. Engines: image, video, audio, PDF, document, data, archive, subtitle.
3. UX: radial menu, shortcuts, picker, drag-drop, queue, toasts, history.
4. Native: Finder/Explorer selection, Quick Action, context menu and Send To, gestures, login item.
5. Advanced: watch folders, smart crop, hardware acceleration, presets, accessibility.
6. Release: tests, CI (native macOS and Windows runners), packaging, docs.

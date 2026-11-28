# Orbit: tasks and status

Legend: `[x]` done and verified · `[~]` implemented, verification pending on the other OS or real hardware · `[ ]` not done

## Phase 1: Foundation
- [x] Electron 45 + React 19 + strict TypeScript + Vite (electron-vite) + Tailwind 4 + Zustand
- [x] Secure IPC: contextBridge API, sender-frame checks, zod validation of every payload
- [x] `app://` protocol with CSP header + build-time CSP meta, global network blocking, permission denial, navigation lock
- [x] Settings persistence (`userData/settings.json`, atomic writes, field-by-field recovery)
- [x] Main window: Home, Convert, History, Watch folders, Settings, About (light/dark, follows OS)
- [x] Tray (Windows) / menu bar (macOS) with recent conversions, watch-folder pause, drop target toggle
- [x] Platform adapter interface with macOS and Windows implementations

## Phase 2: Conversion engines
- [x] Image (sharp): all formats incl. custom BMP/ICO codecs, HEIC via WASM, SVG sanitising, EXIF orientation, alpha, animation
- [x] Video (FFmpeg): remux-first, H.264/VP9/MPEG-4, GIF, extract/remove audio, resize/crop/fit, subtitles, info
- [x] Audio: 7 formats, bitrate, compression, metadata + cover art
- [x] PDF: merge, split, lossless + rasterised compression, PDF→PNG/JPG/WEBP with page range and DPI
- [x] Documents: DOCX/MD/TXT/HTML → PDF (page numbers, bookmarks), HTML, TXT
- [x] Data: JSON/CSV/TSV/YAML/TOML/XLSX with type-preserving inference, flattening, formula-injection escaping
- [x] ZIP create/extract (hardened)
- [x] Subtitles: SRT/VTT/ASS/SSA with styling-loss warnings
- [x] Worker thread for CPU-bound pure-JS engines (data, subtitles, PDF merge/split)

## Phase 3: Core UX
- [x] SVG radial menu: spring animation, hover/click/press-drag-release, submenus, keyboard (arrows, Enter, 1–9, Esc), cancel centre, click-outside cancel, ARIA roles + live region, reduced motion
- [x] Drop-mode ring (OS drag-and-drop onto slices)
- [x] Screen-edge clamping per display work area, mixed-DPI bounds workaround
- [x] Global shortcut with conflict detection and recorder UI
- [x] File picker fallback, drag-and-drop in the app
- [x] Job queue: concurrency limit, cancel (kills FFmpeg / terminates worker), progress throttling
- [x] Toast progress cards (open, reveal, cancel, dismiss, error details), auto-hide
- [x] History: open, reveal, repeat, remove, clear (never deletes files), stats

## Phase 4: Native integration
- [x] Windows: Explorer/desktop selection helper (PowerShell + C# COM, Win 11 tabs). Smoke-tested; returns paths as JSON.
- [x] Windows: context-menu verb (HKCU) + Send To, removed by the uninstaller
- [~] macOS: Finder selection via AppleScript + `lsappinfo` frontmost check
- [~] macOS: Finder Quick Action (Automator workflow template installed to `~/Library/Services`)
- [~] Modifier+drag gesture (uiohook detection → ring as drop target). Code paths tested; physical drag gesture not exercised by automation on either OS.
- [x] Launch at login (Windows). [~] macOS (`SMAppService`).
- [~] macOS Dock hiding in background mode, menu-bar icon drop

## Phase 5: Advanced
- [x] Watch folders (≤20): stability wait, partial-download/lock-file filters, dedupe, loop guards, offline/reconnect recovery, pause
- [x] Smart crop (libvips attention strategy)
- [x] Hardware acceleration: detection by test encode (VideoToolbox / NVENC / QSV / AMF), automatic software fallback, quality-first switch
- [x] Compression presets with "ineffective" discard + size/percentage/duration display
- [x] Accessibility: keyboard-complete ring and UI, ARIA, focus rings, reduced motion

## Phase 6: Release
- [x] Security tests (Zip Slip, ZIP bombs, symlinks, malicious HTML/SVG, pixel bombs, formula injection, IPC validation, open-path restrictions, network blocking)
- [x] CI on native macOS and Windows runners (`ci.yml`), release builds (`release.yml`) with optional signing/notarisation
- [x] Windows packaging: NSIS installer (x64 + arm64 in one installer), portable x64 (built locally, unsigned). x64 build verified with self-test + e2e. ARM64 build not run on ARM hardware.
- [~] macOS packaging: config + scripts done. Must run `npm run dist:mac` on a Mac or in CI.
- [x] Documentation: README, IMPLEMENTATION_PLAN, PLATFORM_SUPPORT, DISTRIBUTION, THIRD_PARTY_NOTICES
- [ ] Code signing / notarisation (needs your Apple Developer ID and a Windows certificate)
- [ ] Performance profiling on real hardware (idle CPU/RAM, ring latency). Not measured yet; no numbers are claimed.

## Test results (Windows 11 x64, Node 24, Electron 45.5)

| Suite | Command | Result |
|---|---|---|
| Typecheck | `npm run typecheck` | ✅ 0 errors |
| Lint | `npm run lint` | ✅ 0 problems |
| Unit + integration + security | `npm test` | ✅ 158 / 158 |
| Edge cases | `npm run edgetest` | ✅ 15 passed, 1 skipped (read-only folder test is POSIX-only) |
| Electron self-test | `npm run selftest` | ✅ 15 / 15 (incl. 0 network requests during rendering, `h264_qsv` detected) |
| End-to-end (Playwright) | `npm run test:e2e` | ✅ 7 / 7 |
| Self-test **inside packaged** `win-unpacked/Orbit.exe` | `Orbit.exe --selftest` | ✅ 15 / 15 (asar + unpacked sharp + bundled FFmpeg + worker) |
| E2E against **packaged** app | `ORBIT_E2E_EXE=…/Orbit.exe npx playwright test` | ✅ 7 / 7 |
| macOS suites | CI `macos-14` | ⏳ not run yet. Push to GitHub or run locally on your Mac. |

Not executed (needs manual or hardware verification): real multi-monitor/high-DPI setups, physical Ctrl/Option-drag gestures, live Explorer/Finder selection with the shortcut, Quick Action invocation from Finder, Windows 11 context menu click-through, ARM64 Windows hardware.

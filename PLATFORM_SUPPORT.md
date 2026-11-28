# Platform support

Key: ✅ implemented and verified on this platform · 🟡 implemented, not yet verified on a real device (CI or manual run needed) · ⚠️ works with a documented limitation · ❌ not supported

"Verified" means the automated tests (unit, integration, security, edge, Electron self-test, Playwright e2e) ran and passed on that platform. The first development pass ran on **Windows 11 x64**. The macOS column is implemented in the same codebase, and the CI workflow (`.github/workflows/ci.yml`) runs the identical suites on `macos-14` (Apple Silicon). Until that has run, macOS-only integrations are marked 🟡.

## Targets

| Build | Architectures | Artifacts | Build host |
|---|---|---|---|
| macOS | arm64 (Apple Silicon), x64 (Intel) | `.dmg`, `.zip` per arch | macOS only (`npm run dist:mac`) |
| Windows | x64, arm64 | one NSIS installer containing x64 + arm64 (auto-selects at install), portable `.exe` (x64) | Windows (`npm run dist:win`) |

Minimum OS: macOS 12 Monterey or later (Electron 45), Windows 10 1809 or later / Windows 11. There is no universal macOS binary: FFmpeg ships per architecture, so separate arm64 and x64 DMGs are produced.

## Activation & native integration

| Feature | macOS | Windows | Notes |
|---|---|---|---|
| Global shortcut | 🟡 ⌘⇧O | ✅ Win+Shift+O | Customisable. If the shortcut is taken, Orbit reports the conflict in Settings. |
| Selected files in Finder / Explorer | 🟡 AppleScript (Automation permission, asked once) | ✅ Shell COM helper (foreground Explorer window and active Win 11 tab, plus the Desktop) | Helper smoke-tested on Windows. Reading a live Explorer selection was not exercised by automated tests. |
| File-picker fallback | 🟡 | ✅ | Used when no file manager is in front or nothing is selected. |
| Modifier + drag gesture | 🟡 ⚠️ Option+drag, needs Accessibility | 🟡 Ctrl+drag | A global hook (uiohook-napi) detects the drag, and the ring opens as a real drop target. The OS delivers file paths through normal drag-and-drop. No drag payload is read globally (macOS forbids it). |
| Floating drop target | 🟡 | ✅ (window created) | Always-on-top circle. Drop files to open the ring. |
| Menu bar / tray icon drop | 🟡 | ❌ | Windows tray icons cannot accept drops. Use the floating target instead. |
| Context menu | 🟡 Finder Quick Action "Convert with Orbit" (Automator workflow installed to `~/Library/Services`) | ✅ installs to HKCU registry + Send To (per-user, no admin) | ⚠️ Windows 11 shows classic verbs under "Show more options". A top-level entry needs a signed MSIX + `IExplorerCommand`. |
| Multiple files from the context menu | 🟡 `open -b` delivers all files | ✅ Send To passes all at once. The context menu starts one process per file, and Orbit merges them (350 ms debounce). | |
| Tray / menu-bar menu | 🟡 monochrome template icon | ✅ | Convert files, recent conversions, watch folders, settings, open, quit |
| Launch at login | 🟡 `SMAppService` (mainAppService) | ✅ Run key via `setLoginItemSettings` | Starts hidden. |
| Hide Dock icon in background | 🟡 | n/a | |
| Single instance | ✅ | ✅ | |

## Permissions (macOS)

| Permission | When requested | Without it |
|---|---|---|
| Automation → Finder | First shortcut press with Finder in front, or from Settings | Shortcut opens a file picker instead |
| Accessibility | Only when you enable the Option+drag gesture and click *Request* | Gesture stays off. Everything else works. |
| Full Disk Access | Never | — |

## Conversion engines

| Engine | macOS | Windows | Notes |
|---|---|---|---|
| Images (sharp/libvips) | 🟡 | ✅ | JPG, PNG, WEBP, AVIF, TIFF, GIF (animated), BMP and ICO (custom codecs), SVG (sanitised), HEIC (WASM decoder) |
| Video/audio (FFmpeg 6.1.1) | 🟡 | ✅ | Remux when compatible. VP9/Opus for WEBM. GIF palette pipeline. |
| Hardware encoding | 🟡 VideoToolbox | ✅ NVENC / Quick Sync / AMF *when present* | Each encoder must pass a test encode before use. `h264_qsv` was detected on the dev machine. Falls back to software at the same quality target. |
| PDF (pdf-lib, pdf.js) | 🟡 | ✅ | |
| Documents → PDF (Chromium printToPDF) | 🟡 | ✅ | JS disabled, network blocked, page numbers, outline/bookmarks |
| Data, subtitles, ZIP | 🟡 | ✅ | |
| FFmpeg on Windows ARM64 | — | ⚠️ | No native static build exists. The x64 binary runs under Windows 11's x64 emulation. |

## Known limitations

- **Frosted glass:** Chromium can't blur the desktop behind a transparent window, so the ring uses a translucent tinted glass style.
- **DOCX** conversion is semantic. Word's exact pagination and floating layouts are not reproduced.
- **Password-protected PDFs** are detected and rejected with a clear message. There is no password prompt.
- **Medium/Strong PDF compression** rasterises pages, so text becomes non-selectable. Orbit warns about this, and Light compression is lossless.
- **RAR/7z** are not supported (no maintained, secure pure implementation).
- **Read-only-folder fallback** is covered by an automated test on POSIX only. On Windows, the same code path (`isWritableDir` → Documents/Orbit Converted) is untested by automation.
- **Multiple monitors / mixed DPI:** ring placement is clamped to the work area of the display under the cursor, and bounds are applied twice on Windows to work around a mixed-DPI resizing quirk. The clamping is unit-tested. Real multi-monitor hardware has not been tested.
- **Unsigned builds** trigger Gatekeeper / SmartScreen warnings. See `docs/DISTRIBUTION.md`.

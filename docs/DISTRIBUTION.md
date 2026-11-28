# Building and distributing Orbit

Orbit produces two distributions from one codebase. Each must be built on its own operating system, either locally or with the GitHub Actions workflow `.github/workflows/release.yml`.

## macOS (on your Mac)

```bash
npm ci                    # also downloads FFmpeg for your Mac's arch and the pdf.js fonts
npm run dist:mac          # DMG + ZIP for arm64 and x64 → release/<version>/
npm run dist:mac:arm64    # Apple Silicon only (faster)
```

`scripts/prepare-dist.mjs` downloads FFmpeg/FFprobe for *both* architectures and installs sharp's prebuilt libvips for the non-host architecture, so a single Apple Silicon Mac can produce the Intel DMG too.

### Unsigned local builds

Without a Developer ID certificate the app is **not signed or notarized**, and Gatekeeper will block it on first launch. To run your own build:

1. Open the DMG and drag Orbit to Applications.
2. In Finder, right-click Orbit → **Open** → **Open**. On macOS 15 and later: System Settings → Privacy & Security → **Open Anyway**.

Do not distribute unsigned builds to other people as if they were trusted.

### Signing and notarization

1. Join the Apple Developer Program and create a **Developer ID Application** certificate.
2. Export it as `.p12` and set `CSC_LINK` (path or base64) and `CSC_KEY_PASSWORD`. electron-builder signs with the hardened runtime and `build/entitlements.mac.plist`.
3. Notarize: `xcrun notarytool submit Orbit-*.dmg --apple-id … --team-id … --password <app-specific password> --wait`, then `xcrun stapler staple`.
   The release workflow does this automatically when the `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` secrets exist.

## Windows (on a Windows PC)

```powershell
npm ci
npm run dist:win          # one NSIS installer (x64 + arm64, picks the right one), portable x64 → release\<version>\
npm run dist:win:x64      # x64 only
```

### Unsigned builds

SmartScreen shows "Windows protected your PC". Click **More info → Run anyway**. The installer is per-user and needs no administrator rights.

### Code signing

Provide an Authenticode certificate (OV/EV, or a cloud HSM such as Azure Trusted Signing) through `CSC_LINK` / `CSC_KEY_PASSWORD` (or `WIN_CSC_LINK`). electron-builder signs the executables and installer. EV certificates and Trusted Signing build SmartScreen reputation fastest.

## Release workflow

1. Bump `version` in `package.json` and commit.
2. Tag: `git tag v1.0.0 && git push --tags`.
3. GitHub Actions builds both platforms on native runners (`macos-14`, `windows-latest`), runs the tests and self-test, signs and notarizes if secrets are present, and creates a **draft** release with all artifacts.
4. Review the draft and publish.

Orbit has no auto-updater, by design: it makes no network requests.

## License obligations

- The bundled **FFmpeg** is GPL-3.0. Keep `FFMPEG_LICENSE.txt` / `FFMPEG_README.txt` (shipped in `Resources/binaries`) and provide or point to the corresponding source (see `THIRD_PARTY_NOTICES.md`).
- **libvips, libheif-js, libuiohook** are LGPL-3.0 and ship as unmodified, replaceable modules.
- Keep `THIRD_PARTY_NOTICES.md` in the distribution (electron-builder copies it to `Resources/`).

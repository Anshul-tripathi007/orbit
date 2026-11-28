# Third-party notices

Orbit is MIT-licensed. It bundles or depends on the components below, each under its own license. The full license texts are available in each package's folder inside the application bundle (`resources/app.asar` / `app.asar.unpacked/node_modules/<package>/LICENSE`) and from the linked projects.

## Bundled native binaries

| Component | Version | License | Notes |
|---|---|---|---|
| **FFmpeg / FFprobe** (static builds from [eugeneware/ffmpeg-static](https://github.com/eugeneware/ffmpeg-static) release `b6.1.1`) | 6.1.1 | **GPL-3.0-or-later** | Shipped as separate executables in `resources/binaries/` and started as child processes. The build configuration and license text ship next to the binaries (`FFMPEG_README.txt`, `FFMPEG_LICENSE.txt`). FFmpeg source code is available at <https://ffmpeg.org/download.html>. Windows builds come from <https://www.gyan.dev/ffmpeg/builds/> and macOS builds from <https://evermeet.cx/ffmpeg/> / <https://osxexperts.net/>. As GPL requires, recipients may obtain the corresponding source; anyone redistributing Orbit binaries must keep this notice and offer the source. |
| **libvips** (via sharp's `@img/sharp-libvips-*`) | 8.18 | LGPL-3.0-or-later | Dynamically linked shared library shipped unmodified. It can be replaced by the user. |
| **uiohook-napi** (bundles libuiohook) | 1.5 | MIT (binding) / **LGPL-3.0-or-later** (libuiohook) | Global input hook used only for the optional modifier+drag gesture. The prebuilt native addon statically includes libuiohook. Its source is in `node_modules/uiohook-napi/libuiohook/` and at <https://github.com/kwhat/libuiohook>. |

## JavaScript / WebAssembly dependencies

| Package | License |
|---|---|
| electron | MIT |
| sharp | Apache-2.0 |
| heic-decode | ISC |
| libheif-js (libheif compiled to WebAssembly) | LGPL-3.0 |
| @cantoo/pdf-lib | MIT |
| pdfjs-dist (pdf.js, incl. standard fonts and CMaps) | Apache-2.0 |
| mammoth | BSD-2-Clause |
| markdown-it | MIT |
| sanitize-html | MIT |
| papaparse | MIT |
| yaml | ISC |
| smol-toml | BSD-3-Clause |
| exceljs | MIT |
| yauzl / yazl | MIT |
| chokidar | MIT |
| zod | MIT |
| react / react-dom | MIT |
| zustand | MIT |
| tailwindcss (build-time) | MIT |

## LGPL components

libvips, libheif-js and libuiohook are LGPL-licensed. Orbit uses them unmodified, as separately loadable modules: native addons or shared libraries and a WebAssembly module in `node_modules`, outside the asar archive where they are native. You may replace them with compatible versions of your own. Their source is available from <https://github.com/libvips/libvips>, <https://github.com/catdad-experiments/libheif-js> and <https://github.com/kwhat/libuiohook>.

## Patents and codecs

HEVC/HEIC decoding is done by libheif-js. Whether patent licenses are needed for HEVC decoding depends on your jurisdiction and distribution model, so consult counsel before redistributing commercially. H.264 encoding uses the FFmpeg build's libx264 (GPL) or the platform's hardware encoder.

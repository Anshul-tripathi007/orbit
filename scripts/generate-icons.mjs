#!/usr/bin/env node
// Generates Orbit's app, tray and menu-bar icons from vector sources (no binary assets in git needed).
import sharp from 'sharp';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const icons = join(root, 'assets', 'icons');
const build = join(root, 'build');
mkdirSync(icons, { recursive: true });
mkdirSync(build, { recursive: true });

// Full-colour app icon (rounded square, macOS-style grid with margin).
const app = (size) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8b86ff"/><stop offset="1" stop-color="#4338ca"/></linearGradient>
    <radialGradient id="hl" cx="35%" cy="25%" r="70%"><stop offset="0" stop-color="#fff" stop-opacity=".35"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
  </defs>
  <rect x="100" y="100" width="824" height="824" rx="190" fill="url(#bg)"/>
  <rect x="100" y="100" width="824" height="824" rx="190" fill="url(#hl)"/>
  <g transform="rotate(-50 512 512)" fill="none" stroke="#fff" stroke-linecap="round">
    <circle cx="512" cy="512" r="250" stroke-width="64" stroke-dasharray="1180 390"/>
  </g>
  <circle cx="512" cy="512" r="88" fill="#fff"/>
  <circle cx="704" cy="300" r="46" fill="#fff" opacity=".9"/>
</svg>`;

// Monochrome glyph for the macOS menu bar (template image) and the Windows tray.
const glyph = (size, color) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 32 32">
  <g transform="rotate(-50 16 16)" fill="none" stroke="${color}" stroke-linecap="round"><circle cx="16" cy="16" r="10.5" stroke-width="3" stroke-dasharray="49 17"/></g>
  <circle cx="16" cy="16" r="3.6" fill="${color}"/>
</svg>`;

const png = (svg) => sharp(Buffer.from(svg)).png().toBuffer();

function ico(images) {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, data }, i) => {
    const o = 6 + i * 16;
    header[o] = size >= 256 ? 0 : size;
    header[o + 1] = size >= 256 ? 0 : size;
    header.writeUInt16LE(1, o + 4);
    header.writeUInt16LE(32, o + 6);
    header.writeUInt32LE(data.length, o + 8);
    header.writeUInt32LE(offset, o + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map((i) => i.data)]);
}

writeFileSync(join(build, 'icon.png'), await png(app(1024)));
writeFileSync(join(icons, 'icon.png'), await png(app(512)));
const appIco = [];
for (const s of [16, 24, 32, 48, 64, 128, 256]) appIco.push({ size: s, data: await png(app(s)) });
writeFileSync(join(build, 'icon.ico'), ico(appIco));

writeFileSync(join(icons, 'trayTemplate.png'), await png(glyph(16, '#000')));
writeFileSync(join(icons, 'trayTemplate@2x.png'), await png(glyph(32, '#000')));
const trayIco = [];
for (const s of [16, 20, 24, 32, 48]) trayIco.push({ size: s, data: await png(glyph(s, '#6d68ff')) });
writeFileSync(join(icons, 'tray.ico'), ico(trayIco));
console.log('Icons written to build/ and assets/icons/');

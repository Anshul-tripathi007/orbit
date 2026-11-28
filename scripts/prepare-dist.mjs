#!/usr/bin/env node
// Prepares per-architecture native dependencies before electron-builder runs:
//  - downloads FFmpeg/FFprobe for each target arch
//  - installs sharp's prebuilt libvips package for each target arch (npm only installs the host's)
// Usage: node scripts/prepare-dist.mjs <mac|win> [arch]
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const [target, onlyArch] = process.argv.slice(2);
if (target !== 'mac' && target !== 'win') {
  console.error('usage: prepare-dist.mjs <mac|win> [arch]');
  process.exit(1);
}
if (target === 'mac' && process.platform !== 'darwin') {
  console.error('macOS builds must run on macOS (DMG creation and code signing need macOS). Use the GitHub Actions workflow or a Mac.');
  process.exit(1);
}
const platform = target === 'mac' ? 'darwin' : 'win32';
const arches = onlyArch ? [onlyArch] : target === 'mac' ? ['arm64', 'x64'] : ['x64', 'arm64'];
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const sharpPkg = JSON.parse(readFileSync(join(root, 'node_modules', 'sharp', 'package.json'), 'utf8'));
const optional = sharpPkg.optionalDependencies ?? {};

for (const arch of arches) {
  execFileSync(process.execPath, [join(root, 'scripts', 'fetch-binaries.mjs'), '--platform', platform, '--arch', arch], { stdio: 'inherit' });
  const pkgs = Object.entries(optional)
    .filter(([name]) => name === `@img/sharp-${platform}-${arch}` || name === `@img/sharp-libvips-${platform}-${arch}`)
    .map(([name, version]) => `${name}@${version}`);
  if (pkgs.length) {
    console.log(`installing ${pkgs.join(' ')}`);
    execFileSync(npm, ['install', '--no-save', '--force', '--ignore-scripts', ...pkgs], { stdio: 'inherit', cwd: root, shell: process.platform === 'win32' });
  }
}
execFileSync(process.execPath, [join(root, 'scripts', 'copy-pdfjs-assets.mjs')], { stdio: 'inherit' });
execFileSync(process.execPath, [join(root, 'scripts', 'generate-icons.mjs')], { stdio: 'inherit' });

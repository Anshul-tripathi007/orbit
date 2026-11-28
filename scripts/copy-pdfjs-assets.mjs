#!/usr/bin/env node
// Copies pdf.js standard fonts and CMaps into the renderer's public folder so PDFs with
// non-embedded or CJK fonts render offline.
import { cpSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'node_modules', 'pdfjs-dist');
const dest = join(root, 'src', 'renderer', 'public', 'pdfjs');
mkdirSync(dest, { recursive: true });
cpSync(join(src, 'standard_fonts'), join(dest, 'standard_fonts'), { recursive: true });
cpSync(join(src, 'cmaps'), join(dest, 'cmaps'), { recursive: true });
console.log(`pdf.js assets copied to ${dest}`);

#!/usr/bin/env node
/**
 * Astro copies public/ into dist/ before markdown/mermaid runs.
 * @beoe/rehype-mermaid writes SVG files into astro/public/beoe afterwards,
 * so they must be copied into dist or every diagram 404s.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(ROOT, 'astro', 'public', 'beoe');
const dest = path.join(ROOT, 'astro', 'dist', 'beoe');

const referenced = new Set();
function collect(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) collect(file);
    else if (entry.isFile() && entry.name.endsWith('.html')) {
      for (const match of fs.readFileSync(file, 'utf8').matchAll(/(?:src|srcset|href)=["'][^"']*?\/beoe\/([^"'\s,<>/]+\.svg)/g)) referenced.add(match[1]);
    }
  }
}
collect(path.join(ROOT, 'astro', 'dist'));
for (const file of referenced) {
  if (!fs.existsSync(path.join(src, file))) {
    console.error('referenced Mermaid SVG missing after render');
    process.exit(65);
  }
}
if (!fs.existsSync(src)) {
  process.stdout.write(`${JSON.stringify({ ok: true, copied: 0, referenced: 0 })}\n`);
  process.exit(0);
}

fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.cpSync(src, dest, { recursive: true });

const files = fs.readdirSync(src).filter((name) => name.endsWith('.svg'));
process.stdout.write(`${JSON.stringify({ ok: true, copied: files.length, referenced: referenced.size })}\n`);

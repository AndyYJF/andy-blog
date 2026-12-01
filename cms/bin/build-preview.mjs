import { build } from 'esbuild';
import fs from 'node:fs/promises';
await fs.mkdir('public', { recursive: true });
await build({
  entryPoints: ['src/scripts/preview-frame.js'],
  outfile: 'public/preview-frame.js',
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  minify: true,
});
await fs.writeFile(
  'public/preview.css',
  (await fs.readFile('../astro/src/styles/global.css', 'utf8')) +
    '\n' +
    (await fs.readFile('../scripts/cms-preview/preview.css', 'utf8')),
);
await fs.mkdir('public/katex', { recursive: true });
await fs.copyFile('../astro/node_modules/katex/dist/katex.min.css', 'public/katex/katex.min.css');
await fs.cp('../astro/node_modules/katex/dist/fonts', 'public/katex/fonts', { recursive: true });

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Version 1 measures the site's build code and static assets. The deployment
// marker identifies its baseline even when the builder uses an overlay.
const inputs = [
  'package.json', 'package-lock.json', 'scripts',
  'astro/package.json', 'astro/package-lock.json', 'astro/tsconfig.json',
  'astro/astro.config.mjs', 'astro/src', 'astro/public',
];
const generated = new Set([
  'astro/src/content', 'astro/src/generated/release-state.ts', 'astro/public/beoe',
]);

function deploymentMarker(root, name, pattern) {
  try {
    const value = fs.readFileSync(path.join(root, name), 'utf8').trim();
    return pattern.test(value) ? value : null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export function releaseSource(root) {
  const hash = createHash('sha256');
  function include(relative) {
    if (generated.has(relative)) return;
    const file = path.join(root, relative);
    if (fs.statSync(file).isDirectory()) {
      for (const name of fs.readdirSync(file).sort()) include(relative + '/' + name);
      return;
    }
    const digest = createHash('sha256').update(fs.readFileSync(file)).digest();
    hash.update(relative).update('\0').update(digest);
  }
  for (const relative of inputs) include(relative);

  const imageRevision = process.env.BUILDER_SOURCE_REVISION || '';
  const fromImage = /^[0-9a-f]{40}$/.test(imageRevision);
  return {
    revision: fromImage ? imageRevision : deploymentMarker(root, '.deploy-source-revision', /^[0-9a-f]{40}$/),
    kind: fromImage ? 'builder-image' : deploymentMarker(root, '.deploy-source-kind', /^[a-zA-Z0-9._-]{1,80}$/),
    buildFilesSha256: hash.digest('hex'),
    digestVersion: 1,
  };
}

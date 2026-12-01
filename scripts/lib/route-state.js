import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const releaseId = /^\d{8}T\d{6}Z-[a-f0-9]{8}$/;
const files = [['routes', 'route-map.json'], ['metaRoutes', 'meta-route-map.json']];
const read = async file => JSON.parse(await fs.readFile(file, 'utf8'));
export function validateRouteSeed(seed) {
  if (!seed || !(seed.parent === null || releaseId.test(seed.parent)) ||
      files.some(([key]) => !seed[key] || typeof seed[key] !== 'object' || Array.isArray(seed[key]))) {
    throw new Error('invalid route state');
  }
}
async function generation(dataDir) {
  const link = path.join(dataDir, '.route-state/current');
  try {
    const target = await fs.readlink(link);
    if (target !== 'bootstrap' && !releaseId.test(target)) throw new Error('invalid route generation');
    return target;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}
export async function readRouteSeed(dataDir) {
  const id = await generation(dataDir);
  const dir = id ? path.join(dataDir, '.route-state', id) : dataDir;
  const seed = {parent: id === 'bootstrap' ? null : id};
  for (const [key, name] of files) seed[key] = await read(path.join(dir, name));
  validateRouteSeed(seed);
  return seed;
}
async function swapLink(target, file) {
  const tmp = file + '.' + randomUUID();
  await fs.symlink(target, tmp);
  await fs.rename(tmp, file);
}
async function storeGeneration(root, id, seed) {
  const dir = await fs.mkdtemp(path.join(root, '.prepare-'));
  try {
    for (const [key, name] of files) {
      const file = path.join(dir, name);
      await fs.writeFile(file, JSON.stringify(seed[key], null, 2) + '\n');
      await fs.chmod(file, 0o644);
    }
    await fs.chmod(dir, 0o755);
    try {
      await fs.rename(dir, path.join(root, id));
    } catch (error) {
      if (!['EEXIST','ENOTEMPTY'].includes(error.code)) throw error;
      for (const [key,name] of files) {
        const previous = await read(path.join(root, id, name));
        if (JSON.stringify(previous) !== JSON.stringify(seed[key])) throw new Error('route generation collision: ' + id);
      }
    }
  } finally {
    await fs.rm(dir, {recursive: true, force: true});
  }
}
// Only this pointer advances. Rollback of static pages does not release assigned IDs.
export async function acceptReleaseRoutes(dataDir, releaseDir, {recover = false, check = false} = {}) {
  const id = path.basename(releaseDir);
  if (!releaseId.test(id)) throw new Error('invalid route release ID');
  const seed = await read(path.join(releaseDir, 'route-state.json'));
  validateRouteSeed(seed);
  const old = await readRouteSeed(dataDir);
  if (old.parent === id) return;
  if (seed.parent !== old.parent) {
    if (recover) return; // a rollback or an older candidate cannot rewind the registry
    throw new Error('candidate was built from a different route generation');
  }
  for (const [key] of files) {
    for (const [id, entry] of Object.entries(old[key])) {
      const next = seed[key][id];
      if (!next || next.routeId !== entry.routeId || next.canonicalPath !== entry.canonicalPath) {
        throw new Error('existing route identity changed: ' + key + '/' + id);
      }
    }
  }
  if (check) return;
  const root = path.join(dataDir, '.route-state');
  await fs.mkdir(root, {recursive:true});
  await fs.chmod(root, 0o755);
  if (!await generation(dataDir)) {
    await storeGeneration(root, 'bootstrap', old);
    await swapLink('bootstrap', path.join(root, 'current'));
  }
  for (const [, name] of files) {
    const file = path.join(dataDir, name);
    const target = '.route-state/current/' + name;
    if ((await fs.lstat(file)).isSymbolicLink()) {
      if (await fs.readlink(file) !== target) throw new Error('unexpected route link: ' + file);
    } else {
      await swapLink(target, file);
    }
  }
  await storeGeneration(root, id, seed);
  await swapLink(id, path.join(root, 'current'));
}

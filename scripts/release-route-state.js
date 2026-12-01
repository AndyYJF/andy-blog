import fs from 'node:fs/promises';
import path from 'node:path';
import { readRouteSeed, acceptReleaseRoutes } from './lib/route-state.js';
import { preserveLiveMoments } from './preserve-live-moment-routes.js';

const [operation, dataDir, file] = process.argv.slice(2);
if (operation === 'recover') {
  let current;
  try {
    current = await fs.realpath(path.join(file, 'current'));
    await fs.access(path.join(current, 'route-state.json'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    // Older releases do not contain a registry checkpoint.
    current = null;
  }
  if (current) await acceptReleaseRoutes(dataDir, current, {recover:true});
} else if (operation === 'attach') {
  const live = path.join(process.env.WWW_ROOT, 'current');
  const snapshot = JSON.parse(await fs.readFile(file, 'utf8'));
  snapshot.routeSeed = await readRouteSeed(dataDir);
  preserveLiveMoments(snapshot.routeSeed.routes, path.join(live, 'nginx/release-http.conf'));
  const next = file + '.with-routes';
  await fs.writeFile(next, JSON.stringify(snapshot), {mode:0o600});
  await fs.rename(next, file);
} else if (operation === 'check' || operation === 'accept') {
  await acceptReleaseRoutes(dataDir, file, {check:operation === 'check'});
} else {
  throw new Error('expected recover, attach, check or accept');
}

import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { copyBuildBaseline } from './cms-build-workspace.js';
import { atomicJson } from './cms-package.js';
import { validateSnapshot } from './cms-contracts.js';
async function execute(repo, argv, cwd, env) {
  return new Promise((resolve, reject) => {
    let output = '';
    const child = spawn(process.execPath, argv, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('formal preview build timeout'));
    }, 300000);
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (data) => {
        output = (output + data).slice(-16000);
      });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', async (code) => {
      clearTimeout(timer);
      try {
        await fs.appendFile(path.join(cwd, 'cms-preview-last-build.log'), '\nBUILD_PHASE ' + argv.join(' ') + '\n' + output, { mode: 0o600 });
        code === 0 ? resolve() : reject(new Error(`formal preview build exit ${code}`));
      } catch (e) {
        reject(e);
      }
    });
  });
}
export async function formalBuild(repo, output, input) {
  const snapshot = validateSnapshot(structuredClone(input.snapshot)),
    cid = Number(input.cid),
    candidate = snapshot.contents.find((r) => Number(r.cid) === cid);
  const workingDraft = ['post_draft','page_draft'].includes(candidate?.type) && Number(candidate.parent || 0) === 0;
  if (!candidate || (!['post', 'page'].includes(candidate.type) && !workingDraft))
    throw new Error('preview candidate not found');
  // Only this saved draft is projected as a visible candidate in a private,
  // isolated workspace. SQL and production route maps are never changed.
  if (workingDraft) candidate.type = candidate.type === 'page_draft' ? 'page' : 'post';
  if (!Number(candidate.created) || Number(candidate.created) > snapshot.snapshotEpoch) candidate.created = snapshot.snapshotEpoch;
  candidate.status = 'publish';
  candidate.password = null;
  await copyBuildBaseline(repo, output);
  const routesFile = path.join(output, 'data/route-map.json'),
    routes = JSON.parse(await fs.readFile(routesFile, 'utf8'));
  if (routes[String(cid)]) {
    routes[String(cid)].state = 'active';
    delete routes[String(cid)].disposition;
  } else if (candidate.type === 'page')
    routes[String(cid)] = {
      kind: 'page',
      state: 'active',
      routeId: `preview-${cid}`,
      canonicalPath: `/preview-${cid}/`,
      sourceSlug: candidate.slug,
      feedGuid: `urn:preview:${cid}`,
      commentKey: `/preview-${cid}/`,
      legacyPaths: [],
    };
  await atomicJson(routesFile, routes);
  const file = path.join(output, 'preview-input.json');
  await atomicJson(file, snapshot);
  const env = {
    ...process.env,
    SNAPSHOT_EPOCH: String(snapshot.snapshotEpoch),
    FIXTURE_PATH: file,
    TZ: 'Asia/Shanghai',
  };
  for (const key of Object.keys(env))
    if (
      /^(?:DB_|CMS_|SSH_)/.test(key) ||
      (!key.startsWith('PUBLIC_') && /(?:PASSWORD|SECRET|TOKEN|API_KEY)/.test(key))
    )
      delete env[key];
  delete env.CONTENT_BACKUP_DIR;
  await execute(repo, ['scripts/sync-typecho.js'], output, env);
  const astro = path.join(output, 'astro');
  await fs.mkdir(path.join(astro, 'public/beoe'), { recursive: true });
  await execute(repo, ['../scripts/patch-beoe-cache-forward.js'], astro, env);
  await execute(
    repo,
    [path.join(astro, 'node_modules/astro/bin/astro.mjs'), 'build'],
    astro,
    env,
  );
  await execute(repo, ['../scripts/copy-beoe-to-dist.js'], astro, env);
  await execute(repo, ['../scripts/patch-beoe-alt.js'], astro, env);
  await fs.mkdir(path.join(astro, 'dist/katex'), { recursive: true });
  await fs.copyFile(
    path.join(repo, 'astro/node_modules/katex/dist/katex.min.css'),
    path.join(astro, 'dist/katex/katex.min.css'),
  );
  await fs.cp(
    path.join(repo, 'astro/node_modules/katex/dist/fonts'),
    path.join(astro, 'dist/katex/fonts'),
    { recursive: true },
  );
  const resultRoutes = JSON.parse(await fs.readFile(routesFile)),
    route = resultRoutes[String(cid)],
    relative = path.posix.join(route.canonicalPath, 'index.html').replace(/^\//, '');
  const htmlFile = path.join(astro, 'dist', relative);
  await fs.stat(htmlFile);
  return { dist: path.join(astro, 'dist'), html: relative, canonicalPath: route.canonicalPath };
}

import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { copyBuildBaseline } from './lib/cms-build-workspace.js';
import { args, run, readJson } from './lib/cms-cli.js';
import { validateSnapshot, compareSnapshots } from './lib/cms-contracts.js';
import { atomicJson } from './lib/cms-package.js';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
async function command(argv, cwd, env, log) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, argv, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (chunk) => {
      log.push(chunk.toString());
      process.stdout.write(chunk);
    });
    child.stderr.on('data', (chunk) => {
      log.push(chunk.toString());
      process.stderr.write(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`shadow command exit ${code}`)),
    );
  });
}

await run(async () => {
  const { options } = args(),
    left = validateSnapshot(await readJson(options.typecho)),
    right = validateSnapshot(await readJson(options.cms));
  if (compareSnapshots(left, right).length)
    throw new Error('shadow inputs differ; resolve snapshot differences before building');
  const renderBaseline = options['render-baseline'], metadataFixture = options['netease-metadata-fixture'];
  if (renderBaseline && !path.isAbsolute(renderBaseline)) throw new Error('absolute render baseline required');
  if (metadataFixture && !path.isAbsolute(metadataFixture)) throw new Error('absolute metadata fixture required');
  const output = options.output;
  if (!output || !path.isAbsolute(output)) throw new Error('absolute new --output required');
  const rel = path.relative(repo, output);
  if (!rel.startsWith('..') && !path.isAbsolute(rel) && !rel.startsWith('.planning' + path.sep))
    throw new Error('shadow output must be outside public source trees or inside .planning');
  await fs.mkdir(output);
  const report = {
    snapshotEpoch: left.snapshotEpoch,
    roots: {},
    comparisons: [],
    externalData:
      'same code/epoch/dependencies; external outputs are compared without ignore rules',
  };
  await atomicJson(path.join(output, 'inputs-typecho.json'), left);
  await atomicJson(path.join(output, 'inputs-cms.json'), right);
  try {
    for (const source of ['typecho', 'cms']) {
      const root = path.join(output, source);
      await copyBuildBaseline(repo, root);
      report.roots[source] = root;
      if (renderBaseline || source === 'cms') {
        for (const directory of ['.cache', 'public/beoe']) {
          const baseline = renderBaseline ? path.join(renderBaseline, directory) : path.join(output, 'typecho/astro', directory);
          try {
            await fs.cp(baseline, path.join(root, 'astro', directory), { recursive: true });
          } catch (e) {
            if (e.code !== 'ENOENT') throw e;
          }
        }
        report.renderCache =
          renderBaseline ? 'Both sources begin with the same frozen warm rendering cache and SVG files; Astro content caches remain separate' : 'Typecho warmup cache and SVG files frozen as common rendering inputs; Astro content caches remain separate';
      }
      const env = {
        ...process.env,
        FIXTURE_PATH: path.join(output, `inputs-${source}.json`),
        SNAPSHOT_EPOCH: String(left.snapshotEpoch),
        TZ: 'Asia/Shanghai',
        CONTENT_SOURCE: source,
      };
      for (const key of Object.keys(env))
        if (/^(?:DB_|CMS_(?:DB_|READ_DB_))/.test(key)) delete env[key];
      delete env.CONTENT_BACKUP_DIR;
      if (metadataFixture) {
        env.SHADOW_NETEASE_METADATA = metadataFixture;
        env.NODE_OPTIONS = (env.NODE_OPTIONS || '') + ' --import=' + new URL('./lib/cms-shadow-fetch.js', import.meta.url).href;
        report.externalMetadata = 'The same recorded provider metadata is supplied to both builds; no output differences are ignored';
      }
      const log = [];
      await command(['scripts/sync-typecho.js'], root, env, log);
      await command(['scripts/build-legacy-url-map.js'], root, env, log);
      await command(['scripts/prerender-en.js'], root, env, log);
      const astro = path.join(root, 'astro');
      await command(['../scripts/patch-beoe-cache-forward.js'], astro, env, log);
      await command(
        [path.join(astro, 'node_modules/astro/bin/astro.mjs'), 'build'],
        astro,
        env,
        log,
      );
      for (const script of ['copy-beoe-to-dist.js', 'build-pagefind.mjs', 'patch-beoe-alt.js'])
        await command([`../scripts/${script}`], astro, env, log);
      await fs.writeFile(path.join(output, `${source}-build.log`), log.join(''));
    }
    for (const directory of ['astro/src/content', 'data', 'astro/dist']) {
      const name = directory.replaceAll('/', '-'),
        log = [];
      await command(
        [
          'scripts/compare-dist.js',
          path.join(output, 'typecho', directory),
          path.join(output, 'cms', directory),
          '--report',
          path.join(output, `${name}-diff.json`),
        ],
        repo,
        process.env,
        log,
      );
      report.comparisons.push({ directory, equal: true });
    }
    for (const file of [
      'manifest.json',
      'zh-manifest.json',
      'i18n-selection.json',
      'i18n-prerender-report.json',
    ]) {
      const a = await fs.readFile(path.join(output, 'typecho/astro/.cache', file)),
        b = await fs.readFile(path.join(output, 'cms/astro/.cache', file));
      if (!a.equals(b)) throw new Error('shadow manifest differs: ' + file);
      report.comparisons.push({ file: 'astro/.cache/' + file, equal: true });
    }
    report.ok = true;
    await atomicJson(path.join(output, 'shadow-report.json'), report);
    console.log(JSON.stringify({ ok: true, report: path.join(output, 'shadow-report.json') }));
  } catch (e) {
    report.ok = false;
    report.error = e.message;
    await atomicJson(path.join(output, 'shadow-report.json'), report);
    throw e;
  }
});

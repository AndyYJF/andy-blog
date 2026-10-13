import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { systemctl } from './lib/cms-build-control.js';
import { args, run } from './lib/cms-cli.js';
import { atomicJson } from './lib/cms-package.js';
import { sha256 } from './lib/cms-contracts.js';
const service = 'blog-rebuild-1panel.service',
  watch = 'blog-rebuild-1panel.path';
await run(async () => {
  const { options } = args(),
    runtime = options.runtime,
    receiptFile = options.receipt;
  if (
    !runtime ||
    !path.isAbsolute(runtime) ||
    !receiptFile ||
    !path.isAbsolute(receiptFile) ||
    !['typecho', 'cms'].includes(options.source)
  )
    throw new Error('absolute --runtime --receipt and --source typecho|cms required');
  const root = await fs.realpath(runtime),
    marker = path.join(root, 'source-transition.json');
  if (options.execute !== true) {
    console.log(
      JSON.stringify({
        execute: false,
        actions: [
          'pause enqueue and all writer/consumer entrypoints',
          `mask ${watch} and ${service}`,
          'wait full service lifecycle, including switch/observe',
          'capture retained requests and snapshot hashes',
        ],
        runtime: root,
      }),
    );
    return;
  }
  if (options['enqueue-paused'] !== true)
    throw new Error(
      'pause rebuild API/other enqueue entrypoints first, then pass --enqueue-paused',
    );
  let transition;
  try {
    transition = JSON.parse(await fs.readFile(marker, 'utf8'));
    if (transition.source !== options.source)
      throw new Error('different source transition already active');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    transition = {
      operation: crypto.randomUUID(),
      source: options.source,
      startedAt: new Date().toISOString(),
    };
    await fs.writeFile(marker, JSON.stringify(transition), { mode: 0o600, flag: 'wx' });
  }
  await systemctl(['mask', '--runtime', '--now', watch]);
  await systemctl(['mask', '--runtime', service]);
  const timeout = Number(options.timeout || 1000);
  if (!Number.isFinite(timeout) || timeout < 1 || timeout > 1800)
    throw new Error('invalid drain timeout');
  const started = performance.now();
  let terminal;
  while (true) {
    const { stdout } = await systemctl(['show', service, '--property=ActiveState', '--value']),
      state = stdout.trim();
    if (['inactive', 'failed'].includes(state)) {
      terminal = state;
      break;
    }
    if (!['active', 'activating', 'deactivating', 'reloading', 'refreshing'].includes(state))
      throw new Error(`unrecognized service state: ${state}`);
    if (performance.now() - started > timeout * 1000)
      throw new Error(
        'drain timed out; transition marker and masks retained; do not switch source',
      );
    await new Promise((r) => setTimeout(r, 1000));
  }
  const archive = path.join(root, 'transition-history', transition.operation);
  await fs.mkdir(archive, { recursive: true, mode: 0o700 });
  const inventory = [];
  for (const name of [
    'pending',
    'dirty',
    'current-job.json',
    'retry-count',
    'snapshot-export.json',
    'building',
  ]) {
    const file = path.join(root, name);
    try {
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('unsafe runtime entry');
      const data = await fs.readFile(file);
      await fs.writeFile(path.join(archive, name), data, { mode: 0o600 });
      inventory.push({ file: name, size: data.length, sha256: sha256(data) });
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
  const spool = path.join(root, 'spool');
  try {
    for (const entry of await fs.readdir(spool, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const data = await fs.readFile(path.join(spool, entry.name));
      await fs.mkdir(path.join(archive, 'spool'), { recursive: true, mode: 0o700 });
      await fs.writeFile(path.join(archive, 'spool', entry.name), data, { mode: 0o600 });
      inventory.push({ file: `spool/${entry.name}`, size: data.length, sha256: sha256(data) });
    }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  await atomicJson(receiptFile, {
    ...transition,
    runtime: root,
    terminal,
    drainedAt: new Date().toISOString(),
    inventory,
    archive,
    enqueuePaused: true,
    requiresFreshExport: true,
  });
  console.log(
    JSON.stringify({
      ok: true,
      operation: transition.operation,
      terminal,
      retainedEntries: inventory.length,
      receipt: receiptFile,
    }),
  );
});

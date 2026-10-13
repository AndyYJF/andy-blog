import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { systemctl } from './lib/cms-build-control.js';
import { args, run, readJson } from './lib/cms-cli.js';
import { atomicJson } from './lib/cms-package.js';
import { validateSnapshot, sha256 } from './lib/cms-contracts.js';
await run(async () => {
  const { options } = args(),
    receipt = await readJson(options.receipt),
    snapshot = validateSnapshot(await readJson(options.snapshot));
  if (
    !['typecho', 'cms'].includes(options.source) ||
    !receipt.drainedAt ||
    !receipt.enqueuePaused ||
    !path.isAbsolute(receipt.runtime)
  )
    throw new Error('invalid transition receipt/source');
  const root = await fs.realpath(receipt.runtime),
    marker = path.join(root, 'source-transition.json'),
    archive = path.join(root, 'transition-history', receipt.operation);
  let transition;
  try {
    transition = await readJson(marker);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    transition = await readJson(path.join(archive, 'completed-transition.json'));
  }
  if (root !== receipt.runtime || transition.operation !== receipt.operation)
    throw new Error('runtime/operation guard mismatch');
  if (snapshot.snapshotEpoch < Math.floor(new Date(receipt.drainedAt).getTime() / 1000) - 5)
    throw new Error('snapshot predates drain; export again from the selected source');
  if (options.execute !== true) {
    console.log(
      JSON.stringify({
        execute: false,
        source: options.source,
        reconcile: receipt.inventory.length,
        snapshotEpoch: snapshot.snapshotEpoch,
      }),
    );
    return;
  }
  if (options['source-group-verified'] !== true)
    throw new Error('verify exporter/worker/observe/backup source group first');
  // One new request covers all retained work after a fresh source export.
  // Existing originals stay in transition-history; no old snapshot is reused.
  const event = {
    event: 'cms-source-transition-reconcile',
    ts: Math.floor(Date.now() / 1000),
    nonce: crypto.randomBytes(16).toString('hex'),
    source: options.source,
    transition: receipt.operation,
    snapshotHash: sha256(JSON.stringify(snapshot)),
    snapshotEpoch: snapshot.snapshotEpoch,
    retainedEntries: receipt.inventory.length,
  };
  await atomicJson(path.join(root, 'pending'), event);
  await fs.mkdir(archive, { recursive: true, mode: 0o700 });
  await systemctl([
    'unmask',
    '--runtime',
    'blog-rebuild-1panel.service',
    'blog-rebuild-1panel.path',
  ]);
  await systemctl(['reset-failed', 'blog-rebuild-1panel.service']);
  try {
    await fs.rename(marker, path.join(archive, 'completed-transition.json'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  await systemctl(['start', 'blog-rebuild-1panel.path']);
  await atomicJson(path.join(archive, 'resume-receipt.json'), {
    source: options.source,
    event,
    resumedAt: new Date().toISOString(),
  });
  console.log(
    JSON.stringify({
      ok: true,
      reconciled: true,
      source: options.source,
      snapshotEpoch: snapshot.snapshotEpoch,
    }),
  );
});

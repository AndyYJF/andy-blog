import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const repo = fileURLToPath(new URL('../', import.meta.url));
function command(script, argv, env) {
  return new Promise((resolve) => {
    let stderr = '',
      stdout = '';
    const child = spawn(process.execPath, [path.join(repo, 'scripts', script), ...argv], { env });
    child.stdout.on('data', (v) => (stdout += v));
    child.stderr.on('data', (v) => (stderr += v));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}
test('actual drain/resume scripts await full service states; retain old flags, fresh export and retry failed resume', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cms-drain-')),
    runtime = path.join(root, 'runtime'),
    control = path.join(root, 'control'),
    script = path.join(root, 'fake-systemctl.sh');
  await fs.mkdir(runtime);
  await fs.mkdir(control);
  await fs.mkdir(path.join(runtime, 'spool'));
  for (const name of [
    'pending',
    'dirty',
    'current-job.json',
    'retry-count',
    'snapshot-export.json',
    'building',
  ])
    await fs.writeFile(path.join(runtime, name), JSON.stringify({ fixture: name }));
  await fs.writeFile(path.join(runtime, 'spool', 'job-legacy.json'), '{}');
  await fs.writeFile(
    script,
    `#!/usr/bin/env bash\nset -euo pipefail\necho "$*" >> "$CMS_TEST_CONTROL_DIR/calls"\nif [[ "$1" == show ]]; then\n n=0; [[ ! -f "$CMS_TEST_CONTROL_DIR/count" ]] || n=$(cat "$CMS_TEST_CONTROL_DIR/count"); n=$((n+1)); echo "$n" > "$CMS_TEST_CONTROL_DIR/count"; case "$n" in 1) echo activating;; 2) echo active;; 3) echo deactivating;; *) echo inactive;; esac\nfi\nif [[ "$1" == start && -f "$CMS_TEST_CONTROL_DIR/fail-start" ]]; then exit 1; fi\n`,
  );
  const env = {
      ...process.env,
      NODE_ENV: 'test',
      CMS_DRAIN_TEST_SCRIPT: script,
      CMS_TEST_CONTROL_DIR: control,
    },
    receipt = path.join(root, 'receipt.json');
  const held = await command(
    'quiesce-cms-builds.js',
    [
      '--runtime',
      runtime,
      '--receipt',
      receipt,
      '--source',
      'typecho',
      '--execute',
      '--enqueue-paused',
      '--timeout',
      '10',
    ],
    env,
  );
  assert.equal(held.status, 0, held.stderr);
  const result = JSON.parse(await fs.readFile(receipt));
  assert.equal(result.terminal, 'inactive');
  assert.equal(result.inventory.length, 7);
  assert.equal(await fs.readFile(path.join(control, 'count'), 'utf8'), '4\n');
  assert.equal(
    await fs.readFile(path.join(runtime, 'dirty'), 'utf8'),
    JSON.stringify({ fixture: 'dirty' }),
  );
  const snapshot = path.join(root, 'fresh.json');
  await fs.writeFile(
    snapshot,
    JSON.stringify({
      schemaVersion: 2,
      snapshotEpoch: Math.floor(Date.now() / 1000) - 100,
      contents: [],
      relations: [],
      fields: [],
      metas: [],
    }),
  );
  const params = [
    '--receipt',
    receipt,
    '--snapshot',
    snapshot,
    '--source',
    'cms',
    '--execute',
    '--source-group-verified',
  ];
  assert.notEqual((await command('resume-cms-builds.js', params, env)).status, 0);
  await fs.writeFile(
    snapshot,
    JSON.stringify({
      schemaVersion: 2,
      snapshotEpoch: Math.floor(Date.now() / 1000),
      contents: [],
      relations: [],
      fields: [],
      metas: [],
    }),
  );
  await fs.writeFile(path.join(control, 'fail-start'), '1');
  assert.notEqual((await command('resume-cms-builds.js', params, env)).status, 0);
  await fs.rename(path.join(control, 'fail-start'), path.join(control, 'recorded-start-failure'));
  const resumed = await command('resume-cms-builds.js', params, env);
  assert.equal(resumed.status, 0, resumed.stderr);
  const pending = JSON.parse(await fs.readFile(path.join(runtime, 'pending')));
  assert.equal(pending.source, 'cms');
  assert.equal(pending.retainedEntries, 7);
  await assert.rejects(
    fs.stat(path.join(runtime, 'source-transition.json')),
    (e) => e.code === 'ENOENT',
  );
  assert.equal(
    JSON.parse(await fs.readFile(path.join(result.archive, 'pending'))).fixture,
    'pending',
  );
  const calls = await fs.readFile(path.join(control, 'calls'), 'utf8');
  assert(calls.includes('mask --runtime --now blog-rebuild-1panel.path'));
  assert(calls.includes('mask --runtime blog-rebuild-1panel.service'));
  assert(calls.includes('reset-failed blog-rebuild-1panel.service'));
});

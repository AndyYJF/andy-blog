import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import crypto from 'node:crypto';
import { validateSnapshot, compareSnapshots } from './lib/cms-contracts.js';
test('unified export chooses explicit source and fails closed; readonly MySQL branches agree', async () => {
  const config = JSON.parse(await fs.readFile(process.env.CMS_TEST_DB_CONFIG, 'utf8'));
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 33317);
  const conn = await mysql.createConnection(config),
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cms-source-')),
    epoch = String(Math.floor(Date.now() / 1000));
  try {
    const [[count]] = await conn.query(
      "SELECT COUNT(*) n FROM information_schema.TABLES WHERE TABLE_SCHEMA='cms_mirror_local' AND TABLE_NAME='cms_contents'",
    );
    assert.equal(Number(count.n), 1, 'run migration integration before source test');
    // Both libraries come from the real round-trip fixture; freeze mode after it.
    await conn.query("UPDATE cms_mirror_local.cms_runtime_state SET mode='mirror' WHERE id=1");
    const password = crypto.randomBytes(32).toString('hex');
    await conn.query("CREATE USER IF NOT EXISTS 'cms_source_fixture'@'127.0.0.1' IDENTIFIED BY ?", [
      password,
    ]);
    await conn.query("ALTER USER 'cms_source_fixture'@'127.0.0.1' IDENTIFIED BY ?", [password]);
    for (const schema of ['typecho_local', 'cms_mirror_local'])
      await conn.query(`GRANT SELECT ON ${schema}.* TO 'cms_source_fixture'@'127.0.0.1'`);
    const reader = await mysql.createConnection({
      ...config,
      user: 'cms_source_fixture',
      password,
      database: 'typecho_local',
    });
    try {
      await assert.rejects(
        reader.query("INSERT INTO typecho_contents(title) VALUES('forbidden')"),
        (e) => e.code === 'ER_TABLEACCESS_DENIED_ERROR',
      );
    } finally {
      await reader.end();
    }
    const configEnv = (stem) =>
      Object.fromEntries(
        Object.entries({
          HOST: config.host,
          PORT: String(config.port),
          USER: 'cms_source_fixture',
          PASSWORD: password,
          NAME: stem === 'DB_' ? 'typecho_local' : 'cms_mirror_local',
        }).map(([k, v]) => [stem + k, v]),
      );
    const run = (extra, out) =>
      spawnSync(
        process.execPath,
        [fileURLToPath(new URL('export-content-snapshot.js', import.meta.url))],
        {
          env: {
            ...process.env,
            ...configEnv('DB_'),
            ...configEnv('CMS_READ_DB_'),
            SNAPSHOT_EPOCH: epoch,
            EXPORT_SNAPSHOT_JSON: path.join(directory, out),
            ...extra,
          },
          encoding: 'utf8',
        },
      );
    const a = run({}, 'typecho.json'),
      b = run({ CONTENT_SOURCE: 'cms', CMS_EXPORT_PURPOSE: 'shadow' }, 'cms.json');
    assert.equal(a.status, 0, a.stderr);
    assert.equal(b.status, 0, b.stderr);
    const left = validateSnapshot(
        JSON.parse(await fs.readFile(path.join(directory, 'typecho.json'))),
      ),
      right = validateSnapshot(JSON.parse(await fs.readFile(path.join(directory, 'cms.json'))));
    assert.deepEqual(compareSnapshots(left, right), []);
    assert.notEqual(
      run({ CONTENT_SOURCE: 'cms', CMS_EXPORT_PURPOSE: 'production' }, 'mirror-production.json')
        .status,
      0,
    );
    const invalid = run({ CONTENT_SOURCE: 'unknown' }, 'invalid.json');
    assert.notEqual(invalid.status, 0);
    const bad = run({ CONTENT_SOURCE: 'cms', CMS_READ_DB_NAME: 'cms_no_such_library' }, 'bad.json');
    assert.notEqual(bad.status, 0);
    await assert.rejects(fs.stat(path.join(directory, 'bad.json')), (e) => e.code === 'ENOENT');
  } finally {
    await conn.end();
  }
});

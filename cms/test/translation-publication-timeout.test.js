import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import mysql from 'mysql2/promise';
import { migrateCms } from '../src/lib/migrations.js';
import { saveTranslation, approveTranslation } from '../src/lib/i18n.js';
import { sourceHash } from '../../scripts/lib/i18n-store.js';

const configFile = process.env.CMS_TIMEOUT_TEST_DB_CONFIG;
const execute = promisify(execFile);
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

test('approved English publication proceeds during a translation client timeout', {
  skip: !configFile, timeout: 155_000,
}, async (t) => {
  const config = JSON.parse(await fs.readFile(configFile, 'utf8'));
  assert.equal(config.host, '127.0.0.1');
  const database = 'cms_timeout_' + randomBytes(8).toString('hex');
  const admin = await mysql.createConnection(config);
  await admin.query('CREATE DATABASE ??', [database]);
  const db = mysql.createPool({ ...config, database });
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cms-publish-timeout-'));
  t.after(async () => {
    await db.end();
    await admin.query('DROP DATABASE ??', [database]);
    await admin.end();
    await fs.rm(tmp, { recursive: true, force: true });
  });
  const conn = await db.getConnection();
  try { await migrateCms(conn); } finally { conn.release(); }
  await db.query("UPDATE cms_runtime_state SET mode='authoring' WHERE id=1");
  for (const cid of [81, 82]) {
    const title = 'Article ' + cid;
    const body = 'Source for the publication test.';
    const hash = sourceHash(title, body);
    await db.query("INSERT INTO cms_contents(cid,title,slug,text,type,status,created,modified) VALUES(?,?,?,?,'post','publish',UNIX_TIMESTAMP(),UNIX_TIMESTAMP())",
      [cid, title, 'pipeline-' + cid, body]);
    await db.query("INSERT INTO cms_i18n_source_state(cid,source_revision,source_hash,visibility,content_type,saved_at) VALUES(?,1,?,'public','post',UNIX_TIMESTAMP())", [cid, hash]);
    if (cid === 81) await db.query("INSERT INTO cms_i18n_translation_job(idem_key,cid,locale,expected_source_revision,expected_source_hash,next_run_at,created_at,updated_at) VALUES('translate:81:en:1',?,'en',1,?,0,UNIX_TIMESTAMP(),UNIX_TIMESTAMP())", [cid, hash]);
  }

  const secret = path.join(tmp, 'secret');
  await fs.writeFile(secret, randomBytes(32).toString('hex'), {mode: 0o600});
  // The real rebuild server reads these at module initialization. Node runs this test in its own process.
  process.env.RUNTIME_DIR = tmp;
  process.env.WEBHOOK_SECRET_FILE = secret;
  const rebuildApi = await import('../../docker/rebuild-api/server.js');
  await rebuildApi._internal.ensureRuntime();
  const rebuild = rebuildApi.createServer();
  const entered = Promise.withResolvers();
  const stalled = http.createServer(req => {
    assert.equal(req.url, '/chat/completions');
    entered.resolve();
    // Keep the connection open until the production translation client's deadline expires.
  });
  await listen(rebuild);
  await listen(stalled);
  t.after(() => {
    for (const server of [rebuild, stalled]) {
      server.closeAllConnections();
      server.close();
    }
  });
  const env = { ...process.env };
  for (const [key, value] of Object.entries({HOST: config.host, PORT: config.port, USER: config.user, PASSWORD: config.password, NAME: database})) {
    env['DB_' + key] = env['CMS_DB_' + key] = String(value);
  }
  const worker = spawn(process.execPath, ['docker/i18n-worker/worker.js'], {
    env: { ...env, DB_PREFIX: 'cms_', KIMI_BASE_URL: 'http://127.0.0.1:' + stalled.address().port,
      KIMI_MODEL: 'deepseek-flash', KIMI_API_KEY_FILE: secret },
    stdio: 'ignore',
  });
  t.after(() => worker.kill());
  await Promise.race([entered.promise, delay(15_000, null, {ref:false}).then(() => {
    throw Error('worker never requested translation');
  })]);
  const version = await saveTranslation(db, {cid:82, expectedRevision:'0', expectedSourceRevision:'1',
    title:'Approved English article', summary:'Approved summary', body:'Approved article body.'});
  await approveTranslation(db, {cid:82, expectedRevision:version.revision, versionId:version.versionId, digest:version.digest});
  await execute(process.execPath, ['cms/bin/publish-outbox.mjs'], {
    env: {...env, CONTENT_SOURCE:'cms', CMS_PUBLICATION_ENABLED:'1', CMS_REBUILD_SECRET_FILE:secret,
      CMS_REBUILD_URL:'http://127.0.0.1:' + rebuild.address().port + '/hooks/rebuild'},
  });
  const event = JSON.parse(await fs.readFile(path.join(tmp, 'pending'), 'utf8'));
  assert.deepEqual(event.i18n, {cid:82, locale:'en', versionId:Number(version.versionId)});
  const [[outbox]] = await db.query('SELECT status FROM cms_i18n_publish_outbox WHERE cid=82');
  assert.equal(outbox.status, 'accepted');
  const readJob = async () => (await db.query('SELECT status,last_error FROM cms_i18n_translation_job WHERE cid=81'))[0][0];
  assert.equal((await readJob()).status, 'leased');
  for (let i = 0; i < 135; i++) {
    const job = await readJob();
    if (job.last_error) {
      assert.match(job.last_error, /abort|timeout/i);
      assert.equal(job.status, 'queued');
      return;
    }
    await delay(1000);
  }
  assert.fail('translation did not reach its own retry queue');
});

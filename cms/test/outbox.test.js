import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import mysql from 'mysql2/promise';
import http from 'node:http';
import { migrateCms } from '../src/lib/migrations.js';
import { claimPublish, finishPublish, dispatchPublish } from '../src/lib/outbox.js';
test('durable publish lease and HMAC retries retain event identity; 202 only accepted', async () => {
  const config = JSON.parse(await fs.readFile(process.env.CMS_TEST_DB_CONFIG, 'utf8'));
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 33317);
  const root = await mysql.createConnection(config);
  await root.query('DROP DATABASE IF EXISTS cms_outbox_local');
  await root.query('CREATE DATABASE cms_outbox_local');
  await root.end();
  const db = mysql.createPool({ ...config, database: 'cms_outbox_local' }),
    conn = await db.getConnection(),
    seen = [],
    secret = crypto.randomBytes(32).toString('hex');
  let behavior = 'fail';
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    assert.equal(
      req.headers['x-signature'],
      `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`,
    );
    seen.push(JSON.parse(raw));
    if (behavior === 'lost') {
      req.socket.destroy();
      return;
    }
    res.writeHead(behavior === 'fail' ? 500 : 202, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify(
        behavior === 'bad' ? { accepted: false } : { accepted: true, mode: 'pending' },
      ),
    );
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    await migrateCms(conn);
    await conn.query("UPDATE cms_runtime_state SET mode='authoring' WHERE id=1");
    await conn.query(
      "INSERT INTO cms_publish_outbox(idem_key,change_id,next_retry_at,created_at,updated_at) VALUES('fixture',1,UNIX_TIMESTAMP(),UNIX_TIMESTAMP(),UNIX_TIMESTAMP())",
    );
    const leased = await claimPublish(db, 'crashed-consumer');
    assert(leased);
    assert.equal(await claimPublish(db, 'second-consumer'), null);
    await conn.query('UPDATE cms_publish_outbox SET lease_until=UNIX_TIMESTAMP()-1');
    const options = { url: `http://127.0.0.1:${server.address().port}/rebuild`, secret };
    for (behavior of ['fail', 'lost', 'bad', 'ok']) {
      const result = await dispatchPublish(db, options);
      assert.equal(result.accepted, behavior === 'ok');
      await conn.query('UPDATE cms_publish_outbox SET next_retry_at=UNIX_TIMESTAMP()');
    }
    assert.equal(seen.length, 4);
    assert.equal(new Set(seen.map((x) => x.nonce)).size, 4);
    assert.equal(new Set(seen.map((x) => x.cms.eventId)).size, 1);
    assert.equal(await finishPublish(db, leased, { accepted: true }), false);
    const [[event]] = await conn.query('SELECT * FROM cms_publish_outbox');
    assert.equal(event.status, 'accepted');
    assert.equal(Number(event.attempts), 5);
  } finally {
    conn.release();
    await db.end();
    await new Promise((r) => server.close(r));
  }
});

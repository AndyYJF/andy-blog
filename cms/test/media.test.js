import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import mysql from 'mysql2/promise';
import sharp from 'sharp';
import http from 'node:http';
import { migrateCms } from '../src/lib/migrations.js';
import { encodeImage, uploadImage } from '../src/lib/media.js';
test('image header/size rejection, metadata stripping, encoded hash dedup and Lsky protocol mock', async () => {
  const config = JSON.parse(await fs.readFile(process.env.CMS_TEST_DB_CONFIG, 'utf8'));
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 33317);
  const root = await mysql.createConnection(config);
  await root.query('DROP DATABASE IF EXISTS cms_media_local');
  await root.query('CREATE DATABASE cms_media_local');
  await root.end();
  const db = mysql.createPool({ ...config, database: 'cms_media_local' }),
    conn = await db.getConnection();
  let requests = 0,
    bytes = 0;
  const token = crypto.randomBytes(32).toString('hex');
  const server = http.createServer(async (req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${token}`);
    requests++;
    for await (const chunk of req) bytes += chunk.length;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        status: true,
        data: { links: { url: `http://127.0.0.1:${server.address().port}/encoded.webp` } },
      }),
    );
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    await migrateCms(conn);
    await conn.query("UPDATE cms_runtime_state SET mode='authoring' WHERE id=1");
    const original = await sharp({
      create: { width: 16, height: 10, channels: 3, background: '#c03' },
    })
      .png()
      .withMetadata()
      .toBuffer();
    const encoded = await encodeImage(original),
      metadata = await sharp(encoded.data).metadata();
    assert.equal(metadata.format, 'webp');
    assert.equal(metadata.exif, undefined);
    await assert.rejects(
      encodeImage(Buffer.from('<svg onload="x"></svg>')),
      (e) => e.status === 415,
    );
    await assert.rejects(encodeImage(Buffer.alloc(9 * 1024 * 1024)), (e) => e.status === 413);
    const origin = `http://127.0.0.1:${server.address().port}`,
      options = { apiUrl: origin + '/api/v1/upload', publicOrigin: origin, token };
    const [a, b] = await Promise.all([
      uploadImage(db, original, options),
      uploadImage(db, original, options),
    ]);
    assert.equal(requests, 1);
    assert.equal([a, b].filter((v) => v.deduplicated).length, 1);
    assert.equal(a.sha256, b.sha256);
    assert(bytes > encoded.data.length);
    assert.equal(Number((await conn.query('SELECT COUNT(*) n FROM cms_media'))[0][0].n), 1);
  } finally {
    conn.release();
    await db.end();
    await new Promise((r) => server.close(r));
  }
});

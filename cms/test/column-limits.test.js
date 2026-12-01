import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import mysql from 'mysql2/promise';
import { migrateCms } from '../src/lib/migrations.js';
import { saveContent, readContent } from '../src/lib/content.js';
import { saveMeta } from '../src/lib/metas.js';
test('imported narrow columns reject without partial writes and keep original content', async () => {
  process.env.CMS_COMPAT_AUTHOR_ID = '1';
  const config = JSON.parse(await fs.readFile(process.env.CMS_TEST_DB_CONFIG, 'utf8'));
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 33317);
  const admin = await mysql.createConnection(config),
    name = 'cms_column_limits_local';
  await admin.query('DROP DATABASE IF EXISTS cms_column_limits_local');
  await admin.query(
    'CREATE DATABASE cms_column_limits_local CHARACTER SET utf8mb4 COLLATE utf8mb4_bin',
  );
  await admin.end();
  const db = mysql.createPool({
      ...config,
      database: name,
      supportBigNumbers: true,
      bigNumberStrings: true,
    }),
    conn = await db.getConnection();
  try {
    await migrateCms(conn);
    await conn.query("UPDATE cms_runtime_state SET mode='authoring' WHERE id=1");
    await conn.query(
      'ALTER TABLE cms_contents MODIFY title VARCHAR(150) NULL,MODIFY slug VARCHAR(150) NULL,MODIFY password VARCHAR(32) NULL',
    );
    await conn.query(
      'ALTER TABLE cms_metas MODIFY name VARCHAR(150) NULL,MODIFY description VARCHAR(150) NULL',
    );
    await conn.query('ALTER TABLE cms_fields MODIFY name VARCHAR(150) NOT NULL');
    const rejects = (error) => error.status === 422;
    await assert.rejects(
      saveContent(db, { patch: { title: '中'.repeat(151), text: '<!--markdown-->正文' } }),
      rejects,
    );
    const [[count]] = await conn.query('SELECT COUNT(*) AS n FROM cms_contents');
    assert.equal(Number(count.n), 0);
    const saved = await saveContent(db, {
      patch: { title: '中'.repeat(150), slug: 'column-limit', text: '<!--markdown-->正文' },
    });
    await assert.rejects(
      saveContent(db, {
        cid: saved.row.cid,
        expectedRevision: saved.revision,
        patch: { slug: 'a'.repeat(151) },
      }),
      rejects,
    );
    await assert.rejects(
      saveContent(db, {
        cid: saved.row.cid,
        expectedRevision: saved.revision,
        patch: { password: 'a'.repeat(33) },
      }),
      rejects,
    );
    await assert.rejects(
      saveContent(db, {
        cid: saved.row.cid,
        expectedRevision: saved.revision,
        fields: [
          {
            name: 'a'.repeat(151),
            type: 'str',
            str_value: 'value',
            int_value: null,
            float_value: null,
          },
        ],
      }),
      rejects,
    );
    const after = await readContent(conn, saved.row.cid);
    assert.equal(after.row.title, saved.row.title);
    assert.equal(after.row.slug, 'column-limit');
    assert.equal(after.revision, saved.revision);
    await assert.rejects(
      saveMeta(db, {
        patch: { name: 'tag', slug: 'tag', type: 'tag', description: '中'.repeat(151) },
      }),
      rejects,
    );
    const meta = await saveMeta(db, {
      patch: { name: '中'.repeat(150), slug: 'tag', type: 'tag', description: '中'.repeat(150) },
    });
    const [[storedMeta]] = await conn.query('SELECT name FROM cms_metas WHERE slug=?', ['tag']);
    assert.equal(storedMeta.name.length, 150);
  } finally {
    conn.release();
    await db.end();
  }
});

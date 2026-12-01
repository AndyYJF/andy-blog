import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import mysql from 'mysql2/promise';
import { migrateCms } from '../src/lib/migrations.js';
import { saveContent, readContent, restoreContent } from '../src/lib/content.js';
import { saveMeta, deleteMeta } from '../src/lib/metas.js';

test('full revision restores binary unknown fields and nullable historical flags; metadata delete invalidates content CAS and cycles fail', async () => {
  const config = JSON.parse(await fs.readFile(process.env.CMS_TEST_DB_CONFIG, 'utf8'));
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 33317);
  process.env.CMS_COMPAT_AUTHOR_ID = '1';
  const root = await mysql.createConnection(config);
  await root.query('DROP DATABASE IF EXISTS cms_fidelity_local');
  await root.query('CREATE DATABASE cms_fidelity_local CHARACTER SET utf8mb4 COLLATE utf8mb4_bin');
  await root.end();
  const db = mysql.createPool({
    ...config,
    database: 'cms_fidelity_local',
    supportBigNumbers: true,
    bigNumberStrings: true,
  });
  const conn = await db.getConnection();
  try {
    await migrateCms(conn);
    await conn.query("UPDATE cms_runtime_state SET mode='authoring' WHERE id=1");
    await conn.query('ALTER TABLE cms_fields ADD legacy_binary VARBINARY(16) NULL');
    await conn.query('ALTER TABLE cms_contents MODIFY allowFeed CHAR(1) NULL');
    const parent = await saveMeta(db, {
        patch: { name: '父分类', slug: 'parent', type: 'category' },
      }),
      child = await saveMeta(db, {
        patch: { name: '子分类', slug: 'child', type: 'category', parent: parent.row.mid },
      });
    await assert.rejects(
      saveMeta(db, {
        mid: parent.row.mid,
        expectedRevision: parent.revision,
        patch: { parent: child.row.mid },
      }),
      /循环/,
    );
    const tag = await saveMeta(db, { patch: { name: '标签', slug: 'tag', type: 'tag' } }),
      created = await saveContent(db, {
        patch: { title: '保真历史', slug: 'fidelity', text: '<!--markdown-->\r\n原文😀  \r\n\r\n' },
        metaIds: [tag.row.mid],
        fields: [
          { name: 'legacy', type: 'str', str_value: '旧值', int_value: null, float_value: null },
        ],
      });
    const binary = Buffer.from([0, 255, 128, 65]);
    await conn.query('UPDATE cms_fields SET legacy_binary=?,type=? WHERE cid=?', [
      binary,
      'plugin_custom',
      created.row.cid,
    ]);
    await conn.query('UPDATE cms_contents SET allowFeed=NULL WHERE cid=?', [created.row.cid]);
    const old = await readContent(conn, created.row.cid),
      imported = await saveContent(db, {
        cid: created.row.cid,
        expectedRevision: old.revision,
        patch: { title: '第二标题' },
      });
    const [[saved]] = await conn.query(
      'SELECT revision_id FROM cms_content_revisions WHERE cid=? AND revision=?',
      [created.row.cid, imported.revision],
    );
    const later = await saveContent(db, {
      cid: created.row.cid,
      expectedRevision: imported.revision,
      patch: { title: '第三标题', allowFeed: '1' },
    });
    await conn.query('UPDATE cms_fields SET legacy_binary=? WHERE cid=?', [
      Buffer.from('later'),
      created.row.cid,
    ]);
    const restored = await restoreContent(db, {
      cid: created.row.cid,
      revisionId: saved.revision_id,
      expectedRevision: later.revision,
    });
    assert.equal(restored.row.allowFeed, null);
    assert.equal(restored.row.text, old.row.text);
    assert.equal(restored.fields[0].type, 'plugin_custom');
    assert.deepEqual(restored.fields[0].legacy_binary, binary);
    await deleteMeta(db, tag.row.mid, tag.revision);
    const removed = await readContent(conn, created.row.cid);
    assert.deepEqual(removed.metaIds, []);
    assert.equal(BigInt(removed.revision), BigInt(restored.revision) + 1n);
    await assert.rejects(
      saveContent(db, {
        cid: created.row.cid,
        expectedRevision: restored.revision,
        patch: { title: '旧标签页' },
      }),
      (e) => e.status === 409,
    );
  } finally {
    conn.release();
    await db.end();
  }
});

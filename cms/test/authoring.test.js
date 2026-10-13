import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import mysql from 'mysql2/promise';
import { migrateCms } from '../src/lib/migrations.js';
import { saveContent, readContent, deleteContent } from '../src/lib/content.js';
import { saveMeta } from '../src/lib/metas.js';
import { saveTranslation, approveTranslation, setTranslationState } from '../src/lib/i18n.js';
import {
  sourceHash,
  sourceForJob,
  claimJob,
  writeBackDraft,
} from '../../scripts/lib/i18n-store.js';

test('MySQL authoring bytes, CAS, transaction rollback, source jobs, translation approval and delete', async () => {
  process.env.CMS_COMPAT_AUTHOR_ID = '1';
  const config = JSON.parse(await fs.readFile(process.env.CMS_TEST_DB_CONFIG, 'utf8'));
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 33317);
  const root = await mysql.createConnection(config);
  await root.query('DROP DATABASE IF EXISTS cms_local');
  await root.query('CREATE DATABASE cms_local CHARACTER SET utf8mb4 COLLATE utf8mb4_bin');
  await root.end();
  const db = mysql.createPool({
    ...config,
    database: 'cms_local',
    supportBigNumbers: true,
    bigNumberStrings: true,
    connectionLimit: 4,
  });
  const conn = await db.getConnection();
  try {
    await migrateCms(conn);
    await conn.query('ALTER TABLE cms_contents ADD legacy_note TEXT NULL');
    await conn.query('ALTER TABLE cms_contents AUTO_INCREMENT=10001');
    await conn.query("UPDATE cms_runtime_state SET mode='authoring' WHERE id=1");
    const meta = await saveMeta(db, { patch: { name: '分类', slug: 'fixture', type: 'category' } });
    const raw =
      '<!--markdown-->\r\n# 标题\r\n中文😀  \r\n这是用于验证真实编辑保存、版本冲突和发布行为的完整合成正文，保留各类空白。\r\n{netease id="1"}\n末尾\r\n';
    const a = await saveContent(db, {
      patch: { title: '原题', slug: 'cas-fixture', text: raw },
      fields: [
        {
          name: 'unknown',
          type: 'str',
          str_value: '  原值\r\n',
          int_value: null,
          float_value: null,
        },
      ],
      metaIds: [meta.row.mid],
    });
    assert.equal(a.row.cid, 10001);
    assert.equal(a.row.text, raw);
    assert.equal(a.revision, '1');
    assert.equal(
      Number((await conn.query('SELECT COUNT(*) n FROM cms_publish_outbox'))[0][0].n),
      0,
    );
    assert.equal(
      (
        await saveContent(db, {
          cid: a.row.cid,
          expectedRevision: a.revision,
          patch: { text: raw },
        })
      ).noop,
      true,
    );
    await conn.query("UPDATE cms_contents SET legacy_note='旧列原值' WHERE cid=?", [a.row.cid]);
    const outcomes = await Promise.allSettled(
      ['标签页甲', '标签页乙'].map((title) =>
        saveContent(db, { cid: a.row.cid, expectedRevision: a.revision, patch: { title } }),
      ),
    );
    assert.equal(outcomes.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(outcomes.find((r) => r.status === 'rejected').reason.status, 409);
    const b = await readContent(conn, a.row.cid);
    assert.equal(b.row.legacy_note, '旧列原值');
    assert.equal(b.row.text, raw);
    assert.equal(b.fields[0].str_value, '  原值\r\n');
    await assert.rejects(
      saveContent(db, {
        cid: a.row.cid,
        expectedRevision: b.revision,
        patch: { status: 'publish', slug: '' },
      }),
      /slug/,
    );
    assert.equal((await readContent(conn, a.row.cid)).revision, b.revision);
    const c = await saveContent(db, {
      cid: a.row.cid,
      expectedRevision: b.revision,
      patch: { status: 'publish' },
      fields: [
        ...b.fields,
        {
          name: 'description',
          type: 'str',
          str_value: '这是用于隔离测试的文章说明文字，用来验证事务和发布流程。',
          int_value: null,
          float_value: null,
        },
      ],
    });
    const [[state]] = await conn.query('SELECT * FROM cms_i18n_source_state WHERE cid=?', [
      a.row.cid,
    ]);
    assert.equal(state.source_hash, sourceHash(c.row.title, raw));
    const [[job]] = await conn.query(
      "SELECT * FROM cms_i18n_translation_job WHERE cid=? AND status='queued'",
      [a.row.cid],
    );
    assert.equal((await sourceForJob(db, 'cms_', job)).text, raw);
    const leased = await claimJob(db, 'cms_', 'fixture-owner');
    assert(leased);
    const worker = await writeBackDraft(db, 'cms_', leased, {
      title: 'English',
      summary: 'fixture',
      body: 'Synthetic body',
      author: 'fixture',
    });
    assert.equal(worker.outcome, 'written');
    const manual = await saveTranslation(db, {
      cid: a.row.cid,
      expectedRevision: worker.revision,
      expectedSourceRevision: state.source_revision,
      title: 'Edited',
      body: 'Edited body',
    });
    await assert.rejects(
      approveTranslation(db, {
        cid: a.row.cid,
        expectedRevision: worker.revision,
        versionId: manual.versionId,
        digest: manual.digest,
      }),
      (e) => e.status === 409,
    );
    const approved = await approveTranslation(db, {
      cid: a.row.cid,
      expectedRevision: manual.revision,
      versionId: manual.versionId,
      digest: manual.digest,
    });
    const [[ledger]] = await conn.query('SELECT * FROM cms_i18n_publication_ledger WHERE cid=?', [
      a.row.cid,
    ]);
    assert(ledger.translation_available_at);
    await setTranslationState(db, {
      cid: a.row.cid,
      expectedRevision: approved.revision,
      publicationState: 'disabled',
    });
    await saveMeta(db, {
      mid: meta.row.mid,
      expectedRevision: meta.revision,
      patch: { name: '改分类' },
    });
    assert(Number((await conn.query('SELECT COUNT(*) n FROM cms_publish_outbox'))[0][0].n) >= 3);
    const del = await deleteContent(db, a.row.cid, c.revision);
    assert.equal(del.revision, String(BigInt(c.revision) + 1n));
    assert.equal(Number((await conn.query('SELECT COUNT(*) n FROM cms_contents'))[0][0].n), 0);
    assert.equal(
      Number((await conn.query('SELECT COUNT(*) n FROM cms_i18n_translation_version'))[0][0].n),
      2,
    );
    assert.equal(
      (await conn.query('SELECT visibility FROM cms_i18n_source_state'))[0][0].visibility,
      'deleted',
    );
    assert.equal(Number((await conn.query('SELECT count FROM cms_metas'))[0][0].count), 0);
    await conn.query("UPDATE cms_runtime_state SET mode='mirror' WHERE id=1");
    await assert.rejects(saveContent(db, { patch: { text: raw } }), (e) => e.status === 503);
  } finally {
    conn.release();
    await db.end();
  }
});

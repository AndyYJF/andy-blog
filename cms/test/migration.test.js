import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import mysql from 'mysql2/promise';
import { CMS_SQL, migrateCms } from '../src/lib/migrations.js';
import { MIGRATIONS } from '../../scripts/i18n-migrate.js';
import { sourceHash } from '../../scripts/lib/i18n-store.js';
import {
  readBuildSnapshot,
  exportMigration,
  tableDefinition,
} from '../../scripts/lib/cms-source.js';
import { validateMigrationPackage, compareSnapshots } from '../../scripts/lib/cms-contracts.js';
import { compareMigrationState } from '../../scripts/lib/cms-package.js';
import { importMigration } from '../../scripts/lib/cms-import.js';

test('real MySQL full import, identity floor, private history, frozen mirror and reverse round trip', async () => {
  assert(
    process.env.CMS_TEST_DB_CONFIG,
    'CMS_TEST_DB_CONFIG required; use the isolated local test launcher',
  );
  const config = JSON.parse(await fs.readFile(process.env.CMS_TEST_DB_CONFIG, 'utf8'));
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 33317);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cms-mysql-'));
  const conn = await mysql.createConnection({
    ...config,
    supportBigNumbers: true,
    bigNumberStrings: true,
    dateStrings: true,
    multipleStatements: false,
  });
  const source = 'typecho_local',
    target = 'cms_mirror_local',
    reverse = 'typecho_restore_local';
  try {
    // Test schemas are disposable and guarded by literal names and loopback.
    for (const name of [source, target, reverse]) {
      await conn.query(`DROP DATABASE IF EXISTS \`${name}\``);
      await conn.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`);
    }
    await conn.query(`USE ${source}`);
    for (const sql of CMS_SQL.slice(0, 4)) await conn.query(sql.replaceAll('cms_', 'typecho_'));
    await conn.query('ALTER TABLE typecho_contents ADD legacy_note TEXT NULL');
    await conn.query(
      'CREATE TABLE typecho_i18n_migrations(version INT PRIMARY KEY,applied_at INT UNSIGNED NOT NULL) ENGINE=InnoDB',
    );
    for (const m of MIGRATIONS) {
      for (const sql of m.statements('typecho_')) await conn.query(sql);
      await conn.query('INSERT INTO typecho_i18n_migrations VALUES(?,UNIX_TIMESTAMP())', [
        m.version,
      ]);
    }
    const text =
      '<!--markdown-->\r\n## 标题\r\n中文😀  \r\n这里是用于验证完整迁移、静态构建与回迁的一段合成正文，保留原始字符与行尾。\r\n{netease id="1"}\r\n\r\n```mermaid\r\ngraph LR\r\n  A[源文] --> B[静态站]\r\n```\r\n\r\n';
    const title = '合成源文';
    const hash = sourceHash(title, text),
      epoch = Math.floor(Date.now() / 1000);
    await conn.query(
      "INSERT INTO typecho_contents(cid,title,slug,text,created,modified,status,legacy_note) VALUES(1,?,'fixture',?,?,?,'publish','未知列原值')",
      [title, text, epoch - 100, epoch - 50],
    );
    await conn.query(
      "INSERT INTO typecho_contents(cid,title,type,text,status) VALUES(3,'附件','attachment','/usr/uploads/test.bin','publish'),(100,'已删除最大ID','post','fixture','draft')",
    );
    await conn.query('DELETE FROM typecho_contents WHERE cid=100');
    await conn.query(
      "INSERT INTO typecho_metas(mid,name,slug,type) VALUES(1,'分类','fixture-category','category'),(20,'删除分类','deleted-category','category')",
    );
    await conn.query('DELETE FROM typecho_metas WHERE mid=20');
    await conn.query('INSERT INTO typecho_relationships VALUES(1,1)');
    await conn.query(
      "INSERT INTO typecho_fields(cid,name,type,str_value,int_value,float_value) VALUES(1,'unknown_field','str','  原值\r\n',NULL,NULL)",
    );
    await conn.query(
      "INSERT INTO typecho_i18n_source_state VALUES(1,4,?,'publish','post',?),(50,1,'','publish','post',?)",
      [hash, epoch, epoch],
    );
    for (const id of [1, 2, 3])
      await conn.query(
        "INSERT INTO typecho_i18n_translation_version(version_id,cid,locale,translation_revision,title,body,source_revision,source_hash,content_digest,author,created_at) VALUES(?,1,'en',?,'Synthetic','Historical body',1,?,?,'fixture',?)",
        [id, id, hash, 'a'.repeat(64), epoch],
      );
    await conn.query(
      "INSERT INTO typecho_i18n_translation_head VALUES(1,'en',3,2,1,'disabled','not_equivalent',?)",
      [epoch],
    );
    await conn.query(
      "INSERT INTO typecho_i18n_translation_job(job_id,idem_key,cid,locale,status,expected_source_revision,expected_source_hash,lease_owner,lease_until,next_run_at,created_at,updated_at) VALUES(4,'fixture-job',1,'en','leased',4,?,'old-owner',?,?,?,?)",
      [hash, epoch + 60, epoch, epoch, epoch],
    );
    await conn.query(
      "INSERT INTO typecho_i18n_publish_outbox(event_id,idem_key,cid,locale,version_id,next_retry_at,created_at,updated_at) VALUES(1,'fixture-publish',1,'en',1,?,?,?)",
      [epoch, epoch, epoch],
    );
    await conn.query(
      "INSERT INTO typecho_i18n_publication_ledger VALUES(1,'en',?,?,1,'fixture-release',?)",
      [epoch, epoch, epoch],
    );
    const uploads = path.join(root, 'uploads');
    await fs.mkdir(uploads);
    await fs.writeFile(path.join(uploads, 'test.bin'), Buffer.from([0, 1, 2, 255]));
    const packageA = path.join(root, 'typecho');
    await exportMigration(conn, 'typecho_', packageA, {
      kind: 'typecho',
      identity: 'synthetic',
      readMode: 'frozen',
      routeMap: { 100: { state: 'tombstone' } },
      metaMap: { 20: { state: 'tombstone' } },
      uploadsRoot: uploads,
    });
    const a = { ...(await validateMigrationPackage(packageA)), directory: packageA };
    const before = await readBuildSnapshot(conn, 'typecho_', epoch);
    assert.equal(a.tables.contents[0].text, text);
    assert.equal(a.tables.i18n_translation_version.length, 3);
    assert.equal(a.manifest.tables.contents.sequence.nextId, '101');
    assert(a.manifest.reservedIdentities.cid.includes('50'));
    await conn.query(`USE ${target}`);
    await migrateCms(conn);
    const mirrorUploads = path.join(root, 'mirror-uploads');
    const receipt = await importMigration(conn, 'cms_', a, {
      expectedDatabase: target,
      uploadsRoot: mirrorUploads,
    });
    assert.equal(receipt.sequences.find((s) => s.table === 'contents').appliedNext, '101');
    assert.deepEqual(
      compareSnapshots(before, await readBuildSnapshot(conn, 'cms_', epoch, { cms: true })),
      [],
    );
    await conn.query('ALTER TABLE cms_contents AUTO_INCREMENT=301');
    await importMigration(conn, 'cms_', a, {
      mode: 'mirror',
      expectedDatabase: target,
      uploadsRoot: path.join(root, 'second-uploads'),
    });
    assert.equal((await tableDefinition(conn, 'cms_contents')).sequence.nextId, '301');
    await conn.query("UPDATE cms_runtime_state SET mode='authoring' WHERE id=1");
    await assert.rejects(
      importMigration(conn, 'cms_', a, {
        mode: 'mirror',
        expectedDatabase: target,
        uploadsRoot: mirrorUploads,
      }),
      /authoring/,
    );
    await conn.query("UPDATE cms_runtime_state SET mode='maintenance' WHERE id=1");
    const packageB = path.join(root, 'cms');
    await exportMigration(conn, 'cms_', packageB, {
      kind: 'cms',
      identity: 'synthetic-cms',
      readMode: 'frozen',
      routeMap: { 100: {} },
      metaMap: { 20: {} },
      uploadsRoot: mirrorUploads,
    });
    const b = { ...(await validateMigrationPackage(packageB)), directory: packageB };
    assert.deepEqual(compareMigrationState(a, b).differences, []);
    await conn.query(`USE ${reverse}`);
    await importMigration(conn, 'typecho_', b, {
      kind: 'typecho',
      expectedDatabase: reverse,
      backupConfirmed: true,
      uploadsRoot: path.join(root, 'reverse-uploads'),
    });
    assert.equal((await tableDefinition(conn, 'typecho_contents')).sequence.nextId, '301');
    assert.deepEqual(
      compareSnapshots(before, await readBuildSnapshot(conn, 'typecho_', epoch)),
      [],
    );
    await conn.query(
      "INSERT INTO typecho_contents(title,slug,text,status) VALUES('新文','new-after-rollback','fixture','draft')",
    );
    assert.equal(
      String((await conn.query('SELECT MAX(cid) AS cid FROM typecho_contents'))[0][0].cid),
      '301',
    );
    assert.deepEqual(
      await fs.readFile(path.join(root, 'reverse-uploads/test.bin')),
      Buffer.from([0, 1, 2, 255]),
    );
  } finally {
    await conn.end();
  }
});

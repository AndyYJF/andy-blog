import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import mysql from 'mysql2/promise';
import { CMS_SQL, migrateCms } from '../src/lib/migrations.js';
import { MIGRATIONS } from '../../scripts/i18n-migrate.js';
import { exportMigration } from '../../scripts/lib/cms-source.js';
import { importMigration } from '../../scripts/lib/cms-import.js';
import { validateMigrationPackage } from '../../scripts/lib/cms-contracts.js';
import { compareMigrationState } from '../../scripts/lib/cms-package.js';
import {
  COMMENT_POLICY,
  createCommentGuards,
  readCommentPolicy,
  classifyCommentGuards,
  COMMENT_GUARD_SQL,
} from '../../scripts/lib/cms-comment-guards.js';
test('only the complete audited historical-comment guards are recognized', () => {
  const guards = ['INSERT', 'UPDATE', 'DELETE'].map((event) => ({
    EVENT_OBJECT_TABLE: 'typecho_comments',
    ACTION_TIMING: 'BEFORE',
    EVENT_MANIPULATION: event,
    ACTION_STATEMENT: COMMENT_GUARD_SQL,
  }));
  assert.equal(classifyCommentGuards(guards, 'typecho_'), COMMENT_POLICY);
  assert.throws(() => classifyCommentGuards(guards.slice(0, 2), 'typecho_'), /incomplete/);
  assert.throws(
    () =>
      classifyCommentGuards(
        [...guards, { ...guards[0], EVENT_OBJECT_TABLE: 'typecho_contents' }],
        'typecho_',
      ),
    /inventory/,
  );
  assert.throws(
    () =>
      classifyCommentGuards(
        guards.map((g, i) =>
          i === 0
            ? { ...g, ACTION_STATEMENT: COMMENT_GUARD_SQL + '; DELETE FROM typecho_contents' }
            : g,
        ),
        'typecho_',
      ),
    /unrecognized/,
  );
});
test('actual MySQL migration leaves Typecho historical comments and guards untouched', async () => {
  const config = JSON.parse(await fs.readFile(process.env.CMS_TEST_DB_CONFIG, 'utf8'));
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 33317);
  const conn = await mysql.createConnection({
    ...config,
    supportBigNumbers: true,
    bigNumberStrings: true,
    dateStrings: true,
    multipleStatements: false,
  });
  const source = 'typecho_comments_guard_local',
    target = 'cms_comments_guard_local',
    reverse = 'typecho_comments_guard_restore_local';
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cms-comment-guard-'));
  const seedComments = async (token) => {
    await conn.query(
      'CREATE TABLE typecho_comments(coid INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,cid INT UNSIGNED NULL,text TEXT NULL) ENGINE=InnoDB',
    );
    await conn.query("INSERT INTO typecho_comments(coid,cid,text) VALUES(1,1,'保留历史评论')");
    await createCommentGuards(conn, 'typecho_comments', token);
  };
  try {
    for (const name of [source, target, reverse]) {
      await conn.query('DROP DATABASE IF EXISTS ' + name);
      await conn.query('CREATE DATABASE ' + name + ' CHARACTER SET utf8mb4 COLLATE utf8mb4_bin');
    }
    await conn.query('USE ' + source);
    for (const sql of CMS_SQL.slice(0, 4)) await conn.query(sql.replaceAll('cms_', 'typecho_'));
    await conn.query(
      'CREATE TABLE typecho_i18n_migrations(version INT PRIMARY KEY,applied_at INT UNSIGNED NOT NULL) ENGINE=InnoDB',
    );
    for (const migration of MIGRATIONS) {
      for (const sql of migration.statements('typecho_')) await conn.query(sql);
      await conn.query('INSERT INTO typecho_i18n_migrations VALUES(?,UNIX_TIMESTAMP())', [
        migration.version,
      ]);
    }
    await conn.query(
      "INSERT INTO typecho_contents(cid,title,text,status) VALUES(1,'合成文章','<!--markdown-->正文','publish')",
    );
    await seedComments('fixture_source');
    const load = async (directory) => ({
      ...(await validateMigrationPackage(directory)),
      directory,
    });
    const aPath = path.join(root, 'source');
    await exportMigration(conn, 'typecho_', aPath, {
      kind: 'typecho',
      identity: 'guard-fixture',
      readMode: 'frozen',
    });
    const a = await load(aPath);
    assert.equal(a.tables.comments, undefined);
    await conn.query('USE ' + target);
    await migrateCms(conn);
    await importMigration(conn, 'cms_', a, { expectedDatabase: target });
    await importMigration(conn, 'cms_', a, { expectedDatabase: target, mode: 'mirror' });
    const bPath = path.join(root, 'cms');
    await exportMigration(conn, 'cms_', bPath, {
      kind: 'cms',
      identity: 'guard-mirror',
      readMode: 'frozen',
    });
    const b = await load(bPath);
    assert.deepEqual(compareMigrationState(a, b).differences, []);
    await conn.query('USE ' + reverse);
    await seedComments('fixture_reverse');
    const [before] = await conn.query(
      'SELECT TRIGGER_NAME,ACTION_STATEMENT FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() ORDER BY TRIGGER_NAME',
    );
    await importMigration(conn, 'typecho_', b, {
      kind: 'typecho',
      expectedDatabase: reverse,
      backupConfirmed: true,
    });
    assert.equal(await readCommentPolicy(conn, 'typecho_'), COMMENT_POLICY);
    const [after] = await conn.query(
      'SELECT TRIGGER_NAME,ACTION_STATEMENT FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() ORDER BY TRIGGER_NAME',
    );
    assert.deepEqual(after, before);
    for (const sql of [
      "INSERT INTO typecho_comments(cid,text) VALUES(1,'禁止新增')",
      "UPDATE typecho_comments SET text='禁止修改' WHERE coid=1",
      'DELETE FROM typecho_comments WHERE coid=1',
    ])
      await assert.rejects(conn.query(sql), (error) => error.errno === 1644);
    const [[comment]] = await conn.query('SELECT text FROM typecho_comments WHERE coid=1');
    assert.equal(comment.text, '保留历史评论');
    await conn.query(
      "CREATE TRIGGER unknown_guard BEFORE INSERT ON typecho_contents FOR EACH ROW SET NEW.title='changed'",
    );
    await assert.rejects(
      exportMigration(conn, 'typecho_', path.join(root, 'rejected'), {
        kind: 'typecho',
        identity: 'unsupported',
        readMode: 'frozen',
      }),
      /inventory/,
    );
  } finally {
    await conn.end();
  }
});

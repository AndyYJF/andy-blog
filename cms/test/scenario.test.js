import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { migrateCms } from '../src/lib/migrations.js';
import { saveContent, readContent, deleteContent, restoreContent } from '../src/lib/content.js';
import { saveMeta } from '../src/lib/metas.js';
import { saveTranslation, approveTranslation, setTranslationState } from '../src/lib/i18n.js';
import {
  exportMigration,
  readBuildSnapshot,
  tableDefinition,
} from '../../scripts/lib/cms-source.js';
import { validateMigrationPackage, compareSnapshots } from '../../scripts/lib/cms-contracts.js';
import { compareMigrationState } from '../../scripts/lib/cms-package.js';
import { importMigration } from '../../scripts/lib/cms-import.js';

test('CMS CRUD and revision restore, frozen reverse migration, no deleted resurrection or ID reuse', async () => {
  process.env.CMS_COMPAT_AUTHOR_ID = '1';
  const config = JSON.parse(await fs.readFile(process.env.CMS_TEST_DB_CONFIG, 'utf8'));
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 33317);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cms-scenario-')),
    root = await mysql.createConnection({
      ...config,
      supportBigNumbers: true,
      bigNumberStrings: true,
    });
  const repository = fileURLToPath(new URL('../../', import.meta.url)),
    routeMap = JSON.parse(await fs.readFile(path.join(repository, 'data/route-map.json'))),
    metaMap = JSON.parse(await fs.readFile(path.join(repository, 'data/meta-route-map.json')));
  let db;
  try {
    for (const name of ['cms_scenario_local', 'typecho_scenario_local']) {
      await root.query(`DROP DATABASE IF EXISTS ${name}`);
      await root.query(`CREATE DATABASE ${name} CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`);
    }
    await root.query('USE typecho_local');
    const originalUploads = path.join(directory, 'original-uploads');
    await fs.mkdir(originalUploads);
    await fs.writeFile(path.join(originalUploads, 'test.bin'), Buffer.from([0, 1, 2, 255]));
    const input = path.join(directory, 'typecho-input');
    await exportMigration(root, 'typecho_', input, {
      kind: 'typecho',
      identity: 'fixture-source',
      readMode: 'frozen',
      routeMap,
      metaMap,
      uploadsRoot: originalUploads,
    });
    const pkg = { ...(await validateMigrationPackage(input)), directory: input };
    await root.query('USE cms_scenario_local');
    await migrateCms(root);
    const uploads = path.join(directory, 'cms-uploads');
    await importMigration(root, 'cms_', pkg, {
      expectedDatabase: 'cms_scenario_local',
      uploadsRoot: uploads,
    });
    const env = {
      ...process.env,
      CMS_REPOSITORY_ROOT: repository,
      CMS_ORIGIN: 'http://localhost:4317',
      CMS_DB_HOST: config.host,
      CMS_DB_PORT: String(config.port),
      CMS_DB_USER: config.user,
      CMS_DB_PASSWORD: config.password,
      CMS_DB_NAME: 'cms_scenario_local',
    };
    const mode = spawnSync(
      process.execPath,
      [
        path.join(repository, 'cms/bin/set-mode.mjs'),
        '--target-db',
        'cms_scenario_local',
        '--mode',
        'authoring',
      ],
      { env, encoding: 'utf8' },
    );
    assert.equal(mode.status, 0, mode.stderr);
    db = mysql.createPool({
      ...config,
      database: 'cms_scenario_local',
      supportBigNumbers: true,
      bigNumberStrings: true,
    });
    const old = await readContent(root, 1),
      edited = await saveContent(db, {
        cid: 1,
        expectedRevision: old.revision,
        patch: { title: '已编辑旧文' },
      });
    assert.equal(edited.row.legacy_note, '未知列原值');
    const [[revision]] = await root.query(
      'SELECT revision_id FROM cms_content_revisions WHERE cid=1 AND revision=1',
    );
    const restored = await restoreContent(
      db,
      { cid: 1, expectedRevision: edited.revision, revisionId: revision.revision_id },
      { routeMap },
    );
    assert.equal(restored.row.text, old.row.text);
    assert.equal(restored.row.title, old.row.title);
    assert.equal(restored.row.legacy_note, old.row.legacy_note);
    const tag = await saveMeta(db, {
        patch: { name: '新标签', slug: 'scenario-new-tag', type: 'tag' },
      }),
      created = await saveContent(db, {
        patch: {
          title: '新增文章',
          slug: 'scenario-new-post',
          text: '<!--markdown-->\r\n这是用于验证 CMS 新增文章、迁移回旧后台及身份保留的一篇完整合成正文。\r\n',
          status: 'publish',
        },
        metaIds: [tag.row.mid],
      });
    assert(created.row.cid > Math.max(...Object.keys(routeMap).map(Number)));
    const [[newSource]] = await root.query('SELECT * FROM cms_i18n_source_state WHERE cid=?', [
      created.row.cid,
    ]);
    const newEnglish = await saveTranslation(db, {
      cid: created.row.cid,
      expectedRevision: '0',
      expectedSourceRevision: newSource.source_revision,
      title: 'New article',
      summary: 'A synthetic article used to verify the complete migration and rollback pipeline.',
      body: 'This synthetic article verifies newly authored content, the frozen source switch, and a complete rollback to the compatible legacy database.\n\nThe original identities and all stored fields remain intact.',
    });
    await approveTranslation(db, {
      cid: created.row.cid,
      expectedRevision: newEnglish.revision,
      versionId: newEnglish.versionId,
      digest: newEnglish.digest,
    });
    assert.equal(created.row.authorId, 1);
    const state = (await root.query('SELECT * FROM cms_i18n_source_state WHERE cid=1'))[0][0],
      head = (await root.query('SELECT * FROM cms_i18n_translation_head WHERE cid=1'))[0][0];
    const translation = await saveTranslation(db, {
      cid: 1,
      expectedRevision: head.translation_revision,
      expectedSourceRevision: state.source_revision,
      title: 'Edited historical translation',
      body: 'A complete synthetic translation body.',
    });
    const approved = await approveTranslation(db, {
      cid: 1,
      expectedRevision: translation.revision,
      versionId: translation.versionId,
      digest: translation.digest,
    });
    await setTranslationState(db, {
      cid: 1,
      expectedRevision: approved.revision,
      publicationState: 'enabled',
    });
    await deleteContent(db, 1, restored.revision);
    const freeze = spawnSync(
      process.execPath,
      [
        path.join(repository, 'cms/bin/set-mode.mjs'),
        '--target-db',
        'cms_scenario_local',
        '--mode',
        'maintenance',
      ],
      { env, encoding: 'utf8' },
    );
    assert.equal(freeze.status, 0, freeze.stderr);
    await assert.rejects(
      saveContent(db, { patch: { text: '<!--markdown-->test' } }),
      (e) => e.status === 503,
    );
    const epoch = Math.floor(Date.now() / 1000),
      before = await readBuildSnapshot(root, 'cms_', epoch, { cms: true }),
      output = path.join(directory, 'cms-final');
    await exportMigration(root, 'cms_', output, {
      kind: 'cms',
      identity: 'fixture-cms',
      readMode: 'frozen',
      routeMap,
      metaMap,
      uploadsRoot: uploads,
    });
    const final = { ...(await validateMigrationPackage(output)), directory: output };
    assert(final.tables.content_revisions.length >= 4);
    assert(final.tables.publish_outbox.length >= 2);
    await root.query('USE typecho_scenario_local');
    await importMigration(root, 'typecho_', final, {
      kind: 'typecho',
      expectedDatabase: 'typecho_scenario_local',
      backupConfirmed: true,
      uploadsRoot: path.join(directory, 'reverse-uploads'),
    });
    assert.equal(
      Number((await root.query('SELECT COUNT(*) n FROM typecho_contents WHERE cid=1'))[0][0].n),
      0,
    );
    assert.deepEqual(
      compareSnapshots(before, await readBuildSnapshot(root, 'typecho_', epoch)),
      [],
    );
    const reverse = path.join(directory, 'typecho-final');
    await exportMigration(root, 'typecho_', reverse, {
      kind: 'typecho',
      identity: 'fixture-reverse',
      readMode: 'frozen',
      routeMap,
      metaMap,
      uploadsRoot: path.join(directory, 'reverse-uploads'),
    });
    assert.deepEqual(
      compareMigrationState(final, await validateMigrationPackage(reverse)).differences,
      [],
    );
    if (process.env.CMS_SCENARIO_EXPORT_POINTER)
      await fs.writeFile(
        process.env.CMS_SCENARIO_EXPORT_POINTER,
        JSON.stringify({
          cmsPackage: output,
          reversePackage: reverse,
          cmsDatabase: 'cms_scenario_local',
        }),
        { mode: 0o600 },
      );
    const next = (await tableDefinition(root, 'typecho_contents')).sequence.nextId;
    await root.query(
      "INSERT INTO typecho_contents(title,slug,text,status) VALUES('回迁后新增','after-reverse','fixture','draft')",
    );
    const [[newRow]] = await root.query('SELECT MAX(cid) cid FROM typecho_contents');
    assert.equal(String(newRow.cid), next);
    assert(Number(newRow.cid) > created.row.cid);
  } finally {
    await db?.end();
    await root.end();
  }
});

import crypto from 'node:crypto';
import mysql from 'mysql2/promise';
import fs from 'node:fs/promises';
import path from 'node:path';
import { identifier } from '../../cms/src/lib/db.js';
import { COMPAT_TABLES, tableDefinition } from './cms-source.js';
import { containedFile, nextIdentity, sha256, compareRows, safeRow } from './cms-contracts.js';
import { sequenceDomain } from './cms-package.js';

function columnSql(c) {
  const basic =
    /^(?:tinyint|smallint|mediumint|int|integer|bigint|decimal|numeric|float|double|char|varchar|binary|varbinary|tinytext|text|mediumtext|longtext|tinyblob|blob|mediumblob|longblob|date|datetime|timestamp|time|year|json|bit)(?:\(\d+(?:,\d+)?\))?(?: unsigned)?$/i;
  const enumeration = /^(?:enum|set)\('(?:[^'\\]|\\.|'')*'(?:,'(?:[^'\\]|\\.|'')*')*\)$/i;
  if (!basic.test(c.sqlType) && !enumeration.test(c.sqlType))
    throw new Error(`unsupported SQL column type for ${c.name}`);
  if (!['', 'auto_increment'].includes(c.extra))
    throw new Error(`generated/on-update column requires mapping: ${c.name}`);
  let sql = `${identifier(c.name)} ${c.sqlType}`;
  for (const [keyword, value] of [
    ['CHARACTER SET', c.charset],
    ['COLLATE', c.collation],
  ])
    if (value) {
      identifier(value);
      sql += ` ${keyword} ${value}`;
    }
  sql += ` ${c.nullable ? 'NULL' : 'NOT NULL'}`;
  if (c.default !== null) sql += ` DEFAULT ${mysql.escape(c.default)}`;
  if (c.extra === 'auto_increment') sql += ' AUTO_INCREMENT';
  return sql;
}
function createSql(table, def) {
  const columns = new Set(def.columns.map((c) => c.name));
  const indexes = (def.indexes || []).map((index) => {
    if (index.columns.some((c) => !columns.has(c.name))) throw new Error('index column missing');
    const cols = index.columns
      .map(
        (c) =>
          `${identifier(c.name)}${c.prefixLength ? `(${Number(c.prefixLength)})` : ''} ${c.order === 'DESC' ? 'DESC' : 'ASC'}`,
      )
      .join(',');
    return `${index.unique ? 'UNIQUE ' : ''}KEY ${identifier(index.name)} (${cols})`;
  });
  return `CREATE TABLE ${identifier(table)} (${[...def.columns.map(columnSql), `PRIMARY KEY(${def.primaryKey.map(identifier).join(',')})`, ...indexes].join(',')}) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`;
}
async function applyAssets(pkg, directory, backupDirectory) {
  if (!pkg.manifest.assets.length) return;
  if (!directory || !path.isAbsolute(directory)) throw new Error('target uploads root required');
  await fs.mkdir(directory, { recursive: true });
  const root = await fs.realpath(directory);
  for (const asset of pkg.manifest.assets) {
    const relative = asset.legacyPath.slice('/usr/uploads/'.length);
    if (path.isAbsolute(relative) || relative.split(/[\\/]/).some((x) => x === '..' || x === ''))
      throw new Error('unsafe upload destination');
    const target = path.join(root, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    const parent = await fs.realpath(path.dirname(target));
    if (path.relative(root, parent).startsWith('..')) throw new Error('upload parent escapes root');
    try {
      const st = await fs.lstat(target);
      if (st.isSymbolicLink() || !st.isFile()) throw new Error('unsafe existing upload');
      if (sha256(await fs.readFile(target)) === asset.sha256) continue;
      if (!backupDirectory || !path.isAbsolute(backupDirectory))
        throw new Error('changed uploads require external --uploads-backup-root');
      await fs.mkdir(backupDirectory, { recursive: true, mode: 0o700 });
      const backupRoot = await fs.realpath(backupDirectory);
      const relation = path.relative(root, backupRoot),
        reverseRelation = path.relative(backupRoot, root);
      if (
        (!relation.startsWith('..') && !path.isAbsolute(relation)) ||
        (!reverseRelation.startsWith('..') && !path.isAbsolute(reverseRelation))
      )
        throw new Error('upload backups must be outside the served uploads tree');
      const backup = path.join(backupRoot, pkg.manifest.packageId, relative);
      await fs.mkdir(path.dirname(backup), { recursive: true, mode: 0o700 });
      const backupParent = await fs.realpath(path.dirname(backup));
      if (path.relative(backupRoot, backupParent).startsWith('..'))
        throw new Error('backup parent escapes root');
      // Preserve the original on a same-package retry rather than replacing it.
      try {
        await fs.copyFile(target, backup, fs.constants.COPYFILE_EXCL);
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      }
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    const temp = `${target}.${crypto.randomUUID()}.tmp`;
    await fs.copyFile(await containedFile(pkg.directory, asset.file), temp);
    await fs.rename(temp, target);
  }
}
export async function inspectImport(conn, prefix, pkg) {
  const [names] = await conn.query(
    'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()',
  );
  const found = new Set(names.map((r) => r.TABLE_NAME));
  const operations = [];
  for (const name of COMPAT_TABLES.filter((n) => pkg.tables[n])) {
    const old = found.has(prefix + name)
      ? (await conn.query(`SELECT COUNT(*) AS n FROM ${identifier(prefix + name)}`))[0][0].n
      : 0;
    operations.push({
      table: name,
      currentRows: Number(old),
      finalRows: pkg.tables[name].length,
      sourceNext: pkg.manifest.tables[name].sequence?.nextId ?? null,
    });
  }
  return {
    operations,
    preservedCmsOnly: Object.keys(pkg.tables).filter((n) => !COMPAT_TABLES.includes(n)),
    assets: pkg.manifest.assets.length,
  };
}
export async function importMigration(
  conn,
  prefix,
  pkg,
  {
    mode = 'bootstrap',
    kind = 'cms',
    expectedDatabase,
    uploadsRoot,
    uploadsBackupRoot,
    resetLeases = false,
    backupConfirmed = false,
  } = {},
) {
  identifier(prefix);
  const [[identity]] = await conn.query('SELECT DATABASE() AS db');
  if (!expectedDatabase || identity.db !== expectedDatabase)
    throw new Error('target database guard mismatch');
  if (kind === 'typecho' && !backupConfirmed)
    throw new Error('reverse import requires confirmed backup and frozen target');
  if (pkg.manifest.assets.length && !uploadsRoot)
    throw new Error('uploads target required before import');
  const lock = `andy-cms-import:${identity.db}`;
  const [[claim]] = await conn.query('SELECT GET_LOCK(?,0) AS acquired', [lock]);
  if (Number(claim.acquired) !== 1) throw new Error('another import is running');
  const token = crypto.randomBytes(6).toString('hex'),
    receipt = {
      packageId: pkg.manifest.packageId,
      source: pkg.manifest.source,
      manifestHash: sha256(JSON.stringify(pkg.manifest)),
      targetDatabase: identity.db,
      sequences: [],
      backupTables: [],
      cmsOnlyPreserved: Object.keys(pkg.tables).filter((n) => !COMPAT_TABLES.includes(n)),
    };
  let started = false;
  try {
    if (kind === 'cms') {
      await conn.beginTransaction();
      const [[state]] = await conn.query('SELECT * FROM cms_runtime_state WHERE id=1 FOR UPDATE');
      if (!state || state.mode === 'authoring')
        throw new Error('authoring target refuses bootstrap/mirror import');
      if (state.active_import && state.active_import !== pkg.manifest.packageId)
        throw new Error('different incomplete package must be recovered first');
      if (mode === 'bootstrap' && state.mode !== 'importing') {
        const [[count]] = await conn.query('SELECT COUNT(*) AS n FROM cms_contents');
        if (Number(count.n))
          throw new Error('bootstrap requires empty contents; mirror only on mirror library');
      }
      if (mode === 'mirror' && state.mode !== 'mirror' && state.mode !== 'importing')
        throw new Error('mirror requires a mirror target');
      await conn.query("UPDATE cms_runtime_state SET mode='importing',active_import=? WHERE id=1", [
        pkg.manifest.packageId,
      ]);
      await conn.query(
        "INSERT INTO cms_import_runs(package_id,source_identity,status,started_at) VALUES(?,?,'running',UNIX_TIMESTAMP()) ON DUPLICATE KEY UPDATE status='running'",
        [pkg.manifest.packageId, pkg.manifest.source.identity],
      );
      await conn.commit();
      started = true;
    }
    const [names] = await conn.query(
      'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()',
    );
    const found = new Set(names.map((r) => r.TABLE_NAME));
    const renames = [];
    let i = 0;
    for (const name of COMPAT_TABLES.filter((n) => pkg.tables[n])) {
      const target = prefix + name,
        stage = `${prefix}cmss_${token}_${i}`,
        backup = `${prefix}cmsb_${token}_${i++}`,
        def = pkg.manifest.tables[name];
      const targetNext = found.has(target)
        ? (await tableDefinition(conn, target)).sequence?.nextId || '1'
        : '1';
      await conn.query(createSql(stage, def));
      const columns = def.columns.map((c) => c.name);
      const expected = [];
      for (const input of pkg.tables[name]) {
        const row = { ...input };
        if (resetLeases && name === 'i18n_translation_job' && row.status === 'leased') {
          row.status = 'queued';
          row.lease_owner = null;
          row.lease_until = null;
        }
        expected.push(row);
        const values = def.columns.map((c) =>
          c.encoding === 'base64' && row[c.name] !== null
            ? Buffer.from(row[c.name], 'base64')
            : row[c.name],
        );
        await conn.query(
          `INSERT INTO ${identifier(stage)} (${columns.map(identifier).join(',')}) VALUES(${columns.map(() => '?').join(',')})`,
          values,
        );
      }
      if (def.sequence) {
        const s = def.sequence,
          domain = sequenceDomain(name, s.column);
        let reserved = [...(pkg.manifest.reservedIdentities[domain] || [])];
        if (found.has('cms_change_log') && kind === 'cms' && ['cid', 'mid'].includes(domain)) {
          const [history] = await conn.query(
            'SELECT entity_id FROM cms_change_log WHERE entity_type=?',
            [domain === 'cid' ? 'content' : 'meta'],
          );
          reserved.push(...history.map((r) => r.entity_id).filter((v) => /^[1-9]\d*$/.test(v)));
        }
        const next = nextIdentity({
          sourceNext: s.nextId,
          targetNext,
          rows: pkg.tables[name],
          column: s.column,
          reserved,
        });
        await conn.query(`ALTER TABLE ${identifier(stage)} AUTO_INCREMENT=${next}`);
        receipt.sequences.push({
          table: name,
          sourceNext: s.nextId,
          targetNextBefore: targetNext,
          appliedNext: next,
        });
      }
      const [[count]] = await conn.query(`SELECT COUNT(*) AS n FROM ${identifier(stage)}`);
      if (Number(count.n) !== def.rowCount) throw new Error('staging count mismatch');
      const [copied] = await conn.query(`SELECT * FROM ${identifier(stage)}`);
      const checked = copied.map((row) =>
        safeRow(
          Object.fromEntries(
            Object.entries(row).map(([key, value]) => [
              key,
              Buffer.isBuffer(value) &&
              def.columns.find((c) => c.name === key)?.encoding === 'base64'
                ? value.toString('base64')
                : value,
            ]),
          ),
        ),
      );
      if (compareRows(expected, checked, def.primaryKey, name).length)
        throw new Error(`staging values differ: ${name}`);
      if (found.has(target)) {
        renames.push(`${identifier(target)} TO ${identifier(backup)}`);
        receipt.backupTables.push(backup);
      }
      renames.push(`${identifier(stage)} TO ${identifier(target)}`);
    }
    // One atomic metadata switch; original tables remain recoverable. DDL and
    // the preceding staging copies do not claim one transaction rollback.
    await conn.query(`RENAME TABLE ${renames.join(',')}`);
    await applyAssets(pkg, uploadsRoot, uploadsBackupRoot);
    if (kind === 'cms') {
      await conn.beginTransaction();
      await conn.query(
        'INSERT IGNORE INTO cms_content_state(cid,revision,deleted) SELECT cid,1,0 FROM cms_contents',
      );
      await conn.query(
        'UPDATE cms_content_state s LEFT JOIN cms_contents c ON c.cid=s.cid SET s.deleted=IF(c.cid IS NULL,1,0)',
      );
      await conn.query(
        "UPDATE cms_import_runs SET status='complete',receipt=?,completed_at=UNIX_TIMESTAMP() WHERE package_id=?",
        [JSON.stringify(receipt), pkg.manifest.packageId],
      );
      await conn.query("UPDATE cms_runtime_state SET mode='mirror',active_import=NULL WHERE id=1");
      await conn.commit();
    }
    return receipt;
  } catch (e) {
    await conn.rollback();
    if (kind === 'cms' && started)
      await conn.query("UPDATE cms_import_runs SET status='failed' WHERE package_id=?", [
        pkg.manifest.packageId,
      ]);
    throw e;
  } finally {
    await conn.query('SELECT RELEASE_LOCK(?)', [lock]);
  }
}

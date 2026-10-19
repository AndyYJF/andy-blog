import fs from 'node:fs/promises';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { databaseConfig, identifier } from '../../cms/src/lib/db.js';
import { readI18nTables } from './i18n-snapshot.js';
import { safeRow, validateSnapshot, sha256 } from './cms-contracts.js';
import { writeMigrationPackage } from './cms-package.js';
import { cmsPrivateTables } from './cms-contract-definitions.js';
import { readCommentPolicy } from './cms-comment-guards.js';

export const COMPAT_TABLES = [
  'contents',
  'metas',
  'relationships',
  'fields',
  'i18n_source_state',
  'i18n_translation_head',
  'i18n_translation_version',
  'i18n_translation_job',
  'i18n_publish_outbox',
  'i18n_publication_ledger',
  'i18n_migrations',
];
export const CMS_PRIVATE_TABLES = cmsPrivateTables;
export function sourceConfig(kind, env = process.env) {
  if (!['typecho', 'cms'].includes(kind)) throw new Error('CONTENT_SOURCE must be typecho or cms');
  const config = databaseConfig(env, kind === 'cms' ? 'CMS_READ_DB_' : 'DB_');
  const prefix = kind === 'cms' ? 'cms_' : env.DB_PREFIX || 'typecho_';
  identifier(prefix);
  return { config, prefix };
}
export async function connectSource(kind, env = process.env) {
  const { config, prefix } = sourceConfig(kind, env);
  return { conn: await mysql.createConnection(config), prefix };
}
const numberColumns = new Set([
  'cid',
  'parent',
  'mid',
  'created',
  'modified',
  'order',
  'count',
  'source_revision',
  'translation_revision',
  'draft_version_id',
  'approved_version_id',
  'version_id',
  'saved_at',
  'updated_at',
  'proofread_at',
  'verified_at',
  'created_at',
  'translation_available_at',
  'first_published_at',
  'last_live_version_id',
  'int_value',
]);
function buildRow(row) {
  return safeRow(
    Object.fromEntries(
      Object.entries(row).map(([k, v]) => {
        if (numberColumns.has(k) && typeof v === 'string' && /^-?\d+$/.test(v)) {
          const n = BigInt(v);
          if (n > BigInt(Number.MAX_SAFE_INTEGER) || n < BigInt(Number.MIN_SAFE_INTEGER))
            throw new Error(`build integer overflow: ${k}`);
          v = Number(v);
        }
        return [k, v];
      }),
    ),
  );
}
export async function readBuildSnapshot(
  conn,
  prefix,
  epoch,
  { cms = false, authoringOnly = false } = {},
) {
  if (!Number.isInteger(epoch) || !/^[0-9]{10}$/.test(String(epoch)))
    throw new Error('SNAPSHOT_EPOCH must be 10-digit seconds');
  identifier(prefix);
  await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  await conn.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
  try {
    if (cms) {
      const [[state]] = await conn.query(
        'SELECT mode,active_import FROM cms_runtime_state WHERE id=1 FOR SHARE',
      );
      if (!state || state.mode === 'importing' || state.active_import)
        throw new Error('CMS import not complete');
      if (authoringOnly && state.mode !== 'authoring')
        throw new Error('CMS production export requires authoring mode; shadow is explicit');
    }
    const [[clock]] = await conn.query('SELECT UNIX_TIMESTAMP() AS epoch');
    if (epoch > Number(clock.epoch)) throw new Error('future SNAPSHOT_EPOCH');
    const [contents] = await conn.query(
      `SELECT cid,type,title,slug,text,created,modified,allowComment,allowFeed,\`order\`,template,password,status,parent FROM ${prefix}contents WHERE type IN ('post','page','post_draft','page_draft') ORDER BY cid`,
    );
    const [relations] = await conn.query(
      `SELECT r.cid,m.mid,m.name,m.slug,m.type,m.\`order\` FROM ${prefix}relationships r JOIN ${prefix}metas m ON m.mid=r.mid ORDER BY r.cid,m.type,m.\`order\`,m.mid`,
    );
    const [fields] = await conn.query(
      `SELECT cid,name,type,str_value,int_value,float_value FROM ${prefix}fields ORDER BY cid,name`,
    );
    const [metas] = await conn.query(
      `SELECT mid,name,slug,type,description,count,\`order\` FROM ${prefix}metas WHERE type IN ('category','tag') ORDER BY type,\`order\`,mid`,
    );
    const i18n = await readI18nTables(conn, prefix);
    const result = {
      schemaVersion: 2,
      snapshotEpoch: epoch,
      contents: contents.map(buildRow),
      relations: relations.map(buildRow),
      fields: fields.map(buildRow),
      metas: metas.map(buildRow),
      ...(i18n
        ? {
            i18n: Object.fromEntries(
              Object.entries(i18n).map(([k, rows]) => [k, rows.map(buildRow)]),
            ),
          }
        : {}),
    };
    validateSnapshot(result);
    await conn.commit();
    return result;
  } catch (e) {
    await conn.rollback();
    throw e;
  }
}
export async function tableDefinition(conn, table) {
  identifier(table);
  // AUTO_INCREMENT is an identity watermark, not an advisory cached statistic.
  await conn.query('SET SESSION information_schema_stats_expiry=0');
  const [columns] = await conn.query(
    'SELECT COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA,CHARACTER_SET_NAME,COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY ORDINAL_POSITION',
    [table],
  );
  const [pk] = await conn.query(
    "SELECT COLUMN_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND INDEX_NAME='PRIMARY' ORDER BY SEQ_IN_INDEX",
    [table],
  );
  const [indexes] = await conn.query(
    "SELECT INDEX_NAME,NON_UNIQUE,COLUMN_NAME,SUB_PART,COLLATION,INDEX_TYPE FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND INDEX_NAME<>'PRIMARY' ORDER BY INDEX_NAME,SEQ_IN_INDEX",
    [table],
  );
  if (indexes.some((r) => !r.COLUMN_NAME || r.INDEX_TYPE !== 'BTREE'))
    throw new Error('functional/non-BTREE index requires explicit mapping');
  const grouped = new Map();
  for (const r of indexes) {
    if (!grouped.has(r.INDEX_NAME))
      grouped.set(r.INDEX_NAME, { name: r.INDEX_NAME, unique: !r.NON_UNIQUE, columns: [] });
    grouped.get(r.INDEX_NAME).columns.push({
      name: r.COLUMN_NAME,
      prefixLength: r.SUB_PART,
      order: r.COLLATION === 'D' ? 'DESC' : 'ASC',
    });
  }
  if (!columns.length || !pk.length) throw new Error(`missing table/primary key: ${table}`);
  const [[info]] = await conn.query(
    'SELECT ENGINE,AUTO_INCREMENT FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?',
    [table],
  );
  const auto = columns.find((c) => c.EXTRA.includes('auto_increment'));
  return {
    engine: info.ENGINE,
    primaryKey: pk.map((c) => c.COLUMN_NAME),
    indexes: [...grouped.values()],
    columns: columns.map((c) => ({
      name: c.COLUMN_NAME,
      sqlType: c.COLUMN_TYPE,
      nullable: c.IS_NULLABLE === 'YES',
      default: c.COLUMN_DEFAULT,
      extra: c.EXTRA,
      charset: c.CHARACTER_SET_NAME,
      collation: c.COLLATION_NAME,
      ...(/blob|binary/.test(c.COLUMN_TYPE) ? { encoding: 'base64' } : {}),
    })),
    sequence: auto
      ? {
          column: auto.COLUMN_NAME,
          nextId: String(info.AUTO_INCREMENT ?? 1),
          readAt: new Date().toISOString(),
        }
      : null,
  };
}
async function uploadAssets(root, relative = '', result = []) {
  for (const entry of await fs.readdir(path.join(root, relative), { withFileTypes: true })) {
    const rel = path.posix.join(relative, entry.name),
      full = path.join(root, rel);
    if (entry.isSymbolicLink())
      throw new Error('legacy uploads contain a symlink; inventory required');
    if (entry.isDirectory()) await uploadAssets(root, rel, result);
    else if (entry.isFile())
      result.push({
        sourcePath: full,
        file: `assets/${sha256(rel)}`,
        legacyPath: `/usr/uploads/${rel}`,
      });
    else throw new Error('unsupported upload entry');
  }
  return result;
}
export async function exportMigration(
  conn,
  prefix,
  directory,
  { kind, identity, readMode = 'transaction', routeMap = {}, metaMap = {}, uploadsRoot } = {},
) {
  if (!identity) throw new Error('explicit source identity required');
  identifier(prefix);
  const [names] = await conn.query(
    'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()',
  );
  const existing = new Set(names.map((r) => r.TABLE_NAME));
  const wanted = [...COMPAT_TABLES, ...(kind === 'cms' ? CMS_PRIVATE_TABLES : [])].filter((n) =>
    existing.has(prefix + n),
  );
  for (const n of COMPAT_TABLES.slice(0, 4))
    if (!wanted.includes(n)) throw new Error(`missing required table ${n}`);
  const definitions = {};
  for (const name of wanted) definitions[name] = await tableDefinition(conn, prefix + name);
  if (readMode !== 'frozen' && Object.values(definitions).some((d) => d.engine !== 'InnoDB'))
    throw new Error('nontransactional tables require a verified frozen export');
  await readCommentPolicy(conn, prefix);
  await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  await conn.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
  let tables = {},
    epoch;
  try {
    if (kind === 'cms') {
      const [[s]] = await conn.query(
        'SELECT mode,active_import FROM cms_runtime_state WHERE id=1 FOR SHARE',
      );
      if (s?.active_import || s?.mode === 'importing') throw new Error('CMS import not complete');
    }
    const [[clock]] = await conn.query('SELECT UNIX_TIMESTAMP() AS epoch');
    epoch = Number(clock.epoch);
    for (const name of wanted) {
      const [rows] = await conn.query(`SELECT * FROM ${identifier(prefix + name)}`);
      tables[name] = rows.map((row) =>
        Object.fromEntries(
          Object.entries(row).map(([k, v]) => [
            k,
            Buffer.isBuffer(v) &&
            definitions[name].columns.find((c) => c.name === k)?.encoding === 'base64'
              ? v.toString('base64')
              : v,
          ]),
        ),
      );
    }
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  }
  // Read sequence counters after the row snapshot. They may be ahead, never
  // reconstructed from max(rows); frozen callers separately prove quiescence.
  for (const name of wanted)
    if (definitions[name].sequence)
      definitions[name].sequence = (await tableDefinition(conn, prefix + name)).sequence;
  const cid = new Set(Object.keys(routeMap));
  for (const name of [
    'contents',
    'fields',
    'relationships',
    'i18n_source_state',
    'i18n_translation_head',
    'i18n_translation_version',
    'i18n_translation_job',
    'i18n_publish_outbox',
    'i18n_publication_ledger',
    'content_state',
    'content_revisions',
    'working_drafts',
    'publication_schedule',
  ])
    for (const r of tables[name] || []) cid.add(String(r.cid));
  const mid = new Set(Object.keys(metaMap));
  for (const name of ['metas', 'relationships', 'meta_state'])
    for (const r of tables[name] || []) mid.add(String(r.mid));
  for (const r of tables.change_log || [])
    if (/^[1-9]\d*$/.test(r.entity_id)) {
      if (r.entity_type === 'content') cid.add(r.entity_id);
      if (r.entity_type === 'meta') mid.add(r.entity_id);
    }
  const needsUploads = tables.contents.some(
    (r) => r.type === 'attachment' || String(r.text || '').includes('usr/uploads/'),
  );
  if (needsUploads && !uploadsRoot)
    throw new Error('legacy attachment/upload references require --uploads-root');
  const assets = uploadsRoot ? await uploadAssets(path.resolve(uploadsRoot)) : [];
  return writeMigrationPackage(directory, {
    source: {
      kind,
      identity,
      readMode,
      snapshotEpoch: epoch,
    },
    tables,
    definitions,
    reservedIdentities: {
      cid: [...cid].filter((x) => /^[1-9]\d*$/.test(x)),
      mid: [...mid].filter((x) => /^[1-9]\d*$/.test(x)),
    },
    assets,
  });
}

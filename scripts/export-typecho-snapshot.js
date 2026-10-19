#!/usr/bin/env node
/**
 * Cheap Typecho snapshot export for off-box builds.
 * Runs in the VPS builder container (MySQL only). Writes JSON; no site compile.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { readI18nTables } from './lib/i18n-snapshot.js';

function jsonSafeRow(row) {
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    if (typeof value === 'bigint' || typeof value === 'string' && ['parent','int_value','version_id','draft_version_id','approved_version_id','last_live_version_id'].includes(key) && /^-?\d+$/.test(value)) {
      const n = BigInt(value);
      if (n > BigInt(Number.MAX_SAFE_INTEGER) || n < BigInt(Number.MIN_SAFE_INTEGER)) throw new Error(`snapshot integer overflow: ${key}`);
      out[key] = Number(n);
    }
    else if (typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value)) throw new Error(`unsafe snapshot integer: ${key}`);
    else if (Buffer.isBuffer(value)) out[key] = value.toString('utf8');
    else if (value instanceof Date) out[key] = Math.floor(value.getTime() / 1000);
    else out[key] = value ?? null;
  }
  return out;
}

const epochRaw = process.env.SNAPSHOT_EPOCH;
const outPath = process.env.EXPORT_SNAPSHOT_JSON;
if (!/^\d{10}$/.test(epochRaw || '')) {
  console.error('SNAPSHOT_EPOCH is required (10-digit unix seconds)');
  process.exit(64);
}
if (!outPath || !path.isAbsolute(outPath) || outPath.split(/[\\/]/).includes('..')) {
  console.error('EXPORT_SNAPSHOT_JSON must be an absolute path without ..');
  process.exit(64);
}

const required = ['DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME'];
for (const key of required) {
  if (!process.env[key]) {
    console.error(`${key} is required`);
    process.exit(64);
  }
}

const epoch = Number(epochRaw);
const prefix = process.env.DB_PREFIX || 'typecho_';
if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,31}$/.test(prefix)) throw new Error('invalid DB_PREFIX');
const mysql = await import('mysql2/promise');
const db = await mysql.createConnection({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  charset: 'utf8mb4',
  supportBigNumbers: true,
  bigNumberStrings: true,
});

try {
  await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  await db.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
  const [[clock]] = await db.query('SELECT UNIX_TIMESTAMP() dbNow');
  if (!Number.isSafeInteger(epoch) || epoch > clock.dbNow) {
    throw new Error('invalid/future SNAPSHOT_EPOCH');
  }
  const [contents] = await db.query(
    `SELECT cid, type, title, slug, text, created, modified,
            allowComment, allowFeed, \`order\`, template, password, status, parent
     FROM ${prefix}contents
     WHERE type IN ('post','page','post_draft','page_draft')
     ORDER BY cid`,
  );
  const [relations] = await db.query(
    `SELECT r.cid, m.mid, m.name, m.slug, m.type, m.\`order\`
     FROM ${prefix}relationships r
     JOIN ${prefix}metas m ON m.mid=r.mid
     ORDER BY r.cid, m.type, m.\`order\`, m.mid`,
  );
  const [fields] = await db.query(
    `SELECT cid, name, type, str_value, int_value, float_value
     FROM ${prefix}fields ORDER BY cid, name`,
  );
  const [metas] = await db.query(
    `SELECT mid, name, slug, type, description, count, \`order\`
     FROM ${prefix}metas WHERE type IN ('category','tag')
     ORDER BY type, \`order\`, mid`,
  );
  const i18n = await readI18nTables(db, prefix);
  await db.commit();

  const snapshot = {
    snapshotEpoch: epoch,
    schemaVersion: 2,
    contents: contents.map(jsonSafeRow),
    relations: relations.map(jsonSafeRow),
    fields: fields.map(jsonSafeRow),
    metas: metas.map(jsonSafeRow),
    ...(i18n
      ? {
        i18n: {
          sourceState: i18n.sourceState.map(jsonSafeRow),
          heads: i18n.heads.map(jsonSafeRow),
          versions: i18n.versions.map(jsonSafeRow),
          ledger: i18n.ledger.map(jsonSafeRow),
        },
      }
      : {}),
  };
  const dir = path.dirname(outPath);
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(outPath)}.${process.pid}.tmp`);
  await fs.writeFile(tmp, `${JSON.stringify(snapshot)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  await fs.rename(tmp, outPath);
  process.stdout.write(`${JSON.stringify({ ok: true, snapshotEpoch: epoch })}\n`);
} catch (err) {
  try { await db.rollback(); } catch {}
  console.error(err instanceof Error ? err.message : 'export failed');
  process.exit(65);
} finally {
  await db.end();
}

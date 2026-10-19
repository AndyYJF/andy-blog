import Ajv from 'ajv';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  snapshotSchema,
  migrationSchema,
  primaryKeys,
  i18nNames,
} from './cms-contract-definitions.js';
const ajv = new Ajv({ allErrors: true, strict: false });
const buildCheck = ajv.compile(snapshotSchema);
const packageCheck = ajv.compile(migrationSchema);
export const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(value[k])]),
    );
  return value;
}
export function keyOf(row, keys) {
  return JSON.stringify(keys.map((k) => String(row[k])));
}
export function sortRows(rows, keys) {
  return [...rows].sort((a, b) => {
    for (const k of keys) {
      const x = String(a[k]),
        y = String(b[k]);
      if (/^(cid|mid|.*_id|version)$/.test(k) && /^\d+$/.test(x) && /^\d+$/.test(y)) {
        if (BigInt(x) !== BigInt(y)) return BigInt(x) < BigInt(y) ? -1 : 1;
      } else if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
  });
}
export function indexRows(rows, keys, label) {
  const map = new Map();
  for (const row of rows) {
    if (keys.some((k) => row[k] === undefined || row[k] === null))
      throw new Error(`${label}: missing primary key`);
    const key = keyOf(row, keys);
    if (map.has(key)) throw new Error(`${label}: duplicate primary key ${key}`);
    map.set(key, row);
  }
  return map;
}
function assert(check, data, label) {
  if (!check(data))
    throw new Error(`${label}: ${ajv.errorsText(check.errors, { separator: '; ' })}`);
}
function pointers(tables, full) {
  if (!tables.heads) return;
  const versions = indexRows(tables.versions, ['version_id'], 'versions');
  const selected = new Set();
  for (const head of tables.heads) {
    for (const p of full ? ['approved_version_id', 'draft_version_id'] : ['approved_version_id']) {
      if (head[p] === null) continue;
      const version = versions.get(keyOf({ version_id: head[p] }, ['version_id']));
      if (!version || String(version.cid) !== String(head.cid) || version.locale !== head.locale)
        throw new Error(`head ${head.cid}/${head.locale}: dangling or cross-content ${p}`);
      if (p === 'approved_version_id') selected.add(String(head[p]));
    }
  }
  if (!full && tables.versions.some((v) => !selected.has(String(v.version_id))))
    throw new Error('build snapshot includes an unapproved/history translation body');
  if (full)
    for (const entry of [...(tables.ledger || []), ...(tables.outbox || [])]) {
      const id = entry.last_live_version_id ?? entry.version_id;
      if (id == null) continue;
      const v = versions.get(keyOf({ version_id: id }, ['version_id']));
      if (!v || String(v.cid) !== String(entry.cid) || v.locale !== entry.locale)
        throw new Error('historical ledger/outbox version reference is invalid');
    }
}
export function validateSnapshot(snapshot) {
  assert(buildCheck, snapshot, 'snapshot v2');
  for (const name of ['contents', 'relations', 'fields', 'metas']) {
    indexRows(snapshot[name], primaryKeys[name], name);
    snapshot[name].forEach(safeRow);
  }
  if (snapshot.contents.some((row) => !['post', 'page', 'post_draft', 'page_draft'].includes(row.type)))
    throw new Error('unsupported content type in build snapshot');
  if (snapshot.i18n) {
    for (const name of Object.keys(i18nNames)) {
      indexRows(snapshot.i18n[name], primaryKeys[name], name);
      snapshot.i18n[name].forEach(safeRow);
    }
    pointers(snapshot.i18n, false);
  }
  return snapshot;
}
export function normalizeLegacySnapshot(input) {
  if (input.schemaVersion !== undefined)
    throw new Error('legacy adapter only accepts unversioned snapshots');
  const excluded = (input.contents || []).filter(
    (x) => !['post', 'page', 'post_draft', 'page_draft'].includes(x.type),
  );
  const snapshot = Object.fromEntries(
    ['snapshotEpoch', 'contents', 'relations', 'fields', 'metas'].map((k) => [
      k,
      structuredClone(input[k]),
    ]),
  );
  snapshot.schemaVersion = 2;
  snapshot.contents = snapshot.contents.filter((x) =>
    ['post', 'page', 'post_draft', 'page_draft'].includes(x.type),
  );
  validateSnapshot(snapshot);
  return {
    snapshot,
    report: {
      adapterVersion: 1,
      excludedFromBuild: excluded.map((x) => ({
        cid: x.cid,
        type: x.type,
        reason: 'outside existing exporter type scope; original row retained in legacy input',
      })),
      inputCounts: Object.fromEntries(
        ['contents', 'relations', 'fields', 'metas'].map((k) => [k, input[k]?.length ?? 0]),
      ),
      completeMigration: false,
    },
  };
}
export function safeRow(row) {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => {
      if (Buffer.isBuffer(value)) value = value.toString('utf8');
      if (value instanceof Date) value = Math.floor(value.getTime() / 1000);
      if (typeof value === 'bigint') {
        if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER))
          throw new Error(`unsafe integer in ${key}`);
        value = Number(value);
      }
      if (
        typeof value === 'number' &&
        (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
      )
        throw new Error(`unsafe number in ${key}`);
      return [key, value ?? null];
    }),
  );
}
export function nextIdentity({ sourceNext, targetNext = '1', rows = [], column, reserved = [] }) {
  const decimal = (value) => {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new Error('unsafe ID');
    if (!/^(0|[1-9][0-9]*)$/.test(String(value))) throw new Error('invalid ID or sequence');
    return BigInt(value);
  };
  const next = [
    decimal(sourceNext),
    decimal(targetNext),
    ...rows.map((r) => decimal(r[column]) + 1n),
    ...reserved.map((v) => decimal(v) + 1n),
  ];
  return next.reduce((a, b) => (a > b ? a : b), 1n).toString();
}
export async function containedFile(root, relative) {
  if (path.isAbsolute(relative) || relative.split(/[\\/]/).some((x) => x === '..' || x === ''))
    throw new Error('unsafe package path');
  const realRoot = await fs.realpath(root);
  const candidate = await fs.realpath(path.join(realRoot, relative));
  const rel = path.relative(realRoot, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('package path escapes root');
  const stat = await fs.stat(candidate);
  if (!stat.isFile()) throw new Error('package entry is not a file');
  return candidate;
}
export async function validateMigrationPackage(directory) {
  const manifest = JSON.parse(
    await fs.readFile(await containedFile(directory, 'manifest.json'), 'utf8'),
  );
  assert(packageCheck, manifest, 'migration manifest');
  const tables = {};
  for (const [name, info] of Object.entries(manifest.tables)) {
    if (info.file !== `tables/${name}.json`) throw new Error('table file/name mismatch');
    const raw = await fs.readFile(await containedFile(directory, info.file));
    if (sha256(raw) !== info.sha256) throw new Error(`${name}: checksum mismatch`);
    const rows = JSON.parse(raw);
    if (!Array.isArray(rows) || rows.length !== info.rowCount)
      throw new Error(`${name}: row count mismatch`);
    if (primaryKeys[name] && JSON.stringify(info.primaryKey) !== JSON.stringify(primaryKeys[name]))
      throw new Error(`${name}: wrong primary key definition`);
    indexRows(rows, info.primaryKey, name);
    const columns = new Set(info.columns.map((c) => c.name));
    if (columns.size !== info.columns.length || info.primaryKey.some((k) => !columns.has(k)))
      throw new Error(`${name}: bad columns/PK`);
    for (const row of rows) {
      if (
        Object.keys(row).some((k) => !columns.has(k)) ||
        info.columns.some((c) => !Object.hasOwn(row, c.name))
      )
        throw new Error(`${name}: row/columns mismatch`);
      for (const value of Object.values(row))
        if (value !== null && !['string', 'number', 'boolean'].includes(typeof value))
          throw new Error(`${name}: unsupported database value`);
      safeRow(row);
    }
    const sorted = sortRows(rows, info.primaryKey);
    const range = sorted.length
      ? {
          first: info.primaryKey.map((k) => sorted[0][k]),
          last: info.primaryKey.map((k) => sorted.at(-1)[k]),
        }
      : { first: null, last: null };
    if (JSON.stringify(canonical(range)) !== JSON.stringify(canonical(info.pkRange)))
      throw new Error(`${name}: primary key range mismatch`);
    const auto = info.columns.filter((c) => c.extra.includes('auto_increment'));
    if (
      (auto.length === 1) !== (info.sequence !== null) ||
      auto.length > 1 ||
      (auto.length && auto[0].name !== info.sequence.column)
    )
      throw new Error(`${name}: missing/mismatched source sequence`);
    if (
      info.sequence &&
      nextIdentity({ sourceNext: info.sequence.nextId, rows, column: info.sequence.column }) !==
        info.sequence.nextId
    )
      throw new Error(`${name}: source sequence does not exceed rows`);
    tables[name] = rows;
  }
  const contents = new Set(tables.contents.map((r) => String(r.cid)));
  const metas = new Set(tables.metas.map((r) => String(r.mid)));
  for (const r of tables.relationships)
    if (!contents.has(String(r.cid)) || !metas.has(String(r.mid)))
      throw new Error('dangling relationship');
  for (const r of tables.fields)
    if (!contents.has(String(r.cid))) throw new Error('dangling custom field');
  const i18n = {};
  for (const [publicName, table] of Object.entries(i18nNames))
    if (tables[table]) i18n[publicName] = tables[table];
  if (Object.keys(i18n).length) {
    for (const table of [
      ...Object.values(i18nNames),
      'i18n_translation_job',
      'i18n_publish_outbox',
    ])
      if (!tables[table]) throw new Error('partial i18n migration package');
    pointers({ ...i18n, outbox: tables.i18n_publish_outbox }, true);
    const states = new Map(i18n.sourceState.map((r) => [String(r.cid), r]));
    for (const r of [
      ...i18n.heads,
      ...i18n.versions,
      ...tables.i18n_translation_job,
      ...i18n.ledger,
    ]) {
      const state = states.get(String(r.cid));
      if (
        !contents.has(String(r.cid)) &&
        (!state || !manifest.reservedIdentities.cid.includes(String(r.cid)))
      )
        throw new Error(
          'missing source content without historical source_state and reserved identity',
        );
    }
  }
  for (const asset of manifest.assets) {
    const raw = await fs.readFile(await containedFile(directory, asset.file));
    if (raw.length !== asset.size || sha256(raw) !== asset.sha256)
      throw new Error('asset checksum/size mismatch');
  }
  return { manifest, tables };
}
export function compareRows(left, right, keys, label) {
  const a = indexRows(left, keys, `${label}/left`),
    b = indexRows(right, keys, `${label}/right`);
  const differences = [];
  for (const key of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    if (!a.has(key) || !b.has(key)) {
      differences.push({
        table: label,
        key,
        reason: a.has(key) ? 'missing-right' : 'missing-left',
      });
      continue;
    }
    for (const field of [
      ...new Set([...Object.keys(a.get(key)), ...Object.keys(b.get(key))]),
    ].sort()) {
      if (
        JSON.stringify(canonical(a.get(key)[field])) !==
        JSON.stringify(canonical(b.get(key)[field]))
      )
        differences.push({
          table: label,
          key,
          field,
          reason: 'value-or-type',
          left: a.get(key)[field],
          right: b.get(key)[field],
        });
    }
  }
  return differences;
}
export function compareSnapshots(a, b) {
  validateSnapshot(a);
  validateSnapshot(b);
  const differences = [];
  if (a.snapshotEpoch !== b.snapshotEpoch)
    differences.push({ field: 'snapshotEpoch', reason: 'value' });
  for (const k of ['contents', 'relations', 'fields', 'metas'])
    differences.push(...compareRows(a[k], b[k], primaryKeys[k], k));
  if (!!a.i18n !== !!b.i18n) differences.push({ field: 'i18n', reason: 'presence' });
  if (a.i18n && b.i18n)
    for (const k of Object.keys(i18nNames))
      differences.push(...compareRows(a.i18n[k], b.i18n[k], primaryKeys[k], `i18n.${k}`));
  return differences;
}

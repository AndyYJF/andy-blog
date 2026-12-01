import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  sha256,
  safeRow,
  sortRows,
  validateMigrationPackage,
  compareRows,
  nextIdentity,
  canonical,
} from './cms-contracts.js';
import { primaryKeys, cmsPrivateTables } from './cms-contract-definitions.js';
export async function atomicJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(temp, file);
}
export async function writeMigrationPackage(
  directory,
  { source, tables, definitions, reservedIdentities = { cid: [], mid: [] }, assets = [] },
) {
  if (!path.isAbsolute(directory)) throw new Error('package destination must be absolute');
  // A completed/partial package cannot be overwritten. Recovery uses a new package.
  await fs.mkdir(directory, { mode: 0o700 });
  const manifest = {
    migrationPackageVersion: 1,
    packageId: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    source,
    tables: {},
    reservedIdentities,
    assets: [],
  };
  for (const [name, input] of Object.entries(tables)) {
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(name)) throw new Error('bad logical table name');
    const def = definitions[name];
    if (!def) throw new Error(`missing table definition: ${name}`);
    const rows = sortRows(input.map(safeRow), def.primaryKey);
    const file = `tables/${name}.json`;
    const raw = `${JSON.stringify(rows)}\n`;
    await fs.mkdir(path.join(directory, 'tables'), { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(directory, file), raw, { mode: 0o600 });
    manifest.tables[name] = {
      file,
      sha256: sha256(raw),
      rowCount: rows.length,
      primaryKey: def.primaryKey,
      columns: def.columns,
      pkRange: rows.length
        ? {
            first: def.primaryKey.map((k) => rows[0][k]),
            last: def.primaryKey.map((k) => rows.at(-1)[k]),
          }
        : { first: null, last: null },
      sequence: def.sequence ?? null,
      ...(def.indexes ? { indexes: def.indexes } : {}),
    };
  }
  for (const asset of assets) {
    if (!/^assets\/[a-zA-Z0-9_./-]+$/.test(asset.file) || asset.file.split('/').includes('..'))
      throw new Error('bad asset path');
    const data = await fs.readFile(asset.sourcePath);
    await fs.mkdir(path.dirname(path.join(directory, asset.file)), {
      recursive: true,
      mode: 0o700,
    });
    await fs.writeFile(path.join(directory, asset.file), data, { mode: 0o600 });
    manifest.assets.push({
      file: asset.file,
      sha256: sha256(data),
      size: data.length,
      legacyPath: asset.legacyPath,
    });
  }
  await atomicJson(path.join(directory, 'manifest.json'), manifest);
  await validateMigrationPackage(directory);
  return manifest;
}
export function sequenceDomain(table, column) {
  if (table === 'contents' && column === 'cid') return 'cid';
  if (table === 'metas' && column === 'mid') return 'mid';
  return `${table}.${column}`;
}
export function compareMigrationState(a, b, { allowLeaseReset = false } = {}) {
  const differences = [],
    allowed = [];
  for (const name of [...new Set([...Object.keys(a.tables), ...Object.keys(b.tables)])].sort()) {
    if (a.manifest.source.kind !== b.manifest.source.kind && cmsPrivateTables.includes(name)) {
      allowed.push({
        table: name,
        rule: 'CMS-only retained in validated private package; not Typecho-compatible',
      });
      continue;
    }
    if (!a.tables[name] || !b.tables[name]) {
      differences.push({ table: name, reason: 'table-presence' });
      continue;
    }
    const def = a.manifest.tables[name],
      target = b.manifest.tables[name];
    if (
      JSON.stringify(canonical(def.columns)) !== JSON.stringify(canonical(target.columns)) ||
      JSON.stringify(def.primaryKey) !== JSON.stringify(target.primaryKey) ||
      JSON.stringify(canonical(def.indexes || [])) !==
        JSON.stringify(canonical(target.indexes || []))
    )
      differences.push({ table: name, reason: 'schema' });
    const rows = compareRows(
      a.tables[name],
      b.tables[name],
      primaryKeys[name] || def.primaryKey,
      name,
    );
    for (const change of rows) {
      // Only a frozen leased job may be requeued; no business fields are ignored.
      const source = a.tables[name].find(
        (r) => JSON.stringify(def.primaryKey.map((k) => String(r[k]))) === change.key,
      );
      const dest = b.tables[name].find(
        (r) => JSON.stringify(def.primaryKey.map((k) => String(r[k]))) === change.key,
      );
      const reset =
        allowLeaseReset &&
        name === 'i18n_translation_job' &&
        source?.status === 'leased' &&
        dest?.status === 'queued' &&
        dest.lease_owner === null &&
        dest.lease_until === null;
      if (reset && ['status', 'lease_owner', 'lease_until'].includes(change.field))
        allowed.push({ ...change, rule: 'leased-to-queued' });
      else differences.push(change);
    }
    if (!!def.sequence !== !!target.sequence)
      differences.push({ table: name, reason: 'sequence-presence' });
    if (def.sequence && target.sequence) {
      const column = def.sequence.column,
        domain = sequenceDomain(name, column);
      const floor = nextIdentity({
        sourceNext: def.sequence.nextId,
        rows: b.tables[name],
        column,
        reserved: [
          ...(a.manifest.reservedIdentities[domain] || []),
          ...(b.manifest.reservedIdentities[domain] || []),
        ],
      });
      if (target.sequence.column !== column || BigInt(target.sequence.nextId) < BigInt(floor))
        differences.push({
          table: name,
          reason: 'sequence-regression',
          floor,
          actual: target.sequence.nextId,
        });
      else if (def.sequence.nextId !== target.sequence.nextId)
        allowed.push({
          table: name,
          reason: 'sequence-increase',
          source: def.sequence.nextId,
          target: target.sequence.nextId,
          floor,
        });
    }
  }
  for (const domain of Object.keys(a.manifest.reservedIdentities)) {
    const target = new Set(b.manifest.reservedIdentities[domain] || []);
    for (const id of a.manifest.reservedIdentities[domain])
      if (!target.has(id)) differences.push({ domain, id, reason: 'reserved-identity-lost' });
  }
  if (JSON.stringify(canonical(a.manifest.assets)) !== JSON.stringify(canonical(b.manifest.assets)))
    differences.push({ reason: 'asset-manifest' });
  return { differences, allowed };
}

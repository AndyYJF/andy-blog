import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  validateSnapshot,
  normalizeLegacySnapshot,
  compareSnapshots,
  nextIdentity,
  safeRow,
  sha256,
  validateMigrationPackage,
} from './lib/cms-contracts.js';
import { writeMigrationPackage, compareMigrationState } from './lib/cms-package.js';
import { snapshotSchema, migrationSchema } from './lib/cms-contract-definitions.js';

export function sampleSnapshot() {
  const stamp = 1785565762;
  return {
    schemaVersion: 2,
    snapshotEpoch: stamp,
    contents: [
      {
        cid: 1,
        type: 'post',
        title: '合成测试',
        slug: 'synthetic',
        text: '<!--markdown-->\r\n## 标题\r\n中文😀  \r\n\r\n',
        created: stamp,
        modified: stamp,
        allowComment: 1,
        allowFeed: 1,
        order: 0,
        template: null,
        password: null,
        status: 'publish',
      },
    ],
    relations: [{ cid: 1, mid: 1, name: '分类', slug: 'category', type: 'category', order: 0 }],
    fields: [
      {
        cid: 1,
        name: 'unknown_field',
        type: 'str',
        str_value: '原值\r\n',
        int_value: 0,
        float_value: 0,
      },
    ],
    metas: [
      {
        mid: 1,
        name: '分类',
        slug: 'category',
        type: 'category',
        description: null,
        count: 1,
        order: 0,
      },
    ],
  };
}
test('old adapters preserve rows/types/text and explicitly report attachment exclusion', async () => {
  for (const file of ['snapshot-1785565762.json', 'snapshot-1786673780.json']) {
    const input = JSON.parse(
      await fs.readFile(new URL(`../docs/baselines/fixtures/${file}`, import.meta.url), 'utf8'),
    );
    const original = JSON.stringify(input),
      { snapshot, report } = normalizeLegacySnapshot(input);
    assert.equal(JSON.stringify(input), original);
    assert.deepEqual(snapshot.fields, input.fields);
    assert.deepEqual(
      snapshot.contents,
      input.contents.filter((c) => ['post', 'page', 'post_draft'].includes(c.type)),
    );
    assert.equal(snapshot.contents.length + report.excludedFromBuild.length, input.contents.length);
    assert.equal(report.completeMigration, false);
  }
});
test('comparison discovers missing rows, type changes, exact text differences and duplicate IDs', () => {
  const a = sampleSnapshot(),
    b = structuredClone(a);
  assert.deepEqual(compareSnapshots(a, b), []);
  b.contents[0].allowComment = '1';
  assert.equal(compareSnapshots(a, b)[0].field, 'allowComment');
  b.contents[0].text = b.contents[0].text.replaceAll('\r\n', '\n');
  assert(compareSnapshots(a, b).some((d) => d.field === 'text'));
  b.fields = [];
  assert(compareSnapshots(a, b).some((d) => d.reason === 'missing-right'));
  b.contents.push({ ...b.contents[0] });
  assert.throws(() => validateSnapshot(b), /duplicate/);
});
test('build contract rejects unapproved bodies but permits draft head pointer outside versions', () => {
  const s = sampleSnapshot(),
    h = 'a'.repeat(64);
  const version = {
    version_id: 2,
    cid: 1,
    locale: 'en',
    translation_revision: 1,
    title: 'Synthetic',
    summary: null,
    body: 'Draft body',
    source_revision: 1,
    source_hash: h,
    content_digest: h,
    glossary_version: '',
    author: 'fixture',
    proofread_at: null,
    proofreader: null,
    render_verdict: null,
    render_fingerprint: null,
    verified_at: null,
    created_at: s.snapshotEpoch,
  };
  s.i18n = {
    sourceState: [
      {
        cid: 1,
        source_revision: 1,
        source_hash: h,
        visibility: 'publish',
        content_type: 'post',
        saved_at: s.snapshotEpoch,
      },
    ],
    heads: [
      {
        cid: 1,
        locale: 'en',
        translation_revision: 1,
        draft_version_id: 2,
        approved_version_id: null,
        publication_state: 'enabled',
        equivalence_state: 'equivalent',
        updated_at: s.snapshotEpoch,
      },
    ],
    versions: [],
    ledger: [],
  };
  validateSnapshot(s);
  s.i18n.versions.push(version);
  assert.throws(() => validateSnapshot(s), /unapproved/);
  s.i18n.heads[0].approved_version_id = 2;
  validateSnapshot(s);
  s.i18n.versions[0].cid = 3;
  assert.throws(() => validateSnapshot(s), /cross-content/);
});
test('deleted maxima, route tombstones and target consumed counters never lower next ID', () => {
  assert.equal(
    nextIdentity({
      sourceNext: '101',
      targetNext: '110',
      rows: [{ cid: 99 }],
      column: 'cid',
      reserved: ['9003'],
    }),
    '9004',
  );
  assert.equal(
    nextIdentity({ sourceNext: '9004', targetNext: '9100', rows: [], column: 'cid', reserved: [] }),
    '9100',
  );
  assert.equal(
    nextIdentity({ sourceNext: '9007199254740994', column: 'cid', rows: [] }),
    '9007199254740994',
  );
  assert.throws(() => safeRow({ id: 9007199254740994 }), /unsafe/);
  assert.throws(() => safeRow({ id: 9007199254740994n }), /unsafe/);
});
test('migration verifies schema, whole-table hashes, primary keys, assets and sequences', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cms-contract-'));
  const base = sampleSnapshot(),
    tables = {
      contents: base.contents,
      metas: base.metas,
      relationships: [{ cid: 1, mid: 1 }],
      fields: base.fields,
    };
  const defs = Object.fromEntries(
    Object.entries(tables).map(([name, rows]) => [
      name,
      {
        primaryKey:
          name === 'contents'
            ? ['cid']
            : name === 'metas'
              ? ['mid']
              : name === 'relationships'
                ? ['cid', 'mid']
                : ['cid', 'name'],
        columns: Object.keys(rows[0]).map((k) => ({
          name: k,
          sqlType: typeof rows[0][k] === 'number' ? 'int unsigned' : 'text',
          nullable: rows[0][k] === null,
          default: null,
          extra:
            (name === 'contents' && k === 'cid') || (name === 'metas' && k === 'mid')
              ? 'auto_increment'
              : '',
        })),
        sequence: ['contents', 'metas'].includes(name)
          ? {
              column: name === 'contents' ? 'cid' : 'mid',
              nextId: '101',
              readAt: new Date().toISOString(),
            }
          : null,
      },
    ]),
  );
  const first = path.join(root, 'first');
  await writeMigrationPackage(first, {
    source: {
      kind: 'typecho',
      identity: 'synthetic',
      readMode: 'frozen',
      snapshotEpoch: base.snapshotEpoch,
    },
    tables,
    definitions: defs,
    reservedIdentities: { cid: ['100'], mid: [] },
  });
  const a = await validateMigrationPackage(first);
  assert.deepEqual(compareMigrationState(a, a).differences, []);
  const b = structuredClone(a);
  b.manifest.tables.contents.sequence.nextId = '100';
  assert(compareMigrationState(a, b).differences.some((d) => d.reason === 'sequence-regression'));
  const file = path.join(first, 'tables/contents.json');
  await fs.appendFile(file, ' ');
  await assert.rejects(validateMigrationPackage(first), /checksum/);
});
test('checked-in schema files match runtime definitions', async () => {
  for (const [file, expected] of [
    ['snapshot-schema.json', snapshotSchema],
    ['migration-package-schema.json', migrationSchema],
  ])
    assert.deepEqual(
      JSON.parse(await fs.readFile(new URL(file, import.meta.url), 'utf8')),
      expected,
    );
});

test('legacy zero source registry survives snapshots without admitting zero content or translation references', () => {
  const s = sampleSnapshot();
  const legacy = { cid: 0, source_revision: 5, source_hash: 'a'.repeat(64), visibility: 'draft', content_type: 'post', saved_at: s.snapshotEpoch };
  s.i18n = { sourceState: [legacy], heads: [], versions: [], ledger: [] };
  assert.equal(validateSnapshot(s).i18n.sourceState[0], legacy);
  assert.deepEqual(compareSnapshots(s, structuredClone(s)), []);
  const missing = structuredClone(s);
  missing.i18n.sourceState = [];
  assert(compareSnapshots(s, missing).some(d => d.reason === 'missing-right'));
  s.contents[0].cid = 0;
  assert.throws(() => validateSnapshot(s), /must be >= 1/);
  s.contents[0].cid = 1;
  s.i18n.sourceState[0].cid = -1;
  assert.throws(() => validateSnapshot(s), /must be >= 0/);
  s.i18n.sourceState[0].cid = 0;
  s.i18n.heads = [{ cid: 0, locale: 'en', translation_revision: 1, draft_version_id: null, approved_version_id: null, publication_state: 'disabled', equivalence_state: 'not_equivalent', updated_at: s.snapshotEpoch }];
  assert.throws(() => validateSnapshot(s), /must be >= 1/);
});

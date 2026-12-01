import assert from 'node:assert/strict';
import test from 'node:test';
import { selectI18nEntries } from './lib/i18n-select.js';

function statusFor(approvedHash, currentHash, currentRevision = 3) {
  const i18n = {
    heads: [{ cid: 47, locale: 'en', approved_version_id: 34 }],
    versions: [{ version_id: 34, source_revision: 1, source_hash: approvedHash }],
    sourceState: [{ cid: 47, source_revision: currentRevision, source_hash: currentHash }],
  };
  const [entry] = selectI18nEntries({ i18n }, [{ cid: 47, type: 'post' }], 1000);
  return entry.translationStatus;
}

test('a restored source stays current, while a changed source is outdated', () => {
  const before = 'a'.repeat(64), after = 'b'.repeat(64);
  assert.equal(statusFor(before, before), 'current');
  assert.equal(statusFor(before, after), 'outdated');
});

test('legacy snapshots without both hashes retain the revision comparison', () => {
  assert.equal(statusFor(null, 'a'.repeat(64)), 'outdated');
  assert.equal(statusFor('a'.repeat(64), undefined, 1), 'current');
});

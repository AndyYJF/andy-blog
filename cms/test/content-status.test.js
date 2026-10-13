import assert from 'node:assert/strict';
import test from 'node:test';
import { effectiveStatus, isPublished } from '../src/lib/content-status.js';

test('SQL string zero does not mark a published article or page private', () => {
  for (const type of ['post', 'page']) {
    for (const passwordProtected of [undefined, null, false, 0, '0']) {
      const row = { type, status: 'publish', passwordProtected };
      assert.equal(effectiveStatus(row), 'publish');
      assert.equal(isPublished(row), true);
    }
  }
});

test('password protection stays private and an actual password zero is not empty', () => {
  for (const passwordProtected of [true, 1, '1']) {
    const row = { type: 'post', status: 'publish', passwordProtected };
    assert.equal(effectiveStatus(row), 'private');
    assert.equal(isPublished(row), false);
  }
  assert.equal(effectiveStatus({ type: 'post', status: 'publish', password: '0' }), 'private');
});

test('legacy working drafts and explicit nonpublic states retain their meaning', () => {
  const draft = { type: 'post_draft', parent: 0, status: 'publish', passwordProtected: '0' };
  assert.equal(effectiveStatus(draft), 'draft');
  assert.equal(isPublished(draft), false);
  for (const status of ['draft', 'private', 'waiting', 'hidden']) {
    assert.equal(effectiveStatus({ type: 'post', status, passwordProtected: '0' }), status);
  }
});

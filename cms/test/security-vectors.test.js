import test from 'node:test';
import assert from 'node:assert/strict';
import { totpCode, requireCsrf } from '../src/lib/security.js';

test('SHA1 TOTP standard vectors at six digits and malformed CSRF returns 403', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  for (const [time, code] of [
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ])
    assert.equal(totpCode(secret, Math.floor(time / 30)), code);
  const session = { csrf_token: 'a'.repeat(64) };
  for (const token of ['é'.repeat(64), 'x'.repeat(64), 'a'.repeat(63)])
    assert.throws(
      () =>
        requireCsrf(
          new Request('http://localhost', { headers: { 'X-CSRF-Token': token } }),
          session,
        ),
      (e) => e.status === 403,
    );
  assert.doesNotThrow(() =>
    requireCsrf(
      new Request('http://localhost', { headers: { 'X-CSRF-Token': session.csrf_token } }),
      session,
    ),
  );
});

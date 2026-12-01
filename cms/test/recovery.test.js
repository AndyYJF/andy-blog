import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import mysql from 'mysql2/promise';
import { migrateCms } from '../src/lib/migrations.js';
import { recoverSession, newRecoveryCodes } from '../src/lib/auth.js';
import {
  tokenHash,
  encryptSecret,
  decryptSecret,
  newTotpSecret,
  totpCode,
  unixNow,
  sessionFor,
  rateLimit,
} from '../src/lib/security.js';
test('MySQL recovery requires both factors; one-time materials, revoked sessions and restricted scope', async () => {
  const config = JSON.parse(await fs.readFile(process.env.CMS_TEST_DB_CONFIG, 'utf8'));
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 33317);
  const root = await mysql.createConnection(config);
  await root.query('DROP DATABASE IF EXISTS cms_auth_local');
  await root.query('CREATE DATABASE cms_auth_local');
  await root.end();
  const db = mysql.createPool({ ...config, database: 'cms_auth_local' }),
    conn = await db.getConnection();
  process.env.CMS_TOTP_KEY = crypto.randomBytes(32).toString('base64');
  process.env.CMS_ORIGIN = 'http://localhost:4317';
  try {
    await migrateCms(conn);
    const secret = newTotpSecret(),
      encrypted = encryptSecret(secret);
    assert.equal(decryptSecret(encrypted), secret);
    assert.notEqual(encrypted, encryptSecret(secret));
    const corrupt = Buffer.from(encrypted, 'base64');
    corrupt[15] ^= 1;
    assert.throws(() => decryptSecret(corrupt.toString('base64')));
    await conn.query(
      'INSERT INTO cms_auth_account(id,user_handle,initialized,totp_encrypted) VALUES(1,?,1,?)',
      ['fixture-user', encrypted],
    );
    const { codes } = await newRecoveryCodes(db);
    await conn.query(
      "INSERT INTO cms_sessions VALUES(?,?,'admin',UNIX_TIMESTAMP(),UNIX_TIMESTAMP()+1800,UNIX_TIMESTAMP()+43200,UNIX_TIMESTAMP())",
      [tokenHash('old-session'), 'a'.repeat(64)],
    );
    const step = Math.floor(unixNow() / 30),
      code = totpCode(secret, step);
    await assert.rejects(
      recoverSession(db, { code, recoveryCode: 'invalid' }),
      (e) => e.status === 403,
    );
    assert.equal(
      (
        await conn.query('SELECT used_at FROM cms_recovery_codes WHERE code_hash=?', [
          tokenHash(codes[0]),
        ])
      )[0][0].used_at,
      null,
    );
    const session = await recoverSession(db, { code, recoveryCode: codes[0] });
    assert.equal(session.scope, 'rebind');
    assert.equal(Number((await conn.query('SELECT COUNT(*) n FROM cms_sessions'))[0][0].n), 1);
    assert.equal(
      (await conn.query('SELECT session_hash FROM cms_sessions'))[0][0].session_hash,
      tokenHash(session.token),
    );
    await assert.rejects(
      recoverSession(db, { code, recoveryCode: codes[0] }),
      (e) => e.status === 403,
    );
    await assert.rejects(
      recoverSession(db, { code, recoveryCode: codes[1] }),
      (e) => e.status === 403,
    );
    const cookies = { get: () => ({ value: session.token }) };
    await assert.rejects(sessionFor(conn, cookies), (e) => e.status === 403);
    assert.equal((await sessionFor(conn, cookies, { scope: 'rebind' })).scope, 'rebind');
    await conn.query('UPDATE cms_sessions SET expires_at=UNIX_TIMESTAMP()-1');
    await assert.rejects(sessionFor(conn, cookies, { scope: 'rebind' }), (e) => e.status === 401);
    for (let i = 0; i < 3; i++) await rateLimit(db, 'fixture', { max: 3 });
    await assert.rejects(rateLimit(db, 'fixture', { max: 3 }), (e) => e.status === 429);
    await assert.rejects(rateLimit(db, 'fixture', { max: 3 }), (e) => e.status === 429);
  } finally {
    conn.release();
    await db.end();
  }
});

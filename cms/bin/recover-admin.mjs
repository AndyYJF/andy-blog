import fs from 'node:fs/promises';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { databaseConfig } from '../src/lib/db.js';
import { securityConfig, randomToken, tokenHash, unixNow } from '../src/lib/security.js';
import { args } from '../../scripts/lib/cms-cli.js';
const { options } = args(),
  config = databaseConfig(),
  cfg = securityConfig(),
  output = process.env.CMS_BOOTSTRAP_OUTPUT;
if (
  options['target-db'] !== config.database ||
  options['backup-confirmed'] !== true ||
  options['revoke-old-materials'] !== true ||
  !output ||
  !path.isAbsolute(output)
)
  throw new Error(
    'offline recovery requires exact --target-db --backup-confirmed --revoke-old-materials and a new private CMS_BOOTSTRAP_OUTPUT',
  );
const conn = await mysql.createConnection(config);
try {
  await conn.beginTransaction();
  const [[account]] = await conn.query('SELECT * FROM cms_auth_account WHERE id=1 FOR UPDATE');
  if (!account) throw new Error('no existing administrator; use first bootstrap');
  const token = randomToken();
  await fs.writeFile(output, `${cfg.origin}/bootstrap/#${token}\n`, { mode: 0o600, flag: 'wx' });
  await conn.query('DELETE FROM cms_sessions');
  await conn.query('DELETE FROM cms_auth_credentials');
  await conn.query('DELETE FROM cms_recovery_codes');
  await conn.query(
    'UPDATE cms_auth_account SET initialized=0,password_hash=NULL,bootstrap_hash=?,bootstrap_expires=?,totp_encrypted=NULL,totp_last_step=NULL WHERE id=1',
    [tokenHash(token), unixNow() + 900],
  );
  await conn.query(
    "INSERT INTO cms_audit_log(action,created_at) VALUES('offline-owner-recovery',UNIX_TIMESTAMP())",
  );
  await conn.commit();
  console.log(
    'Old authentication materials revoked; private bootstrap link written for 15 minutes.',
  );
} catch (e) {
  await conn.rollback();
  throw e;
} finally {
  await conn.end();
}

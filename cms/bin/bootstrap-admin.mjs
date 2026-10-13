import fs from 'node:fs/promises';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { databaseConfig } from '../src/lib/db.js';
import { randomToken, tokenHash, securityConfig, unixNow } from '../src/lib/security.js';
const dbConfig = databaseConfig(),
  cfg = securityConfig(),
  output = process.env.CMS_BOOTSTRAP_OUTPUT;
if (process.env.CMS_BOOTSTRAP_ALLOW_DB !== dbConfig.database || !output || !path.isAbsolute(output))
  throw new Error(
    'exact CMS_BOOTSTRAP_ALLOW_DB and private absolute CMS_BOOTSTRAP_OUTPUT required',
  );
const conn = await mysql.createConnection(dbConfig);
try {
  await conn.beginTransaction();
  const [[row]] = await conn.query('SELECT * FROM cms_auth_account WHERE id=1 FOR UPDATE');
  if (row?.initialized)
    throw new Error(
      'already initialized; offline recovery requires a separate explicit recovery procedure',
    );
  const token = randomToken(),
    handle = row?.user_handle || randomToken();
  await conn.query(
    'INSERT INTO cms_auth_account(id,user_handle,bootstrap_hash,bootstrap_expires) VALUES(1,?,?,?) ON DUPLICATE KEY UPDATE bootstrap_hash=VALUES(bootstrap_hash),bootstrap_expires=VALUES(bootstrap_expires)',
    [handle, tokenHash(token), unixNow() + 900],
  );
  await fs.writeFile(output, `${cfg.origin}/bootstrap/#${token}\n`, { mode: 0o600, flag: 'wx' });
  await conn.commit();
  console.log('Private bootstrap link written; valid for 15 minutes.');
} catch (e) {
  await conn.rollback();
  throw e;
} finally {
  await conn.end();
}

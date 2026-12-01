import { readFileSync } from 'node:fs';
import { database, databaseConfig } from '../src/lib/db.js';
import { initializeLegacyPassword } from '../src/lib/auth.js';
const db = database();
try {
  if (process.env.CMS_PASSWORD_MIGRATION_DB !== databaseConfig().database || process.stdin.isTTY)
    throw new Error('set CMS_PASSWORD_MIGRATION_DB and supply the initial password through private stdin');
  const password = readFileSync(0,'utf8').replace(/\r?\n$/, '');
  await initializeLegacyPassword(db, password);
  console.log('Password initialized for the existing administrator');
} finally { await db.end(); }

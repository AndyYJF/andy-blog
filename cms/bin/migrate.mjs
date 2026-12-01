import { database, databaseConfig } from '../src/lib/db.js';
import { migrateCms } from '../src/lib/migrations.js';
const config = databaseConfig();
if (process.env.CMS_MIGRATION_ALLOW_DB !== config.database)
  throw new Error('CMS_MIGRATION_ALLOW_DB must name the exact isolated/authorized target');
const db = database(),
  conn = await db.getConnection();
try {
  await migrateCms(conn);
  console.log('{"ok":true,"migration":1}');
} finally {
  conn.release();
  await db.end();
}

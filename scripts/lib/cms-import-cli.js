import mysql from 'mysql2/promise';
import path from 'node:path';
import { databaseConfig } from '../../cms/src/lib/db.js';
import { validateMigrationPackage } from './cms-contracts.js';
import { args } from './cms-cli.js';
import { importMigration, inspectImport } from './cms-import.js';
import { atomicJson } from './cms-package.js';
export async function importCli(kind) {
  const { options } = args();
  if (typeof options.package !== 'string')
    throw new Error(
      'usage: importer --package DIR --target-db NAME [--mode bootstrap|mirror] [--execute --frozen-target --backup-confirmed] [--uploads-root DIR]',
    );
  if (options.execute && options['dry-run']) throw new Error('choose execute or dry-run');
  const pkg = {
    ...(await validateMigrationPackage(options.package)),
    directory: path.resolve(options.package),
  };
  if (kind === 'cms' && pkg.manifest.source.kind !== 'typecho')
    throw new Error('Typecho importer requires a Typecho package');
  if (kind === 'typecho' && pkg.manifest.source.kind !== 'cms')
    throw new Error('reverse importer requires a CMS package');
  const config = databaseConfig(process.env, kind === 'cms' ? 'CMS_MIGRATE_DB_' : 'RESTORE_DB_');
  if (!options['target-db'] || options['target-db'] !== config.database)
    throw new Error('exact --target-db guard required');
  if (options.execute && options['frozen-target'] !== true)
    throw new Error('execute requires frozen target confirmation');
  const mode = options.mode || 'bootstrap';
  if (!['bootstrap', 'mirror'].includes(mode)) throw new Error('bad mode');
  const conn = await mysql.createConnection(config);
  try {
    if (options.execute) {
      const receipt = await importMigration(
        conn,
        kind === 'cms' ? 'cms_' : process.env.RESTORE_DB_PREFIX || 'typecho_',
        pkg,
        {
          kind,
          mode,
          expectedDatabase: config.database,
          uploadsRoot: options['uploads-root'],
          uploadsBackupRoot: options['uploads-backup-root'],
          resetLeases: options['reset-leases'] === true,
          backupConfirmed: options['backup-confirmed'] === true,
        },
      );
      if (options.receipt) await atomicJson(options.receipt, receipt);
      console.log(
        JSON.stringify({
          ok: true,
          executed: true,
          tables: receipt.backupTables.length,
          sequences: receipt.sequences.length,
        }),
      );
    } else
      console.log(
        JSON.stringify({
          ok: true,
          executed: false,
          ...(await inspectImport(
            conn,
            kind === 'cms' ? 'cms_' : process.env.RESTORE_DB_PREFIX || 'typecho_',
            pkg,
          )),
        }),
      );
  } finally {
    await conn.end();
  }
}

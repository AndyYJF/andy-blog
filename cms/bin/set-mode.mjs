import fs from 'node:fs/promises';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { databaseConfig } from '../src/lib/db.js';
import { repositoryRoot } from '../src/lib/repository.js';
import { securityConfig } from '../src/lib/security.js';
import { nextIdentity } from '../../scripts/lib/cms-contracts.js';
import { tableDefinition } from '../../scripts/lib/cms-source.js';
import { args } from '../../scripts/lib/cms-cli.js';
const { options } = args(),
  config = databaseConfig();
if (
  options['target-db'] !== config.database ||
  !['maintenance', 'authoring'].includes(options.mode)
)
  throw new Error('exact --target-db and --mode maintenance|authoring required');
const conn = await mysql.createConnection(config),
  lock = `andy-cms-import:${config.database}`;
let acquired = false;
try {
  const [[lease]] = await conn.query('SELECT GET_LOCK(?,0) acquired', [lock]);
  if (Number(lease.acquired) !== 1) throw new Error('import/mode operation already running');
  acquired = true;
  await conn.beginTransaction();
  const [[state]] = await conn.query('SELECT * FROM cms_runtime_state WHERE id=1 FOR UPDATE');
  if (!state || state.active_import) throw new Error('import incomplete');
  if (options.mode === 'maintenance') {
    await conn.query("UPDATE cms_runtime_state SET mode='maintenance' WHERE id=1");
    await conn.commit();
    console.log(JSON.stringify({ ok: true, mode: 'maintenance' }));
  } else {
    if (state.mode === 'authoring')
      throw new Error('already authoring; freeze first before preparing identity counters');
    if (options.mode === 'authoring') {
      const [[complete]] = await conn.query(
        "SELECT receipt FROM cms_import_runs WHERE status='complete' ORDER BY completed_at DESC LIMIT 1",
      );
      if (!complete) {
        if (options['empty-local-library'] !== true || securityConfig().secure)
          throw new Error(
            'authoring requires completed frozen import (empty localhost prototype may explicitly opt in)',
          );
      } else if (JSON.parse(complete.receipt || '{}').source?.readMode !== 'frozen')
        throw new Error('final import must come from a verified frozen package');
    }
    await conn.commit();
    // DDL applies outside the mode transaction; never enable writes before floors.
    for (const [table, column, file] of [
      ['contents', 'cid', 'route-map.json'],
      ['metas', 'mid', 'meta-route-map.json'],
    ]) {
      const map = JSON.parse(await fs.readFile(path.join(repositoryRoot(), 'data', file), 'utf8')),
        counter = (await tableDefinition(conn, 'cms_' + table)).sequence.nextId;
      const next = nextIdentity({
        sourceNext: counter,
        targetNext: counter,
        rows: [],
        column,
        reserved: Object.keys(map).filter((x) => /^[1-9]\d*$/.test(x)),
      });
      await conn.query(`ALTER TABLE cms_${table} AUTO_INCREMENT=${next}`);
    }
    await conn.beginTransaction();
    const [[current]] = await conn.query('SELECT * FROM cms_runtime_state WHERE id=1 FOR UPDATE');
    if (current.active_import || current.mode !== state.mode)
      throw new Error('mode changed during preparation');
    await conn.query('UPDATE cms_runtime_state SET mode=? WHERE id=1', [options.mode]);
    await conn.commit();
    console.log(JSON.stringify({ ok: true, mode: options.mode }));
  }
} catch (e) {
  await conn.rollback();
  throw e;
} finally {
  if (acquired) await conn.query('SELECT RELEASE_LOCK(?)', [lock]);
  await conn.end();
}

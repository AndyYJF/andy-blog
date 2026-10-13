import path from 'node:path';
import fs from 'node:fs/promises';
import { connectSource, exportMigration } from './cms-source.js';
import { args, readJson } from './cms-cli.js';
export async function migrationExportCli(kind) {
  const { positional, options } = args();
  const output = options.out || positional[0];
  if (typeof output !== 'string' || !path.isAbsolute(output))
    throw new Error(
      'usage: exporter --out ABSOLUTE_PRIVATE_DIR --source-identity LABEL [--frozen] [--uploads-root DIR]',
    );
  if (
    path.resolve(output).includes(`${path.sep}astro${path.sep}public${path.sep}`) ||
    path.resolve(output).includes(`${path.sep}astro${path.sep}dist${path.sep}`)
  )
    throw new Error('private package cannot be in public/dist');
  const routeMap = await readJson(new URL('../../data/route-map.json', import.meta.url)),
    metaMap = await readJson(new URL('../../data/meta-route-map.json', import.meta.url));
  const { conn, prefix } = await connectSource(kind);
  try {
    const manifest = await exportMigration(conn, prefix, output, {
      kind,
      identity: options['source-identity'],
      readMode: options.frozen === true ? 'frozen' : 'transaction',
      routeMap,
      metaMap,
      uploadsRoot: options['uploads-root'],
    });
    console.log(
      JSON.stringify({
        ok: true,
        packageId: manifest.packageId,
        tables: Object.keys(manifest.tables).length,
      }),
    );
  } finally {
    await conn.end();
  }
}

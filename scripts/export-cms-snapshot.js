import path from 'node:path';
import { connectSource, readBuildSnapshot } from './lib/cms-source.js';
import { atomicJson } from './lib/cms-package.js';
import { run } from './lib/cms-cli.js';
await run(async () => {
  const output = process.env.EXPORT_SNAPSHOT_JSON,
    purpose = process.env.CMS_EXPORT_PURPOSE || 'production';
  if (!['production', 'shadow'].includes(purpose)) throw new Error('invalid CMS_EXPORT_PURPOSE');
  if (!output || !path.isAbsolute(output)) throw new Error('EXPORT_SNAPSHOT_JSON must be absolute');
  const { conn, prefix } = await connectSource('cms');
  try {
    const snapshot = await readBuildSnapshot(conn, prefix, Number(process.env.SNAPSHOT_EPOCH), {
      cms: true,
      authoringOnly: purpose === 'production',
    });
    await atomicJson(output, snapshot);
    console.log(
      JSON.stringify({ ok: true, snapshotEpoch: snapshot.snapshotEpoch, source: 'cms', purpose }),
    );
  } finally {
    await conn.end();
  }
});

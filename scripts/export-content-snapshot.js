import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const source = process.env.CONTENT_SOURCE || 'typecho';
if (!['typecho', 'cms'].includes(source)) throw new Error('CONTENT_SOURCE must be typecho or cms');
const script = new URL(
  source === 'typecho' ? 'export-typecho-snapshot.js' : 'export-cms-snapshot.js',
  import.meta.url,
);
const result = spawnSync(process.execPath, [fileURLToPath(script)], {
  env: process.env,
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;

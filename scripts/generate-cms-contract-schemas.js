import fs from 'node:fs/promises';
import { snapshotSchema, migrationSchema } from './lib/cms-contract-definitions.js';
for (const [name, schema] of [
  ['snapshot-schema.json', snapshotSchema],
  ['migration-package-schema.json', migrationSchema],
])
  await fs.writeFile(new URL(name, import.meta.url), `${JSON.stringify(schema, null, 2)}\n`);

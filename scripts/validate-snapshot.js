import { validateSnapshot } from './lib/cms-contracts.js';
import { readJson, run } from './lib/cms-cli.js';
await run(async () => {
  if (process.argv.length !== 3) throw new Error('usage: validate-snapshot.js file.json');
  validateSnapshot(await readJson(process.argv[2]));
  console.log('{"ok":true,"schemaVersion":2}');
});

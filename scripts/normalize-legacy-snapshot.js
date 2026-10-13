import path from 'node:path';
import { normalizeLegacySnapshot } from './lib/cms-contracts.js';
import { atomicJson } from './lib/cms-package.js';
import { readJson, run } from './lib/cms-cli.js';
await run(async () => {
  const [input, output] = process.argv.slice(2);
  if (
    !input ||
    !output ||
    process.argv.length !== 4 ||
    !/^snapshot-\d{10}\.json$/.test(path.basename(input)) ||
    path.resolve(input) === path.resolve(output)
  )
    throw new Error('usage: normalize-legacy-snapshot.js snapshot-EPOCH.json new.json');
  const { snapshot, report } = normalizeLegacySnapshot(await readJson(input));
  await atomicJson(path.resolve(output), snapshot);
  await atomicJson(`${path.resolve(output)}.report.json`, report);
  console.log(
    JSON.stringify({
      ok: true,
      output,
      excluded: report.excludedFromBuild.length,
      completeMigration: false,
    }),
  );
});

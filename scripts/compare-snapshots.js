import { compareSnapshots } from './lib/cms-contracts.js';
import { readJson, args, run } from './lib/cms-cli.js';
import { atomicJson } from './lib/cms-package.js';
await run(async () => {
  const { positional, options } = args();
  if (positional.length !== 2)
    throw new Error('usage: compare-snapshots.js a.json b.json [--report file]');
  const differences = compareSnapshots(
    await readJson(positional[0]),
    await readJson(positional[1]),
  );
  if (options.report) await atomicJson(options.report, { differences });
  console.log(JSON.stringify({ equal: !differences.length, differences: differences.length }));
  if (differences.length) process.exitCode = 1;
});

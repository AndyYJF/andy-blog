import { validateMigrationPackage } from './lib/cms-contracts.js';
import { compareMigrationState, atomicJson } from './lib/cms-package.js';
import { args, run } from './lib/cms-cli.js';
await run(async () => {
  const { positional, options } = args();
  if (positional.length !== 2)
    throw new Error(
      'usage: compare-migration-state.js a-dir b-dir [--allow-lease-reset] [--report file]',
    );
  const result = compareMigrationState(
    await validateMigrationPackage(positional[0]),
    await validateMigrationPackage(positional[1]),
    { allowLeaseReset: options['allow-lease-reset'] === true },
  );
  if (options.report) await atomicJson(options.report, result);
  console.log(
    JSON.stringify({
      equal: !result.differences.length,
      differences: result.differences.length,
      allowed: result.allowed.length,
    }),
  );
  if (result.differences.length) process.exitCode = 1;
});

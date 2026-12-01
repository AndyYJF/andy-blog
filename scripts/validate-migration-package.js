import { validateMigrationPackage } from './lib/cms-contracts.js';
import { run } from './lib/cms-cli.js';
await run(async () => {
  if (process.argv.length !== 3)
    throw new Error('usage: validate-migration-package.js package-dir');
  const { manifest } = await validateMigrationPackage(process.argv[2]);
  console.log(
    JSON.stringify({
      ok: true,
      packageId: manifest.packageId,
      tables: Object.keys(manifest.tables).length,
    }),
  );
});

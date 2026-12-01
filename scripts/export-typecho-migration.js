import { migrationExportCli } from './lib/cms-migration-cli.js';
import { run } from './lib/cms-cli.js';
await run(() => migrationExportCli('typecho'));

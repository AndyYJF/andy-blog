import { importCli } from './lib/cms-import-cli.js';
import { run } from './lib/cms-cli.js';
await run(() => importCli('typecho'));

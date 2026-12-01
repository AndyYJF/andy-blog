import fs from 'node:fs/promises';
import path from 'node:path';
import { sha256 } from './lib/cms-contracts.js';
import { atomicJson } from './lib/cms-package.js';
import { args, run } from './lib/cms-cli.js';
async function tree(root, dir = root, result = new Map()) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) throw new Error('comparison rejects symlinks');
    if (entry.isDirectory()) await tree(root, file, result);
    else if (entry.isFile())
      result.set(path.relative(root, file).replaceAll('\\', '/'), sha256(await fs.readFile(file)));
    else throw new Error('comparison rejects non-regular entries');
  }
  return result;
}
await run(async () => {
  const { positional, options } = args();
  if (positional.length !== 2 || Object.keys(options).some((k) => k !== 'report'))
    throw new Error(
      'usage: compare-dist.js a-dir b-dir [--report file]; no implicit normalization/ignores',
    );
  const [a, b] = await Promise.all(positional.map((dir) => tree(path.resolve(dir))));
  const differences = [];
  for (const file of [...new Set([...a.keys(), ...b.keys()])].sort())
    if (a.get(file) !== b.get(file))
      differences.push({
        file,
        reason: !a.has(file) ? 'missing-left' : !b.has(file) ? 'missing-right' : 'sha256',
        left: a.get(file) ?? null,
        right: b.get(file) ?? null,
      });
  if (options.report)
    await atomicJson(options.report, { differences, normalization: [], ignored: [] });
  console.log(
    JSON.stringify({
      equal: !differences.length,
      filesLeft: a.size,
      filesRight: b.size,
      differences: differences.length,
    }),
  );
  if (differences.length) process.exitCode = 1;
});

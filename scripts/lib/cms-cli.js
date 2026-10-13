import fs from 'node:fs/promises';
export async function readJson(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}
export function args(argv = process.argv.slice(2)) {
  const positional = [],
    options = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) positional.push(argv[i]);
    else {
      const key = argv[i].slice(2);
      if (Object.hasOwn(options, key)) throw new Error(`duplicate --${key}`);
      options[key] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    }
  }
  return { positional, options };
}
export async function run(main) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

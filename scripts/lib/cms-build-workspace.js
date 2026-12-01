import fs from 'node:fs/promises';
import path from 'node:path';
export async function copyBuildBaseline(repo, target) {
  await fs.mkdir(target);
  for (const file of ['package.json', 'package-lock.json'])
    await fs.copyFile(path.join(repo, file), path.join(target, file));
  for (const dir of ['scripts', 'data'])
    await fs.cp(path.join(repo, dir), path.join(target, dir), { recursive: true });
  await fs.cp(path.join(repo, 'astro'), path.join(target, 'astro'), {
    recursive: true,
    filter: (source) => {
      const relative = path.relative(path.join(repo, 'astro'), source).split(path.sep);
      if (relative.some((part) => part === '.env' || part.startsWith('.env.'))) return false;
      return (
        !relative.includes('node_modules') &&
        !relative.includes('dist') &&
        !relative.includes('.cache') &&
        !relative.includes('.astro') &&
        !(relative[0] === 'public' && relative[1] === 'beoe')
      );
    },
  });
  const configFile = path.join(target, 'astro/astro.config.mjs'),
    config = await fs.readFile(configFile, 'utf8');
  if (!config.includes('defineConfig({'))
    throw new Error('shadow cache configuration anchor missing');
  await fs.writeFile(
    configFile,
    config.replace('defineConfig({', "defineConfig({\n  cacheDir: './.astro-shadow-cache/',"),
  );
  // Astro resolves virtual component modules against the workspace root.
  // External dependency symlinks produce mismatched Linux compile identities.
  // Use reflinks where supported; ordinary copies remain an isolated fallback.
  for (const directory of ['node_modules', 'astro/node_modules']) {
    await fs.cp(path.join(repo, directory), path.join(target, directory), {
      recursive: true,
      verbatimSymlinks: true,
      mode: fs.constants.COPYFILE_FICLONE,
      filter: (source) => !path.relative(path.join(repo, directory), source).split(path.sep).some((part) => ['.astro', '.cache'].includes(part)),
    });
  }
}

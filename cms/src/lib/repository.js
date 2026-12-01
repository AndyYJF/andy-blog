import path from 'node:path';
export function repositoryRoot() {
  const directory = process.env.CMS_REPOSITORY_ROOT;
  if (!directory || !path.isAbsolute(directory))
    throw new Error('absolute CMS_REPOSITORY_ROOT required');
  return directory;
}

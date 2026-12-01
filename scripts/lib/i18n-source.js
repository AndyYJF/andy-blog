/** Unchanged title and body can have a newer revision after a revert or metadata edit. */
export function isTranslationOutdated(version, source) {
  if (!version || !source) return false;
  if (source.source_hash && version.source_hash) return source.source_hash !== version.source_hash;
  return Number(version.source_revision) < Number(source.source_revision);
}

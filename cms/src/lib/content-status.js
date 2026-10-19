export function isWorkingDraft(row) {
  return ['post_draft','page_draft'].includes(row?.type) && Number(row.parent || 0) === 0;
}
export function effectiveStatus(row) {
  if (['post_draft','page_draft'].includes(row?.type)) return 'draft';
  const protectedFlag = [true, 1, '1'].includes(row?.passwordProtected);
  if (row?.status === 'publish' && (row.password || protectedFlag)) return 'private';
  return row?.status || 'draft';
}
export function isPublished(row) {
  return !!row && ['post', 'page'].includes(row.type) && effectiveStatus(row) === 'publish';
}

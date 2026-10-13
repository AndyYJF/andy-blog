export function isWorkingDraft(row) {
  return row?.type === 'post_draft' && Number(row.parent || 0) === 0;
}
export function effectiveStatus(row) {
  if (row?.type === 'post_draft') return 'draft';
  const protectedFlag = [true, 1, '1'].includes(row?.passwordProtected);
  if (row?.status === 'publish' && (row.password || protectedFlag)) return 'private';
  return row?.status || 'draft';
}
export function isPublished(row) {
  return !!row && ['post', 'page'].includes(row.type) && effectiveStatus(row) === 'publish';
}

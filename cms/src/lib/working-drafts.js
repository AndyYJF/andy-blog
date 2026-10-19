import { transaction, requireAuthoring, HttpError } from './db.js';
import { readContent, saveContent, revisionMatches, numericId, recordChange } from './content.js';

// Reuse normal validation inside the caller's transaction, without committing it.
function nestedDatabase(conn) {
  return { getConnection: async () => ({
    query: (...args) => conn.query(...args),
    beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
  }) };
}
function draftRevision(actual, expected) {
  if (!/^(0|[1-9]\d*)$/.test(String(expected)) || String(actual || 0) !== String(expected))
    throw new HttpError(409, '修改草稿已在另一处更新；请保留输入并重新加载');
}
function requireEditable(content) {
  if (!['post','page'].includes(content.row.type) || Number(content.row.parent || 0) !== 0 || content.readOnly || content.fields.some(f => f.name === 'content_kind' && String(f.str_value).trim() === 'moment'))
    throw new HttpError(422, '仅普通文章或独立页可保存修改草稿');
}
function view(saved, content) {
  const snapshot = JSON.parse(saved.snapshot), stale = String(saved.base_revision) !== content.revision;
  return { ...snapshot, revision: String(saved.base_revision), readOnly: stale || content.readOnly,
    workingDraft: { revision: String(saved.revision), baseRevision: String(saved.base_revision), modified: Number(saved.modified), stale } };
}
export async function getWorkingDraft(db, cid) {
  const content = await readContent(db, cid);
  const [[saved]] = await db.query('SELECT * FROM cms_working_drafts WHERE cid=?', [numericId(cid)]);
  return saved ? view(saved, content) : null;
}
export async function saveWorkingDraft(db, input, options = {}) {
  return transaction(db, async conn => {
    await requireAuthoring(conn, { exclusive: true });
    const content = await readContent(conn, input.cid, { lock: true });
    revisionMatches(content.revision, input.expectedRevision);
    requireEditable(content);
    const [[saved]] = await conn.query('SELECT * FROM cms_working_drafts WHERE cid=? FOR UPDATE', [content.row.cid]);
    draftRevision(saved?.revision, input.expectedDraftRevision);
    if (saved) revisionMatches(content.revision, saved.base_revision);
    const previous = saved ? JSON.parse(saved.snapshot) : null,
      legacySource = options.legacySource || previous?.legacySource,
      editable = ['title','slug','text','created','password','allowComment','allowPing','allowFeed','order','template'],
      inherited = previous ? Object.fromEntries(editable.filter(key => Object.hasOwn(previous.row, key)).map(key => [key, previous.row[key]])) : {};
    const fieldBaseline = previous?.fields || options.legacyFields || content.fields;
    const modifiedOverride = !!previous?.modifiedOverride || Object.hasOwn(input.patch || {}, 'modified');
    if (previous?.modifiedOverride) inherited.modified = previous.row.modified;
    await conn.query('SAVEPOINT cms_working_draft_validation');
    // Roll back every candidate content/field/relation/revision/outbox change.
    // Only the validated snapshot is retained in the private draft table.
    const candidate = await saveContent(nestedDatabase(conn), {
      cid: content.row.cid, expectedRevision: content.revision,
      patch: { ...inherited, ...input.patch, status: 'draft' },
      fields: input.fields === undefined ? previous?.fields : input.fields,
      metaIds: input.metaIds === undefined ? previous?.metaIds : input.metaIds,
    }, { ...options, allowFormatChange: !!legacySource, fieldBaseline, restoreFields: fieldBaseline });
    await conn.query('ROLLBACK TO SAVEPOINT cms_working_draft_validation');
    await conn.query('RELEASE SAVEPOINT cms_working_draft_validation');
    candidate.row.status = content.row.status;
    const snapshot = JSON.stringify({ row: candidate.row, fields: candidate.fields, metaIds: candidate.metaIds, modifiedOverride, ...(legacySource ? { legacySource } : {}) }),
      modified = Math.floor(Date.now() / 1000);
    // The retained change sequence prevents version reuse after discard/recreate.
    const revision = await recordChange(conn, 'working-draft', content.row.cid, 'save', { baseRevision: content.revision, previousDraftRevision: String(saved?.revision || 0) }, false);
    await conn.query('INSERT INTO cms_working_drafts(cid,base_revision,revision,snapshot,modified) VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE revision=VALUES(revision),snapshot=VALUES(snapshot),modified=VALUES(modified)',
      [content.row.cid, content.revision, revision, snapshot, modified]);
    return view({ snapshot, revision, base_revision: content.revision, modified }, content);
  });
}
export async function publishWorkingDraft(db, { cid, expectedRevision, expectedDraftRevision }, options = {}) {
  return transaction(db, async conn => {
    await requireAuthoring(conn, { exclusive: true });
    const content = await readContent(conn, cid, { lock: true });
    revisionMatches(content.revision, expectedRevision);
    requireEditable(content);
    const [[saved]] = await conn.query('SELECT * FROM cms_working_drafts WHERE cid=? FOR UPDATE', [content.row.cid]);
    if (!saved) throw new HttpError(404, '修改草稿不存在');
    draftRevision(saved.revision, expectedDraftRevision);
    revisionMatches(content.revision, saved.base_revision);
    const snapshot = JSON.parse(saved.snapshot);
    if (Number(snapshot.row.cid) !== content.row.cid || snapshot.row.type !== content.row.type)
      throw new HttpError(422, '修改草稿身份不匹配');
    const editable = ['title','slug','text','created','status','password','allowComment','allowPing','allowFeed','order','template'],
      patch = Object.fromEntries(editable.filter(key => Object.hasOwn(snapshot.row, key)).map(key => [key, snapshot.row[key]]));
    patch.status = 'publish';
    if (snapshot.modifiedOverride) patch.modified = snapshot.row.modified;
    const result = await saveContent(nestedDatabase(conn), { cid: content.row.cid, expectedRevision: content.revision, patch, fields: snapshot.fields, metaIds: snapshot.metaIds }, { ...options, allowFormatChange: !!snapshot.legacySource, fieldBaseline: snapshot.fields, restoreFields: snapshot.fields });
    await conn.query('DELETE FROM cms_working_drafts WHERE cid=?', [content.row.cid]);
    await recordChange(conn, 'working-draft', content.row.cid, 'publish', { revision: String(saved.revision), publishedRevision: result.revision }, false);
    return result;
  });
}
export async function discardWorkingDraft(db, { cid, expectedDraftRevision }) {
  return transaction(db, async conn => {
    await requireAuthoring(conn, { exclusive: true });
    cid = numericId(cid);
    const [[saved]] = await conn.query('SELECT revision FROM cms_working_drafts WHERE cid=? FOR UPDATE', [cid]);
    if (!saved) throw new HttpError(404, '修改草稿不存在');
    draftRevision(saved.revision, expectedDraftRevision);
    await conn.query('DELETE FROM cms_working_drafts WHERE cid=?', [cid]);
    await recordChange(conn, 'working-draft', cid, 'discard', { revision: String(saved.revision) }, false);
    return { cid, discarded: true };
  });
}

export async function listLegacyDrafts(db, cid) {
  cid = numericId(cid);
  const [rows] = await db.query("SELECT c.cid,c.parent,c.title,c.type,c.modified,COALESCE(s.revision,1) revision FROM cms_contents c LEFT JOIN cms_content_state s ON s.cid=c.cid WHERE c.parent=? AND c.type IN ('post_draft','page_draft') ORDER BY c.modified DESC,c.cid DESC", [cid]);
  return rows;
}
export async function importLegacyDraft(db, { cid, childCid, expectedRevision, expectedChildRevision, expectedDraftRevision }, options = {}) {
  return transaction(db, async conn => {
    await requireAuthoring(conn, { exclusive: true });
    const parent = await readContent(conn, cid, { lock: true }), child = await readContent(conn, childCid, { lock: true });
    revisionMatches(parent.revision, expectedRevision);revisionMatches(child.revision, expectedChildRevision);requireEditable(parent);
    if (Number(child.row.parent) !== parent.row.cid || child.row.type !== parent.row.type + '_draft' || child.fields.some(f => f.name === 'content_kind' && String(f.str_value).trim() === 'moment'))
      throw new HttpError(422, '请选择此父稿关联的历史子草稿');
    const keys = ['title','text','allowComment','allowPing','allowFeed','password','order','template'],
      patch = Object.fromEntries(keys.filter(key => Object.hasOwn(child.row,key)).map(key => [key,child.row[key]]));
    if (Number(child.row.created) > 0) patch.created = child.row.created;
    const protectedNames = ['astroPath','content_kind','page_config'],
      fields = child.fields.filter(f => !protectedNames.includes(f.name)).concat(parent.fields.filter(f => protectedNames.includes(f.name)));
    return saveWorkingDraft(nestedDatabase(conn), { cid: parent.row.cid, expectedRevision, expectedDraftRevision, patch, fields, metaIds: child.metaIds },
      { ...options, legacyFields: fields, legacySource: { cid: child.row.cid, revision: child.revision } });
  });
}

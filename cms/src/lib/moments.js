import { readContent, saveContent, deleteContent } from './content.js';
import { effectiveStatus } from './content-status.js';
import { normalizeMoment, momentText } from './moment-model.js';
import { HttpError } from './db.js';
import { sha256, canonical } from '../../../scripts/lib/cms-contracts.js';
const isMoment = (doc) => doc.fields.some((field) => field.name === 'content_kind' && String(field.str_value).trim() === 'moment');
const readJson = (doc, name) => {
  const value = doc.fields.find((f) => f.name === name)?.str_value;
  if (!value) return [];
  try { const parsed = JSON.parse(value); if (Array.isArray(parsed)) return parsed; } catch {}
  throw new HttpError(422, `历史 ${name} 数据无效，原值仍保留`);
};
export function momentView(doc) {
  return { cid: Number(doc.row.cid), revision: doc.revision, title: doc.row.title, text: momentText(doc.row.text), status: effectiveStatus(doc.row), created: Number(doc.row.created), modified: Number(doc.row.modified), allowComment: Number(doc.row.allowComment) === 1, images: readJson(doc, 'moment_images'), topics: readJson(doc, 'moment_topics'), publicPath: '/moments/' + doc.row.cid + '/', publishQueued: !!doc.publishQueued, noop: !!doc.noop, deduped: !!doc.deduped };
}
export async function getMoment(db, cid) {
  const doc = await readContent(db, cid);
  if (!isMoment(doc)) throw new HttpError(404, '闲话不存在');
  if (Number(doc.row.parent || 0) !== 0 || !['post','post_draft'].includes(doc.row.type)) throw new HttpError(422, '历史关联子草稿或非闲话类型保留只读');
  return momentView(doc);
}
export async function listMoments(db, { q = '', beforeCreated, beforeCid } = {}) {
  const where = ["c.type IN ('post','post_draft')", "TRIM(k.str_value)='moment'"], values = [];
  q = String(q).trim();
  if (q) {
    if (/^\d+$/.test(q)) { where.push('c.cid=?'); values.push(q); }
    else { where.push('(LOCATE(?,c.title)>0 OR LOCATE(?,c.text)>0)'); values.push(q, q); }
  }
  if (beforeCreated !== undefined && beforeCreated !== null && beforeCreated !== '') {
    const time = Number(beforeCreated), cid = Number(beforeCid);
    if (!Number.isSafeInteger(time) || time < 0 || !Number.isSafeInteger(cid) || cid < 1) throw new HttpError(400, '分页游标无效');
    where.push('(c.created<? OR (c.created=? AND c.cid<?))'); values.push(time, time, cid);
  }
  const [rows] = await db.query(`SELECT c.cid FROM cms_contents c JOIN cms_fields k ON k.cid=c.cid AND k.name='content_kind' WHERE ${where.join(' AND ')} ORDER BY c.created DESC,c.cid DESC LIMIT 41`, values);
  const items = await Promise.all(rows.slice(0, 40).map(async (row) => momentView(await readContent(db, row.cid))));
  const last = items.at(-1);
  return { items, next: rows.length > 40 ? { beforeCreated: last.created, beforeCid: last.cid } : null };
}
export async function saveMoment(db, input) {
  const before = input.cid ? await readContent(db, input.cid) : null;
  if (before && (!isMoment(before) || Number(before.row.parent || 0) !== 0 || !['post','post_draft'].includes(before.row.type))) throw new HttpError(422, '只能在闲话入口编辑独立闲话');
  if (typeof input.allowComment !== 'boolean') throw new HttpError(400, '评论设置无效');
  const model = normalizeMoment(input, before);
  const fields = (before?.fields || []).map((row) => ({ ...row }));
  function set(name, value) {
    const existing = fields.find((f) => f.name === name);
    if (existing) existing.str_value = value;
    else fields.push({ name, type: 'str', str_value: value, int_value: 0, float_value: 0 });
  }
  set('content_kind', 'moment'); set('moment_images', JSON.stringify(model.images)); set('moment_topics', JSON.stringify(model.topics));
  let token;
  if (!before) {
    token = input.clientToken;
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(token)) throw new HttpError(400, '新闲话需提交唯一保存标识');
    set('moment_client_token', token); set('moment_client_done', '1');
    set('moment_client_digest', sha256(JSON.stringify(canonical({ text: model.text, images: model.images, topics: model.topics, status: model.status, allowComment: input.allowComment !== false }))));
  }
  const doc = await saveContent(db, { cid: input.cid || undefined, expectedRevision: before ? input.expectedRevision : undefined, type: 'post', patch: { title: model.title, text: model.body, status: model.status, allowComment: input.allowComment === false ? '0' : '1', ...(!before ? { allowFeed: '1', allowPing: '0' } : {}) }, fields }, { moment: true, momentClientToken: token });
  return momentView(doc);
}
export async function deleteMoment(db, { cid, expectedRevision, confirm }) {
  if (confirm !== 'delete') throw new HttpError(400, '请明确确认删除闲话');
  return deleteContent(db, cid, expectedRevision, { moment: true });
}

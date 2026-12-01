import { HttpError } from './db.js';

// Keep the array response and default limit for existing callers.
export async function listContent(db, kind = 'all', options = {}) {
  const types = { post: ['post', 'post_draft'], page: ['page','page_draft'], all: ['post', 'page', 'post_draft','page_draft'] };
  if (!Object.hasOwn(types, kind)) throw new HttpError(400, '无效内容类型');
  const selected = types[kind],
    where = [`c.type IN (${selected.map(() => '?').join(',')})`, "TRIM(COALESCE(k.str_value,''))<>'moment'"],
    values = [...selected],
    q = String(options.q ?? '').trim(),
    status = String(options.status ?? ''), sort = String(options.sort || 'modified'),
    limit = options.limit === undefined ? 200 : Number(options.limit);
  if (!['modified','order'].includes(sort) || (sort === 'order' && kind !== 'page')) throw new HttpError(400, '无效排序方式');
  if (q.length > 200 || !Number.isInteger(limit) || limit < 1 || limit > 200)
    throw new HttpError(400, '关键词最多 200 字，每次读取 1 至 200 条');
  if (q) {
    if (/^\d+$/.test(q)) { where.push('c.cid=?'); values.push(q); }
    else {
      const words = q.split(/\s+/u);
      where.push('(' + words.map(() => "(LOCATE(?,c.title)>0 OR LOCATE(?,COALESCE(JSON_UNQUOTE(JSON_EXTRACT(wd.snapshot,'$.row.title')),''))>0)").join(' OR ') + ')');
      values.push(...words.flatMap(word=>[word,word]));
    }
  }
  if (status) {
    if (!['draft', 'publish', 'private', 'waiting', 'hidden'].includes(status))
      throw new HttpError(400, '无效状态筛选');
    where.push("((CASE WHEN c.type IN ('post_draft','page_draft') THEN 'draft' WHEN c.status='publish' AND COALESCE(c.password,'')<>'' THEN 'private' ELSE c.status END)=?" + (status === 'draft' ? ' OR wd.cid IS NOT NULL)' : ')'));
    values.push(status);
  }
  if (options.category !== undefined && options.category !== '') {
    const category = Number(options.category);
    if (!Number.isSafeInteger(category) || category < 1) throw new HttpError(400, '无效分类筛选');
    const relation = "EXISTS (SELECT 1 FROM cms_relationships r JOIN cms_metas m ON m.mid=r.mid AND m.type='category' WHERE r.cid=c.cid AND r.mid=?)";
    where.push(status === 'draft' ? "((wd.cid IS NULL AND " + relation + ") OR (wd.cid IS NOT NULL AND JSON_CONTAINS(wd.snapshot,?,'$.metaIds')))" : relation);
    values.push(category);if(status === 'draft')values.push(JSON.stringify(category));
  }
  if (options.afterOrder !== undefined || options.afterCid !== undefined) {
    const order = Number(options.afterOrder), cid = Number(options.afterCid);
    if (sort !== 'order' || options.beforeModified !== undefined || options.beforeCid !== undefined || !Number.isInteger(order) || order < -2147483648 || order > 2147483647 || !Number.isSafeInteger(cid) || cid < 1) throw new HttpError(400, '分页游标无效');
    where.push('(c.`order`>? OR (c.`order`=? AND c.cid>?))'); values.push(order,order,cid);
  }
  if (options.beforeModified !== undefined || options.beforeCid !== undefined) {
    const modified = Number(options.beforeModified), cid = Number(options.beforeCid);
    if (sort !== 'modified' || !Number.isSafeInteger(modified) || modified < 0 || !Number.isSafeInteger(cid) || cid < 1)
      throw new HttpError(400, '分页游标无效');
    where.push('(c.modified<? OR (c.modified=? AND c.cid<?))');
    values.push(modified, modified, cid);
  }
  const [rows] = await db.query(
    `SELECT c.cid,c.title,c.type,c.status,c.parent,c.created,(COALESCE(c.password,'')<>'') passwordProtected,c.modified,c.\`order\` sortOrder,COALESCE(s.revision,1) revision,wd.revision workingDraftRevision,wd.base_revision workingDraftBaseRevision,JSON_UNQUOTE(JSON_EXTRACT(wd.snapshot,'$.row.title')) workingDraftTitle FROM cms_contents c LEFT JOIN cms_content_state s ON s.cid=c.cid LEFT JOIN cms_working_drafts wd ON wd.cid=c.cid LEFT JOIN cms_fields k ON k.cid=c.cid AND k.name='content_kind' WHERE ${where.join(' AND ')} ORDER BY ${sort === 'order' ? 'c.`order` ASC,c.cid ASC' : 'c.modified DESC,c.cid DESC'} LIMIT ${limit}`,
    values,
  );
  return rows;
}

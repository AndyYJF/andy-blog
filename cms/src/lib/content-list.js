import { HttpError } from './db.js';

// Filter before LIMIT so pages remain discoverable when posts fill the latest 200 rows.
export async function listContent(db, kind = 'all') {
  const types = { post: ['post', 'post_draft'], page: ['page'], all: ['post', 'page', 'post_draft'] };
  if (!Object.hasOwn(types, kind)) throw new HttpError(400, '无效内容类型');
  const selected = types[kind];
  const [rows] = await db.query(
    `SELECT c.cid,c.title,c.type,c.status,c.parent,(COALESCE(c.password,'')<>'') passwordProtected,c.modified,COALESCE(s.revision,1) revision FROM cms_contents c LEFT JOIN cms_content_state s ON s.cid=c.cid LEFT JOIN cms_fields k ON k.cid=c.cid AND k.name='content_kind' WHERE c.type IN (${selected.map(() => '?').join(',')}) AND TRIM(COALESCE(k.str_value,''))<>'moment' ORDER BY c.modified DESC,c.cid DESC LIMIT 200`,
    selected,
  );
  return rows;
}

import { transaction, requireAuthoring, HttpError, identifier } from './db.js';
import { assertTextColumnLengths } from './column-limits.js';
import {
  numericId,
  revisionMatches,
  recordChange,
  readContent,
  recordRelationshipChange,
} from './content.js';
export async function listMetas(conn) {
  const [rows] = await conn.query(
    'SELECT m.*,COALESCE(s.revision,1) AS revision FROM cms_metas m LEFT JOIN cms_meta_state s ON s.mid=m.mid ORDER BY m.type,m.`order`,m.mid',
  );
  return rows.map((r) => ({ ...r, revision: String(r.revision) }));
}
export async function saveMeta(db, { mid, expectedRevision, patch }) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch))
    throw new HttpError(400, 'metadata patch 无效');
  for (const [k, v] of Object.entries(patch)) {
    if (!['name', 'slug', 'type', 'description', 'order', 'parent'].includes(k))
      throw new HttpError(400, `不可编辑 ${k}`);
    if (['order', 'parent'].includes(k)) {
      if (!Number.isInteger(v) || v < 0 || v > (k === 'order' ? 2147483647 : 4294967295)) throw new HttpError(400, '无效数字');
    } else if (
      v !== null &&
      (typeof v !== 'string' || v.includes('\0') || v.length > (k === 'description' ? 10000 : 200))
    )
      throw new HttpError(400, '无效 metadata 文本');
  }
  return transaction(db, async (conn) => {
    await requireAuthoring(conn, { exclusive: true });
    await assertTextColumnLengths(conn, 'cms_metas', [patch]);
    let before = null,
      revision = '1';
    if (mid !== undefined) {
      mid = numericId(mid);
      const [[row]] = await conn.query(
        'SELECT m.*,COALESCE(s.revision,1) AS revision FROM cms_metas m LEFT JOIN cms_meta_state s ON s.mid=m.mid WHERE m.mid=? FOR UPDATE',
        [mid],
      );
      if (!row) throw new HttpError(404, '分类/标签不存在');
      before = { ...row };
      revisionMatches(row.revision, expectedRevision);
      delete before.revision;
      revision = String(BigInt(row.revision) + 1n);
      if (patch.type && patch.type !== row.type)
        throw new HttpError(422, '历史 metadata 类型禁止转换');
    }
    const row = {
      ...(before || { name: '', slug: '', type: 'tag', description: null, order: 0, parent: 0 }),
      ...patch,
    };
    if (!['category', 'tag'].includes(row.type) || !row.name?.trim() || !row.slug?.trim())
      throw new HttpError(400, '需要名称、slug 和 category/tag 类型');
    const [[duplicate]] = await conn.query(
      'SELECT mid FROM cms_metas WHERE type=? AND slug=? AND mid<>?',
      [row.type, row.slug, mid || 0],
    );
    if (duplicate) throw new HttpError(400, '同类 slug 已存在');
    if (row.parent) {
      if (row.type !== 'category') throw new HttpError(400, '标签不能设置父分类');
      const seen = new Set(mid ? [Number(mid)] : []);
      let ancestor = Number(row.parent);
      while (ancestor) {
        if (seen.has(ancestor)) throw new HttpError(400, '父分类形成循环');
        seen.add(ancestor);
        const [[parent]] = await conn.query(
          "SELECT mid,parent FROM cms_metas WHERE mid=? AND type='category' FOR SHARE",
          [ancestor],
        );
        if (!parent) throw new HttpError(400, '无效父分类');
        ancestor = Number(parent.parent || 0);
      }
    }
    const columns = Object.keys(patch);
    if (before) {
      if (columns.length)
        await conn.query(
          `UPDATE cms_metas SET ${columns.map((k) => `${identifier(k)}=?`).join(',')} WHERE mid=?`,
          [...columns.map((k) => patch[k]), mid],
        );
    } else {
      const keys = Object.keys(row),
        [ins] = await conn.query(
          `INSERT INTO cms_metas(${keys.map(identifier).join(',')}) VALUES(${keys.map(() => '?').join(',')})`,
          keys.map((k) => row[k]),
        );
      mid = Number(ins.insertId);
    }
    await conn.query(
      'INSERT INTO cms_meta_state(mid,revision,deleted) VALUES(?,?,0) ON DUPLICATE KEY UPDATE revision=VALUES(revision),deleted=0',
      [mid, revision],
    );
    const [[after]] = await conn.query('SELECT * FROM cms_metas WHERE mid=?', [mid]);
    const [[used]] = await conn.query(
      "SELECT COUNT(*) AS n FROM cms_relationships r JOIN cms_contents c ON c.cid=r.cid WHERE r.mid=? AND c.status='publish' AND c.type IN ('post','page') AND COALESCE(c.password,'')=''",
      [mid],
    );
    return {
      row: after,
      revision,
      changeId: await recordChange(
        conn,
        'meta',
        mid,
        before ? 'save' : 'create',
        { before, after },
        !!Number(used.n),
      ),
    };
  });
}
export async function deleteMeta(db, mid, expectedRevision) {
  return transaction(db, async (conn) => {
    await requireAuthoring(conn, { exclusive: true });
    mid = numericId(mid);
    const [[before]] = await conn.query(
      'SELECT m.*,COALESCE(s.revision,1) AS revision FROM cms_metas m LEFT JOIN cms_meta_state s ON s.mid=m.mid WHERE m.mid=? FOR UPDATE',
      [mid],
    );
    if (!before) throw new HttpError(404, 'metadata 不存在');
    revisionMatches(before.revision, expectedRevision);
    const [[child]] = await conn.query('SELECT mid FROM cms_metas WHERE parent=? LIMIT 1', [mid]);
    if (child) throw new HttpError(422, '请先处理子分类');
    const [[used]] = await conn.query(
      "SELECT COUNT(*) AS n FROM cms_relationships r JOIN cms_contents c ON c.cid=r.cid WHERE r.mid=? AND c.status='publish'",
      [mid],
    );
    const [related] = await conn.query(
        'SELECT cid FROM cms_relationships WHERE mid=? ORDER BY cid',
        [mid],
      ),
      contents = [];
    for (const row of related) contents.push(await readContent(conn, row.cid, { lock: true }));
    await conn.query('DELETE FROM cms_relationships WHERE mid=?', [mid]);
    await conn.query('DELETE FROM cms_metas WHERE mid=?', [mid]);
    for (const content of contents) await recordRelationshipChange(conn, content, 'meta-delete');
    const revision = String(BigInt(before.revision) + 1n);
    await conn.query(
      'INSERT INTO cms_meta_state(mid,revision,deleted) VALUES(?,?,1) ON DUPLICATE KEY UPDATE revision=VALUES(revision),deleted=1',
      [mid, revision],
    );
    return {
      mid,
      revision,
      changeId: await recordChange(conn, 'meta', mid, 'delete', { before }, !!Number(used.n)),
    };
  });
}

export async function mergeTags(db, { sources, target }) {
  if (!Array.isArray(sources) || !sources.length || sources.length > 100 || !target)
    throw new HttpError(400, '请选择来源标签和目标标签');
  const targetId = numericId(target.mid), ids = sources.map(row => numericId(row.mid));
  if (new Set(ids).size !== ids.length || ids.includes(targetId)) throw new HttpError(400, '来源标签重复或包含目标');
  return transaction(db, async conn => {
    await requireAuthoring(conn, { exclusive: true });
    const tags = [];
    for (const item of [...sources, target].sort((a, b) => Number(a.mid) - Number(b.mid))) {
      const [[row]] = await conn.query('SELECT m.*,COALESCE(s.revision,1) revision FROM cms_metas m LEFT JOIN cms_meta_state s ON s.mid=m.mid WHERE m.mid=? FOR UPDATE', [numericId(item.mid)]);
      if (!row || row.type !== 'tag') throw new HttpError(422, '合并仅支持现有标签');
      revisionMatches(row.revision, item.expectedRevision);tags.push(row);
    }
    const marks = ids.map(() => '?').join(','),
      [related] = await conn.query(`SELECT DISTINCT cid FROM cms_relationships WHERE mid IN (${marks}) ORDER BY cid`, ids),
      contents = [];
    for (const row of related) contents.push(await readContent(conn, row.cid, { lock: true }));
    await conn.query(`INSERT IGNORE INTO cms_relationships(cid,mid) SELECT cid,? FROM cms_relationships WHERE mid IN (${marks})`, [targetId,...ids]);
    await conn.query(`DELETE FROM cms_relationships WHERE mid IN (${marks})`, ids);
    await conn.query(`DELETE FROM cms_metas WHERE mid IN (${marks})`, ids);
    for (const tag of tags) await conn.query('INSERT INTO cms_meta_state(mid,revision,deleted) VALUES(?,?,?) ON DUPLICATE KEY UPDATE revision=VALUES(revision),deleted=VALUES(deleted)',
      [tag.mid,String(BigInt(tag.revision)+1n),tag.mid===targetId?0:1]);
    await conn.query("UPDATE cms_metas m SET count=(SELECT COUNT(*) FROM cms_relationships r JOIN cms_contents c ON c.cid=r.cid WHERE r.mid=m.mid AND c.status='publish' AND c.type IN ('post','page') AND COALESCE(c.password,'')='') WHERE m.mid=?", [targetId]);
    for (const content of contents) await recordRelationshipChange(conn,content,'tag-merge');
    const changeId = await recordChange(conn,'meta',targetId,'merge',{sources:tags.filter(row=>row.mid!==targetId),target:targetId,affected:related.map(row=>row.cid)},false);
    return { targetMid:targetId,removedMids:ids,affectedCount:related.length,changeId };
  });
}

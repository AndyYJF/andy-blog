import { managedPageKind, readManagedPage, MANAGED_PAGE_FIELD } from '../../../scripts/lib/managed-pages.js';
import { isWorkingDraft } from './content-status.js';
import { assertTextColumnLengths } from './column-limits.js';
import { transaction, requireAuthoring, HttpError, identifier } from './db.js';
import { sourceHash, translateIdemKey } from '../../../scripts/lib/i18n-store.js';
import { canonical } from '../../../scripts/lib/cms-contracts.js';
import { ensureRouteMap } from '../../../scripts/lib/route-allocate.js';

const EDITABLE = new Set([
  'title',
  'slug',
  'text',
  'created',
  'modified',
  'status',
  'password',
  'allowComment',
  'allowPing',
  'allowFeed',
  'order',
  'template',
]);
const UINT32 = 4294967295;
const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const fail = (message) => {
  throw new HttpError(400, message);
};
function restoredValue(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value && typeof value === 'object') {
    if (
      value.type === 'Buffer' &&
      Array.isArray(value.data) &&
      value.data.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    )
      return Buffer.from(value.data);
    fail('修订含未映射的 SQL 对象值');
  }
  return value;
}
export function numericId(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > UINT32) fail('无效 ID');
  return n;
}
export function revisionMatches(actual, expected) {
  if (!/^[1-9]\d*$/.test(String(expected)) || String(actual) !== String(expected))
    throw new HttpError(409, '内容已在另一处更新；请先保留当前输入，再重新加载');
}
export function isPublic(row) {
  return !!row && ['post', 'page'].includes(row.type) && row.status === 'publish' && !row.password;
}
const isMoment = (fields) =>
  fields.some((f) => f.name === 'content_kind' && String(f.str_value).trim() === 'moment');
function checkedPatch(input, { restoring = false } = {}) {
  if (!input || Array.isArray(input) || typeof input !== 'object') fail('patch 必须是对象');
  if (restoring) {
    for (const key of Object.keys(input)) if (!EDITABLE.has(key)) fail(`不可恢复字段：${key}`);
    return { ...input };
  }
  for (const [key, value] of Object.entries(input)) {
    if (!EDITABLE.has(key)) fail(`不可编辑字段：${key}`);
    if (['created', 'modified', 'order'].includes(key)) {
      if (
        !(restoring && value === null) &&
        (!Number.isInteger(value) || value < 0 || value > (key === 'order' ? 2147483647 : UINT32))
      )
        fail(`无效 ${key}`);
    } else if (['allowComment', 'allowPing', 'allowFeed'].includes(key)) {
      if (
        !(restoring && (value === null || value === 0 || value === 1)) &&
        !['0', '1'].includes(value)
      )
        fail(`无效 ${key}`);
    } else if (key === 'status') {
      if (
        !(restoring && value === null) &&
        !['publish', 'draft', 'private', 'waiting', 'hidden'].includes(value)
      )
        fail('无效状态');
    } else {
      if (value !== null && typeof value !== 'string') fail(`无效 ${key}`);
      if (typeof value === 'string' && value.includes('\0')) fail('文本不允许 NUL');
      const max =
        key === 'text' ? 1048576 : key === 'password' ? 64 : key === 'template' ? 32 : 200;
      if (value !== null && [...value].length > max) fail(`${key} 超长`);
    }
  }
  return { ...input };
}
function checkedFields(rows, cid, existing = [], restoring = false) {
  if (!Array.isArray(rows) || rows.length > 200) fail('字段数量超限');
  const seen = new Set();
  return rows
    .map((input) => {
      const f = {
        cid,
        name: input.name,
        type: input.type,
        str_value: input.str_value,
        int_value: input.int_value,
        float_value: input.float_value,
      };
      if (typeof f.name !== 'string' || !f.name || f.name.length > 200 || seen.has(f.name))
        fail('字段名为空、重复或过长');
      seen.add(f.name);
      const old = existing.find((row) => row.name === f.name);
      for (const key of Object.keys(input))
        if (
          !restoring &&
          !['cid', 'name', 'type', 'str_value', 'int_value', 'float_value'].includes(key)
        ) {
          const proposed =
            old && Buffer.isBuffer(old[key]) ? restoredValue(input[key]) : input[key];
          if (!old || !same(proposed, old[key])) fail('历史额外字段列只读');
        }
      if (!['str', 'int', 'float'].includes(f.type)) {
        const unchanged =
          old && ['type', 'str_value', 'int_value', 'float_value'].every((k) => same(old[k], f[k]));
        if (!unchanged && !restoring) fail('新字段类型必须是 str/int/float，历史未知类型只读');
        return { ...old, ...f };
      }
      if (
        f.str_value !== null &&
        (typeof f.str_value !== 'string' ||
          f.str_value.length > 1048576 ||
          f.str_value.includes('\0'))
      )
        fail('无效字符串字段');
      if (
        f.int_value !== null &&
        !(
          Number.isSafeInteger(f.int_value) ||
          (typeof f.int_value === 'string' &&
            /^-?\d+$/.test(f.int_value) &&
            BigInt(f.int_value) >= -9223372036854775808n &&
            BigInt(f.int_value) <= 9223372036854775807n)
        )
      )
        fail('无效整数字段');
      if (
        f.float_value !== null &&
        !(typeof f.float_value === 'number' && Number.isFinite(f.float_value))
      )
        fail('无效浮点字段');
      return { ...old, ...f };
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
export async function readContent(conn, cid, { lock = false } = {}) {
  cid = numericId(cid);
  const [[row]] = await conn.query(
    `SELECT * FROM cms_contents WHERE cid=?${lock ? ' FOR UPDATE' : ''}`,
    [cid],
  );
  if (!row) throw new HttpError(404, '内容不存在');
  const [fields] = await conn.query('SELECT * FROM cms_fields WHERE cid=? ORDER BY name', [cid]);
  fields.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const [relationships] = await conn.query(
    'SELECT mid FROM cms_relationships WHERE cid=? ORDER BY mid',
    [cid],
  );
  const [[state]] = await conn.query(
    `SELECT revision FROM cms_content_state WHERE cid=?${lock ? ' FOR UPDATE' : ''}`,
    [cid],
  );
  return {
    row,
    fields,
    metaIds: relationships.map((r) => Number(r.mid)),
    revision: String(state?.revision || 1),
    readOnly:
      isMoment(fields) ||
      (!['post', 'page'].includes(row.type) && !isWorkingDraft(row)),
  };
}
export async function recordChange(conn, entity, id, operation, payload, publish) {
  const [r] = await conn.query(
    'INSERT INTO cms_change_log(entity_type,entity_id,operation,payload,created_at) VALUES(?,?,?,?,UNIX_TIMESTAMP())',
    [entity, String(id), operation, JSON.stringify(payload)],
  );
  const changeId = String(r.insertId);
  if (publish)
    await conn.query(
      'INSERT INTO cms_publish_outbox(idem_key,change_id,next_retry_at,created_at,updated_at) VALUES(?,?,UNIX_TIMESTAMP(),UNIX_TIMESTAMP(),UNIX_TIMESTAMP())',
      [`change:${changeId}`, changeId],
    );
  return changeId;
}
async function sourceChanged(conn, row, fields, { deleted = false } = {}) {
  const hash = sourceHash(row.title ?? '', row.text ?? '');
  await conn.query(
    `INSERT INTO cms_i18n_source_state(cid,source_revision,source_hash,visibility,content_type,saved_at) VALUES(?,1,?,?,?,UNIX_TIMESTAMP()) ON DUPLICATE KEY UPDATE source_revision=source_revision+1,source_hash=VALUES(source_hash),visibility=VALUES(visibility),content_type=VALUES(content_type),saved_at=VALUES(saved_at)`,
    [row.cid, hash, deleted ? 'deleted' : row.status, row.type],
  );
  const [[state]] = await conn.query(
    'SELECT source_revision FROM cms_i18n_source_state WHERE cid=?',
    [row.cid],
  );
  if (!deleted && isPublic(row) && !isMoment(fields)) {
    // Disabled heads stay disabled; the worker CAS protects approved pointers.
    const [[head]] = await conn.query(
      "SELECT publication_state FROM cms_i18n_translation_head WHERE cid=? AND locale='en'",
      [row.cid],
    );
    if (head?.publication_state !== 'disabled')
      await conn.query(
        "INSERT IGNORE INTO cms_i18n_translation_job(idem_key,cid,locale,status,expected_source_revision,expected_source_hash,next_run_at,created_at,updated_at) VALUES(?,?,'en','queued',?,?,UNIX_TIMESTAMP(),UNIX_TIMESTAMP(),UNIX_TIMESTAMP())",
        [
          translateIdemKey(row.cid, 'en', state.source_revision),
          row.cid,
          state.source_revision,
          hash,
        ],
      );
  } else {
    await conn.query(
      "UPDATE cms_i18n_translation_job SET status='cancelled',lease_owner=NULL,lease_until=NULL,updated_at=UNIX_TIMESTAMP() WHERE cid=? AND status IN ('queued','leased','failed')",
      [row.cid],
    );
    await conn.query(
      "UPDATE cms_i18n_publish_outbox SET status='cancelled',updated_at=UNIX_TIMESTAMP() WHERE cid=? AND status IN ('pending','accepted','needs_fix')",
      [row.cid],
    );
  }
}
async function archive(conn, content, revision, operation) {
  await conn.query(
    'INSERT IGNORE INTO cms_content_revisions(cid,revision,snapshot,operation,created_at) VALUES(?,?,?,?,UNIX_TIMESTAMP())',
    [
      content.row.cid,
      String(revision),
      JSON.stringify({ row: content.row, fields: content.fields, metaIds: content.metaIds }),
      operation,
    ],
  );
}
async function checkPublicRoutes(conn, routeMap) {
  const routes = structuredClone(routeMap),
    used = new Set(Object.values(routes).map((r) => r.routeId));
  const [rows] = await conn.query(
    "SELECT c.*,p.str_value astroPath,k.str_value contentKind FROM cms_contents c LEFT JOIN cms_fields p ON p.cid=c.cid AND p.name='astroPath' LEFT JOIN cms_fields k ON k.cid=c.cid AND k.name='content_kind' WHERE c.status='publish' AND c.type IN ('post','page') AND COALESCE(c.password,'')='' ORDER BY c.cid",
  );
  try {
    for (const row of rows) {
      if (String(row.contentKind || '').trim() === 'moment') continue;
      const route = ensureRouteMap(routes, row, used, { astroPath: row.astroPath });
      if (route.state !== 'active' || route.kind !== row.type)
        throw new Error(`CID ${row.cid} 的历史路由尚未启用或类型不符`);
    }
  } catch (e) {
    throw new HttpError(422, `公开路由无法构建：${e.message}`);
  }
}
export async function recordRelationshipChange(conn, before, operation) {
  await archive(conn, before, before.revision, 'baseline');
  const revision = String(BigInt(before.revision) + 1n);
  await conn.query(
    'INSERT INTO cms_content_state(cid,revision,deleted) VALUES(?,?,0) ON DUPLICATE KEY UPDATE revision=VALUES(revision)',
    [before.row.cid, revision],
  );
  const after = await readContent(conn, before.row.cid);
  await archive(conn, after, revision, operation);
  await sourceChanged(conn, after.row, after.fields);
  await recordChange(
    conn,
    'content',
    before.row.cid,
    operation,
    { revision, before, after },
    isPublic(before.row),
  );
}
export async function saveContent(
  db,
  { cid, expectedRevision, type = 'post', patch = {}, fields, metaIds },
  { routeMap = {}, restoreRow, restoreFields, fieldBaseline, allowFormatChange = false, moment = false, momentClientToken } = {},
) {
  return transaction(db, async (conn) => {
    await requireAuthoring(conn, { exclusive: true });
    const input = checkedPatch(patch, { restoring: !!restoreRow }),
      creating = cid === undefined || cid === null;
    await assertTextColumnLengths(conn, 'cms_contents', [input]);
    if (Array.isArray(fields)) await assertTextColumnLengths(conn, 'cms_fields', fields);
    let before;
    if (creating && moment && momentClientToken) {
      const [[existing]] = await conn.query("SELECT c.cid FROM cms_contents c JOIN cms_fields t ON t.cid=c.cid AND t.name='moment_client_token' JOIN cms_fields k ON k.cid=c.cid AND k.name='content_kind' JOIN cms_fields d ON d.cid=c.cid AND d.name='moment_client_done' WHERE t.str_value=? AND k.str_value='moment' AND d.str_value='1' LIMIT 1 FOR UPDATE", [momentClientToken]);
      if (existing) {
        const saved = await readContent(conn, existing.cid, { lock: true });
        const proposed = fields?.find(f => f.name === 'moment_client_digest')?.str_value;
        const recorded = saved.fields.find(f => f.name === 'moment_client_digest')?.str_value;
        if (!recorded || recorded !== proposed) throw new HttpError(409, '该新稿已保存，请重新加载后保留并更新当前输入');
        return { ...saved, noop: true, deduped: true };
      }
    }
    if (creating) {
      if (expectedRevision !== undefined) fail('新内容不接受旧版本号');
      if (!['post', 'page'].includes(type)) fail('新内容只允许 post/page');
      const authorId = Number(process.env.CMS_COMPAT_AUTHOR_ID);
      if (!Number.isInteger(authorId) || authorId < 1 || authorId > UINT32)
        throw new HttpError(503, '新稿件作者设置尚未完成');
      before = null;
    } else {
      before = await readContent(conn, cid, { lock: true });
      revisionMatches(before.revision, expectedRevision);
      if (!moment && ['post_draft','page_draft'].includes(before.row.type) && !isWorkingDraft(before.row)) throw new HttpError(422, '历史关联子草稿保留只读');
      if (moment && (!isMoment(before.fields) || Number(before.row.parent || 0) !== 0)) fail('仅可编辑独立闲话');
      if (!moment && before.readOnly && input.text !== undefined && input.text !== before.row.text)
        throw new HttpError(422, 'Moments 或历史子草稿正文请通过对应流程编辑');
    }
    if (before)
      for (const key of ['allowComment', 'allowPing', 'allowFeed'])
        if (input[key] !== undefined && String(input[key]) === String(before.row[key]))
          input[key] = before.row[key];
    if (restoreRow && isWorkingDraft(restoreRow) && ['post','page'].includes(before?.row.type) && !isMoment(before.fields)) restoreRow = { ...restoreRow, type: before.row.type, status: 'draft' };
    if (restoreRow) {
      if (!before || Number(restoreRow.cid) !== Number(cid) || restoreRow.type !== before.row.type)
        fail('修订路由身份不匹配');
      for (const [key, value] of Object.entries(restoreRow))
        if (key !== 'cid' && key !== 'type' && Object.hasOwn(before.row, key))
          input[key] = restoredValue(value);
    }
    if (creating && !/^<!--markdown-->/i.test(input.text ?? ''))
      fail('新 Markdown 必须包含原始标记');
    if (!creating && !before.readOnly && input.text !== undefined && !restoreRow && !allowFormatChange &&
      /^<!--markdown-->/i.test(String(input.text)) !== /^<!--markdown-->/i.test(String(before.row.text ?? '')))
      fail('不能转换现有正文格式；HTML 原文使用源码编辑，Markdown 保留原始标记');
    if (before && isMoment(before.fields) && !moment) throw new HttpError(422, '请使用独立闲话入口');
    let row = before
      ? { ...before.row, ...input }
      : {
          title: '',
          slug: '',
          text: '<!--markdown-->\n',
          type,
          authorId: numericId(process.env.CMS_COMPAT_AUTHOR_ID),
          created: Math.floor(Date.now() / 1000),
          modified: Math.floor(Date.now() / 1000),
          status: 'draft',
          password: null,
          allowComment: '1',
          allowPing: '1',
          allowFeed: '1',
          order: 0,
          template: null,
          ...input,
        };
    let nextFields =
      fields === undefined
        ? before?.fields || []
        : checkedFields(fields, Number(row.cid || 1), fieldBaseline || before?.fields || [], !!restoreFields && !fieldBaseline);
    if (restoreFields) {
      const [schema] = await conn.query('SHOW COLUMNS FROM cms_fields'),
        allowed = new Set(schema.map((c) => c.Field));
      nextFields = nextFields.map((f) => {
        const saved = restoreFields.find((old) => old.name === f.name);
        return {
          ...f,
          ...Object.fromEntries(
            Object.entries(saved || {})
              .filter(
                ([k]) =>
                  allowed.has(k) &&
                  !['cid', 'name', 'type', 'str_value', 'int_value', 'float_value'].includes(k),
              )
              .map(([k, v]) => [k, restoredValue(v)]),
          ),
        };
      });
    }
    const managedKind = managedPageKind(routeMap[String(row.cid)], row);
    if (nextFields.some(f => f.name === MANAGED_PAGE_FIELD)) {
      if (!managedKind) fail('此页面不支持专用配置');
      try { readManagedPage(nextFields, managedKind, { fallback: false }); } catch (error) { fail(error.message); }
    } else if (before?.fields.some(f => f.name === MANAGED_PAGE_FIELD)) fail('专用页面配置不可直接移除');
    if (isMoment(nextFields) !== moment) fail('文章和闲话类型不可互相转换');
    if (moment) {
      row.type = row.status === 'draft' ? 'post_draft' : 'post';
      row.status = 'publish';
      input.type = row.type;
      input.status = row.status;
    } else if (before && isWorkingDraft(before.row)) {
      row.type = before.row.type === 'page_draft' ? 'page' : 'post';
      row.status = input.status ?? 'draft';
      input.type = row.type;
      input.status = row.status;
      if (row.status === 'publish' && !Number(row.created)) { row.created = Math.floor(Date.now() / 1000); input.created = row.created; }
    }
    if (before) {
      for (const name of ['content_kind', ...(routeMap[String(cid)] ? ['astroPath'] : [])]) {
        if (
          !same(
            before.fields.find((f) => f.name === name) ?? null,
            nextFields.find((f) => f.name === name) ?? null,
          )
        )
          fail(`${name} 是历史路由身份，禁止直接修改`);
      }
    }
    let mids = metaIds === undefined ? before?.metaIds || [] : metaIds;
    if (!Array.isArray(mids) || mids.length > 100) fail('分类/标签数量超限');
    mids = [...new Set(mids.map(numericId))].sort((a, b) => a - b);
    if (mids.length) {
      const [metas] = await conn.query(
        `SELECT mid FROM cms_metas WHERE mid IN (${mids.map(() => '?').join(',')}) FOR SHARE`,
        mids,
      );
      if (metas.length !== mids.length) fail('分类或标签不存在');
    }
    if (!moment && isPublic(row) && !isPublic(before?.row) && !Number(row.created)) { row.created = Math.floor(Date.now() / 1000); input.created = row.created; }
    if (isPublic(row) && !moment) {
      if (!row.title?.trim() || !row.slug?.trim()) fail('发布需要标题和 slug');
      if (row.type === 'page' && !routeMap[String(row.cid)])
        fail('独立页发布前必须登记真实 CID 路由');
    }
    if (!moment && ['post_draft','page_draft'].includes(row.type) && input.status === 'publish')
      fail('历史子草稿不能直接发布，请在源内容恢复修订');
    if (row.slug && (!before || (input.slug !== undefined && input.slug !== before.row.slug))) {
      const [[dup]] = await conn.query(
        'SELECT cid FROM cms_contents WHERE slug=? AND cid<>? LIMIT 1',
        [row.slug, row.cid || 0],
      );
      if (dup) fail('slug 已被其他内容使用');
    }
    const normalizedFields = nextFields.map((f) => ({ ...f, cid: before?.row.cid ?? f.cid }));
    if (
      before &&
      same(row, before.row) &&
      same(normalizedFields, before.fields) &&
      same(mids, before.metaIds)
    )
      return { ...before, noop: true };
    if (before && input.modified === undefined) {
      row.modified = Math.floor(Date.now() / 1000);
      input.modified = row.modified;
    }
    let revision;
    if (creating) {
      const columns = Object.keys(row);
      const [ins] = await conn.query(
        `INSERT INTO cms_contents (${columns.map(identifier).join(',')}) VALUES(${columns.map(() => '?').join(',')})`,
        columns.map((k) => row[k]),
      );
      cid = Number(ins.insertId);
      row.cid = cid;
      if (moment) { row.slug = String(cid); await conn.query('UPDATE cms_contents SET slug=? WHERE cid=?', [row.slug, cid]); }
      revision = '1';
      await conn.query('INSERT INTO cms_content_state(cid,revision,deleted) VALUES(?,1,0)', [cid]);
    } else {
      await archive(conn, before, before.revision, 'baseline');
      revision = String(BigInt(before.revision) + 1n);
      await conn.query(
        'INSERT INTO cms_content_state(cid,revision,deleted) VALUES(?,?,0) ON DUPLICATE KEY UPDATE revision=VALUES(revision),deleted=0',
        [cid, revision],
      );
      const columns = Object.keys(input);
      if (columns.length)
        await conn.query(
          `UPDATE cms_contents SET ${columns.map((k) => `${identifier(k)}=?`).join(',')} WHERE cid=?`,
          [...columns.map((k) => row[k]), cid],
        );
    }
    if (fields !== undefined || creating) {
      const keep = new Set(nextFields.map((f) => f.name));
      for (const old of before?.fields || [])
        if (!keep.has(old.name))
          await conn.query('DELETE FROM cms_fields WHERE cid=? AND name=?', [cid, old.name]);
      for (const f of nextFields) {
        const cols = restoreFields
          ? Object.keys({ ...f, cid })
          : ['cid', 'name', 'type', 'str_value', 'int_value', 'float_value'];
        const values = { ...f, cid };
        await conn.query(
          `INSERT INTO cms_fields(${cols.map(identifier).join(',')}) VALUES(${cols.map(() => '?').join(',')}) ON DUPLICATE KEY UPDATE ${cols
            .filter((k) => !['cid', 'name'].includes(k))
            .map((k) => `${identifier(k)}=VALUES(${identifier(k)})`)
            .join(',')}`,
          cols.map((k) => values[k]),
        );
      }
    }
    if (metaIds !== undefined || creating) {
      await conn.query('DELETE FROM cms_relationships WHERE cid=?', [cid]);
      for (const mid of mids)
        await conn.query('INSERT INTO cms_relationships(cid,mid) VALUES(?,?)', [cid, mid]);
    }
    for (const mid of new Set([...(before?.metaIds || []), ...mids]))
      await conn.query(
        "UPDATE cms_metas m SET count=(SELECT COUNT(*) FROM cms_relationships r JOIN cms_contents c ON c.cid=r.cid WHERE r.mid=m.mid AND c.status='publish' AND c.type IN ('post','page') AND COALESCE(c.password,'')='') WHERE m.mid=?",
        [mid],
      );
    if (isPublic(row) && !moment) await checkPublicRoutes(conn, routeMap);
    const after = await readContent(conn, cid);
    if (
      fields !== undefined &&
      (after.fields.length !== nextFields.length ||
        after.fields.some((f) => !nextFields.some((expected) => expected.name === f.name)))
    )
      fail('字段名按数据库排序规则发生冲突，请使用唯一名称');
    await syncPublicationSchedule(conn, after.row);
    await sourceChanged(conn, after.row, after.fields);
    await archive(conn, after, revision, creating ? 'create' : 'save');
    const changeId = await recordChange(
      conn,
      'content',
      cid,
      creating ? 'create' : 'save',
      {
        revision,
        before: before ? { row: before.row, fields: before.fields, metaIds: before.metaIds } : null,
        after: { row: after.row, fields: after.fields, metaIds: after.metaIds },
      },
      isPublic(before?.row) || isPublic(row),
    );
    return { ...after, changeId, publishQueued: isPublic(before?.row) || isPublic(row) };
  });
}
export async function restoreContent(db, { cid, revisionId, expectedRevision }, options = {}) {
  cid = numericId(cid);
  if (!/^[1-9]\d*$/.test(String(revisionId))) fail('修订 ID 无效');
  const [[saved]] = await db.query(
    'SELECT snapshot,operation FROM cms_content_revisions WHERE revision_id=? AND cid=?',
    [String(revisionId), cid],
  );
  if (!saved || saved.operation === 'delete') throw new HttpError(404, '可恢复修订不存在');
  const snapshot = JSON.parse(saved.snapshot),
    patch = Object.fromEntries(Object.entries(snapshot.row).filter(([k]) => EDITABLE.has(k)));
  // Existing content restoration is a new CAS save; unknown content columns
  // are taken only from the server-owned full snapshot, never arbitrary input.
  return saveContent(
    db,
    { cid, expectedRevision, patch, fields: snapshot.fields, metaIds: snapshot.metaIds },
    { ...options, restoreRow: snapshot.row, restoreFields: snapshot.fields },
  );
}
export async function deleteContent(db, cid, expectedRevision, { moment = false } = {}) {
  return transaction(db, async (conn) => {
    await requireAuthoring(conn);
    const before = await readContent(conn, cid, { lock: true });
    revisionMatches(before.revision, expectedRevision);
    if (['post_draft','page_draft'].includes(before.row.type) && Number(before.row.parent || 0) !== 0) throw new HttpError(422, '历史关联子草稿保留只读');
    if (isMoment(before.fields) !== moment || (moment && (Number(before.row.parent || 0) !== 0 || !['post','post_draft'].includes(before.row.type)))) throw new HttpError(422, '请在对应文章或独立闲话入口删除');
    await archive(conn, before, before.revision, 'baseline');
    const revision = String(BigInt(before.revision) + 1n);
    await conn.query(
      'INSERT INTO cms_content_state(cid,revision,deleted) VALUES(?,?,1) ON DUPLICATE KEY UPDATE revision=VALUES(revision),deleted=1',
      [cid, revision],
    );
    await conn.query('DELETE FROM cms_relationships WHERE cid=?', [cid]);
    await conn.query('DELETE FROM cms_fields WHERE cid=?', [cid]);
    await conn.query('DELETE FROM cms_contents WHERE cid=?', [cid]);
    await conn.query('DELETE FROM cms_working_drafts WHERE cid=?', [cid]);
    await conn.query('DELETE FROM cms_publication_schedule WHERE cid=?', [cid]);
    for (const mid of before.metaIds)
      await conn.query(
        "UPDATE cms_metas m SET count=(SELECT COUNT(*) FROM cms_relationships r JOIN cms_contents c ON c.cid=r.cid WHERE r.mid=m.mid AND c.status='publish' AND c.type IN ('post','page') AND COALESCE(c.password,'')='') WHERE m.mid=?",
        [mid],
      );
    await sourceChanged(conn, before.row, before.fields, { deleted: true });
    await archive(conn, { ...before, row: { ...before.row, deleted: true } }, revision, 'delete');
    const changeId = await recordChange(
      conn,
      'content',
      cid,
      'delete',
      { revision, before },
      isPublic(before.row),
    );
    return { cid, revision, changeId };
  });
}

async function syncPublicationSchedule(conn, row) {
  if (isPublic(row) && Number(row.created) > Math.floor(Date.now() / 1000))
    await conn.query('INSERT INTO cms_publication_schedule(cid,due_at) VALUES(?,?) ON DUPLICATE KEY UPDATE due_at=VALUES(due_at)', [row.cid,row.created]);
  else await conn.query('DELETE FROM cms_publication_schedule WHERE cid=?', [row.cid]);
}
// Called under the outbox consumer's authoring lock. This also discovers future
// rows imported before the application knew about schedules.
export async function enqueueDuePublications(conn) {
  await conn.query("INSERT IGNORE INTO cms_publication_schedule(cid,due_at) SELECT cid,created FROM cms_contents WHERE type IN ('post','page') AND status='publish' AND COALESCE(password,'')='' AND created>UNIX_TIMESTAMP()");
  const [rows] = await conn.query('SELECT cid,due_at FROM cms_publication_schedule WHERE due_at<=UNIX_TIMESTAMP() ORDER BY due_at,cid LIMIT 100 FOR UPDATE');
  let queued = 0;
  for (const scheduled of rows) {
    const [[content]] = await conn.query('SELECT cid,created,type,status,password FROM cms_contents WHERE cid=?', [scheduled.cid]);
    const row = { ...scheduled, ...content };
    if (isPublic(row) && Number(row.created) === Number(row.due_at)) {
      await recordChange(conn, 'content', row.cid, 'scheduled-publish', { dueAt: Number(row.due_at) }, true);
      await conn.query('DELETE FROM cms_publication_schedule WHERE cid=?', [row.cid]);queued++;
    } else await syncPublicationSchedule(conn, row);
  }
  return queued;
}

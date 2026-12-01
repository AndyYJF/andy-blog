import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { HttpError } from './db.js';
import { getWorkingDraft } from './working-drafts.js';
import { readContent, revisionMatches } from './content.js';
import { readBuildSnapshot } from '../../../scripts/lib/cms-source.js';
async function request(path, payload, config = {}) {
  const endpoint = config.endpoint || process.env.CMS_FORMAL_PREVIEW_ENDPOINT,
    origin = config.origin || process.env.CMS_FORMAL_PREVIEW_ORIGIN;
  if (!endpoint || !origin) throw new HttpError(503, '正式构建预览尚未接入');
  const url = new URL(endpoint),
    view = new URL(origin);
  if (
    url.username ||
    url.password ||
    view.origin !== origin ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))
  )
    throw new Error('invalid formal preview configuration');
  const secret =
    config.secret || (await fs.readFile(process.env.CMS_FORMAL_PREVIEW_SECRET_FILE, 'utf8')).trim();
  if (secret.length < 32) throw new Error('preview secret too short');
  const raw = JSON.stringify({
      ...payload,
      ts: Math.floor(Date.now() / 1000),
      nonce: crypto.randomBytes(16).toString('hex'),
    }),
    response = await (config.fetchImpl || fetch)(new URL(path, url), {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'X-Signature': `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`,
      },
      body: raw,
      signal: AbortSignal.timeout(10000),
    });
  if (![200, 202].includes(response.status))
    throw new HttpError(502, `正式预览服务拒绝请求（${response.status}）`);
  const text = await response.text();
  if (text.length > 16000) throw new HttpError(502, '正式预览响应过大');
  const result = JSON.parse(text);
  if (
    !/^[a-f0-9-]{36}$/.test(result.jobId) ||
    !['building', 'ready', 'failed'].includes(result.status) ||
    !Number.isFinite(result.expiresAt) ||
    result.expiresAt > Date.now() + 610000
  )
    throw new HttpError(502, '正式预览响应无效');
  if (result.previewUrl && new URL(result.previewUrl).origin !== origin)
    throw new HttpError(502, '正式预览来源不匹配');
  return result;
}
export async function requestFormal(db, { cid, expectedRevision, draftRevision }, config = {}) {
  const conn = await db.getConnection();
  let snapshot;
  try {
    snapshot = await readBuildSnapshot(conn, 'cms_', Math.floor(Date.now() / 1000), { cms: true });
    const content = await readContent(conn, cid);
    revisionMatches(content.revision, expectedRevision);
    const row = snapshot.contents.find((r) => Number(r.cid) === Number(cid));
    if (!row || row.text !== content.row.text || row.title !== content.row.title)
      throw new HttpError(409, '内容在预览采集时变化，请重试');
    const capturedConfig = snapshot.fields.find(f => Number(f.cid) === Number(cid) && f.name === 'page_config')?.str_value;
    const currentConfig = content.fields.find(f => f.name === 'page_config')?.str_value;
    if (capturedConfig !== currentConfig) throw new HttpError(409, '页面配置在预览采集时变化，请重试');
    if (draftRevision !== undefined) {
      const draft = await getWorkingDraft(conn, cid);
      if (!draft || draft.workingDraft.stale) throw new HttpError(409, '修改草稿基于旧版本，请重新加载');
      revisionMatches(draft.revision, expectedRevision);
      revisionMatches(draft.workingDraft.revision, draftRevision);
      Object.assign(row, Object.fromEntries(Object.keys(row).map(key => [key, draft.row[key]])));
      snapshot.fields = snapshot.fields.filter(f => Number(f.cid) !== Number(cid)).concat(draft.fields.map(f => Object.fromEntries(['cid','name','type','str_value','int_value','float_value'].map(key => [key, key === 'cid' ? Number(cid) : f[key]]))));
      const [metas] = await conn.query('SELECT mid,name,slug,type,`order` FROM cms_metas ORDER BY mid');
      snapshot.relations = snapshot.relations.filter(r => Number(r.cid) !== Number(cid)).concat(metas.filter(m => draft.metaIds.includes(Number(m.mid))).map(m => ({cid: Number(cid), ...m})));
    }
    if (!row.title?.trim()) throw new HttpError(422, '正式预览需要标题');
  } finally {
    conn.release();
  }
  return request(
    '/request',
    { snapshot, cid: Number(cid), baseRevision: String(expectedRevision) },
    config,
  );
}
export async function formalStatus(jobId, config = {}) {
  if (!/^[a-f0-9-]{36}$/.test(jobId)) throw new HttpError(400, '预览 job ID 无效');
  return request('/status', { jobId }, config);
}

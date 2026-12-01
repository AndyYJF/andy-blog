import { managedPageKind, readManagedPage } from '../../../../scripts/lib/managed-pages.js';
import { getWorkingDraft, saveWorkingDraft, publishWorkingDraft, discardWorkingDraft, listLegacyDrafts, importLegacyDraft } from '../../lib/working-drafts.js';
import { bulkContent } from '../../lib/bulk-content.js';
import { listTranslations } from '../../lib/translation-list.js';
import { listContent } from '../../lib/content-list.js';
import { listMoments, getMoment, saveMoment, deleteMoment } from '../../lib/moments.js';
import { database } from '../../lib/db.js';
import { HttpError } from '../../lib/db.js';
import {
  requireOrigin,
  boundedJson,
  sessionFor,
  requireCsrf,
  setSessionCookie,
  setFlowCookie,
  clearSessionCookie,
  securityConfig,
  rateLimit,
  tokenHash,
} from '../../lib/security.js';
import * as auth from '../../lib/auth.js';
import { saveContent, readContent, deleteContent, restoreContent } from '../../lib/content.js';
import { listMetas, saveMeta, deleteMeta, mergeTags } from '../../lib/metas.js';
import {
  translationState,
  saveTranslation,
  approveTranslation,
  setTranslationState,
  retryTranslation,
} from '../../lib/i18n.js';
import { preview } from '../../lib/preview.js';
import { listMedia } from '../../lib/media-library.js';
import { uploadImage } from '../../lib/media.js';
import { retryPublish } from '../../lib/outbox.js';
import { requestFormal, formalStatus } from '../../lib/formal-preview.js';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { repositoryRoot } from '../../lib/repository.js';
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
let activeUploads = 0;
export async function ALL(ctx) {
  const db = database(),
    key = ctx.params.path?.replace(/\/$/, ''),
    request = ctx.request,
    post = request.method === 'POST';
  let conn,
    uploadLease = false;
  try {
    if (!post && request.method !== 'GET') throw new HttpError(405, '仅支持 GET/POST');
    const reads = new Set([
      'auth/session',
      'auth/credentials',
      'auth/security-events',
      'content/list',
      'moment/list',
      'moment/get',
      'content/get',
      'content/working-draft',
      'content/legacy-drafts',
      'content/revisions',
      'metas/list',
      'media/list',
      'translation/list',
      'translation/get',
      'publish/status',
      'preview/formal/status',
    ]);
    if (reads.has(key) ? post : !post)
      throw new HttpError(405, reads.has(key) ? '需要 GET' : '需要 POST');
    if (post) requireOrigin(request);
    const url = new URL(request.url),
      cfg = securityConfig(),
      flowToken = ctx.cookies.get(cfg.flowName)?.value;
    if (post && key?.startsWith('auth/'))
      await rateLimit(db, `auth:${ctx.clientAddress || 'local'}`, { max: 40, window: 300 });
    const anonymous = new Set([
      'auth/login/options',
      'auth/login/verify',
      'auth/bootstrap/options',
      'auth/bootstrap/verify',
      'auth/recover',
    ]);
    if (post && anonymous.has(key))
      await rateLimit(db, `auth-account:${key}`, {
        max: key === 'auth/recover' ? 6 : 30,
        window: 300,
      });
    conn = await db.getConnection();
    let session;
    if (key === 'auth/session') {
      if (post) throw new HttpError(405, '需要 GET');
      session = await sessionFor(conn, ctx.cookies, { scope: null });
      return json({ ok: true, data: { scope: session.scope, csrf: session.csrf_token } });
    }
    if (!anonymous.has(key)) {
      session = await sessionFor(conn, ctx.cookies, {
        scope: key?.startsWith('auth/rebind/') ? 'rebind' : 'admin',
        recent: [
          'auth/add/options',
          'auth/add/verify',
          'auth/credential/delete',
          'auth/totp/options',
          'auth/totp/verify',
          'auth/recovery-codes',
        ].includes(key),
      });
      if (post) requireCsrf(request, session);
    } else if (!post) throw new HttpError(405, '需要 POST');
    // Return the connection before any transaction helper takes another one.
    conn.release();
    conn = null;
    if (key === 'media/upload') {
      if (activeUploads >= 2) throw new HttpError(429, '图片处理繁忙，请稍后');
      activeUploads++;
      uploadLease = true;
    }
    const body = post
      ? await boundedJson(
          request,
          key?.startsWith('auth/') ? 32000 : key === 'media/upload' ? 16 * 1024 * 1024 : 1200000,
        )
      : {};
    let result;
    if (key === 'auth/login/options' || key === 'auth/reauth/options')
      result = await auth.beginAuthentication(db, { session });
    else if (key === 'auth/login/verify' || key === 'auth/reauth/verify')
      result = await auth.finishAuthentication(db, { flowToken, response: body.response, session });
    else if (/^auth\/(bootstrap|add|rebind)\/options$/.test(key))
      result = await auth.beginRegistration(db, {
        kind: key.split('/')[1],
        bootstrapToken: body.token,
        label: body.label,
        session,
      });
    else if (/^auth\/(bootstrap|add|rebind)\/verify$/.test(key))
      result = await auth.finishRegistration(db, {
        kind: key.split('/')[1],
        flowToken,
        response: body.response,
        session,
      });
    else if (key === 'auth/recover') result = await auth.recoverSession(db, body);
    else if (key === 'auth/credential/delete')
      result = await auth.deleteCredential(db, body.id, session);
    else if (key === 'auth/totp/options') result = await auth.beginTotp(db, session);
    else if (key === 'auth/totp/verify')
      result = await auth.finishTotp(db, { ...body, flowToken, session });
    else if (key === 'auth/recovery-codes') result = await auth.newRecoveryCodes(db);
    else if (key === 'auth/logout') {
      await db.query('DELETE FROM cms_sessions WHERE session_hash=?', [session.session_hash]);
      clearSessionCookie(ctx.cookies);
      result = { loggedOut: true };
    } else if (key === 'auth/credentials' && !post) {
      const [rows] = await db.query(
        'SELECT credential_id,label,device_type,backed_up,created_at FROM cms_auth_credentials',
      );
      result = rows;
    } else if (key === 'auth/security-events' && !post) {
      const [rows] = await db.query(
        "SELECT action,created_at FROM cms_audit_log WHERE action IN ('recovery-session-created','passkey-rebind','offline-owner-recovery','passkey-delete','totp-enabled','recovery-codes-rotated') ORDER BY audit_id DESC LIMIT 20",
      );
      result = rows;
    } else if (key === 'content/list' && !post) {
      result = await listContent(db, url.searchParams.get('kind') ?? 'all', Object.fromEntries(url.searchParams));
    } else if (key === 'moment/list' && !post) result = await listMoments(db, Object.fromEntries(url.searchParams));
    else if (key === 'moment/get' && !post) result = await getMoment(db, url.searchParams.get('cid'));
    else if (key === 'moment/save' && post) result = await saveMoment(db, body);
    else if (key === 'moment/delete' && post) result = await deleteMoment(db, body);
    else if (key === 'content/get' && !post) {
      result = await readContent(db, url.searchParams.get('cid'));
      const routes = JSON.parse(await readFile(path.join(repositoryRoot(), 'data/route-map.json'), 'utf8'));
      const kind = managedPageKind(routes[String(result.row.cid)], result.row);
      if (kind) result.managedPage = { kind, config: readManagedPage(result.fields, kind), initialized: result.fields.some(f => f.name === 'page_config') };
    }
    else if (key === 'content/working-draft' && !post) result = await getWorkingDraft(db, url.searchParams.get('cid'));
    else if (key === 'content/legacy-drafts' && !post) result = await listLegacyDrafts(db, url.searchParams.get('cid'));
    else if (key === 'content/working-draft/import-legacy' && post) result = await importLegacyDraft(db, body, { routeMap: JSON.parse(await readFile(path.join(repositoryRoot(), 'data/route-map.json'), 'utf8')) });
    else if (key === 'content/working-draft/save' && post)
      result = await saveWorkingDraft(db, body, { routeMap: JSON.parse(await readFile(path.join(repositoryRoot(), 'data/route-map.json'), 'utf8')) });
    else if (key === 'content/working-draft/publish' && post)
      result = await publishWorkingDraft(db, body, { routeMap: JSON.parse(await readFile(path.join(repositoryRoot(), 'data/route-map.json'), 'utf8')) });
    else if (key === 'content/working-draft/discard' && post) result = await discardWorkingDraft(db, body);
    else if (key === 'content/save' && post)
      result = await saveContent(db, body, {
        routeMap: JSON.parse(
          await readFile(path.join(repositoryRoot(), 'data/route-map.json'), 'utf8'),
        ),
      });
    else if (key === 'content/bulk' && post) result = await bulkContent(db, body, { routeMap: JSON.parse(await readFile(path.join(repositoryRoot(), 'data/route-map.json'), 'utf8')) });
    else if (key === 'content/delete' && post)
      result = await deleteContent(db, body.cid, body.expectedRevision);
    else if (key === 'content/restore' && post)
      result = await restoreContent(db, body, {
        routeMap: JSON.parse(
          await readFile(path.join(repositoryRoot(), 'data/route-map.json'), 'utf8'),
        ),
      });
    else if (key === 'content/revisions' && !post) {
      const [rows] = await db.query(
        'SELECT revision_id,revision,operation,created_at FROM cms_content_revisions WHERE cid=? ORDER BY revision DESC LIMIT 100',
        [url.searchParams.get('cid')],
      );
      result = rows;
    } else if (key === 'media/list' && !post) result = await listMedia(db, Object.fromEntries(url.searchParams), { origin: cfg.origin });
    else if (key === 'metas/list' && !post) result = await listMetas(db);
    else if (key === 'metas/save' && post) result = await saveMeta(db, body);
    else if (key === 'metas/merge' && post) result = await mergeTags(db, body);
    else if (key === 'metas/delete' && post)
      result = await deleteMeta(db, body.mid, body.expectedRevision);
    else if (key === 'translation/list' && !post)
      result = await listTranslations(db, Object.fromEntries(url.searchParams));
    else if (key === 'translation/get' && !post)
      result = await translationState(db, url.searchParams.get('cid'));
    else if (key === 'translation/save' && post) result = await saveTranslation(db, body);
    else if (key === 'translation/approve' && post) result = await approveTranslation(db, body);
    else if (key === 'translation/state' && post) result = await setTranslationState(db, body);
    else if (key === 'translation/retry' && post) result = await retryTranslation(db, body.jobId);
    else if (key === 'preview' && post) {
      await rateLimit(db, `preview:${session.session_hash}`, { max: 120, window: 60 });
      result = await preview(body, { signal: request.signal });
    } else if (key === 'preview/formal/request' && post) {
      await rateLimit(db, `formal:${session.session_hash}`, { max: 4, window: 60 });
      result = await requestFormal(db, body);
    } else if (key === 'preview/formal/status' && !post)
      result = await formalStatus(url.searchParams.get('jobId'));
    else if (key === 'media/upload' && post) {
      if (typeof body.base64 !== 'string' || !/^[a-zA-Z0-9+/]*={0,2}$/.test(body.base64))
        throw new HttpError(400, '图片编码无效');
      await rateLimit(db, `media:${session.session_hash}`, { max: 20, window: 300 });
      result = await uploadImage(db, Buffer.from(body.base64, 'base64'), {
        apiUrl: process.env.CMS_MEDIA_API_URL,
        publicOrigin: process.env.CMS_MEDIA_PUBLIC_ORIGIN,
        token: process.env.CMS_MEDIA_TOKEN,
      });
    } else if (key === 'publish/retry' && post) result = await retryPublish(db, body.eventId);
    else if (key === 'publish/status' && !post) {
      const [rows] = await db.query(
        'SELECT event_id,change_id,status,attempts,max_attempts,next_retry_at,last_error,updated_at FROM cms_publish_outbox ORDER BY event_id DESC LIMIT 50',
      );
      const [scheduled] = await db.query('SELECT s.cid,s.due_at,c.title FROM cms_publication_schedule s JOIN cms_contents c ON c.cid=s.cid ORDER BY s.due_at,s.cid LIMIT 50');
      result = { events: rows, scheduled, statusUrl: process.env.CMS_BUILD_STATUS_URL || null };
    } else throw new HttpError(404, '接口不存在');
    if (result?.flow) {
      setFlowCookie(ctx.cookies, result.flow);
      delete result.flow;
    }
    if (result?.token) {
      setSessionCookie(ctx.cookies, result.token);
      delete result.token;
    }
    if (result?.loggedOut) clearSessionCookie(ctx.cookies);
    return json({ ok: true, data: result });
  } catch (e) {
    return json(
      { ok: false, error: e instanceof HttpError ? e.message : '服务暂时不可用' },
      e instanceof HttpError ? e.status : 500,
    );
  } finally {
    conn?.release();
    if (uploadLease) activeUploads--;
  }
}

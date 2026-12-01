import fs from 'node:fs/promises';
import { enqueueDuePublications } from './content.js';
import crypto from 'node:crypto';
import { compensatePublish, markOutboxAccepted, markOutboxRetry } from '../../../scripts/lib/i18n-store.js';
import { transaction, requireAuthoring, HttpError } from './db.js';
import { unixNow } from './security.js';
export async function claimPublish(db, owner, { leaseSeconds = 60 } = {}) {
  return transaction(db, async (conn) => {
    await requireAuthoring(conn, { exclusive: true });
    await enqueueDuePublications(conn);
    await conn.query(
      "UPDATE cms_publish_outbox SET status=IF(attempts>=max_attempts,'failed','pending'),lease_owner=NULL,lease_until=NULL,updated_at=UNIX_TIMESTAMP() WHERE status='sending' AND lease_until<=UNIX_TIMESTAMP()",
    );
    const [[event]] = await conn.query(
      "SELECT * FROM cms_publish_outbox WHERE status='pending' AND next_retry_at<=UNIX_TIMESTAMP() AND attempts<max_attempts ORDER BY event_id LIMIT 1 FOR UPDATE SKIP LOCKED",
    );
    if (!event) return null;
    await conn.query(
      "UPDATE cms_publish_outbox SET status='sending',lease_owner=?,lease_until=?,attempts=attempts+1,updated_at=UNIX_TIMESTAMP() WHERE event_id=?",
      [owner, unixNow() + leaseSeconds, event.event_id],
    );
    return { ...event, lease_owner: owner, attempts: Number(event.attempts) + 1 };
  });
}
export async function finishPublish(db, event, { accepted = false, error = '' } = {}) {
  const next = unixNow() + Math.min(3600, 10 * 2 ** Math.min(Number(event.attempts), 9)),
    status = accepted
      ? 'accepted'
      : Number(event.attempts) >= Number(event.max_attempts)
        ? 'failed'
        : 'pending';
  const [r] = await db.query(
    "UPDATE cms_publish_outbox SET status=?,lease_owner=NULL,lease_until=NULL,next_retry_at=?,last_error=?,updated_at=UNIX_TIMESTAMP() WHERE event_id=? AND status='sending' AND lease_owner=? AND lease_until>UNIX_TIMESTAMP()",
    [
      status,
      next,
      accepted ? null : String(error).slice(0, 500),
      event.event_id,
      event.lease_owner,
    ],
  );
  return r.affectedRows === 1;
}
export function sendPublish(event, config) {
  return sendRebuild({ cms: { eventId: String(event.event_id), changeId: String(event.change_id) } }, config);
}
async function sendRebuild(target, { url, secret, internalOrigin, fetchImpl = fetch, timeout = 5000 }) {
  const endpoint = new URL(url);
  let trustedInternal = false;
  if (internalOrigin) {
    const origin = new URL(internalOrigin);
    if (
      origin.origin !== internalOrigin || origin.protocol !== 'http:' ||
      origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash ||
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(origin.hostname) || origin.port !== '9000'
    ) throw new Error('invalid explicitly configured internal rebuild origin');
    trustedInternal = endpoint.origin === origin.origin && endpoint.pathname === '/hooks/rebuild' && !endpoint.search && !endpoint.hash;
  }
  if (
    endpoint.username ||
    endpoint.password ||
    (endpoint.protocol !== 'https:' &&
      !(endpoint.protocol === 'http:' && (['127.0.0.1', 'localhost'].includes(endpoint.hostname) || trustedInternal)))
  )
    throw new Error('rebuild URL must use HTTPS, loopback or the explicitly configured internal endpoint without URL credentials');
  if (typeof secret !== 'string' || secret.length < 32)
    throw new Error('rebuild signing secret missing or too short');
  const raw = JSON.stringify({
      event: 'cms-content-changed',
      ts: unixNow(),
      nonce: crypto.randomBytes(16).toString('hex'),
      ...target,
    }),
    signature = `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`;
  const response = await fetchImpl(endpoint, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-Signature': signature },
    body: raw,
    signal: AbortSignal.timeout(timeout),
  });
  if (response.status !== 202) throw new Error(`rebuild HTTP ${response.status}`);
  const reader = response.body.getReader();
  let size = 0,
    parts = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 16384) {
      await reader.cancel();
      throw new Error('rebuild response too large');
    }
    parts.push(value);
  }
  const data = JSON.parse(Buffer.concat(parts).toString());
  if (data.accepted !== true || !['pending', 'dirty'].includes(data.mode))
    throw new Error('rebuild acceptance protocol mismatch');
  return data;
}
export async function dispatchPublish(db, config) {
  const owner = crypto.randomUUID(),
    event = await claimPublish(db, owner);
  if (!event) return { sent: false };
  try {
    await sendPublish(event, config);
    return {
      sent: true,
      accepted: await finishPublish(db, event, { accepted: true }),
      eventId: String(event.event_id),
    };
  } catch (e) {
    await finishPublish(db, event, { error: e.message });
    return { sent: true, accepted: false, eventId: String(event.event_id) };
  }
}
// Reserve a due event for longer than the HTTP timeout. If the sender dies,
// the same event becomes eligible again without changing its publication identity.
export async function dispatchTranslationPublish(db, config) {
  const event = await transaction(db, async (conn) => {
    await requireAuthoring(conn);
    const [[row]] = await conn.query(
      "SELECT event_id,cid,locale,version_id FROM cms_i18n_publish_outbox WHERE status='pending' AND next_retry_at<=UNIX_TIMESTAMP() ORDER BY next_retry_at,event_id LIMIT 1 FOR UPDATE SKIP LOCKED",
    );
    if (row) await conn.query(
      'UPDATE cms_i18n_publish_outbox SET next_retry_at=UNIX_TIMESTAMP()+60 WHERE event_id=?',
      [row.event_id],
    );
    return row;
  });
  if (!event) return { sent: false };
  try {
    await sendRebuild({ i18n: { cid: Number(event.cid), locale: event.locale, versionId: Number(event.version_id) } }, config);
    await markOutboxAccepted(db, 'cms_', event.event_id);
    return { sent: true, accepted: true, translationEventId: String(event.event_id) };
  } catch (error) {
    await markOutboxRetry(db, 'cms_', event.event_id, error.message);
    return { sent: true, accepted: false, translationEventId: String(event.event_id) };
  }
}
export function reconcileTranslationPublishes(db) {
  return transaction(db, async (conn) => {
    await requireAuthoring(conn);
    return compensatePublish(conn, 'cms_');
  });
}
export async function retryPublish(db, eventId) {
  if (!/^[1-9]\d*$/.test(String(eventId))) throw new HttpError(400, '事件 ID 无效');
  return transaction(db, async (conn) => {
    await requireAuthoring(conn);
    const [r] = await conn.query(
      "UPDATE cms_publish_outbox SET status='pending',attempts=0,next_retry_at=UNIX_TIMESTAMP(),last_error=NULL WHERE event_id=? AND status='failed'",
      [eventId],
    );
    return { changed: r.affectedRows === 1 };
  });
}
export async function publishConfig(env = process.env) {
  if (env.CONTENT_SOURCE !== 'cms' || env.CMS_PUBLICATION_ENABLED !== '1')
    throw new Error('publishing requires CONTENT_SOURCE=cms and CMS_PUBLICATION_ENABLED=1');
  return {
    url: env.CMS_REBUILD_URL,
    internalOrigin: env.CMS_REBUILD_INTERNAL_ORIGIN,
    secret: (await fs.readFile(env.CMS_REBUILD_SECRET_FILE, 'utf8')).trim(),
  };
}

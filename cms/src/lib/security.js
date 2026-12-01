import crypto from 'node:crypto';
import { HttpError, transaction } from './db.js';
export const randomToken = () => crypto.randomBytes(32).toString('base64url');
export const tokenHash = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
export const unixNow = () => Math.floor(Date.now() / 1000);
export const ADMIN_SESSION_SECONDS = 12 * 60 * 60;
export function securityConfig(env = process.env) {
  const raw = env.CMS_ORIGIN;
  if (!raw) throw new Error('CMS_ORIGIN required');
  const url = new URL(raw);
  if (
    url.origin !== raw ||
    url.username ||
    url.password ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))
  )
    throw new Error('CMS_ORIGIN must be an HTTPS origin (localhost HTTP allowed)');
  const rpID = env.CMS_RP_ID || url.hostname;
  if (rpID !== url.hostname) throw new Error('CMS_RP_ID must equal the dedicated CMS hostname');
  return {
    origin: raw,
    rpID,
    secure: url.protocol === 'https:',
    sessionName: url.protocol === 'https:' ? '__Host-cms_session' : 'cms_session',
    flowName: url.protocol === 'https:' ? '__Host-cms_flow' : 'cms_flow',
  };
}
export function requireOrigin(request) {
  if (request.headers.get('origin') !== securityConfig().origin)
    throw new HttpError(403, '来源校验失败');
}
export async function boundedJson(request, limit = 1200000) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || ''))
    throw new HttpError(415, '需要 JSON 请求');
  if (Number(request.headers.get('content-length') || 0) > limit)
    throw new HttpError(413, '请求过大');
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, '请求为空');
  let bytes = 0,
    parts = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > limit) {
        await reader.cancel();
        throw new HttpError(413, '请求过大');
      }
      parts.push(value);
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, '无效 JSON');
  }
}
export async function rateLimit(db, key, { max = 10, window = 300 } = {}) {
  await transaction(db, async (conn) => {
    const hash = tokenHash(key),
      now = unixNow();
    await conn.query(
      'INSERT IGNORE INTO cms_rate_limits(key_hash,window_start,attempts) VALUES(?,?,0)',
      [hash, now],
    );
    const [[r]] = await conn.query('SELECT * FROM cms_rate_limits WHERE key_hash=? FOR UPDATE', [
      hash,
    ]);
    const expired = Number(r.window_start) + window <= now,
      attempts = expired ? 1 : Number(r.attempts) + 1;
    await conn.query('UPDATE cms_rate_limits SET window_start=?,attempts=? WHERE key_hash=?', [
      expired ? now : r.window_start,
      attempts,
      hash,
    ]);
    if (attempts > max) throw new HttpError(429, '尝试过多，请稍后重试');
  });
}
export async function createSession(conn, scope = 'admin', { reauth = true } = {}) {
  const token = randomToken(),
    csrf = randomToken(),
    now = unixNow(),
    ttl = scope === 'rebind' ? 600 : ADMIN_SESSION_SECONDS,
    absolute = scope === 'rebind' ? 600 : ADMIN_SESSION_SECONDS;
  await conn.query(
    'INSERT INTO cms_sessions(session_hash,csrf_token,scope,created_at,expires_at,absolute_expires,reauth_at) VALUES(?,?,?,?,?,?,?)',
    [tokenHash(token), tokenHash(csrf), scope, now, now + ttl, now + absolute, reauth ? now : 0],
  );
  return { token, csrf: tokenHash(csrf), scope };
}
export async function sessionFor(conn, cookies, { scope = 'admin', recent = false } = {}) {
  const value = cookies.get(securityConfig().sessionName)?.value;
  if (!value) throw new HttpError(401, '请先登录');
  const hash = tokenHash(value),
    [[session]] = await conn.query('SELECT * FROM cms_sessions WHERE session_hash=?', [hash]),
    now = unixNow();
  if (!session || Number(session.expires_at) <= now || Number(session.absolute_expires) <= now)
    throw new HttpError(401, '会话已过期');
  if (scope && session.scope !== scope) throw new HttpError(403, '恢复会话仅允许重绑凭据');
  if (recent && Number(session.reauth_at) + 300 <= now)
    throw new HttpError(403, '请重新验证 passkey');
  if (session.scope === 'admin')
    await conn.query(
      'UPDATE cms_sessions SET expires_at=LEAST(absolute_expires,?) WHERE session_hash=?',
      [now + ADMIN_SESSION_SECONDS, hash],
    );
  return session;
}
export function requireCsrf(request, session) {
  const token = request.headers.get('x-csrf-token');
  if (
    !token ||
    !/^[0-9a-f]{64}$/.test(token) ||
    token.length !== session.csrf_token.length ||
    !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(session.csrf_token))
  )
    throw new HttpError(403, 'CSRF 校验失败');
}
export function setSessionCookie(cookies, token) {
  const cfg = securityConfig();
  cookies.set(cfg.sessionName, token, {
    path: '/',
    secure: cfg.secure,
    httpOnly: true,
    sameSite: 'strict',
    maxAge: ADMIN_SESSION_SECONDS,
  });
}
export function setFlowCookie(cookies, token) {
  const cfg = securityConfig();
  cookies.set(cfg.flowName, token, {
    path: '/',
    secure: cfg.secure,
    httpOnly: true,
    sameSite: 'strict',
    maxAge: 300,
  });
}
export function clearSessionCookie(cookies) {
  cookies.delete(securityConfig().sessionName, { path: '/' });
}
function encryptionKey() {
  const key = Buffer.from(process.env.CMS_TOTP_KEY || '', 'base64');
  if (key.length !== 32) throw new Error('CMS_TOTP_KEY must be independent 32-byte base64 key');
  return key;
}
export function encryptSecret(secret) {
  const iv = crypto.randomBytes(12),
    cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  return Buffer.concat([
    iv,
    cipher.update(secret, 'utf8'),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString('base64');
}
export function decryptSecret(value) {
  const raw = Buffer.from(value, 'base64');
  if (raw.length < 29) throw new Error('invalid encrypted secret');
  const cipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), raw.subarray(0, 12));
  cipher.setAuthTag(raw.subarray(-16));
  return Buffer.concat([cipher.update(raw.subarray(12, -16)), cipher.final()]).toString('utf8');
}
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function newTotpSecret() {
  const bytes = crypto.randomBytes(20);
  let bits = 0,
    value = 0,
    out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += alphabet[(value >>> bits) & 31];
    }
  }
  if (bits) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}
function base32(secret) {
  let bits = 0,
    value = 0,
    out = [];
  for (const char of secret) {
    const n = alphabet.indexOf(char);
    if (n < 0) throw new Error('invalid TOTP secret');
    value = (value << 5) | n;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 255);
    }
  }
  return Buffer.from(out);
}
export function totpCode(secret, step) {
  const count = Buffer.alloc(8);
  count.writeBigUInt64BE(BigInt(step));
  const hmac = crypto.createHmac('sha1', base32(secret)).update(count).digest(),
    offset = hmac[19] & 15;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}
export function matchingTotpStep(secret, code, lastStep, now = unixNow()) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new HttpError(403, '恢复材料无效');
  const step = Math.floor(now / 30);
  for (const s of [step - 1, step, step + 1])
    if (
      s > Number(lastStep ?? -1) &&
      crypto.timingSafeEqual(Buffer.from(totpCode(secret, s)), Buffer.from(code))
    )
      return s;
  throw new HttpError(403, '恢复材料无效或已使用');
}

import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { HttpError, transaction } from './db.js';
import { createSession, tokenHash, unixNow } from './security.js';

const derive = promisify(scrypt);
const options = { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 };
let activeHashes = 0;

function validate(password, minimum) {
  if (typeof password !== 'string' || password.length > 256 ||
      [...password].length < minimum || [...password].length > 128)
    throw new HttpError(400, minimum === 8 ? '新密码需要 8 至 128 个字符' : '请输入有效密码');
}
async function digest(password, salt) {
  if (activeHashes >= 2) throw new HttpError(429, '登录繁忙，请稍后再试');
  activeHashes++;
  try { return await derive(password, salt, 32, options); }
  finally { activeHashes--; }
}
async function hashPassword(password) {
  validate(password, 8);
  const salt = randomBytes(16);
  const key = await digest(password, salt);
  return ['scrypt-v1', salt.toString('hex'), key.toString('hex')].join('$');
}
async function account(db, lock = false) {
  const [[row]] = await db.query('SELECT initialized,password_hash,bootstrap_hash,bootstrap_expires FROM cms_auth_account WHERE id=1' + (lock ? ' FOR UPDATE' : ''));
  return row;
}
async function verify(db, password) {
  validate(password, 1);
  const row = await account(db);
  const parts = /^scrypt-v1\$([a-f0-9]{32})\$([a-f0-9]{64})$/.exec(row?.password_hash || '');
  if (!row?.initialized || !parts ||
      !timingSafeEqual(await digest(password, Buffer.from(parts[1], 'hex')), Buffer.from(parts[2], 'hex')))
    throw new HttpError(401, '密码不正确');
  return row.password_hash;
}
function unchanged(row, hash) {
  if (!row?.initialized || row.password_hash !== hash) throw new HttpError(401, '登录凭据已更改，请重新登录');
}
async function audit(conn, action) {
  await conn.query('INSERT INTO cms_audit_log(action,created_at) VALUES(?,UNIX_TIMESTAMP())', [action]);
}
async function replacePassword(conn, hash, action) {
  await conn.query('UPDATE cms_auth_account SET password_hash=?,initialized=1,bootstrap_hash=NULL,bootstrap_expires=NULL WHERE id=1',[hash]);
  await conn.query('DELETE FROM cms_sessions');
  await audit(conn, action);
}
export async function login(db, {password}) {
  const hash = await verify(db, password);
  return transaction(db, async conn => {
    unchanged(await account(conn, true), hash);
    await audit(conn, 'password-login');
    return createSession(conn);
  });
}
export async function changePassword(db, session, {password, newPassword}) {
  const old = await verify(db, password);
  const next = await hashPassword(newPassword);
  return transaction(db, async conn => {
    unchanged(await account(conn, true), old);
    const [[live]] = await conn.query("SELECT session_hash FROM cms_sessions WHERE session_hash=? AND scope='admin' AND expires_at>UNIX_TIMESTAMP() AND absolute_expires>UNIX_TIMESTAMP() FOR UPDATE",[session.session_hash]);
    if (!live) throw new HttpError(401, '会话已失效');
    await replacePassword(conn, next, 'password-change');
    return createSession(conn);
  });
}
function requireBootstrap(row, token) {
  if (!row || row.initialized || typeof token !== 'string' || !token ||
      row.bootstrap_hash !== tokenHash(token) || Number(row.bootstrap_expires) <= unixNow())
    throw new HttpError(403, '设置链接无效、过期或已使用');
}
export async function bootstrapPassword(db, {token, newPassword}) {
  requireBootstrap(await account(db), token);
  const hash = await hashPassword(newPassword);
  return transaction(db, async conn => {
    requireBootstrap(await account(conn, true), token);
    await replacePassword(conn, hash, 'password-bootstrap');
    return createSession(conn);
  });
}
// Offline cutover of an initialized legacy account. Never replaces a working password.
export async function initializeLegacyPassword(db, password) {
  const hash = await hashPassword(password);
  return transaction(db, async conn => {
    const row = await account(conn, true);
    if (!row?.initialized || row.password_hash) throw new Error('expected initialized account without a password');
    await replacePassword(conn, hash, 'password-migration');
  });
}

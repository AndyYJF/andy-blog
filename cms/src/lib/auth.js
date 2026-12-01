import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import { HttpError, transaction } from './db.js';
import {
  securityConfig,
  randomToken,
  tokenHash,
  unixNow,
  createSession,
  newTotpSecret,
  encryptSecret,
  decryptSecret,
  matchingTotpStep,
} from './security.js';

const transportList = (row) => {
  try {
    return JSON.parse(row.transports);
  } catch {
    return [];
  }
};
async function audit(conn, action, id = null) {
  await conn.query(
    'INSERT INTO cms_audit_log(action,entity_id,created_at) VALUES(?,?,UNIX_TIMESTAMP())',
    [action, id],
  );
}
async function putFlow(conn, kind, challenge, context) {
  const token = randomToken();
  await conn.query(
    'INSERT INTO cms_auth_challenges(flow_hash,challenge,kind,context,expires_at) VALUES(?,?,?,?,?)',
    [tokenHash(token), challenge, kind, JSON.stringify(context), unixNow() + 300],
  );
  return token;
}
async function useFlow(db, token, kind) {
  return transaction(db, async (conn) => {
    const hash = tokenHash(token || ''),
      [[row]] = await conn.query('SELECT * FROM cms_auth_challenges WHERE flow_hash=? FOR UPDATE', [
        hash,
      ]);
    if (!row || row.kind !== kind || row.used || Number(row.expires_at) <= unixNow())
      throw new HttpError(403, '验证流程过期或已使用');
    await conn.query('UPDATE cms_auth_challenges SET used=1 WHERE flow_hash=?', [hash]);
    return { ...row, context: JSON.parse(row.context) };
  });
}
async function account(conn) {
  const [[row]] = await conn.query('SELECT * FROM cms_auth_account WHERE id=1 FOR UPDATE');
  if (!row) throw new HttpError(403, '尚未离线初始化');
  return row;
}
function authorizeBootstrap(row, token) {
  if (
    row.initialized ||
    !row.bootstrap_hash ||
    row.bootstrap_hash !== tokenHash(token || '') ||
    Number(row.bootstrap_expires) <= unixNow()
  )
    throw new HttpError(403, '初始化链接无效或已使用');
}
export async function beginRegistration(
  db,
  { kind = 'bootstrap', bootstrapToken, session, label = 'Passkey' },
) {
  if (!['bootstrap', 'add', 'rebind'].includes(kind)) throw new HttpError(400, '无效注册流程');
  if (typeof label !== 'string' || !label.trim() || label.length > 80)
    throw new HttpError(400, '凭据名称无效');
  return transaction(db, async (conn) => {
    const row = await account(conn);
    if (kind === 'bootstrap') authorizeBootstrap(row, bootstrapToken);
    else if (
      !session ||
      session.scope !== (kind === 'rebind' ? 'rebind' : 'admin') ||
      (kind === 'add' && Number(session.reauth_at) + 300 <= unixNow())
    )
      throw new HttpError(403, '需要有效的近期验证会话');
    const [credentials] = await conn.query(
      'SELECT credential_id,transports FROM cms_auth_credentials',
    );
    const cfg = securityConfig(),
      options = await generateRegistrationOptions({
        rpName: 'Andy CMS',
        rpID: cfg.rpID,
        userName: 'Andy',
        userID: Buffer.from(row.user_handle, 'base64url'),
        attestationType: 'none',
        excludeCredentials: credentials.map((c) => ({
          id: c.credential_id,
          transports: transportList(c),
        })),
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        supportedAlgorithmIDs: [-7, -257],
      });
    const flow = await putFlow(conn, `register:${kind}`, options.challenge, {
      bootstrapHash: kind === 'bootstrap' ? tokenHash(bootstrapToken) : null,
      sessionHash: session?.session_hash ?? null,
      label,
    });
    return { options, flow };
  });
}
export async function finishRegistration(db, { kind = 'bootstrap', flowToken, response, session }) {
  const flow = await useFlow(db, flowToken, `register:${kind}`),
    cfg = securityConfig();
  let verified;
  try {
    verified = await verifyRegistrationResponse({
      response,
      expectedChallenge: flow.challenge,
      expectedOrigin: cfg.origin,
      expectedRPID: cfg.rpID,
      requireUserVerification: true,
    });
  } catch {
    throw new HttpError(403, 'Passkey 验证失败');
  }
  if (!verified.verified) throw new HttpError(403, 'Passkey 验证失败');
  return transaction(db, async (conn) => {
    const row = await account(conn);
    if (kind === 'bootstrap') {
      if (
        row.initialized ||
        row.bootstrap_hash !== flow.context.bootstrapHash ||
        Number(row.bootstrap_expires) <= unixNow()
      )
        throw new HttpError(403, '初始化已失效');
    } else {
      const [[live]] = await conn.query(
        'SELECT * FROM cms_sessions WHERE session_hash=? FOR UPDATE',
        [flow.context.sessionHash],
      );
      if (
        !session ||
        session.session_hash !== flow.context.sessionHash ||
        !live ||
        Number(live.expires_at) <= unixNow() ||
        Number(live.absolute_expires) <= unixNow() ||
        live.scope !== (kind === 'rebind' ? 'rebind' : 'admin') ||
        (kind === 'add' && Number(live.reauth_at) + 300 <= unixNow())
      )
        throw new HttpError(403, '注册会话已失效');
    }
    if (kind === 'rebind') await conn.query('DELETE FROM cms_auth_credentials');
    const info = verified.registrationInfo,
      c = info.credential;
    await conn.query(
      'INSERT INTO cms_auth_credentials(credential_id,public_key,counter,user_handle,label,transports,device_type,backed_up,created_at) VALUES(?,?,?,?,?,?,?,?,UNIX_TIMESTAMP())',
      [
        c.id,
        Buffer.from(c.publicKey),
        c.counter,
        row.user_handle,
        flow.context.label,
        JSON.stringify(c.transports || []),
        info.credentialDeviceType,
        info.credentialBackedUp ? 1 : 0,
      ],
    );
    await conn.query(
      'UPDATE cms_auth_account SET initialized=1,bootstrap_hash=NULL,bootstrap_expires=NULL WHERE id=1',
    );
    if (kind !== 'add') await conn.query('DELETE FROM cms_sessions');
    await audit(conn, `passkey-${kind}`, tokenHash(c.id));
    return kind === 'add' ? { added: true } : await createSession(conn);
  });
}
export async function beginAuthentication(db, { session } = {}) {
  return transaction(db, async (conn) => {
    const row = await account(conn);
    if (!row.initialized) throw new HttpError(403, '尚未初始化');
    const cfg = securityConfig(),
      options = await generateAuthenticationOptions({
        rpID: cfg.rpID,
        userVerification: 'required',
      });
    const flow = await putFlow(conn, session ? 'reauth' : 'login', options.challenge, {
      sessionHash: session?.session_hash ?? null,
    });
    return { options, flow };
  });
}
export async function finishAuthentication(db, { flowToken, response, session }) {
  const flow = await useFlow(db, flowToken, session ? 'reauth' : 'login'),
    cfg = securityConfig();
  return transaction(db, async (conn) => {
    const [[credential]] = await conn.query(
      'SELECT * FROM cms_auth_credentials WHERE credential_id=? FOR UPDATE',
      [response?.id || ''],
    );
    if (!credential) throw new HttpError(403, 'Passkey 验证失败');
    if (response.response?.userHandle && response.response.userHandle !== credential.user_handle)
      throw new HttpError(403, '用户标识不匹配');
    let result;
    try {
      result = await verifyAuthenticationResponse({
        response,
        expectedChallenge: flow.challenge,
        expectedOrigin: cfg.origin,
        expectedRPID: cfg.rpID,
        credential: {
          id: credential.credential_id,
          publicKey: new Uint8Array(credential.public_key),
          counter: Number(credential.counter),
          transports: transportList(credential),
        },
        requireUserVerification: true,
      });
    } catch {
      throw new HttpError(403, 'Passkey 验证失败');
    }
    if (!result.verified) throw new HttpError(403, 'Passkey 验证失败');
    await conn.query(
      'UPDATE cms_auth_credentials SET counter=?,device_type=?,backed_up=? WHERE credential_id=?',
      [
        result.authenticationInfo.newCounter,
        result.authenticationInfo.credentialDeviceType,
        result.authenticationInfo.credentialBackedUp ? 1 : 0,
        credential.credential_id,
      ],
    );
    if (session) {
      if (flow.context.sessionHash !== session.session_hash)
        throw new HttpError(403, '验证会话不匹配');
      const [changed] = await conn.query(
        "UPDATE cms_sessions SET reauth_at=UNIX_TIMESTAMP() WHERE session_hash=? AND scope='admin' AND expires_at>UNIX_TIMESTAMP() AND absolute_expires>UNIX_TIMESTAMP()",
        [session.session_hash],
      );
      if (!changed.affectedRows) throw new HttpError(401, '会话已过期');
      return { reauthenticated: true };
    }
    await audit(conn, 'passkey-login');
    return createSession(conn);
  });
}
export async function deleteCredential(db, id, session) {
  return transaction(db, async (conn) => {
    await account(conn);
    const [[count]] = await conn.query('SELECT COUNT(*) n FROM cms_auth_credentials');
    if (Number(count.n) <= 1) throw new HttpError(422, '不能删除最后一个 passkey');
    const [r] = await conn.query('DELETE FROM cms_auth_credentials WHERE credential_id=?', [id]);
    if (!r.affectedRows) throw new HttpError(404, '凭据不存在');
    await conn.query('DELETE FROM cms_sessions');
    await audit(conn, 'passkey-delete', tokenHash(id));
    return { loggedOut: true };
  });
}
export async function beginTotp(db, session) {
  return transaction(db, async (conn) => {
    await account(conn);
    const secret = newTotpSecret(),
      flow = await putFlow(conn, 'totp-enroll', '', {
        sessionHash: session.session_hash,
        secret: encryptSecret(secret),
      });
    return {
      flow,
      secret,
      uri: `otpauth://totp/Andy%20CMS:Andy?secret=${secret}&issuer=Andy%20CMS&algorithm=SHA1&digits=6&period=30`,
    };
  });
}
export async function finishTotp(db, { flowToken, code, session }) {
  const flow = await useFlow(db, flowToken, 'totp-enroll');
  if (flow.context.sessionHash !== session.session_hash)
    throw new HttpError(403, 'TOTP 流程不匹配');
  const secret = decryptSecret(flow.context.secret),
    step = matchingTotpStep(secret, code, null);
  return transaction(db, async (conn) => {
    await account(conn);
    await conn.query('UPDATE cms_auth_account SET totp_encrypted=?,totp_last_step=? WHERE id=1', [
      flow.context.secret,
      step,
    ]);
    const codes = await rotateRecoveryCodes(conn);
    await audit(conn, 'totp-enabled');
    return { codes };
  });
}
async function rotateRecoveryCodes(conn) {
  const codes = Array.from({ length: 10 }, () => randomToken());
  await conn.query('DELETE FROM cms_recovery_codes');
  for (const code of codes)
    await conn.query('INSERT INTO cms_recovery_codes(code_hash) VALUES(?)', [tokenHash(code)]);
  return codes;
}
export async function newRecoveryCodes(db) {
  return transaction(db, async (conn) => {
    const row = await account(conn);
    if (!row.totp_encrypted) throw new HttpError(422, '先启用 TOTP');
    const codes = await rotateRecoveryCodes(conn);
    await audit(conn, 'recovery-codes-rotated');
    return { codes };
  });
}
export async function recoverSession(db, { code, recoveryCode }) {
  if (typeof recoveryCode !== 'string' || recoveryCode.length > 100)
    throw new HttpError(403, '恢复材料无效');
  return transaction(db, async (conn) => {
    const row = await account(conn);
    if (!row.initialized || !row.totp_encrypted) throw new HttpError(403, '恢复材料无效');
    const [[stored]] = await conn.query(
      'SELECT * FROM cms_recovery_codes WHERE code_hash=? FOR UPDATE',
      [tokenHash(recoveryCode)],
    );
    if (!stored || stored.used_at) throw new HttpError(403, '恢复材料无效');
    const step = matchingTotpStep(decryptSecret(row.totp_encrypted), code, row.totp_last_step);
    await conn.query('UPDATE cms_recovery_codes SET used_at=UNIX_TIMESTAMP() WHERE code_hash=?', [
      stored.code_hash,
    ]);
    await conn.query('UPDATE cms_auth_account SET totp_last_step=? WHERE id=1', [step]);
    await conn.query('DELETE FROM cms_sessions');
    await audit(conn, 'recovery-session-created');
    return createSession(conn, 'rebind');
  });
}

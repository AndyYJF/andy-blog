import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import mysql from 'mysql2/promise';
import {migrateCms} from '../src/lib/migrations.js';
import {initializeLegacyPassword, login, changePassword, bootstrapPassword} from '../src/lib/auth.js';
import {tokenHash, sessionFor} from '../src/lib/security.js';

test('legacy owner migrates once, password change revokes sessions, offline bootstrap is single-use', {
  skip: !process.env.CMS_TEST_DB_CONFIG
}, async t => {
  const config = JSON.parse(await fs.readFile(process.env.CMS_TEST_DB_CONFIG,'utf8'));
  assert.equal(config.host,'127.0.0.1');
  const schema = 'cms_password_' + randomBytes(6).toString('hex');
  const admin = await mysql.createConnection(config);
  await admin.query('CREATE DATABASE ??',[schema]);
  const db = mysql.createPool({...config,database:schema});
  t.after(async()=>{await db.end();await admin.query('DROP DATABASE ??',[schema]);await admin.end();});
  process.env.CMS_ORIGIN='http://localhost:4317';
  const conn=await db.getConnection();
  try {
    await migrateCms(conn);
    await conn.query('ALTER TABLE cms_auth_account DROP COLUMN password_hash');
    await migrateCms(conn);
  } finally { conn.release(); }
  await db.query("INSERT INTO cms_auth_account(id,user_handle,initialized) VALUES(1,'legacy-owner',1)");
  const pass = randomBytes(6).toString('base64url'), replacement=randomBytes(18).toString('base64url');
  await initializeLegacyPassword(db,pass);
  await assert.rejects(initializeLegacyPassword(db,'different-password'));
  const [[row]]=await db.query('SELECT password_hash FROM cms_auth_account WHERE id=1');
  assert.match(row.password_hash,/^scrypt-v1\$[a-f0-9]{32}\$[a-f0-9]{64}$/);
  await assert.rejects(login(db,{password:'incorrect'}),e=>e.status===401);
  const a=await login(db,{password:pass}), b=await login(db,{password:pass});
  const cookie = session => ({get:()=>({value:session.token})});
  const session=await sessionFor(db,cookie(a));
  await assert.rejects(changePassword(db,session,{password:'incorrect',newPassword:replacement}),e=>e.status===401);
  const c=await changePassword(db,session,{password:pass,newPassword:replacement});
  assert.equal((await sessionFor(db,cookie(c))).scope,'admin');
  for(const old of [a,b]) await assert.rejects(sessionFor(db,cookie(old)),e=>e.status===401);
  await assert.rejects(login(db,{password:pass}),e=>e.status===401);
  const token=randomBytes(32).toString('hex');
  await db.query('UPDATE cms_auth_account SET initialized=0,password_hash=NULL,bootstrap_hash=?,bootstrap_expires=UNIX_TIMESTAMP()+900 WHERE id=1',[tokenHash(token)]);
  await assert.rejects(bootstrapPassword(db,{token:'invalid',newPassword:pass}),e=>e.status===403);
  await bootstrapPassword(db,{token,newPassword:pass});
  await assert.rejects(bootstrapPassword(db,{token,newPassword:replacement}),e=>e.status===403);
  await assert.rejects(login(db,{password:replacement}),e=>e.status===401);
  assert.equal((await login(db,{password:pass})).scope,'admin');
});

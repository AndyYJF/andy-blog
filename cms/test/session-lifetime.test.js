import test from 'node:test';
import assert from 'node:assert/strict';
import {ADMIN_SESSION_SECONDS,createSession,sessionFor,setSessionCookie,tokenHash} from '../src/lib/security.js';
const epoch=1791972000;
function fakeConnection(){return {row:null,async query(sql,args){
 if(sql.startsWith('INSERT INTO cms_sessions')){const [session_hash,csrf_token,scope,created_at,expires_at,absolute_expires,reauth_at]=args;this.row={session_hash,csrf_token,scope,created_at,expires_at,absolute_expires,reauth_at};return [{affectedRows:1}];}
 if(sql.startsWith('SELECT'))return [[this.row?.session_hash===args[0]?{...this.row}:undefined]];
 if(sql.startsWith('UPDATE cms_sessions')){assert.equal(args[1],this.row.session_hash);this.row.expires_at=Math.min(this.row.absolute_expires,args[0]);return [{affectedRows:1}];}
 throw Error('Unexpected query');
}};}
function setup(t){let now=epoch;t.mock.method(Date,'now',()=>now*1000);const prior=process.env.CMS_ORIGIN;process.env.CMS_ORIGIN='https://cms.example.com';t.after(()=>{if(prior===undefined)delete process.env.CMS_ORIGIN;else process.env.CMS_ORIGIN=prior;});return time=>{now=time;};}
test('new admin session and hardened cookie share a twelve-hour lifetime',async t=>{
 setup(t);const conn=fakeConnection(),session=await createSession(conn);assert.equal(ADMIN_SESSION_SECONDS,43200);
 assert.equal(conn.row.expires_at,epoch+43200);assert.equal(conn.row.absolute_expires,epoch+43200);assert.equal(conn.row.session_hash,tokenHash(session.token));
 let cookie;setSessionCookie({set:(...args)=>{cookie=args;}},session.token);
 assert.equal(cookie[0],'__Host-cms_session');assert.deepEqual(cookie[2],{path:'/',secure:true,httpOnly:true,sameSite:'strict',maxAge:43200});
});
test('idle session remains valid after one hour and just before twelve hours, then expires',async t=>{
 const time=setup(t),conn=fakeConnection(),session=await createSession(conn),cookies={get:()=>({value:session.token})};
 time(epoch+3600);assert.equal((await sessionFor(conn,cookies)).scope,'admin');assert.equal(conn.row.expires_at,epoch+43200);
 time(epoch+43199);assert.equal((await sessionFor(conn,cookies)).scope,'admin');assert.equal(conn.row.expires_at,epoch+43200);
 time(epoch+43200);await assert.rejects(sessionFor(conn,cookies),e=>e.status===401);
});
test('five-minute sensitive-operation check and ten-minute recovery session stay bounded',async t=>{
 const time=setup(t),conn=fakeConnection(),session=await createSession(conn),cookies={get:()=>({value:session.token})};
 time(epoch+299);assert.equal((await sessionFor(conn,cookies,{recent:true})).scope,'admin');
 time(epoch+300);await assert.rejects(sessionFor(conn,cookies,{recent:true}),e=>e.status===403);
 time(epoch);const rebind=await createSession(conn,'rebind'),recovery={get:()=>({value:rebind.token})};assert.equal(conn.row.expires_at,epoch+600);assert.equal(conn.row.absolute_expires,epoch+600);
 await assert.rejects(sessionFor(conn,recovery),e=>e.status===403);
 time(epoch+599);assert.equal((await sessionFor(conn,recovery,{scope:'rebind'})).scope,'rebind');
 time(epoch+600);await assert.rejects(sessionFor(conn,recovery,{scope:'rebind'}),e=>e.status===401);
});
test('deleted or already expired sessions are not restored by the longer policy',async t=>{
 setup(t);const conn=fakeConnection(),session=await createSession(conn),cookies={get:()=>({value:session.token})};conn.row.expires_at=epoch-1;
 await assert.rejects(sessionFor(conn,cookies),e=>e.status===401);assert.equal(conn.row.expires_at,epoch-1);
 conn.row=null;await assert.rejects(sessionFor(conn,cookies),e=>e.status===401);
});

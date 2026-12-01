import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {sendPublish} from '../src/lib/outbox.js';
const event={event_id:1,change_id:8},secret='isolated-transport-test-secret-000000000';
const internalOrigin='http://andy-blog-cms-rebuild-api-1:9000';
test('explicit Docker origin sends a signed request only to the existing rebuild path',async()=>{
 let seen=false;
 const result=await sendPublish(event,{url:internalOrigin+'/hooks/rebuild',internalOrigin,secret,fetchImpl:async(url,opts)=>{
  seen=true;assert.equal(url.href,internalOrigin+'/hooks/rebuild');assert.equal(opts.redirect,'error');
  assert.equal(opts.headers['X-Signature'],'sha256='+crypto.createHmac('sha256',secret).update(opts.body).digest('hex'));
  assert.deepEqual(JSON.parse(opts.body).cms,{eventId:'1',changeId:'8'});
  return new Response(JSON.stringify({accepted:true,mode:'pending'}),{status:202});
 }});assert(seen);assert.equal(result.mode,'pending');
});
test('internal HTTP requires explicit exact origin and path; public HTTP stays rejected',async()=>{
 for(const options of [
  {url:internalOrigin+'/hooks/rebuild'},
  {url:'http://other-rebuild:9000/hooks/rebuild',internalOrigin},
  {url:internalOrigin+'/other',internalOrigin},
  {url:internalOrigin+'/hooks/rebuild?redirect=1',internalOrigin},
  {url:internalOrigin+'/hooks/rebuild#fragment',internalOrigin},
  {url:'http://example.com:9000/hooks/rebuild',internalOrigin:'http://example.com:9000'},
  {url:'http://user:secret@andy-blog-cms-rebuild-api-1:9000/hooks/rebuild',internalOrigin},
  {url:'http://andy-blog-cms-rebuild-api-1:9001/hooks/rebuild',internalOrigin},
  {url:internalOrigin+'/hooks/rebuild',internalOrigin:internalOrigin+'/hooks/rebuild'},
 ])await assert.rejects(sendPublish(event,{...options,secret,fetchImpl:()=>{throw Error('fetch must not run');}}),/rebuild/);
});
test('HTTPS and loopback remain supported without internal opt-in',async()=>{
 for(const url of ['https://example.com/hooks/rebuild','http://127.0.0.1:9000/hooks/rebuild']){
  assert.equal((await sendPublish(event,{url,secret,fetchImpl:async()=>new Response(JSON.stringify({accepted:true,mode:'dirty'}),{status:202})})).mode,'dirty');
 }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {compareNginxPolicy} from './compare-nginx-policy.js';
import {createPurgePlan,verifyPurgePlan} from './cdn-purge-core.js';
import {collectPreheatUrls} from './generate-cdn-preheat-plan.js';
const exec=promisify(execFile),repo=path.resolve(import.meta.dirname,'..');
const epoch=1791972000;
function row(cid,type='post',extra={}){return {cid,type,title:'文章'+cid,slug:'item-'+cid,text:'<!--markdown-->测试正文',created:epoch-100,modified:epoch-50,status:'publish',password:null,allowComment:'1',allowFeed:'1',order:0,parent:0,authorId:1,template:null,...extra};}
function route(cid,kind='post'){const canonicalPath=kind==='page'?'/about-fixture/':`/posts/item-${cid}/`;return {kind,state:'active',routeId:'item-'+cid,canonicalPath,sourceSlug:'item-'+cid,commentKey:canonicalPath,feedGuid:'urn:fixture:'+cid,legacyPaths:[`/archives/${cid}/`,`/index.php/archives/${cid}/`]};}
test('real sync→legacy→nginx retains aliases on post/page removal and marks terminal404; CDN clears removed canonicals',async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'andy-delete-legacy-'));
 await fs.cp(path.join(repo,'scripts'),path.join(temp,'scripts'),{recursive:true});
 await fs.copyFile(path.join(repo,'package.json'),path.join(temp,'package.json'));
 await fs.symlink(path.join(repo,'node_modules'),path.join(temp,'node_modules'),'junction');
 await fs.mkdir(path.join(temp,'data'));await fs.writeFile(path.join(temp,'data/meta-route-map.json'),'{}');
 const routes={'9004':route(9004),'9005':route(9005),'9006':route(9006,'page')};await fs.writeFile(path.join(temp,'data/route-map.json'),JSON.stringify(routes));
 const snapshot={snapshotEpoch:epoch,contents:[row(9004),row(9005),row(9006,'page')],metas:[],fields:[],relations:[],options:[]};
 const env={...process.env,SNAPSHOT_EPOCH:String(epoch),FIXTURE_PATH:path.join(temp,'fixture.json')};for(const k of Object.keys(env))if(k.startsWith('DB_')||k==='CONTENT_BACKUP_DIR')delete env[k];
 async function generate(){await fs.writeFile(env.FIXTURE_PATH,JSON.stringify(snapshot));for(const [file,...args] of [['sync-typecho.js'],['build-legacy-url-map.js'],['generate-nginx.js','--status','301']])await exec(process.execPath,['scripts/'+file,...args],{cwd:temp,env,maxBuffer:1e7});return {legacy:JSON.parse(await fs.readFile(path.join(temp,'data/legacy-url-map.json'))),nginx:await fs.readFile(path.join(temp,'nginx/release-http.conf'),'utf8')};}
 const before=await generate();assert((await fs.readFile(path.join(temp,'astro/src/content/posts/item-9004.md'),'utf8')).includes('测试正文'));
 snapshot.contents=snapshot.contents.filter(r=>r.cid!==9004);snapshot.contents.find(r=>r.cid===9006).status='draft';
 const after=await generate();assert.equal(await fs.stat(path.join(temp,'astro/src/content/posts/item-9004.md')).catch(e=>e.code),'ENOENT');assert.equal(await fs.stat(path.join(temp,'astro/src/content/pages/item-9006.md')).catch(e=>e.code),'ENOENT');
 assert.equal((await fs.stat(path.join(temp,'astro/src/content/posts/item-9005.md'))).isFile(),true);
 const map=JSON.parse(await fs.readFile(path.join(temp,'data/route-map.json')));assert.equal(map['9004'].state,'tombstone');assert.equal(map['9004'].canonicalPath,routes['9004'].canonicalPath);
 for(const cid of [9004,9006]){const oldEntries=before.legacy.filter(e=>e.cid===cid),newEntries=after.legacy.filter(e=>e.cid===cid);assert.equal(newEntries.length,6);for(const entry of newEntries){const old=oldEntries.find(e=>e.oldPath===entry.oldPath&&e.queryKey===entry.queryKey);assert.equal(entry.targetPath,old.targetPath);assert.equal(entry.action,'redirect');assert.equal(entry.expectedTerminalStatus,404);}}
 assert.equal(compareNginxPolicy(before.nginx,after.nginx).ok,true);assert.equal(before.nginx,after.nginx);
 const plan=createPurgePlan({releaseId:'20261014T120000Z-abcd1234',legacy:after.legacy});verifyPurgePlan(plan,plan.releaseId);assert(plan.urls.includes('https://www.andy-y.cn/posts/item-9004/'));assert(plan.urls.includes('https://www.andy-y.cn/about-fixture/'));
 const site=path.join(temp,'site');await fs.mkdir(path.join(site,'posts/item-9005'),{recursive:true});await fs.writeFile(path.join(site,'posts/item-9005/index.html'),'surviving');await fs.writeFile(path.join(site,'sitemap-0.xml'),'<urlset><url><loc>https://www.andy-y.cn/posts/item-9005/</loc></url></urlset>');
 assert(!collectPreheatUrls(site).includes('https://www.andy-y.cn/posts/item-9004/'));assert(!collectPreheatUrls(site).includes('https://www.andy-y.cn/about-fixture/'));
 const mutated=after.nginx.replace('~^/archives/9004$ "/posts/item-9004/";','');assert.equal(compareNginxPolicy(before.nginx,mutated).ok,false);
});

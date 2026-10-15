import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { migrateCms } from '../src/lib/migrations.js';
import { saveContent, isPublic } from '../src/lib/content.js';
import { requestFormal } from '../src/lib/formal-preview.js';
import { formalBuild } from '../../scripts/lib/cms-formal-build.js';
import { buildI18nMarkdown } from '../../scripts/lib/i18n-select.js';

test('short English summaries remain usable, with title fallback for code-only content', () => {
  const row={cid:990001,type:'post',text:'<!--markdown-->短文',title:'原题',created:1700000000,modified:1700000000};
  const route={routeId:'short',canonicalPath:'/posts/short/',commentKey:'/posts/short/',feedGuid:'urn:short'};
  const entry={sourceCid:row.cid,sourceRevision:1,translationVersionId:1,translationStatus:'current',version:{title:'Short title',body:'Tiny body',summary:'Tiny'}};
  assert.equal(buildI18nMarkdown(entry,row,route,{categories:[],tags:[]}).frontmatter.description,'Tiny');
  entry.version.summary='';entry.version.body='```js\n1\n```';
  assert.equal(buildI18nMarkdown(entry,row,route,{categories:[],tags:[]}).frontmatter.description,'Short title');
});

test('short articles publish and preview without a minimum summary length in isolated MySQL', {skip:process.env.CMS_SHORT_TEST!=='1',timeout:360000}, async () => {
  const config=JSON.parse(await fs.readFile(process.env.CMS_TEST_DB_CONFIG,'utf8'));
  assert.equal(config.host,'127.0.0.1');assert.equal(Number(config.port),33317);
  const name='cms_short_20261014_'+crypto.randomBytes(4).toString('hex');
  assert.match(name,/^cms_short_20261014_[a-f0-9]{8}$/);
  const privateRoot=await fs.mkdtemp(path.join(os.tmpdir(),'andy-cms-short-'));
  await fs.mkdir(path.join(privateRoot,'data'));
  await fs.writeFile(path.join(privateRoot,'data/route-map.json'),'{}\n');
  const original={repo:process.env.CMS_REPOSITORY_ROOT,author:process.env.CMS_COMPAT_AUTHOR_ID};
  process.env.CMS_REPOSITORY_ROOT=privateRoot;process.env.CMS_COMPAT_AUTHOR_ID='1';
  const root=await mysql.createConnection(config);
  await root.query('CREATE DATABASE `'+name+'` CHARACTER SET utf8mb4');await root.end();
  const db=mysql.createPool({...config,database:name,connectionLimit:4,supportBigNumbers:true,bigNumberStrings:true});
  try {
    await migrateCms(db);await db.query("UPDATE cms_runtime_state SET mode='authoring' WHERE id=1");
    await db.query('ALTER TABLE cms_contents AUTO_INCREMENT=990001');
    const short=await saveContent(db,{patch:{title:'短文章',slug:'short-article',text:'<!--markdown-->测试测试',status:'publish'}});
    assert(isPublic(short.row));assert(short.publishQueued);
    const image=await saveContent(db,{patch:{title:'图片文章',slug:'image-only',text:'<!--markdown-->![](/og-default.png)',status:'publish'}});
    const code=await saveContent(db,{patch:{title:'代码文章',slug:'code-only',text:'<!--markdown-->```js\n1\n```',status:'publish'}});
    const protectedPost=await saveContent(db,{patch:{title:'密码文章',slug:'protected-short',text:'<!--markdown-->短文',status:'publish',password:'synthetic-private'}});
    assert(!isPublic(protectedPost.row));assert(!protectedPost.publishQueued);
    const draft=await saveContent(db,{patch:{title:'预览短草稿',slug:'short-draft',text:'<!--markdown-->短文'}});
    assert(!draft.publishQueued);
    await assert.rejects(saveContent(db,{patch:{title:'',slug:'no-title',text:'<!--markdown-->短文',status:'publish'}}),/标题/);
    await assert.rejects(saveContent(db,{patch:{title:'缺少路径',slug:'',text:'<!--markdown-->短文',status:'publish'}}),/slug/);
    const [[count]]=await db.query('SELECT COUNT(*) n FROM cms_publish_outbox');assert.equal(Number(count.n),3);
    let payload;
    const configPreview={endpoint:'http://localhost:4393',origin:'http://localhost:4393',secret:'isolated-short-test-secret-000000000000',fetchImpl:async (url,options)=>{
      payload=JSON.parse(options.body);
      return new Response(JSON.stringify({jobId:crypto.randomUUID(),status:'building',expiresAt:Date.now()+600000}),{status:202});
    }};
    const requested=await requestFormal(db,{cid:draft.row.cid,expectedRevision:draft.revision},configPreview);
    assert.equal(requested.status,'building');assert.equal(payload.cid,draft.row.cid);
    console.log('PASS isolated publish/outbox/privacy/title/slug and short draft formal request');
    if(process.env.CMS_SHORT_BUILD==='1'){
      const repo=fileURLToPath(new URL('../../',import.meta.url));
      const built=await formalBuild(repo,path.join(privateRoot,'formal'),payload);
      for(const [post,expected] of [[short,'测试测试'],[image,'图片文章'],[code,'代码文章'],[draft,'短文']]){
        const routes=JSON.parse(await fs.readFile(path.join(privateRoot,'formal/data/route-map.json')));
        const route=routes[String(post.row.cid)].canonicalPath;
        const html=await fs.readFile(path.join(built.dist,route.slice(1),'index.html'),'utf8');
        assert(html.includes('name="description" content="'+expected+'"'));
        const source=await fs.readFile(path.join(privateRoot,'formal/astro/src/content/posts',routes[String(post.row.cid)].routeId+'.md'),'utf8');
        assert.match(source,new RegExp('description: '+expected));
      }
      const manifest=JSON.parse(await fs.readFile(path.join(privateRoot,'formal/data/route-map.json')));
      assert(!manifest[String(protectedPost.row.cid)]);
      console.log('PASS real Astro build: four-character post, image/code title fallback, two-character draft preview; protected post excluded');
    }
    console.log('Isolated test database retained: '+name+'; no outbox consumer or production writes');
  } finally {
    await db.end();
    for(const [key,value] of [['CMS_REPOSITORY_ROOT',original.repo],['CMS_COMPAT_AUTHOR_ID',original.author]]){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  }
});

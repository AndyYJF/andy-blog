import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { acceptReleaseRoutes, readRouteSeed } from './lib/route-state.js';
import { ensureMetaRouteMap } from './lib/meta-route-allocate.js';

test('a withdrawn taxonomy URL remains reserved', () => {
  const map = {1:{type:'tag',state:'tombstone',routeId:'linux',canonicalPath:'/tag/linux/'}};
  ensureMetaRouteMap(map, [{mid:2,type:'tag',name:'Linux',slug:'linux'}]);
  assert.equal(map[2].canonicalPath, '/tag/linux-2/');
});

test('release route generations advance together, recover and survive rollback', {skip:process.platform==='win32'}, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'blog-route-test-'));
  t.after(() => fs.rm(root, {recursive:true,force:true}));
  const routes = {47:{kind:'post',routeId:'guide',canonicalPath:'/posts/guide/'}};
  const metaRoutes = {1:{type:'tag',routeId:'linux',canonicalPath:'/tag/linux/'}};
  await fs.writeFile(path.join(root,'route-map.json'), JSON.stringify(routes));
  await fs.writeFile(path.join(root,'meta-route-map.json'), JSON.stringify(metaRoutes));
  const first = '20261201T060000Z-00000001', second = '20261201T060001Z-00000002';
  const candidate = async (id, state) => {
    const dir = path.join(root,id);
    await fs.mkdir(dir,{recursive:true});
    await fs.writeFile(path.join(dir,'route-state.json'),JSON.stringify(state));
    return dir;
  };
  const a = await candidate(first,{parent:null,routes,metaRoutes});
  await acceptReleaseRoutes(root,a,{check:true});
  assert.equal((await readRouteSeed(root)).parent,null);
  await acceptReleaseRoutes(root,a);
  const updated = {...routes,82:{kind:'post',routeId:'new',canonicalPath:'/posts/new/'}};
  const b = await candidate(second,{parent:first,routes:updated,metaRoutes});
  await acceptReleaseRoutes(root,b,{recover:true});
  await acceptReleaseRoutes(root,b);
  await acceptReleaseRoutes(root,a,{recover:true});
  assert.equal((await readRouteSeed(root)).parent,second);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root,'route-map.json'))),updated);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root,'meta-route-map.json'))),metaRoutes);
  await assert.rejects(acceptReleaseRoutes(root,a),/different route generation/);
  const bad = await candidate('20261201T060002Z-00000003',{parent:second,routes,metaRoutes});
  await assert.rejects(acceptReleaseRoutes(root,bad,{check:true}),/existing route identity changed/);
  assert.equal((await readRouteSeed(root)).parent,second);
});

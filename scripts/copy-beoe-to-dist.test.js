import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
test('SVG copy permits a graph-free site but fails for referenced missing output',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'cms-beoe-copy-'));await fs.mkdir(path.join(root,'scripts'));await fs.mkdir(path.join(root,'astro/dist'),{recursive:true});await fs.copyFile(new URL('copy-beoe-to-dist.js',import.meta.url),path.join(root,'scripts/copy-beoe-to-dist.js'));await fs.writeFile(path.join(root,'package.json'),'{"type":"module"}');await fs.writeFile(path.join(root,'astro/dist/index.html'),'<p>No chart</p>');const run=()=>spawnSync(process.execPath,[path.join(root,'scripts/copy-beoe-to-dist.js')],{encoding:'utf8'});assert.equal(run().status,0);
 await fs.writeFile(path.join(root,'astro/dist/index.html'),'<img src="/beoe/fixture.svg"/>');assert.equal(run().status,65);await fs.mkdir(path.join(root,'astro/public/beoe'),{recursive:true});await fs.writeFile(path.join(root,'astro/public/beoe/fixture.svg'),'<svg/>');assert.equal(run().status,0);assert.equal(await fs.readFile(path.join(root,'astro/dist/beoe/fixture.svg'),'utf8'),'<svg/>');
});

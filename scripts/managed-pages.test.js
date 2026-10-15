import test from 'node:test';
import assert from 'node:assert/strict';
import { managedPageBaseline } from './lib/managed-pages-baseline.js';
import { validateManagedPage, readManagedPage, managedPageKind, leadParts } from './lib/managed-pages.js';
test('managed page configuration preserves bilingual live baseline and empty friend list',()=>{
  for(const kind of ['about','friends'])assert.equal(validateManagedPage(managedPageBaseline[kind],kind),managedPageBaseline[kind]);
  const empty=structuredClone(managedPageBaseline.friends);empty.friends=[];assert.doesNotThrow(()=>validateManagedPage(empty,'friends'));
  const config=readManagedPage([],'about');config.copy.zh.intro='编辑';assert.notEqual(config.copy.zh.intro,managedPageBaseline.about.copy.zh.intro);
  assert.equal(managedPageKind({canonicalPath:'/about/'},{type:'post'}),null);assert.equal(managedPageKind({canonicalPath:'/about/'},{type:'page'}),'about');
});
test('unsafe public URLs and malformed data cannot enter the page configuration',()=>{
  for(const url of ['javascript:alert(1)','//evil.invalid/','https://user:password@example.invalid/','/\\evil.invalid/','https://example.invalid/\n']){
    const f=structuredClone(managedPageBaseline.friends);f.friends[0].url=url;assert.throws(()=>validateManagedPage(f,'friends'),/页面配置/);
  }
  const about=structuredClone(managedPageBaseline.about);about.copy.zh.lead='[点我](javascript:alert)';assert.throws(()=>validateManagedPage(about,'about'));
  assert.throws(()=>readManagedPage([{name:'page_config',type:'str',str_value:'{'}],'about'),/JSON/);
  assert.throws(()=>validateManagedPage(managedPageBaseline.about,'friends'),/页面配置/);
});
test('lead parser returns text and validated links, leaving HTML as plain text',()=>{
  const parts=leadParts('<img src=x onerror=alert(1)> [安全](https://example.invalid/)');
  assert.equal(parts[0].text,'<img src=x onerror=alert(1)> ');assert.deepEqual(parts[1],{text:'安全',href:'https://example.invalid/'});
});

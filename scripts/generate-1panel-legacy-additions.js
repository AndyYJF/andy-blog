import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Generate only missing legacy map entries from the published policy. Existing
// vhost locations/security/state remain byte-identical. Never remove or retarget
// a key during an automatic content release.
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const args=Object.fromEntries(process.argv.slice(2).reduce((items,arg,i,list)=>{
  if(arg.startsWith('--'))items.push([arg.slice(2),list[i+1]]);return items;
},[]));
for(const key of ['current','out','policy'])if(!args[key]||!path.isAbsolute(args[key]))throw Error('absolute --'+key+' required');
const current=fs.readFileSync(args.current,'utf8'),generated=fs.readFileSync(args.policy,'utf8');
const status=generated.match(/^# redirect status: (301|302)$/m)?.[1];
if(!status||!current.includes('return '+status+' https://www.andy-y.cn$legacy_target;'))throw Error('redirect status drift');
let candidate=current;const added=[];
for(const name of ['legacy_target','legacy_query_target','legacy_not_found','legacy_gone','legacy_query_not_found','legacy_query_gone']){
 const pattern=new RegExp('map [^\\n]+ \\$'+name+' \\{\\n([\\s\\S]*?)\\n\\}');
 const before=candidate.match(pattern),after=generated.match(pattern);if(!before||!after)throw Error('missing map '+name);
 const parse=body=>new Map(body.split('\n').map(line=>line.trim()).filter(Boolean).map(line=>{const hit=line.match(/^(\S+)\s+(.+);$/);if(!hit)throw Error('bad map entry');return [hit[1],hit[2]];}));
 const existing=parse(before[1]),wanted=parse(after[1]);
 for(const [key,value] of existing)if(wanted.get(key)!==value)throw Error('removed or retargeted '+name+' '+key);
 const lines=[];for(const [key,value] of wanted)if(!existing.has(key)){lines.push('  '+key+' '+value+';');added.push({map:name,key,value});}
 if(lines.length)candidate=candidate.replace(before[0],before[0].replace('\n}', '\n'+lines.join('\n')+'\n}'));
}
let restored=candidate;for(const entry of added)restored=restored.replace('  '+entry.key+' '+entry.value+';\n','');
if(restored!==current)throw Error('unexpected vhost drift');
fs.mkdirSync(path.dirname(args.out),{recursive:true});fs.writeFileSync(args.out,candidate);
console.log(JSON.stringify({generated:true,added,status:Number(status),otherVhostBytesUnchanged:true}));

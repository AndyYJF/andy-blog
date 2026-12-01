import { managedPageBaseline } from './managed-pages-baseline.js';
export const MANAGED_PAGE_FIELD = 'page_config';
export function managedPageKind(route, row) {
  if (row?.type !== 'page') return null;
  return ({ '/about/': 'about', '/friends/': 'friends' })[route?.canonicalPath] || null;
}
const invalid = message => { throw new Error('页面配置：' + message); };
function record(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(label + '须为对象');
  if (Object.keys(value).some(k => !keys.includes(k))) invalid(label + '含未知字段');
}
function text(value, label, max = 2000, required = false) {
  if (typeof value !== 'string' || value.includes('\0') || [...value].length > max || (required && !value.trim())) invalid(label + '为空或超长');
}
function link(value, label, { optional = false, email = false } = {}) {
  text(value, label, 2000, !optional);
  if (optional && !value) return;
  if (email) { if (!/^mailto:[^\s@?<>]+@[^\s@?<>]+$/.test(value)) invalid(label + '须为 mailto 邮箱'); return; }
  if (value.startsWith('/') && !value.startsWith('//') && !/[\\\s\u0000-\u001f]/.test(value)) return;
  let u;try { u = new URL(value); } catch { invalid(label + '须为 http(s) 或站内路径'); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || /[\\\s\u0000-\u001f]/.test(value)) invalid(label + '链接无效');
}
function items(value, label, max) { if (!Array.isArray(value) || value.length > max) invalid(label + '数量超限'); }
export function validateManagedPage(value, kind) {
  record(value, kind === 'about' ? ['version', 'kind', 'copy', 'contacts'] : ['version', 'kind', 'copy', 'friends'], '根节点');
  if (!['about', 'friends'].includes(kind) || value.version !== 1 || value.kind !== kind) invalid('版本或类型不匹配');
  record(value.copy, ['zh', 'en'], '中英文');
  for (const lang of ['zh', 'en']) {
    const copy = value.copy[lang];
    if (kind === 'about') {
      const keys = ['lead','intro','blog','elsewhere','timeline','setup','thisSite','timelineItems','setupItems','siteP1','siteP2'];
      record(copy, keys, lang);
      for (const key of keys.filter(k=>!k.endsWith('Items'))) text(copy[key], key, key==='lead'||key==='intro'||key==='blog'||key.startsWith('site')?4000:100);
      for (const match of copy.lead.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)) link(match[2], '介绍链接');
      items(copy.timelineItems,'时间线',100);
      for(const row of copy.timelineItems){if(!Array.isArray(row)||row.length!==2)invalid('时间线须含日期和内容');text(row[0],'日期',40);text(row[1],'时间线内容',2000);}
      items(copy.setupItems,'装备清单',100);
      for(const row of copy.setupItems){if(!Array.isArray(row)||row.length!==5)invalid('装备须含五项');for(const x of row)text(x,'装备',2000);link(row[3],'装备链接',{optional:true});}
    } else {
      record(copy,['title','intro','empty'],lang);text(copy.title,'标题',200,true);text(copy.intro,'介绍',2000);text(copy.empty,'空列表说明',2000);
    }
  }
  if (kind === 'about') {
    record(value.contacts,['email','github','telegram','peer'],'社交链接');
    for(const key of ['email','github','telegram','peer']){const c=value.contacts[key];record(c,['href','label','handle'],key);link(c.href,key,{email:key==='email'});text(c.label,'社交名称',100,true);text(c.handle,'社交显示文字',200);}
  } else {
    items(value.friends,'友链',200);
    for(const f of value.friends){record(f,['title','url','image','description','color'],'友链');text(f.title,'友链名称',200,true);link(f.url,'友链地址');if(f.image!==undefined)link(f.image,'头像',{optional:true});if(f.description!==undefined)text(f.description,'友链描述',1000);if(f.color!==undefined)text(f.color,'历史颜色',100);}
  }
  if(JSON.stringify(value).length>180000)invalid('配置过大');
  return value;
}
export function readManagedPage(fields, kind, { fallback = true } = {}) {
  const field = fields?.find(f=>f.name===MANAGED_PAGE_FIELD);
  if (!field) return fallback ? structuredClone(managedPageBaseline[kind]) : null;
  if(field.type!=='str')invalid('自定义字段须为字符串');
  let value;try{value=JSON.parse(field.str_value);}catch{invalid('不是有效 JSON');}
  return validateManagedPage(value,kind);
}
export function leadParts(lead) {
  const parts=[];let cursor=0;
  for(const m of lead.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)){if(m.index>cursor)parts.push({text:lead.slice(cursor,m.index)});link(m[2],'介绍链接');parts.push({text:m[1],href:m[2]});cursor=m.index+m[0].length;}
  if(cursor<lead.length)parts.push({text:lead.slice(cursor)});return parts;
}

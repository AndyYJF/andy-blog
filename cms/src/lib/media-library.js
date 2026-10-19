import { HttpError } from './db.js';

// Decode primitive PHP serialization only; never instantiate legacy PHP objects.
function attachmentMetadata(raw) {
  const bytes = Buffer.from(String(raw || ''), 'utf8');
  if (!bytes.length || bytes.length > 262144) throw new Error('Invalid attachment metadata');
  let offset = 0, nodes = 0;
  const take = expected => { if (bytes.subarray(offset,offset+expected.length).toString() !== expected) throw new Error('Invalid metadata token'); offset += expected.length; };
  const number = delimiter => { const end=bytes.indexOf(delimiter,offset); if(end<0)throw new Error('Unterminated metadata');const text=bytes.subarray(offset,end).toString();if(!/^-?\d+$/.test(text))throw new Error('Invalid metadata length');offset=end+1;const value=Number(text);if(!Number.isSafeInteger(value))throw new Error('Metadata integer overflow');return value; };
  function value(depth=0) {
    if (++nodes > 512 || depth > 6) throw new Error('Metadata nesting limit');
    const type=String.fromCharCode(bytes[offset++]);
    if(type==='N'){take(';');return null;}
    take(':');
    if(type==='i')return number(';');
    if(type==='b'){const n=number(';');if(n!==0&&n!==1)throw new Error('Invalid boolean');return !!n;}
    if(type==='s'){
      const size=number(':');if(size<0||size>bytes.length-offset-3)throw new Error('Invalid string length');take('"');
      const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(offset,offset+size));offset+=size;take('";');return text;
    }
    if(type==='a'){
      const count=number(':');if(count<0||count>128)throw new Error('Metadata array limit');take('{');const object=Object.create(null);
      for(let i=0;i<count;i++){const key=value(depth+1);if(!['string','number'].includes(typeof key)||Object.hasOwn(object,key))throw new Error('Invalid metadata key');object[key]=value(depth+1);}take('}');return object;
    }
    throw new Error('Unsupported attachment metadata');
  }
  const result=value();if(offset!==bytes.length||!result||typeof result!=='object')throw new Error('Invalid metadata trailing data');return result;
}
function safeUrl(raw, origin) {
  if(typeof raw!=='string'||!raw||!(/^https?:\/\//i.test(raw)||raw.startsWith('/'))||raw.length>4096||/[\u0000-\u001f\\]/u.test(raw)||raw.startsWith('//'))return null;
  if(raw.startsWith('/')&&(!raw.startsWith('/usr/uploads/')||raw.split('/').some(s=>{try{return ['.','..'].includes(decodeURIComponent(s));}catch{return true;}})))return null;
  try{const url=new URL(raw,origin);if(!['https:','http:'].includes(url.protocol)||url.username||url.password)return null;return url.href;}catch{return null;}
}
export async function listMedia(db, { q='', source='all', beforeCreated, beforeSource, beforeId } = {}, { origin } = {}) {
  q=String(q).trim();if(q.length>200||!['all','upload','legacy'].includes(source))throw new HttpError(400,'媒体筛选无效');
  const where=[],values=[];
  if(source!=='all'){where.push('source=?');values.push(source);}
  if(q){where.push('(LOCATE(?,title)>0 OR LOCATE(?,url)>0 OR CAST(id AS CHAR)=?)');values.push(q,q,q);}
  if(beforeCreated!==undefined||beforeSource!==undefined||beforeId!==undefined){
    const time=Number(beforeCreated),id=String(beforeId);
    if(!Number.isSafeInteger(time)||time<0||!['upload','legacy'].includes(beforeSource)||!/^\d{1,20}$/.test(id)||BigInt(id)<1n||BigInt(id)>18446744073709551615n)throw new HttpError(400,'媒体分页游标无效');
    where.push('(created<? OR (created=? AND (source<? OR (source=? AND id<?))))');values.push(time,time,beforeSource,beforeSource,id);
  }
  const [rows]=await db.query(`SELECT * FROM (
    SELECT 'upload' source,media_id id,created_at created,CONVERT(url USING utf8mb4) COLLATE utf8mb4_bin title,CONVERT(url USING utf8mb4) COLLATE utf8mb4_bin url,NULL metadata,mime,width,height FROM cms_media
    UNION ALL SELECT 'legacy' source,cid id,COALESCE(created,0) created,CONVERT(COALESCE(title,'') USING utf8mb4) COLLATE utf8mb4_bin title,CONVERT(COALESCE(text,'') USING utf8mb4) COLLATE utf8mb4_bin url,text metadata,NULL mime,NULL width,NULL height FROM cms_contents WHERE type='attachment'
  ) library ${where.length?'WHERE '+where.join(' AND '):''} ORDER BY created DESC,source DESC,id DESC LIMIT 41`,values);
  const items=rows.slice(0,40).map(row=>{
    let url=safeUrl(row.url,origin),mime=row.mime,width=row.width,height=row.height,title=String(row.title||'');
    if(row.source==='legacy')try{const metadata=attachmentMetadata(row.metadata);url=safeUrl(metadata.path,origin);mime=metadata.mime;width=metadata.width;height=metadata.height;title=title||metadata.name||'旧附件';}catch{url=null;}
    else try{title=decodeURIComponent(new URL(url).pathname.split('/').at(-1))||'图片';}catch{title='图片';}
    const isImage=!!url&&/^image\/(jpeg|png|webp|gif|avif)$/i.test(String(mime||''));
    return {source:row.source,id:String(row.id),created:Number(row.created),title,url,mime:mime||null,isImage,
      ...(Number.isSafeInteger(Number(width))&&Number(width)>0?{width:Number(width)}:{}),
      ...(Number.isSafeInteger(Number(height))&&Number(height)>0?{height:Number(height)}:{})};
  });
  const last=rows[39];return {items,next:rows.length>40?{beforeCreated:Number(last.created),beforeSource:last.source,beforeId:String(last.id)}:null};
}

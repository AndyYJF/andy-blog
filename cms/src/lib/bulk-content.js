import { transaction, requireAuthoring, HttpError } from './db.js';
import { readContent, saveContent, deleteContent, numericId, revisionMatches } from './content.js';

export async function bulkContent(db, { kind, items, action, status }, options = {}) {
  if (!['post','page'].includes(kind) || !Array.isArray(items) || !items.length || items.length > 100)
    throw new HttpError(400,'每次请选择 1 至 100 篇同类内容');
  if (!['delete','status'].includes(action) || (action === 'status' && !['publish','private','waiting','hidden'].includes(status)))
    throw new HttpError(400,'批量操作无效');
  const ids=items.map(item=>numericId(item.cid));
  if(new Set(ids).size!==ids.length)throw new HttpError(400,'稿件编号重复');
  return transaction(db,async conn=>{
    await requireAuthoring(conn,{exclusive:true});
    const selected=[];
    for(const item of [...items].sort((a,b)=>Number(a.cid)-Number(b.cid))){
      const content=await readContent(conn,item.cid,{lock:true});revisionMatches(content.revision,item.expectedRevision);
      if((kind==='page'?!['page','page_draft'].includes(content.row.type):!['post','post_draft'].includes(content.row.type))||Number(content.row.parent||0)!==0||content.fields.some(f=>f.name==='content_kind'&&String(f.str_value).trim()==='moment'))
        throw new HttpError(422,'请仅选择当前入口的独立稿件');
      selected.push(content);
    }
    const scope={getConnection:async()=>({query:(...args)=>conn.query(...args),beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{}})},results=[];
    for(const content of selected)results.push(action==='delete'
      ? await deleteContent(scope,content.row.cid,content.revision)
      : await saveContent(scope,{cid:content.row.cid,expectedRevision:content.revision,patch:{status}},options));
    return {affectedCount:results.length,items:results.map(result=>({cid:result.cid||result.row.cid,revision:result.revision}))};
  });
}

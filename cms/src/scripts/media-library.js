const escape = value => String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function openMediaLibrary({api,choose,announce,imagesOnly=false}) {
  const node=document.createElement('dialog');node.className='media-library';
  node.innerHTML='<header class="toolbar"><h2>已有图片与旧附件</h2><button type="button" data-close>关闭</button></header><form class="media-search"><label>名称、地址或编号<input name="q" maxlength="200" type="search"/></label><label>来源<select name="source"><option value="all">全部</option><option value="upload">图床上传记录</option><option value="legacy">旧 Typecho 附件</option></select></label><button>查找</button></form><p class="status" role="status"></p><div class="media-library-items"></div><button type="button" data-more hidden>加载更多</button><p>这里复用已有地址，不移动或删除文件。</p>';
  let cursor,request,generation=0;
  node.addEventListener('close',()=>{request?.abort();node.remove();},{once:true});
  node.querySelector('[data-close]').addEventListener('click',()=>node.close());
  const search=node.querySelector('form'),status=node.querySelector('[role=status]'),holder=node.querySelector('.media-library-items'),more=node.querySelector('[data-more]');
  async function load(append=false){
    request?.abort();const id=++generation;request=new AbortController();
    const query=new URLSearchParams(new FormData(search));if(append&&cursor)for(const [k,v]of Object.entries(cursor))query.set(k,String(v));more.disabled=true;status.textContent='正在读取…';
    try{
      const result=await api('media/list?'+query,undefined,{signal:request.signal});if(id!==generation||!node.open)return;
      if(!append)holder.replaceChildren();
      for(const item of result.items){const card=document.createElement('article');card.className='media-library-item';
        card.innerHTML=(item.isImage?'<img loading="lazy" src="'+escape(item.url)+'" alt=""/>':'')+'<strong>'+escape(item.title)+'</strong><small>'+escape(item.source==='legacy'?'旧附件':'图床上传')+' #'+escape(item.id)+'</small>';
        if(item.url){const link=document.createElement('a');link.href=item.url;link.target='_blank';link.rel='noopener noreferrer';link.textContent='打开文件';const copy=document.createElement('button');copy.type='button';copy.textContent='复制地址';copy.addEventListener('click',()=>navigator.clipboard.writeText(item.url).then(()=>announce('地址已复制')).catch(e=>announce(e.message)));
          const insert=document.createElement('button');insert.type='button';insert.textContent='选择';insert.disabled=imagesOnly&&!item.isImage;
          insert.addEventListener('click',()=>{try{choose(item);node.close();}catch(error){announce(error.message);}});const actions=document.createElement('div');actions.className='toolbar';actions.append(link,copy,insert);card.append(actions);
        }else{const warning=document.createElement('p');warning.textContent='旧附件元数据无法识别，原记录保留。';card.append(warning);}holder.append(card);
      }
      cursor=result.next;more.hidden=!cursor;status.textContent=holder.children.length?'已显示 '+holder.children.length+' 项':'没有找到媒体记录';
    }catch(error){if(error.name!=='AbortError'&&id===generation){status.textContent='读取失败，可重新查找';announce(error.message);}}finally{if(id===generation)more.disabled=false;}
  }
  search.addEventListener('submit',event=>{event.preventDefault();load();});more.addEventListener('click',()=>load(true));
  document.body.append(node);node.showModal();load();return node;
}

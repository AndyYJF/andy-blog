import { openMediaLibrary } from './media-library.js';
const topicsOf = (value) => value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
const publicUrl = (path) => new URL(path, 'https://www.andy-y.cn').href;
export async function mountMoments({ root, api, announce, setDirty, setSaving }) {
  let editing, images = [], token = crypto.randomUUID(), pending, cursor, query = '', dirty = false, uploading = false, autosave, epoch = 0;
  root.innerHTML = `<section class="moment-workspace"><header class="moment-heading"><div><h1>闲话</h1><p>随手写几句，最多九张图片。</p></div><button id="moment-new">新建闲话</button></header><section class="moment-composer"><textarea id="moment-text" rows="6" placeholder="现在想说什么？"></textarea><div id="moment-images" class="moment-images"></div><div class="moment-image-input"><label>图片链接<input id="moment-image-url" type="url" placeholder="https://…"/></label><button id="moment-add-image">添加图片</button><button id="moment-library">已有图片</button><label class="upload-label">上传图片<input id="moment-upload" type="file" accept="image/jpeg,image/png,image/webp" multiple/></label></div><details id="moment-options"><summary>话题和评论设置</summary><label>话题<input id="moment-topics" placeholder="逗号分隔，单个话题最多32字"/></label><label><input id="moment-comment" type="checkbox" checked/>允许评论</label><p id="moment-date" class="status"></p></details><div class="toolbar"><button id="moment-draft">保存草稿</button><button id="moment-publish" class="primary">发布闲话</button><span id="moment-status" class="status" role="status"></span></div><small>草稿停止输入3秒后自动保存；公开闲话手动保存。保存成功后需等待网站重建。</small><details id="moment-updates"><summary>网站更新记录</summary><p class="status">最近十次全站更新。请求发送后仍需等待构建完成。</p><div class="toolbar"><button id="moment-updates-refresh">刷新状态</button><a id="moment-build-status" target="_blank" rel="noopener noreferrer" hidden>查看构建进度</a></div><ol id="moment-update-list" class="moment-update-list"></ol></details></section><section class="moment-history"><div class="moment-search"><label>查找闲话<input id="moment-search" placeholder="内容或编号"/></label><button id="moment-search-button">查找</button></div><ol id="moment-list"></ol><button id="moment-more" hidden>加载更多</button></section></section>`;
  const find = (id) => root.querySelector('#' + id), message = (text) => { find('moment-status').textContent = text; };

  let updateTimer;
  async function refreshUpdates() {
    const state = await api('publish/status'), list = find('moment-update-list'); list.replaceChildren();
    const labels = { pending: '等待发送', sending: '正在发送', sent: '重建请求已发送', failed: '发送失败，可重试' };
    for (const event of state.events.slice(0, 10)) {
      const item = document.createElement('li'), label = document.createElement('span'), time = document.createElement('small');
      label.textContent = event.status === 'pending' && event.last_error ? '等待自动重试' : labels[event.status] || '等待处理';
      time.textContent = new Date(Number(event.updated_at) * 1000).toLocaleString('zh-CN'); item.append(label, time);
      if (event.status === 'failed') {
        const retry = document.createElement('button'); retry.textContent = '重试更新'; retry.dataset.eventId = event.event_id;
        retry.addEventListener('click', async () => { retry.disabled = true; try { await api('publish/retry', { eventId: event.event_id }); message('更新请求已安排重试'); await refreshUpdates(); } catch (error) { announce(error.message); retry.disabled = false; } });
        item.append(retry);
      }
      list.append(item);
    }
    if (!state.events.length) list.innerHTML = '<li class="status">还没有网站更新请求。</li>';
    const link = find('moment-build-status'); link.hidden = !state.statusUrl;
    if (state.statusUrl) link.href = state.statusUrl;
    clearTimeout(updateTimer);
    if (find('moment-updates').open && state.events.some((event) => ['pending','sending'].includes(event.status))) updateTimer = setTimeout(() => refreshUpdates().catch((error) => announce(error.message)), 4000);
  }
  function busy(value) {
    for (const id of ['moment-draft','moment-publish','moment-new','moment-upload','moment-library','moment-add-image']) find(id).disabled = value;
  }
  function change() {
    epoch++; dirty = true; setDirty(true); clearTimeout(autosave); message('未保存');
    if (!editing || editing.status === 'draft') autosave = setTimeout(() => save('draft', true).catch((e) => message('自动保存暂停：' + e.message)), 3000);
  }
  function renderImages() {
    const holder = find('moment-images'); holder.replaceChildren();
    images.forEach((image, index) => {
      const card = document.createElement('figure'), img = document.createElement('img'), caption = document.createElement('input'), remove = document.createElement('button');
      img.src = image.src || image.url; img.alt = image.alt || ''; img.loading = 'lazy';
      caption.value = image.alt || ''; caption.placeholder = '图片说明'; caption.maxLength = 120; caption.setAttribute('aria-label', '图片说明');
      caption.addEventListener('input', () => { image.alt = caption.value; change(); });
      remove.textContent = '移除'; remove.addEventListener('click', () => { images.splice(index, 1); renderImages(); change(); });
      const actions = document.createElement('div');actions.className='moment-image-actions';
      for (const [delta,label] of [[-1,'前移'],[1,'后移']]) {
        const move=document.createElement('button');move.type='button';move.textContent=label;move.setAttribute('aria-label',label+'图片');move.disabled=index+delta<0||index+delta>=images.length;
        move.addEventListener('click',()=>{const next=index+delta;if(next<0||next>=images.length)return;[images[index],images[next]]=[images[next],images[index]];renderImages();change();});actions.append(move);
      }
      actions.append(remove);card.append(img, caption, actions); holder.append(card);
    });
  }
  function addUrl() {
    const src = find('moment-image-url').value.trim(); if (!src) return;
    if (images.length >= 9) throw new Error('最多九张图片');
    const url = new URL(src); if (!['https:','http:'].includes(url.protocol) || url.username || url.password) throw new Error('请输入完整 http(s) 图片链接');
    images.push({ src: url.href, alt: '' }); find('moment-image-url').value = ''; renderImages(); change();
  }
  function reset() {
    clearTimeout(autosave); editing = null; images = []; token = crypto.randomUUID(); dirty = false; setDirty(false);
    find('moment-text').value = ''; find('moment-topics').value = ''; find('moment-image-url').value = ''; find('moment-comment').checked = true;
    find('moment-date').textContent = ''; find('moment-draft').textContent = '保存草稿'; find('moment-publish').textContent = '发布闲话'; renderImages(); message('新草稿');
  }
  async function save(status, automatic = false) {
    if (pending || uploading) { if (automatic) return; throw new Error('请等待当前保存或图片上传完成'); }
    if (automatic && (!dirty || (editing && editing.status !== 'draft'))) return;
    if (!automatic && status === 'draft' && editing?.status === 'publish' && !confirm('转为草稿会从网站撤回这条闲话。继续？')) return;
    addUrl(); clearTimeout(autosave);
    const text = find('moment-text').value.trim(); if (!text && !images.length) { if (automatic) return; throw new Error('请输入文字或添加图片'); }
    const payload = { cid: editing?.cid, expectedRevision: editing?.revision, clientToken: token, text, status, images: structuredClone(images), topics: topicsOf(find('moment-topics').value), allowComment: find('moment-comment').checked };
    const savedEpoch = epoch;
    busy(true); message(status === 'draft' ? '正在保存草稿…' : '正在提交…');
    const task = api('moment/save', payload); pending = task; setSaving(task);
    try {
      const result = await task; editing = result; dirty = epoch !== savedEpoch; setDirty(dirty);
      find('moment-draft').textContent = result.status === 'publish' ? '撤回为草稿' : '保存草稿'; find('moment-publish').textContent = result.status === 'publish' ? '保存修改' : '发布闲话';
      find('moment-date').textContent = `#${result.cid} · ${new Date(result.created * 1000).toLocaleString('zh-CN')} · 版本 ${result.revision}`;
      message(dirty ? '上次输入已保存，新输入待保存' : result.noop ? '内容未变，无需重建' : result.publishQueued ? '已保存，网站更新已入队' : '草稿已保存');
      await loadList(true);
      if (result.publishQueued) { find('moment-updates').open = true; await refreshUpdates(); }
    } catch (error) { message('保存失败，当前输入已保留：' + error.message); throw error; }
    finally { pending = null; setSaving(null); busy(false); if (dirty && editing?.status === 'draft') { clearTimeout(autosave); autosave = setTimeout(() => save('draft', true).catch((e) => message('自动保存暂停：' + e.message)), 3000); } }
  }
  function mayLeave() { return !dirty || confirm('当前闲话尚未保存，确定切换？'); }
  async function edit(cid) {
    if (pending || uploading || !mayLeave()) return;
    clearTimeout(autosave); const item = await api('moment/get?cid=' + cid); editing = item; token = crypto.randomUUID(); images = structuredClone(item.images);
    find('moment-text').value = item.text; find('moment-topics').value = item.topics.join(', '); find('moment-comment').checked = item.allowComment; find('moment-image-url').value = '';
    find('moment-options').open = true; find('moment-date').textContent = `#${item.cid} · ${new Date(item.created * 1000).toLocaleString('zh-CN')} · 版本 ${item.revision}`;
    find('moment-draft').textContent = item.status === 'publish' ? '撤回为草稿' : '保存草稿'; find('moment-publish').textContent = item.status === 'publish' ? '保存修改' : '发布闲话';
    dirty = false; setDirty(false); renderImages(); message('正在编辑 #' + cid); find('moment-text').focus();
  }
  async function loadList(resetList = false) {
    const params = new URLSearchParams({ q: query });
    if (!resetList && cursor) { params.set('beforeCreated', cursor.beforeCreated); params.set('beforeCid', cursor.beforeCid); }
    const result = await api('moment/list?' + params); if (resetList) find('moment-list').replaceChildren();
    for (const item of result.items) {
      const li = document.createElement('li'), title = document.createElement('p'), meta = document.createElement('small'), actions = document.createElement('div');
      title.textContent = (item.text || '（图片动态）').slice(0, 100); meta.textContent = `#${item.cid} · ${item.status === 'publish' ? '公开' : '草稿'} · ${new Date(item.created * 1000).toLocaleString('zh-CN')}`;
      const button = (text, fn) => { const b = document.createElement('button'); b.textContent = text; b.addEventListener('click', () => fn().catch((e) => announce(e.message))); return b; };
      actions.append(button('编辑', () => edit(item.cid)), button('复制链接', async () => { await navigator.clipboard.writeText(publicUrl(item.publicPath)); announce('前台链接已复制'); }), button('删除', async () => {
        if (pending || uploading || !confirm(`确认删除闲话 #${item.cid}？`)) return;
        if (editing?.cid === item.cid && !mayLeave()) return;
        await api('moment/delete', { cid: item.cid, expectedRevision: item.revision, confirm: 'delete' }); if (editing?.cid === item.cid) reset(); await loadList(true); announce('闲话已删除；公开内容撤回将进入重建队列');
      }));
      if (item.status === 'publish') { const link = document.createElement('a'); link.href = publicUrl(item.publicPath); link.textContent = '前台地址'; link.target = '_blank'; link.rel = 'noopener noreferrer'; actions.append(link); }
      li.append(title, meta, actions); find('moment-list').append(li);
    }
    if (resetList && !result.items.length) find('moment-list').innerHTML = '<li class="status">还没有符合条件的闲话。</li>';
    cursor = result.next; find('moment-more').hidden = !cursor;
  }
  const action = (id, event, handler) => find(id).addEventListener(event, async (e) => { try { await handler(e); } catch (error) { announce(error.message); } });
  for (const id of ['moment-text','moment-topics','moment-comment','moment-image-url']) action(id, id === 'moment-comment' ? 'change' : 'input', change);
  action('moment-updates-refresh','click', refreshUpdates);
  action('moment-updates','toggle', () => { if (find('moment-updates').open) return refreshUpdates(); clearTimeout(updateTimer); });
  action('moment-new','click', () => { if (!pending && !uploading && mayLeave()) reset(); });
  action('moment-add-image','click', addUrl);
  action('moment-image-url','keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); addUrl(); } });
  action('moment-draft','click', () => save('draft')); action('moment-publish','click', () => save('publish'));
  action('moment-search-button','click', async () => { query = find('moment-search').value.trim(); await loadList(true); });
  action('moment-search','keydown', async (event) => { if (event.key === 'Enter') { event.preventDefault(); query = find('moment-search').value.trim(); await loadList(true); } });
  action('moment-more','click', () => loadList());
  action('moment-library','click', () => {
    const originalToken=token;
    openMediaLibrary({api,announce,imagesOnly:true,choose:item=>{
      if(!root.isConnected||originalToken!==token)throw new Error('闲话已切换，请重新选择');
      if(images.length>=9)throw new Error('最多九张图片');
      images.push({src:item.url,alt:'',...(item.width?{width:item.width}:{}),...(item.height?{height:item.height}:{})});renderImages();change();
    }});
  });
  action('moment-upload','change', async (event) => {
    const files = [...event.target.files]; if (files.length + images.length > 9) throw new Error('最多九张图片');
    const originalCount = images.length; uploading = true; busy(true); clearTimeout(autosave);
    try {
      for (const file of files) {
        if (file.size > 8 * 1024 * 1024) throw new Error('单张图片最大8MB');
        message('正在上传图片…'); const bytes = new Uint8Array(await file.arrayBuffer()); let binary = '';
        for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
        const image = await api('media/upload', { base64: btoa(binary) });
        images.push({ src: image.url, width: image.width, height: image.height, alt: '' }); renderImages();
      }
      message('图片已上传，正文尚未保存');
    } finally { uploading = false; busy(false); event.target.value = ''; if (images.length > originalCount) change(); }
  });
  root.addEventListener('keydown', (event) => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); save(editing?.status === 'publish' ? 'publish' : 'draft').catch((e) => announce(e.message)); } });
  await loadList(true); reset();
}

const filters = [
  ['all', '全部译文'], ['review', '待校对'], ['failed', '翻译失败'],
  ['pending', '已批准待上线'], ['outdated', '已上线但原文已改'],
];

function stateText(row) {
  if (row.publicationState === 'disabled') return '已禁用英文发布';
  const states = [];
  if (row.needsReview) states.push('待校对');
  if (row.translationFailed) states.push(row.jobStatus === 'queued' ? '翻译失败，等待重试' : '翻译失败');
  if (row.publishStatus === 'needs_fix') states.push('发布需修复');
  if (row.awaitingLive) states.push('已批准待上线');
  if (row.liveOutdated) states.push('已上线但原文已改');
  if (row.jobStatus === 'leased') states.push('翻译中');
  if (row.jobStatus === 'queued' && !row.translationFailed) states.push('等待翻译');
  if (states.length) return states.join(' · ');
  if (row.liveVersion) return '已有上线记录';
  return row.sourceRevision ? '尚无上线记录' : '尚无源版本';
}

export async function mountTranslationList({ root, api, open, esc, announce }) {
  root.innerHTML = `<section class="translation-index">
    <header><h1>英文译文</h1><div class="translation-controls">
      <label>筛选状态<select id="translation-filter">${filters.map(([value,label]) =>
        `<option value="${value}">${label}</option>`).join('')}</select></label>
      <button id="translation-refresh" type="button">刷新</button>
    </div></header>
    <ul class="translation-rows" aria-label="译文列表"></ul>
    <p class="translation-count" role="status"></p>
    <div class="translation-pager"><button id="translation-prev">上一页</button><button id="translation-next">下一页</button></div>
  </section>`;
  const filter = root.querySelector('#translation-filter'), rows = root.querySelector('.translation-rows'),
    count = root.querySelector('.translation-count'), prev = root.querySelector('#translation-prev'),
    next = root.querySelector('#translation-next'), refresh = root.querySelector('#translation-refresh');
  let cursors = [null], nextCursor = null, request = 0;
  async function load(focusCid) {
    const seq = ++request, query = new URLSearchParams({ filter: filter.value });
    if (cursors.at(-1)) query.set('beforeCid', cursors.at(-1));
    prev.disabled = next.disabled = refresh.disabled = true;
    rows.setAttribute('aria-busy', 'true');
    count.textContent = '正在加载译文…';
    try {
      const page = await api('translation/list?' + query);
      if (seq !== request) return;
      nextCursor = page.nextCursor;
      rows.innerHTML = page.items.map(row => `<li><div><strong>${esc(row.title)}</strong>
        <small>${row.type === 'post' ? '文章' : '独立页'} #${esc(row.cid)} · ${esc(stateText(row))}</small></div>
        <div class="translation-versions"><span>已批准 ${row.approvedVersion ? '#' + esc(row.approvedVersion) : '—'}</span>
          <span title="${esc(row.lastLiveRelease)}">最近上线 ${row.liveVersion ? '#' + esc(row.liveVersion) : '—'}</span></div>
        <button type="button" data-translation-cid="${esc(row.cid)}" ${row.sourceRevision ? '' : 'disabled'}>查看译文</button></li>`).join('');
      for (const [i, button] of [...rows.querySelectorAll('[data-translation-cid]')].entries()) {
        const row = page.items[i];
        button.addEventListener('click', async () => {
          button.disabled = true;
          try { await open(row, () => load(row.cid)); } catch (error) { announce(error.message); }
          finally { button.disabled = false; }
        });
      }
      count.textContent = page.items.length ? `第 ${cursors.length} 页 · 本页 ${page.items.length} 篇` : '没有符合条件的译文';
      if (focusCid && !root.querySelector('dialog[open]')) {
        const button = rows.querySelector(`[data-translation-cid="${Number(focusCid)}"]`);
        (button || filter).focus({ preventScroll: true });
      }
    } catch (error) {
      if (seq !== request) return;
      rows.replaceChildren();
      nextCursor = null;
      count.textContent = '加载译文失败：' + error.message;
    } finally {
      if (seq === request) {
        rows.removeAttribute('aria-busy');
        prev.disabled = cursors.length === 1;
        next.disabled = !nextCursor;
        refresh.disabled = false;
      }
    }
  }
  filter.addEventListener('change', () => { cursors = [null]; load(); });
  refresh.addEventListener('click', () => load());
  prev.addEventListener('click', () => { cursors.pop(); load(); });
  next.addEventListener('click', () => { cursors.push(nextCursor); load(); });
  await load();
}

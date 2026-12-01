import { openMediaLibrary } from './media-library.js';
import { mountManagedPage } from './managed-page-editor.js';
import { effectiveStatus, isPublished } from '../lib/content-status.js';
import { isTranslationOutdated } from '../../../scripts/lib/i18n-source.js';
import { mountTranslationList } from './translation-list.js';
import { mountMoments } from './moments.js';
import { EditorState, Compartment } from '@codemirror/state';
import {
  EditorView,
  keymap,
  lineNumbers,
  drawSelection,
  highlightActiveLine,
  Decoration,
  ViewPlugin,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { syntaxHighlighting, HighlightStyle } from '@codemirror/language';
import { tags } from '@lezer/highlight';
const joeHighlight = HighlightStyle.define([
  { tag: tags.heading, class: 'cmt-heading', color: '#e06c75' },
  { tag: tags.strong, class: 'cmt-strong', color: '#d19a66' },
  { tag: tags.emphasis, class: 'cmt-emphasis', color: '#c678dd' },
  { tag: [tags.link, tags.url], color: '#82b8f4', textDecoration: 'underline' },
  { tag: tags.monospace, color: '#eac27a' },
  { tag: [tags.meta, tags.processingInstruction], color: '#c8a9ed' },
  { tag: tags.quote, color: '#a4cdad' },
  { tag: tags.list, color: '#a7b2c4' },
  { tag: tags.contentSeparator, color: '#a7b2c4' },
  { tag: tags.invalid, color: '#f87171' },
]);
import { startRegistration, startAuthentication } from '@simplewebauthn/browser';
import { editorModel, serializeEditor } from '../lib/editor-model.js';
import { createLivePreview } from './live-preview.js';
import { createBrowserRenderer } from './browser-renderer.js';
import { mountJoeEditor } from './joe-editor-port.js';
import { mountEditorPresentation } from './editor-presentation.js';

const app = document.querySelector('#app'),
  notice = document.querySelector('#notice'),
  page = document.body.dataset.page;
const editorKind = page === 'pages' ? 'page' : 'post',
  editorLabel = editorKind === 'page' ? '独立页' : '文章',
  editorListApi = 'content/list?kind=' + editorKind;
const contentLabel = (value) =>
  ({
    post: '文章',
    post_draft: '文章',
    page: '独立页',
    page_draft: '独立页',
    draft: '草稿',
    publish: '已发布',
    private: '私密',
    waiting: '待审核',
    hidden: '隐藏',
  })[value] || value;
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
let csrf = '',
  dirty = false,
  view,
  current,
  model,
  normalizeTo,
  articlePreview,
  editorPresentation,
  joeEditor,
  managedEditor,
  joeUploadImage,
  autosaveTimer,
  savingPromise,
  autosavePaused = false,
  autosaveBlocked = false,
  editEpoch = 0,
  documentEpoch = 0,
  translationDirty = false;
let listReady = false;
const selectedContents = new Map();
let listFilters = { q: '', status: '', category: '' }, listCursor, listRequest, listGeneration = 0;
const listPageSize = 40;
let touched = new Set();
let noticeTimer;
const announce = (message) => {
  notice.textContent = message;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    notice.textContent = '';
  }, 6000);
};
async function api(path, body, { signal } = {}) {
  const [route, query] = path.split('?'),
    response = await fetch(`/api/${route}/${query ? '?' + query : ''}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers:
        body === undefined ? {} : { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error('服务返回无效响应');
  }
  if (!response.ok || !result.ok) {
    const error = new Error(result.error || '请求失败');
    error.status = response.status;
    throw error;
  }
  return result.data;
}
function on(selector, event, fn) {
  document.querySelector(selector)?.addEventListener(event, async (e) => {
    try {
      await fn(e);
    } catch (error) {
      announce(error.message);
    }
  });
}
async function passkey(kind, extra = {}) {
  const options = await api(`auth/${kind}/options`, extra),
    response = ['login', 'reauth'].includes(kind)
      ? await startAuthentication({ optionsJSON: options.options })
      : await startRegistration({ optionsJSON: options.options });
  const result = await api(`auth/${kind}/verify`, { response });
  if (result.csrf) csrf = result.csrf;
  return result;
}
function login() {
  app.innerHTML = `<section class="auth"><h1>回到写作</h1><p>使用已登记的 passkey 登录。</p><button id="login" class="primary">使用 passkey</button><p><a href="/recover/">凭据丢失，恢复访问</a></p></section>`;
  on('#login', 'click', async () => {
    await passkey('login');
    location.assign('/');
  });
}
function bootstrap() {
  let token = location.hash.slice(1);
  window.history.replaceState({}, '', location.pathname);
  app.innerHTML = `<section class="auth"><h1>登记首个 passkey</h1><p>此入口需要离线初始化产生的短时链接。</p><button id="bootstrap" class="primary">登记 passkey</button></section>`;
  on('#bootstrap', 'click', async () => {
    if (!token) throw new Error('链接缺少初始化材料');
    await passkey('bootstrap', { token });
    token = '';
    location.assign('/settings/');
  });
}
async function recovery() {
  app.innerHTML = `<section class="auth"><h1>恢复访问</h1><p>TOTP 与一次性恢复码验证后，仅允许重绑 passkey。</p><form id="recover"><label>TOTP<input id="totp" inputmode="numeric" autocomplete="one-time-code" required pattern="[0-9]{6}"/></label><label>一次性恢复码<input id="recovery-code" autocomplete="off" required/></label><button class="primary">验证并重绑</button></form></section>`;
  on('#recover', 'submit', async (e) => {
    e.preventDefault();
    const session = await api('auth/recover', {
      code: document.querySelector('#totp').value,
      recoveryCode: document.querySelector('#recovery-code').value,
    });
    csrf = session.csrf;
    await rebind();
  });
  try {
    const session = await api('auth/session');
    if (session.scope === 'rebind') {
      csrf = session.csrf;
      await rebind();
    }
  } catch {}
}
async function rebind() {
  app.innerHTML = `<section class="auth"><h1>重绑 passkey</h1><p>完成后撤销旧凭据与旧会话。恢复权限将在十分钟内失效。</p><button id="rebind" class="primary">登记新的 passkey</button></section>`;
  on('#rebind', 'click', async () => {
    await passkey('rebind', { label: '恢复后 passkey' });
    location.assign('/settings/');
  });
}
async function renderSettings() {
  const credentials = await api('auth/credentials');
  app.innerHTML = `<div class="settings"><h1>账户与恢复</h1><section><h2>Passkeys</h2><ul>${credentials.map((c) => `<li>${esc(c.label)} · ${esc(c.device_type)} <button data-revoke="${esc(c.credential_id)}" class="danger">撤销</button></li>`).join('')}</ul><label>新凭据名称<input id="credential-label" value="备用 passkey" maxlength="80"/></label><p><button id="add-passkey">添加 passkey</button></p></section><section><h2>TOTP 与恢复码</h2><p>先用 passkey 再验证，然后手动将 secret 加入认证器。恢复码只显示一次，请离线保管。</p><button id="totp-start">启用或更换 TOTP</button> <button id="rotate-codes">重新生成恢复码</button><div id="recovery-material"></div></section></div>`;
  on('#add-passkey', 'click', async () => {
    await passkey('reauth');
    await passkey('add', { label: document.querySelector('#credential-label').value });
    announce('新凭据已登记');
    await settings();
  });
  document.querySelectorAll('[data-revoke]').forEach((button) =>
    button.addEventListener('click', async () => {
      try {
        await passkey('reauth');
        await api('auth/credential/delete', { id: button.dataset.revoke });
        location.assign('/login/');
      } catch (e) {
        announce(e.message);
      }
    }),
  );
  on('#totp-start', 'click', async () => {
    await passkey('reauth');
    const data = await api('auth/totp/options', {});
    document.querySelector('#recovery-material').innerHTML =
      `<p>认证器 secret：</p><pre>${esc(data.secret)}</pre><form id="totp-confirm"><label>当前验证码<input id="totp-code" inputmode="numeric" pattern="[0-9]{6}" required/></label><p><button class="primary">确认启用</button></p></form>`;
    on('#totp-confirm', 'submit', async (e) => {
      e.preventDefault();
      const data = await api('auth/totp/verify', {
        code: document.querySelector('#totp-code').value,
      });
      showCodes(data.codes);
    });
  });
  on('#rotate-codes', 'click', async () => {
    await passkey('reauth');
    showCodes((await api('auth/recovery-codes', {})).codes);
  });
}
async function settings() {
  await renderSettings();
  const events = await api('auth/security-events');
  if (events.length) {
    const section = document.createElement('section');
    section.innerHTML =
      '<h2>账户安全记录</h2><p>恢复和凭据变更会持续显示在这里。</p><ul>' +
      events
        .map(
          (event) =>
            '<li>' +
            esc(event.action) +
            ' · ' +
            new Date(Number(event.created_at) * 1000).toLocaleString() +
            '</li>',
        )
        .join('') +
      '</ul>';
    document.querySelector('.settings').append(section);
  }
}
function showCodes(codes) {
  document.querySelector('#recovery-material').innerHTML =
    `<p class="warning">只显示一次。新恢复码已替换旧恢复码。</p><pre>${esc(codes.join('\n'))}</pre>`;
}
function mayDiscard() {
  if (savingPromise) {
    announce('保存正在进行，请稍候再切换');
    return false;
  }
  return !(dirty || translationDirty) || confirm('当前输入尚未保存。确定离开？');
}
async function renderEditorList() {
  managedEditor?.dispose();
  managedEditor = undefined;
  joeEditor?.dispose();
  joeEditor = undefined;
  const metas = await api('metas/list');
  app.innerHTML = `<div class="workspace">
    <div class="document-nav">
      <div class="management-heading">
        <h1>${editorLabel}管理</h1>
        <div class="toolbar"><button id="metas">分类与标签</button><button id="new" class="primary">新建${editorLabel}</button></div>
      </div>
      <details class="sidebar" open>
        <summary>${editorLabel}列表</summary>
        <div class="content-picker">
          <form id="content-filter" class="content-filter">
            <label>搜索${editorLabel}<input id="content-query" type="search" maxlength="200" placeholder="输入标题或 CID" value="${esc(listFilters.q)}"/></label>
            <label>状态<select id="content-status"><option value="">全部状态</option>${['draft','publish','private','waiting','hidden'].map(s => `<option value="${s}" ${listFilters.status === s ? 'selected' : ''}>${esc(contentLabel(s))}</option>`).join('')}</select></label>
            <label>分类<select id="content-category"><option value="">全部分类</option>${metas.filter(m => m.type === 'category').map(m => `<option value="${m.mid}" ${listFilters.category === String(m.mid) ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>
            <div class="toolbar"><button>筛选</button><button type="button" id="content-reset">清除筛选</button></div>
          </form>
          <div class="selection-heading">
            <label><input type="checkbox" id="content-select-all"/> 全选已加载内容</label>
            <p id="content-list-status" role="status"></p>
          </div>
          <div class="content-bulk-controls" hidden>
            <span id="content-selected-count" role="status"></span>
            <select id="content-bulk-action" aria-label="批量操作"><option value="">选择批量操作</option><option value="publish">标记发布（保留密码）</option><option value="private">标记私密</option><option value="waiting">标记待审核</option><option value="hidden">标记隐藏</option><option value="delete">删除</option></select>
            <button type="button" id="content-bulk-apply" disabled>应用到选中项</button>
            <small>批量状态只作用于原稿。修改草稿须单独发布。</small>
          </div>
          <ol aria-label="${editorLabel}列表"></ol>
          <button id="content-more" type="button" hidden>加载更多</button>
        </div>
      </details>
    </div>
    <section class="editor-panel" id="document" tabindex="-1"></section>
  </div>`;
  on('#new', 'click', async () => {
    if (!mayDiscard()) return;
    const latestMetas = await api('metas/list'),
      defaultCategory = editorKind === 'post'
        ? latestMetas.find(meta => meta.type === 'category' && meta.name?.trim() === '所有文章')
        : undefined;
    await openDocument(
        {
          row: {
            title: '',
            slug: '',
            text: '<!--markdown-->\n',
            type: editorKind,
            status: 'draft',
            allowComment: '1',
            allowFeed: '1',
            password: null,
          },
          fields: [],
          metaIds: defaultCategory ? [Number(defaultCategory.mid)] : [],
          revision: null,
          readOnly: false,
        },
        latestMetas,
      );
    document.querySelector('#document').focus();
    if (editorKind === 'page') announce('独立页保存后取得 CID；发布前需登记既有路由表');
  });
  on('#metas', 'click', async () => metaDialog(await api('metas/list')));
  on('#content-filter', 'submit', async (event) => {
    event.preventDefault();
    listFilters = { q: document.querySelector('#content-query').value.trim(), status: document.querySelector('#content-status').value, category: document.querySelector('#content-category').value };
    await refreshArticleList();
  });
  on('#content-reset', 'click', async () => {
    listFilters = { q: '', status: '', category: '' };
    document.querySelector('#content-query').value = '';
    document.querySelector('#content-status').value = '';
    document.querySelector('#content-category').value = '';
    await refreshArticleList();
  });
  on('#content-more', 'click', () => refreshArticleList({ append: true }));
  bindBulkControls();
  await refreshArticleList();
}
const decorations = ViewPlugin.fromClass(
  class {
    constructor(v) {
      this.decorations = this.build(v);
    }
    update(u) {
      if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view);
    }
    build(v) {
      const ranges = [];
      for (const { from, to } of v.visibleRanges) {
        let pos = from;
        while (pos <= to) {
          const line = v.state.doc.lineAt(pos);
          if (/^#{1,6}\s/.test(line.text))
            ranges.push(Decoration.line({ class: 'cm-heading' }).range(line.from));
          if (line.to >= to) break;
          pos = line.to + 1;
        }
      }
      return Decoration.set(ranges);
    }
  },
  { decorations: (v) => v.decorations },
);
async function openDocument(data, metas) {
  if (editorKind === 'page' ? !['page','page_draft'].includes(data.row.type) : !['post', 'post_draft'].includes(data.row.type))
    throw new Error('请在对应的文章或独立页入口编辑');
  managedEditor?.dispose();
  managedEditor = undefined;
  document.querySelector('.sidebar')?.removeAttribute('open');
  document.querySelector('.workspace')?.classList.add('document-active');
  clearTimeout(autosaveTimer);
  joeEditor?.dispose();
  joeEditor = undefined;
  editorPresentation?.dispose();
  articlePreview?.dispose();
  articlePreview = undefined;
  documentEpoch++;
  editEpoch = 0;
  autosavePaused = false;
  autosaveBlocked = false;
  view?.destroy();
  current = data;
  model = editorModel(String(data.row.text ?? ''));
  normalizeTo = undefined;
  dirty = false;
  touched = new Set();
  if (data.managedPage) {
    managedEditor = mountManagedPage({root: document.querySelector('#document'), data, api, announce,
      setDirty: value => { dirty = value; }, setSaving: value => { savingPromise = value; }, refreshList: refreshArticleList});
    return;
  }
  document.querySelector('#document').innerHTML =
    `<div class="toolbar"><button id="save" class="primary">保存</button><button id="publish">发布</button><button id="translations" ${data.row.cid ? '' : 'disabled'}>译文</button><button id="delete" class="danger" ${data.row.cid ? '' : 'disabled'}>删除</button><span id="autosave-status" class="status" role="status"></span><span class="status" id="save-status">${data.row.cid ? `#${data.row.cid} · 版本 ${data.revision}` : '新草稿'}</span></div><div class="editor-meta"><label>标题<input id="title" maxlength="200" value="${esc(data.row.title)}"/></label><label>slug<input id="slug" maxlength="200" value="${esc(data.row.slug)}"/></label><label>状态<select id="status">${['draft', 'publish', 'private', 'waiting', 'hidden'].map((s) => `<option ${s === effectiveStatus(data.row) ? 'selected' : ''}>${s}</option>`).join('')}</select></label></div><div class="toolbar"><label><input type="checkbox" id="source-mode"/> 源码模式</label><span id="preview-status">交互预览</span></div><div id="newline-warning" ${model.mixed ? '' : 'hidden'} class="warning">检测到混合换行：${esc(JSON.stringify(model.counts))}。无改动将保留原文。实际编辑需明确规范化。<button id="normalize-lf">统一为 LF</button><button id="normalize-crlf">统一为 CRLF</button><pre id="newline-diff"></pre></div>${data.readOnly ? '<p class="warning">历史子草稿原档只读，可载入父稿的修改草稿继续编辑。</p>' : !model.marker ? '<p id="html-source-notice" class="warning">HTML 源码编辑：保存保留原格式；实时预览经过清理，不执行正文脚本。</p>' : ''}<div class="split"><div id="code" class="code"></div><iframe id="preview" title="隔离的交互预览" sandbox="allow-scripts"></iframe></div><details><summary>高级设置与修订历史</summary><div class="advanced"><div class="options"><label><input id="allowComment" type="checkbox" ${data.row.allowComment === '1' || data.row.allowComment === 1 ? 'checked' : ''}/> 允许评论</label><label><input id="allowFeed" type="checkbox" ${data.row.allowFeed === '1' || data.row.allowFeed === 1 ? 'checked' : ''}/> 允许订阅</label></div><label>分类 / 标签<select id="meta-select" multiple>${metas.map((m) => `<option value="${m.mid}" ${data.metaIds.includes(Number(m.mid)) ? 'selected' : ''}>${esc(m.type)} · ${esc(m.name)}</option>`).join('')}</select></label><label>自定义字段（JSON，保留历史值）<textarea id="fields">${esc(
      JSON.stringify(
        data.fields.map(({ cid, ...f }) => f),
        null,
        2,
      ),
    )}</textarea></label><label>${editorLabel}访问密码（留空不设密码）<input id="password" type="password" value="${esc(data.row.password)}" autocomplete="off"/></label><div class="toolbar"><button id="history" ${data.row.cid ? '' : 'disabled'}>查看修订</button><button id="download-raw">导出当前原文</button></div><div id="revision-list"></div></div></details><details><summary>发布记录</summary><p>保存成功、请求已接收和上线是不同状态。202 仅表示请求入队。</p><div id="publish-events"></div></details>`;
  arrangeJoeLayout(data, metas);
  if (!model.marker) { const source = document.querySelector('#source-mode');source.checked = true;source.disabled = true; }
  const mode = new Compartment();
  view = new EditorView({
    parent: document.querySelector('#code'),
    state: EditorState.create({
      doc: model.normalized,
      extensions: [
        lineNumbers(),
        drawSelection(),
        highlightActiveLine(),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        ...(model.marker ? [markdown()] : []),
        syntaxHighlighting(joeHighlight),
        mode.of(decorations),
        EditorView.lineWrapping,
        EditorState.readOnly.of(data.readOnly),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            markDirty();
            queuePreview();
          }
        }),
      ],
    }),
  });
  articlePreview = createLivePreview({
    frame: document.querySelector('#preview'),
    status: document.querySelector('#preview-status'),
    nonce: document.body.dataset.nonce,
    read: () => ({
      text: model.marker + view.state.doc.toString(),
      cid: current.row.cid || 0,
      title: document.querySelector('#title').value,
    }),
    render: createLocalRender(),
  });
  on('#source-mode', 'change', (e) =>
    view.dispatch({ effects: mode.reconfigure(e.target.checked ? [] : decorations) }),
  );
  for (const id of [
    'title',
    'slug',
    'status',
    'fields',
    'allowComment',
    'allowFeed',
    'meta-select',
    'password',
  ])
    on(`#${id}`, 'input', () => {
      markDirty(id);
      if (id === 'title') queuePreview();
      if (id === 'status') updateWritingActions();
    });
  for (const [id, sep] of [
    ['normalize-lf', '\n'],
    ['normalize-crlf', '\r\n'],
  ])
    on(`#${id}`, 'click', () => {
      normalizeTo = sep;
      markDirty();
      document.querySelector('#newline-diff').textContent =
        `换行规范化差异：${JSON.stringify(model.counts)} → 全部 ${sep === '\n' ? 'LF' : 'CRLF'}。marker、正文字符、尾空行与硬换行空格保持。`;
    });
  on('#save', 'click', () => save());
  on('#publish', 'click', () => save('publish'));
  on('#delete', 'click', async () => {
    if (!confirm('确认删除这篇内容？修订与翻译历史会保留。')) return;
    await api('content/delete', { cid: current.row.cid, expectedRevision: current.revision });
    dirty = false;
    view?.destroy();
    await editor();
    announce('已删除；公开内容移除请求已入队');
  });
  on('#download-raw', 'click', () => {
    const tags = document.querySelector('#tag-input');
    if (tags && !tags.checkValidity()) throw new Error(tags.validationMessage);
    const raw = serializeEditor(model, view.state.doc.toString(), { normalizeTo }),
      url = URL.createObjectURL(new Blob([raw], { type: 'text/plain;charset=utf-8' })),
      a = document.createElement('a');
    a.href = url;
    a.download = 'cms-' + (current.row.cid || 'draft') + (model.marker ? '.md' : '.html');
    a.click();
    URL.revokeObjectURL(url);
  });
  on('#history', 'click', async () => {
    const rows = await api(`content/revisions?cid=${current.row.cid}`);
    document.querySelector('#revision-list').innerHTML = rows
      .map(
        (r) =>
          `<p>版本 ${r.revision} · ${esc(r.operation)} · ${new Date(Number(r.created_at) * 1000).toLocaleString()} ${r.operation !== 'delete' ? `<button data-restore="${r.revision_id}">恢复为新修订</button>` : ''}</p>`,
      )
      .join('');
    document.querySelectorAll('[data-restore]').forEach((button) =>
      button.addEventListener('click', async () => {
        try {
          if (!mayDiscard()) return;
          const restored = await api('content/restore', {
            cid: current.row.cid,
            expectedRevision: current.revision,
            revisionId: button.dataset.restore,
          });
          dirty = false;
          await openDocument(restored, await api('metas/list'));
          announce('修订已恢复并保存为新版本');
        } catch (e) {
          announce(e.message);
        }
      }),
    );
  });
  on('#translations', 'click', () => translationDialog());
  addFieldControls();
  addUploadControl();
  addMediaLibraryControl();
  addFormalControl();
  enhanceEditorControls();
  updateWritingActions();
  editorPresentation = mountEditorPresentation({
    card: document.querySelector('.editor-card'),
    source: document.querySelector('#code'),
    preview: document.querySelector('#preview'),
    refreshPreview: queuePreview,
    measureEditor: () => view.requestMeasure(),
  });
  joeEditor = mountJoeEditor({
    parent: document.querySelector('.editor-card'),
    editor: () => view,
    readOnly: data.readOnly,
    sourceFormat: model.marker ? 'markdown' : 'html',
    onSave: () => save(),
    onPublish: () => save('publish'),
    onUpload: (file) => file ? joeUploadImage(file) : document.querySelector('#joe-upload-input')?.click(),
    onPreview: () => editorPresentation.togglePreview(),
    onError: announce,
    title: () => document.querySelector('#title').value,
    onAction: () => {
      editorPresentation.ensureEditor();
      view.requestMeasure();
    },
  });
  document.querySelector('#document').onkeydown = (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      save().catch((error) => announce(error.message));
    }
  };
  await refreshPublish();
  await workingDraftControls(metas);
  await legacyDraftControls(metas);
  updateAutosaveStatus();
  queuePreview();
}
async function workingDraftControls(metas) {
  document.querySelector('#working-draft-controls')?.remove();
  const editing = current.workingDraft, docEpoch = documentEpoch;
  updateWritingActions();
  document.querySelector('#status').disabled = !!editing;
  for (const id of ['translations', 'history', 'delete']) document.querySelector('#' + id).disabled = !current.row.cid || !!editing;
  document.querySelector('#save').disabled = !!current.readOnly || !!editing?.stale;
  document.querySelector('#publish').disabled = !!current.readOnly || !!editing?.stale;
  if (!current.row.cid || (!editing && (!isPublished(current.row) || current.readOnly))) return;
  const draft = editing ? current : await api('content/working-draft?cid=' + current.row.cid);
  if (docEpoch !== documentEpoch) return;
  const box = document.createElement('section');
  box.id = 'working-draft-controls'; box.className = 'working-draft-controls';
  box.innerHTML = editing
    ? '<p role="status">正在编辑修改草稿 · 基于公开版本 ' + esc(editing.baseRevision) + (editing.stale ? '；线上内容已变化，请先导出保留草稿，再对照新版本处理。' : '；保存与自动保存均不会更新线上，点击「发布修改草稿」后才提交公开变更。') + '</p><div class="toolbar"><button id="view-published">查看线上版本</button><button id="discard-working-draft" class="danger">丢弃修改草稿</button></div>'
    : '<p>已发布内容可以另存修改草稿，线上版本保持原样。</p><div class="toolbar"><button id="save-working-draft" ' + (draft ? 'disabled' : '') + '>另存修改草稿</button>' + (draft ? '<button id="continue-working-draft">继续修改草稿</button>' : '') + '</div>';
  if (editing) document.querySelector('.document-status').after(box);
  else document.querySelector('#editor-options').append(box);
  on('#save-working-draft', 'click', () => save('working-draft'));
  on('#continue-working-draft', 'click', async () => {
    if (!mayDiscard()) return;
    const latest = await api('content/working-draft?cid=' + current.row.cid);
    if (!latest) throw new Error('修改草稿已被删除，请重新加载');
    await openDocument(latest, metas);
  });
  on('#view-published', 'click', async () => {
    if (!mayDiscard()) return;
    await openDocument(await api('content/get?cid=' + current.row.cid), metas);
  });
  on('#discard-working-draft', 'click', async () => {
    if (!mayDiscard() || !confirm('确认丢弃修改草稿？线上内容保持原样。')) return;
    await api('content/working-draft/discard', { cid: current.row.cid, expectedDraftRevision: current.workingDraft.revision });
    dirty = false;
    await openDocument(await api('content/get?cid=' + current.row.cid), metas);
    announce('修改草稿已丢弃，线上内容未变');
  });

}

async function legacyDraftControls(metas) {
  document.querySelector('#legacy-draft-controls')?.remove();
  if (!current.row.cid) return;
  const target = documentEpoch, childView = ['post_draft','page_draft'].includes(current.row.type) && Number(current.row.parent || 0) > 0,
    children = childView ? [{...current.row, revision: current.revision}] : await api('content/legacy-drafts?cid=' + current.row.cid);
  if (target !== documentEpoch || !children.length) return;
  const box = document.createElement('section');box.id='legacy-draft-controls';box.className='working-draft-controls';
  box.innerHTML='<p>历史子草稿原档保留；载入后编辑父稿的私有修改副本，明确发布才更新父稿。</p><label>历史子草稿<select id="legacy-draft-select">'+children.map(child=>'<option value="'+child.cid+'">#'+child.cid+' · '+esc(child.title || '无题')+'</option>').join('')+'</select></label><button id="legacy-draft-load" type="button">载入父稿修改草稿</button>';
  document.querySelector('#document').prepend(box);
  on('#legacy-draft-load','click',async()=>{
    if (savingPromise) throw Error('正在保存，请稍后载入');
    if (!mayDiscard()) return;
    const child=children.find(row=>String(row.cid)===document.querySelector('#legacy-draft-select').value),
      parent=await api('content/get?cid='+(childView ? current.row.parent : current.row.cid)),
      existing=await api('content/working-draft?cid='+parent.row.cid);
    if (existing && !confirm('父稿已有修改草稿。确认用选中的历史子草稿替换该副本？线上原稿和历史子草稿原档均保留。')) return;
    const result=await api('content/working-draft/import-legacy',{cid:parent.row.cid,childCid:child.cid,expectedRevision:parent.revision,expectedChildRevision:String(child.revision),expectedDraftRevision:existing?.workingDraft.revision || '0'});
    if (target !== documentEpoch) return;
    await openDocument(result,metas);announce('历史子草稿已载入私有修改副本，原档和线上正文保持原样');
  });
}

function autosaveEligible() {
  return (
    current &&
    !current.readOnly &&
    (current.workingDraft ? !current.workingDraft.stale : effectiveStatus(current.row) === 'draft' && document.querySelector('#status')?.value === 'draft')
  );
}
function updateWritingActions() {
  const saveButton = document.querySelector('#save'),
    publishButton = document.querySelector('#publish'),
    status = document.querySelector('#status').value,
    editing = !!current.workingDraft,
    date = document.querySelector('#created')?.value,
    scheduled = date && new Date(date).getTime() > Date.now();
  const publishText = scheduled ? '定时发布' : '发布';
  publishButton.textContent = publishText + (editing ? '修改草稿' : editorLabel);
  // Normal save already publishes when the author selected the published state.
  publishButton.hidden = !editing && status === 'publish';
  saveButton.textContent = editing ? '保存修改草稿'
    : status === 'draft' ? '保存草稿'
    : status === 'publish' ? (isPublished(current.row) ? '更新' : publishText) + editorLabel
    : '保存更改';
  saveButton.classList.toggle('primary', publishButton.hidden);
  publishButton.classList.toggle('primary', !publishButton.hidden);
  document.querySelector('#editing-heading').textContent =
    (current.row.cid ? '编辑' : '撰写') + editorLabel;
  document.querySelector('#editor-subtitle').textContent = current.readOnly ? '历史草稿 · 只读'
    : editing ? '修改草稿'
    : isPublished(current.row) && Number(current.row.created) * 1000 > Date.now() ? '定时待发布'
    : contentLabel(effectiveStatus(current.row));
}
function updateAutosaveStatus(message, state = 'neutral') {
  const node = document.querySelector('#autosave-status');
  if (!node) return;
  const text = message || (current.readOnly ? '只读' : dirty ? '有未保存的更改'
    : autosaveEligible() ? '自动保存已开启' : '手动保存');
  node.dataset.state = !message && dirty ? 'pending' : state;
  if (node.textContent !== text) node.textContent = text;
}
function markDirty(key) {
  if (key) touched.add(key);
  editEpoch++;
  dirty = true;
  if (!autosaveBlocked) autosavePaused = false;
  scheduleAutosave();
}
function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  if (!dirty || !autosaveEligible() || autosavePaused) {
    if (!autosavePaused) updateAutosaveStatus();
    return;
  }
  updateAutosaveStatus('等待自动保存…', 'pending');
  autosaveTimer = setTimeout(async () => {
    try {
      await save(undefined, { automatic: true });
    } catch (error) {
      autosavePaused = true;
      autosaveBlocked = [401, 409, 503].includes(error.status);
      updateAutosaveStatus('自动保存暂停：' + error.message + '；当前输入已保留', 'error');
    }
  }, 3000);
}
addEventListener('online', () => {
  if (!autosaveBlocked) {
    autosavePaused = false;
    scheduleAutosave();
  }
});
async function save(status, { automatic = false } = {}) {
  clearTimeout(autosaveTimer);
  if (automatic && (!dirty || !autosaveEligible() || autosavePaused)) return;
  const epoch = documentEpoch;
  if (savingPromise) {
    await savingPromise;
    if (epoch !== documentEpoch) return;
    if (automatic && (!dirty || !autosaveEligible() || autosavePaused)) return;
  }
  savingPromise = saveCurrent(status, { automatic });
  try {
    return await savingPromise;
  } catch (error) {
    autosavePaused = true;
    autosaveBlocked = [401, 409, 503].includes(error.status);
    clearTimeout(autosaveTimer);
    updateAutosaveStatus('保存暂停：' + error.message + '；当前输入已保留', 'error');
    throw error;
  } finally {
    savingPromise = undefined;
    if (dirty && !autosavePaused) scheduleAutosave();
  }
}
async function saveCurrent(status, { automatic }) {
  const savedEpoch = editEpoch,
    docEpoch = documentEpoch,
    savedNormalize = normalizeTo;
  updateAutosaveStatus(automatic ? '正在自动保存…' : '正在保存…', 'saving');
  const raw = serializeEditor(model, view.state.doc.toString(), { normalizeTo }),
    patch = {},
    fields = JSON.parse(document.querySelector('#fields').value);
  for (const [key, value] of Object.entries({
    title: document.querySelector('#title').value,
    slug: document.querySelector('#slug').value,
    text: raw,
    status: status === 'working-draft' ? current.row.status : status || document.querySelector('#status').value,
    allowComment: document.querySelector('#allowComment').checked ? '1' : '0',
    allowFeed: document.querySelector('#allowFeed').checked ? '1' : '0',
    password: document.querySelector('#password').value || null,
    ...(editorKind === 'page' ? { order: Number(document.querySelector('#page-order').value) } : {}),
  })) {
    if (
      (touched.has(key) || key === 'text' || (key === 'status' && status)) &&
      value !== current.row[key]
    )
      patch[key] = value;
  }
  if (!current.row.cid) patch.text = raw;
  const originalFields = current.fields.map(({ cid, ...f }) => f),
    metaIds = [...document.querySelector('#meta-select').selectedOptions].map((o) =>
      Number(o.value),
    );
  const body = {
    ...(current.row.cid ? { cid: current.row.cid, expectedRevision: current.revision } : {}),
    type: current.row.type,
    patch,
    ...(JSON.stringify(fields) !== JSON.stringify(originalFields) ? { fields } : {}),
    ...(!current.row.cid || JSON.stringify(metaIds) !== JSON.stringify(current.metaIds) ? { metaIds } : {}),
  };
  for (const key of ['created', 'modified'])
    if (touched.has(key)) {
      const value = document.querySelector('#' + key).value,
        epoch = Math.floor(new Date(value).getTime() / 1000);
      if (!Number.isInteger(epoch)) throw new Error('日期无效');
      body.patch[key] = epoch;
    }
  let result;
  const working = status === 'working-draft' || !!current.workingDraft;
  if (working) {
    result = await api('content/working-draft/save', { ...body, expectedDraftRevision: current.workingDraft?.revision || '0' });
    if (status === 'publish') {
      if (docEpoch !== documentEpoch) return result;
      current = result;
      result = await api('content/working-draft/publish', { cid: result.row.cid, expectedRevision: result.revision, expectedDraftRevision: result.workingDraft.revision });
    }
  } else result = await api('content/save', body);
  if (docEpoch !== documentEpoch) return result;
  current = result;
  model = editorModel(String(result.row.text ?? ''));
  if (normalizeTo === savedNormalize) normalizeTo = undefined;
  if (editEpoch === savedEpoch) {
    dirty = false;
    touched.clear();
    document.querySelector('#status').value = effectiveStatus(result.row);
  } else dirty = true;
  document.querySelector('#save-status').textContent = `#${result.row.cid} · 版本 ${result.revision}`;
  document.querySelector('#newline-warning').hidden = !model.mixed;
  for (const key of ['created', 'modified']) {
    const input = document.querySelector('#' + key);
    if (input && !touched.has(key) && document.activeElement !== input)
      input.value = localDateValue(result.row[key]);
  }
  document.querySelector('#slug').readOnly = isPublished(result.row);
  updateWritingActions();
  for (const id of ['translations', 'history', 'delete', 'formal-preview']) {
    const node = document.querySelector('#' + id);
    if (node) node.disabled = false;
  }
  const savedAt = new Date().toLocaleTimeString();
  if (dirty) updateAutosaveStatus();
  else updateAutosaveStatus((result.publishQueued ? '已保存 · 发布已入队' : automatic ? '已自动保存' : '已保存') + ' · ' + savedAt, 'saved');
  await refreshArticleList();
  await refreshPublish();
  await workingDraftControls(await api('metas/list'));
  if (!automatic)
    announce(
      result.workingDraft
        ? '修改草稿已保存；线上内容未更改'
        : result.noop
        ? '原文无改动，保持原值'
        : result.publishQueued
          ? '保存成功；公开变更已写入发布队列'
          : '保存成功；草稿已保存',
    );
  return result;
}
function queuePreview() {
  articlePreview?.queue();
}
async function refreshPublish() {
  const data = await api('publish/status');
  const node = document.querySelector('#publish-events');
  if (node)
    node.innerHTML = (data.scheduled?.length ? '<p>定时等待：'+data.scheduled.map(item=>'#'+esc(item.cid)+' · '+esc(new Date(Number(item.due_at)*1000).toLocaleString())).join('；')+'</p>' : '') + `${data.statusUrl ? `<p><a href="${esc(data.statusUrl)}" target="_blank" rel="noopener">构建状态页</a></p>` : ''}<ul>${data.events
      .slice(0, 8)
      .map(
        (e) =>
          `<li>请求 #${e.event_id} · ${esc(e.status)} · 尝试 ${e.attempts}/${e.max_attempts}</li>`,
      )
      .join('')}</ul>`;
}
function dialog(html, { beforeClose = () => true, onClose = () => {} } = {}) {
  document.querySelector('dialog')?.remove();
  const node = document.createElement('dialog');
  node.innerHTML = `${html}<p><button id="close-dialog">关闭</button></p>`;
  app.append(node);
  node.showModal();
  on('#close-dialog', 'click', () => {
    if (beforeClose()) node.close();
  });
  node.addEventListener('cancel', (event) => {
    if (!beforeClose()) event.preventDefault();
  });
  node.addEventListener('close', onClose, { once: true });
  return node;
}

function metaDialog(metas) {
  dialog(
    '<h2>分类 / 标签</h2><form id="meta-form"><label>选项<select id="meta-id"><option value="">新建</option>' +
      metas.map((m) => '<option value="' + m.mid + '">' + esc(m.name) + '</option>').join('') +
      '</select></label><label>名称<input id="meta-name" required/></label><label>slug<input id="meta-slug" required/></label><label>类型<select id="meta-type"><option value="tag">标签</option><option value="category">分类</option></select></label><label>父分类<select id="meta-parent"><option value="0">无父分类</option></select></label><label>说明<textarea id="meta-description"></textarea></label><label>排序<input id="meta-order" type="number" min="0" value="0"/></label><p><button class="primary">保存</button> <button id="meta-delete" class="danger" type="button" disabled>删除</button></p></form><details><summary>合并标签</summary><form id="tag-merge-form"><label>来源标签<select id="tag-merge-sources" multiple required>' + metas.filter(m => m.type === 'tag').map(m => '<option value="' + m.mid + '">' + esc(m.name) + '</option>').join('') + '</select></label><label>并入目标<select id="tag-merge-target" required><option value="">选择现有标签</option>' + metas.filter(m => m.type === 'tag').map(m => '<option value="' + m.mid + '">' + esc(m.name) + '</option>').join('') + '</select></label><p>合并保留所有稿件关联，删除来源标签；关联稿件版本会更新。</p><button>合并选中标签</button></form></details>',
  );
  on('#tag-merge-form', 'submit', async event => {
    event.preventDefault();
    const target = metas.find(m => String(m.mid) === document.querySelector('#tag-merge-target').value),
      sources = [...document.querySelector('#tag-merge-sources').selectedOptions].map(o => metas.find(m => String(m.mid) === o.value));
    if (!target || !sources.length || sources.some(m => m.mid === target.mid)) throw new Error('请选择来源与不同的目标标签');
    if (!confirm('确认将选中标签并入「' + target.name + '」？来源标签将删除，稿件关联保留。')) return;
    await api('metas/merge', { target: { mid: target.mid, expectedRevision: target.revision }, sources: sources.map(m => ({ mid: m.mid, expectedRevision: m.revision })) });
    document.querySelector('dialog').close(); await refreshMetaOptions();
    announce('标签已合并；关联稿件版本已变化，请保留输入后重新加载');
  });
  const updateParent = () => {
    const selected = document.querySelector('#meta-id').value, category = document.querySelector('#meta-type').value === 'category',
      parent = document.querySelector('#meta-parent'), value = parent.value;
    parent.disabled = !category;
    parent.innerHTML = '<option value="0">无父分类</option>' + metas.filter(m => m.type === 'category' && String(m.mid) !== selected).map(m => '<option value="' + m.mid + '">' + esc(m.name) + '</option>').join('');
    parent.value = category ? value || '0' : '0';
    if (!parent.value) parent.value = '0';
  };
  on('#meta-type', 'change', updateParent);
  updateParent();
  on('#meta-id', 'change', (e) => {
    const row = metas.find((m) => String(m.mid) === e.target.value);
    for (const field of ['name', 'slug', 'type', 'description', 'order'])
      document.querySelector('#meta-' + field).value =
        row?.[field] ?? (field === 'type' ? 'tag' : field === 'order' ? '0' : '');
    document.querySelector('#meta-type').disabled = !!row;
    updateParent();
    document.querySelector('#meta-parent').value = String(row?.parent || 0);
    document.querySelector('#meta-delete').disabled = !row;
  });
  on('#meta-form', 'submit', async (e) => {
    e.preventDefault();
    const row = metas.find((m) => String(m.mid) === document.querySelector('#meta-id').value),
      patch = {};
    for (const key of ['name', 'slug', 'type', 'description', 'order', 'parent']) {
      const input = document.querySelector('#meta-' + key).value,
        value =
          ['order', 'parent'].includes(key)
            ? Number(input)
            : key === 'description' && !input
              ? (row?.description === null || !row ? null : '')
              : input;
      if (!row || value !== row[key]) patch[key] = value;
    }
    await api('metas/save', {
      ...(row ? { mid: row.mid, expectedRevision: row.revision } : {}),
      patch,
    });
    document.querySelector('dialog').close();
    await refreshMetaOptions();
    announce('分类/标签已保存');
  });
  on('#meta-delete', 'click', async () => {
    const row = metas.find((m) => String(m.mid) === document.querySelector('#meta-id').value);
    if (!row || !confirm('确认删除分类/标签？关联文章的版本会更新。')) return;
    await api('metas/delete', { mid: row.mid, expectedRevision: row.revision });
    document.querySelector('dialog').close();
    await refreshMetaOptions();
    announce('分类/标签已删除，重新加载文章后再保存');
  });
}
async function refreshMetaOptions() {
  const rows = await api('metas/list'),
    select = document.querySelector('#meta-select');
  if (!select) return;
  const selected = new Set([...select.selectedOptions].map((o) => Number(o.value)));
  select.innerHTML = rows
    .map(
      (m) =>
        '<option value="' +
        m.mid +
        '" ' +
        (selected.has(Number(m.mid)) ? 'selected' : '') +
        '>' +
        esc(m.type) +
        ' · ' +
        esc(m.name) +
        '</option>',
    )
    .join('');
  refreshJoeMetaControls(rows);
}

async function translationDialog(cid = current.row.cid, sourceTitle = current.row.title, afterClose) {
  if (dirty && autosaveEligible()) await save(undefined, { automatic: true });
  if (dirty) throw new Error('请先保存当前源稿，再编辑译文');
  const state = await api(`translation/get?cid=${cid}`),
    versions = state.versions;
  let head = state.head,
    timer,
    inflight,
    paused = false,
    blocked = false,
    closed = false,
    savedSignature,
    selectedVersion = '';
  const input = () =>
    Object.fromEntries(
      ['title', 'summary', 'body'].map((k) => [k, node.querySelector('#translation-' + k).value]),
    );
  const signature = () => JSON.stringify(input());
  const node = dialog(
    `<h2>英文译文 · ${esc(sourceTitle)}</h2><p>当前源版本 ${state.source?.source_revision || 0} · <span id="translation-head">head ${head?.translation_revision || 0}</span> · ${esc(head?.publication_state || '尚无译文')}</p><label>历史版本<select id="translation-version"><option value="">新修订</option>${versions.map((v) => `<option value="${v.version_id}">#${v.version_id} · ${esc(v.author)} ${String(v.version_id) === String(head?.approved_version_id) ? '· 已批准' : ''}</option>`).join('')}</select></label><p id="translation-source" role="status"></p><label>标题<input id="translation-title" maxlength="200"/></label><label>摘要<textarea id="translation-summary"></textarea></label><div class="translation-split"><label>正文<textarea id="translation-body"></textarea></label><div><p id="translation-preview-status" role="status">实时预览 · 自动更新</p><iframe id="translation-preview-frame" title="英文实时预览" sandbox="allow-scripts"></iframe></div></div><p id="translation-save-status" role="status">译文草稿自动保存 · 停止输入3秒后保存</p><p><button id="translation-save">保存译文草稿</button> <button id="translation-approve">批准所选版本</button> <button id="translation-toggle">${head?.publication_state === 'disabled' ? '启用' : '禁用'}英文发布</button></p><details id="translation-job-state"><summary>翻译任务与英文上线记录</summary><button id="translation-jobs-refresh" type="button">刷新任务状态</button><div id="translation-job-list"></div><div id="translation-publication-list"></div></details>`,
    {
      beforeClose: () => {
        if (inflight) {
          announce('译文正在保存，请稍候再关闭');
          return false;
        }
        return !translationDirty || confirm('译文输入尚未保存。确定关闭？');
      },
      onClose: () => {
        closed = true;
        clearTimeout(timer);
        live.dispose();
        translationDirty = false;
        afterClose?.();
      },
    },
  );
  const status = node.querySelector('#translation-save-status'),
    select = node.querySelector('#translation-version');
  const live = createLivePreview({
    frame: node.querySelector('#translation-preview-frame'),
    status: node.querySelector('#translation-preview-status'),
    locale: 'en',
    nonce: document.body.dataset.nonce,
    read: () => ({ text: input().body, title: input().title, cid }),
    render: createLocalRender(),
  });
  function loadVersion(id) {
    const version = versions.find((v) => String(v.version_id) === String(id));
    for (const k of ['title', 'summary', 'body'])
      node.querySelector('#translation-' + k).value = version?.[k] || '';
    node.querySelector('#translation-source').textContent = version
      ? `译自源版本 ${version.source_revision} · ${isTranslationOutdated(version, state.source) ? '原文已改，请重新核对' : '与当前原文一致'}` : '';
    select.value = version ? String(version.version_id) : '';
    selectedVersion = select.value;
    savedSignature = signature();
    translationDirty = false;
    paused = false;
    blocked = false;
    clearTimeout(timer);
    status.textContent = '译文草稿自动保存 · 停止输入3秒后保存';
    live.queue();
  }
  function queueSave() {
    clearTimeout(timer);
    if (closed || paused || !translationDirty) return;
    status.textContent = '译文草稿自动保存 · 等待输入结束';
    timer = setTimeout(() => saveDraft(false).catch(() => {}), 3000);
  }
  async function saveDraft(manual) {
    clearTimeout(timer);
    if (inflight) {
      await inflight;
      if (!translationDirty) return;
    }
    if (!translationDirty) {
      if (manual) announce('译文无改动');
      return;
    }
    const values = input(),
      sentSignature = JSON.stringify(values);
    status.textContent = '译文草稿保存中';
    inflight = (async () => {
      try {
        const result = await api('translation/save', {
          cid,
          expectedRevision: String(head?.translation_revision || 0),
          expectedSourceRevision: String(state.source.source_revision),
          ...values,
        });
        head = {
          ...(head || {}),
          translation_revision: result.revision,
          draft_version_id: result.versionId,
        };
        const version = {
          version_id: result.versionId,
          content_digest: result.digest,
          author: 'human:admin',
          source_revision: state.source.source_revision,
          source_hash: state.source.source_hash,
          ...values,
        };
        versions.unshift(version);
        savedSignature = sentSignature;
        translationDirty = signature() !== savedSignature;
        const option = document.createElement('option');
        option.value = result.versionId;
        option.textContent = `#${result.versionId} · human:admin · 草稿`;
        select.insertBefore(option, select.options[1] || null);
        select.value = result.versionId;
        selectedVersion = select.value;
        node.querySelector('#translation-source').textContent = `译自源版本 ${version.source_revision} · 与当前原文一致`;
        node.querySelector('#translation-head').textContent = 'head ' + result.revision;
        status.textContent =
          '译文草稿已' + (manual ? '保存' : '自动保存') + ' · ' + new Date().toLocaleTimeString();
        if (manual) announce('译文草稿已保存');
      } catch (error) {
        paused = true;
        blocked = [401, 409, 503].includes(error.status);
        status.textContent = '自动保存暂停：' + error.message + '；当前译文输入已保留';
        if (manual) announce(error.message);
        throw error;
      }
    })();
    try {
      await inflight;
    } finally {
      inflight = undefined;
      if (translationDirty && !paused) queueSave();
    }
  }
  for (const k of ['title', 'summary', 'body'])
    node.querySelector('#translation-' + k).addEventListener('input', () => {
      translationDirty = signature() !== savedSignature;
      if (!blocked) paused = false;
      if (k !== 'summary') live.queue();
      queueSave();
    });
  select.addEventListener('change', () => {
    if (inflight) {
      select.value = selectedVersion;
      announce('译文正在保存，请稍候切换版本');
      return;
    }
    if (translationDirty && !confirm('当前译文输入尚未保存。确定切换版本？')) {
      select.value = selectedVersion;
      return;
    }
    loadVersion(select.value);
  });
  async function renderTranslationJobs(latest) {
    const jobs=node.querySelector('#translation-job-list'), publications=node.querySelector('#translation-publication-list');
    jobs.replaceChildren();
    for(const job of latest.jobs || []) {
      const row=document.createElement('p');row.textContent='#'+job.job_id+' · '+job.status+' · 尝试 '+job.attempts+(job.last_error?' · '+job.last_error:'');
      if(['failed','superseded','cancelled'].includes(job.status)) {
        const retry=document.createElement('button');retry.type='button';retry.textContent='重试翻译';retry.dataset.translationRetry=job.job_id;
        retry.disabled=String(job.expected_source_revision)!==String(latest.source?.source_revision)||job.expected_source_hash!==latest.source?.source_hash;
        if(retry.disabled)retry.title='旧源任务保留历史，不能覆盖当前源版本';
        retry.addEventListener('click',async()=>{try{retry.disabled=true;await api('translation/retry',{jobId:String(job.job_id)});await renderTranslationJobs(await api('translation/get?cid='+cid));announce('翻译任务已重新入队；批准和上线状态未改变');}catch(error){retry.disabled=false;announce(error.message);}});row.append(' ',retry);
      }
      jobs.append(row);
    }
    if(!jobs.children.length)jobs.textContent='暂无翻译任务';
    publications.innerHTML='<h3>英文发布记录</h3><p>任务完成、人工批准和实际上线分别记录。</p>'+(latest.outbox||[]).map(event=>'<p>事件 '+esc(event.event_id)+' · 版本 '+esc(event.version_id)+' · '+esc(event.status)+(event.release_id?' · release '+esc(event.release_id):'')+'</p>').join('');
    if(latest.ledger?.last_live_version_id){const observed=document.createElement('p');observed.textContent='已观察上线版本：'+latest.ledger.last_live_version_id;publications.append(observed);}
  }
  on('#translation-jobs-refresh','click',async()=>renderTranslationJobs(await api('translation/get?cid='+cid)));
  await renderTranslationJobs(state);
  on('#translation-save', 'click', () => saveDraft(true));
  on('#translation-approve', 'click', async () => {
    if (inflight) await inflight;
    const version = versions.find((v) => String(v.version_id) === select.value);
    if (!version) throw new Error('先保存并选择译文版本');
    if (
      translationDirty ||
      ['title', 'summary', 'body'].some((k) => input()[k] !== (version[k] || ''))
    )
      throw new Error('请先保存当前译文修改');
    await api('translation/approve', {
      cid,
      expectedRevision: String(head.translation_revision),
      versionId: String(version.version_id),
      digest: version.content_digest,
    });
    node.close();
    await translationDialog(cid, sourceTitle, afterClose);
    announce('已批准；仍需构建与上线观察');
  });
  on('#translation-toggle', 'click', async () => {
    if (inflight) await inflight;
    if (translationDirty) throw new Error('请先保存当前译文修改');
    await api('translation/state', {
      cid,
      expectedRevision: String(head?.translation_revision || 0),
      publicationState: head?.publication_state === 'disabled' ? 'enabled' : 'disabled',
    });
    node.close();
    await translationDialog(cid, sourceTitle, afterClose);
  });
  loadVersion(head?.draft_version_id || head?.approved_version_id || '');
}

addEventListener('beforeunload', (event) => {
  if (dirty || translationDirty) {
    event.preventDefault();
    event.returnValue = '';
  }
});
async function init() {
  if (page === 'login') return login();
  if (page === 'bootstrap') return bootstrap();
  if (page === 'recover') return recovery();
  try {
    const session = await api('auth/session');
    csrf = session.csrf;
    if (session.scope === 'rebind') {
      location.assign('/recover/');
      return;
    }
    document.querySelector('#logout').hidden = false;
    on('#logout', 'click', async () => {
      if (!mayDiscard()) return;
      await api('auth/logout', {});
      dirty = false;
      location.assign('/login/');
    });
    if (page === 'moments') await mountMoments({ root: app, api, announce, setDirty: value => { dirty = value; }, setSaving: value => { savingPromise = value; } });
    else if (page === 'translations') {
      await mountTranslationList({ root: app, api, esc, announce,
        open: (row, afterClose) => translationDialog(row.cid, row.title, afterClose) });
    } else if (page === 'settings') await settings();
    else await editor();
  } catch (e) {
    if (e.status === 401) location.assign('/login/');
    else {
      app.textContent = e.message;
      announce(e.message);
    }
  }
}
init();

function addFieldControls() {
  const container = document.createElement('fieldset');
  container.innerHTML =
    '<legend>文章扩展</legend>' +
    ['thumb', 'astroPath', 'content_kind', 'moment_images', 'moment_topics']
      .filter(
        (name) =>
          ['thumb', 'astroPath'].includes(name) ||
          current.fields.some((field) => field.name === name),
      )
      .map((name) => {
        const old = current.fields.find((f) => f.name === name);
        const readOnly =
          (name === 'content_kind' && !!current.row.cid) ||
          name.startsWith('moment_') ||
          (name === 'astroPath' && isPublished(current.row));
        return (
          '<label>' +
          esc(
            {
              thumb: '封面图片地址',
              astroPath: '自定义公开路径',
              content_kind: '内容类型',
              moment_images: '闲话图片',
              moment_topics: '闲话话题',
            }[name] || name,
          ) +
          '<input data-field="' +
          name +
          '" value="' +
          esc(old?.str_value || '') +
          '" ' +
          (readOnly ? 'readonly' : '') +
          '/></label>'
        );
      })
      .join('');
  document.querySelector('.advanced').prepend(container);
  container.querySelectorAll('[data-field]').forEach((input) =>
    input.addEventListener('input', () => {
      try {
        const rows = JSON.parse(document.querySelector('#fields').value),
          name = input.dataset.field,
          old = rows.find((f) => f.name === name);
        if (old) old.str_value = input.value;
        else if (input.value)
          rows.push({
            name,
            type: 'str',
            str_value: input.value,
            int_value: null,
            float_value: null,
          });
        document.querySelector('#fields').value = JSON.stringify(rows, null, 2);
        markDirty('fields');
      } catch (e) {
        announce('先修正完整字段 JSON，再编辑专用字段');
      }
    }),
  );
}
function addMediaLibraryControl() {
  const button=document.createElement('button');button.type='button';button.id='media-library-open';button.textContent='已有图片 / 附件';button.disabled=current.readOnly;
  document.querySelector('#source-mode').closest('.toolbar').append(button);
  button.addEventListener('click',()=>{
    const target=documentEpoch;
    openMediaLibrary({api,announce,choose:item=>{
      if(target!==documentEpoch)throw new Error('稿件已切换，请重新选择');
      const {from,to}=view.state.selection.main,
        label=(view.state.doc.sliceString(from,to)||item.title).replace(/[\\[\]]/g,c=>String.fromCharCode(92)+c),
        url=item.url.replace(/[()]/g,c=>c==='('? '%28':'%29'),
        insert=model.marker ? (item.isImage?'!':'')+'['+label+']('+url+')' : item.isImage ? '<img src="'+esc(item.url)+'" alt="'+esc(view.state.doc.sliceString(from,to)||item.title)+'">' : '<a href="'+esc(item.url)+'">'+esc(view.state.doc.sliceString(from,to)||item.title)+'</a>';
      view.dispatch({changes:{from,to,insert},selection:{anchor:from+insert.length}});view.focus();
    }});
  });
}

function addFormalControl() {
  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'formal-preview';
  button.textContent = '整页预览（手动构建）';
  button.title = '用完整Astro构建校对文章模板；正文实时预览在编辑器右侧';
  button.disabled = !current.row.cid;
  document.querySelector('#source-mode').closest('.toolbar').append(button);
  button.addEventListener('click', async () => {
    let node;
    try {
      if (dirty) throw new Error('请先保存当前稿件，再请求正式构建预览');
      button.disabled = true;
      const job = await api('preview/formal/request', {
        cid: current.row.cid,
        expectedRevision: current.revision,
        ...(current.workingDraft ? { draftRevision: current.workingDraft.revision } : {}),
      });
      node = dialog(
        '<h2>正式构建预览</h2><p id="formal-status" role="status">请求已接收，正在隔离目录中构建。不会发布。</p><div id="formal-result"></div>',
      );
      for (let i = 0; i < 300 && node.isConnected && node.open; i++) {
        const status = await api(`preview/formal/status?jobId=${job.jobId}`);
        if (status.status === 'failed')
          throw new Error('正式构建未通过，请检查正文长度、图表及构建记录');
        if (status.status === 'ready') {
          document.querySelector('#formal-status').textContent =
            '正式构建已完成 · 校对正文、图表与样式 · 预览十分钟内失效';
          const frame = document.createElement('iframe');
          frame.title = '正式构建预览（无页面脚本）';
          frame.setAttribute('sandbox', '');
          frame.src = status.previewUrl;
          frame.style.cssText = 'width:min(84vw,1100px);height:70vh';
          document.querySelector('#formal-result').append(frame);
          return;
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
    } catch (e) {
      if (node?.open) document.querySelector('#formal-status').textContent = e.message;
      announce(e.message);
    } finally {
      button.disabled = !current.row.cid;
    }
  });
}
function addUploadControl() {
  const button = document.createElement('button');
  button.textContent = '插入图片';
  button.disabled = !!current.readOnly;
  button.type = 'button';
  const input = document.createElement('input');
  input.type = 'file';
  input.id = 'joe-upload-input';
  input.accept = 'image/jpeg,image/png,image/webp';
  input.hidden = true;
  document.querySelector('#source-mode').closest('.toolbar').append(button, input);
  button.addEventListener('click', () => input.click());
  const uploadFile = async (file) => {
    try {
      const docEpoch = documentEpoch;
      if (!file) return;
      if (file.size > 8 * 1024 * 1024) throw new Error('图片最多8 MB');
      button.disabled = true;
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const data = await api('media/upload', { base64 });
      if (docEpoch !== documentEpoch) {
        announce('图片已上传；稿件已切换，请在目标稿件重新插入');
        return;
      }
      view.dispatch({
        changes: {
          from: view.state.selection.main.head,
          insert: model.marker ? '![' + file.name.replace(/[\[\]\r\n]/g, '') + '](' + data.url + ')' : '<img src="'+esc(data.url)+'" alt="'+esc(file.name)+'">',
        },
      });
      announce(data.deduplicated ? '已插入已有图片' : '图片转传成功并已插入');
    } catch (e) {
      announce(e.message);
    } finally {
      button.disabled = false;
      input.value = '';
    }
  };
  joeUploadImage = uploadFile;
  input.addEventListener('change', () => uploadFile(input.files[0]));
}

async function editor() {
  await renderEditorList();
}
function localDateValue(epoch) {
  if (!Number(epoch)) return '';
  const date = new Date(Number(epoch) * 1000),
    pad = (n) => String(n).padStart(2, '0');
  return (
    date.getFullYear() +
    '-' +
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate()) +
    'T' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes())
  );
}
function enhanceEditorControls() {
  const status = document.querySelector('#status'),
    labels = {
      draft: '草稿',
      publish: '已发布',
      private: '私密',
      waiting: '待审核',
      hidden: '隐藏',
    };
  for (const option of status.options) {
    const value = option.value;
    option.value = value;
    option.textContent = labels[value] || value;
  }
  document.querySelector('#title').maxLength = 400;
  if (editorKind === 'page') {
    const label = document.createElement('label');
    label.innerHTML = '页面排序（管理列表）<input id="page-order" type="number" min="0" max="2147483647" step="1" value="' + Number(current.row.order || 0) + '"/><small>数字较小的在前；固定站点导航仍由前端配置。</small>';
    document.querySelector('.advanced').prepend(label);
    label.querySelector('input').addEventListener('input', () => markDirty('order'));
  }
  const dates = document.createElement('div');
  dates.className = 'options';
  dates.innerHTML = ['created', 'modified']
    .map(
      (key) =>
        '<label>' +
        (key === 'created' ? '发布日期（本地时间）' : '更新时间（默认随实际保存更新）') +
        '<input type="datetime-local" id="' +
        key +
        '" value="' +
        localDateValue(current.row[key]) +
        '"/></label>',
    )
    .join('');
  document.querySelector('#editor-options').prepend(dates);
  document.querySelector('.advanced').append(dates.querySelector('label:last-child'));
  const publishDate = dates.querySelector('label:first-child');
  publishDate.style.display = 'grid';
  for (const key of ['created', 'modified'])
    on('#' + key, 'input', () => {
      markDirty(key);
      if (key === 'created') updateWritingActions();
    });
  const moment = current.fields.some(
    (f) => f.name === 'content_kind' && String(f.str_value).trim() === 'moment',
  );
  if (moment)
    for (const id of ['save', 'publish', 'delete'])
      document.querySelector('#' + id).disabled = true;
}
function updateBulkSelection() {
  const count = document.querySelector('#content-selected-count');
  if (!count) return;
  const action = document.querySelector('#content-bulk-action');
  const size = selectedContents.size;
  document.querySelector('.content-bulk-controls').hidden = !size;
  if (!size) action.value = '';
  count.textContent = '已选 ' + size + ' 条';
  document.querySelector('#content-bulk-apply').disabled = !listReady || !size || !action.value;
  const boxes = [...document.querySelectorAll('[data-select-cid]:not(:disabled)')];
  const all = document.querySelector('#content-select-all');
  all.checked = boxes.length > 0 && boxes.every(box => box.checked);
  all.indeterminate = !all.checked && boxes.some(box => box.checked);
  all.disabled = !listReady || !boxes.length;
}
function bindBulkControls() {
  on('#content-bulk-action', 'change', updateBulkSelection);
  on('#content-select-all','change',event=>{
    const checked=event.target.checked;
    for(const box of document.querySelectorAll('[data-select-cid]:not(:disabled)')){box.checked=checked;box.dispatchEvent(new Event('change'));}
  });
  on('#content-bulk-apply','click',async()=>{
    if(!listReady||!selectedContents.size)return;
    if(savingPromise)throw new Error('正在保存，请稍候操作');
    const items=[...selectedContents.values()],active=items.some(item=>Number(item.cid)===Number(current?.row.cid));
    if(active&&!mayDiscard())return;
    const action=document.querySelector('#content-bulk-action').value,
      label=action==='delete'?'删除所选内容':'将所选内容标记为'+contentLabel(action);
    if(!confirm('确认'+label+'（'+items.length+'条）？任一版本冲突会取消整批；状态操作保留访问密码。'))return;
    const button=document.querySelector('#content-bulk-apply');button.disabled=true;
    try{
      await api('content/bulk',{kind:editorKind,action:action==='delete'?'delete':'status',...(action==='delete'?{}:{status:action}),items:items.map(item=>({cid:item.cid,expectedRevision:item.revision}))});
      selectedContents.clear();
      if(active){dirty=false;if(action==='delete'){view?.destroy();view=undefined;articlePreview?.dispose();editorPresentation?.dispose();current=undefined;await editor();}else await openDocument(await api('content/get?cid='+current.row.cid),await api('metas/list'));}
      await refreshArticleList();announce('批量操作已保存；公开变化按原发布队列处理');
    }finally{updateBulkSelection();}
  });
  updateBulkSelection();
}

async function refreshArticleList({ append = false } = {}) {
  const node = document.querySelector('.sidebar ol');
  if (!node) return;
  listRequest?.abort();
  const generation = ++listGeneration, request = listRequest = new AbortController(),
    button = document.querySelector('#content-more'), status = document.querySelector('#content-list-status'),
    query = new URLSearchParams({ kind: editorKind, sort: editorKind === 'page' ? 'order' : 'modified', limit: String(listPageSize), ...listFilters });
  if (append && listCursor) for (const [key, value] of Object.entries(listCursor)) query.set(key, String(value));
  button.disabled = true;listReady=false;updateBulkSelection();
  status.textContent = '正在读取…';
  try {
    const rows = await api('content/list?' + query, undefined, { signal: request.signal });
    if (generation !== listGeneration || !node.isConnected) return;
    if (!append) {node.innerHTML = '';selectedContents.clear();}
    const existing = new Set([...node.querySelectorAll('[data-cid]')].map(n => n.dataset.cid));
    for (const row of rows) {
      if (existing.has(String(row.cid))) continue;
      const item = document.createElement('li'), entry = document.createElement('button');
      entry.dataset.cid = row.cid;
      const state = effectiveStatus(row);
      const scheduled = state === 'publish' && Number(row.created) > Date.now() / 1000;
      const draft = Number(row.workingDraftRevision) > 0;
      const outdated = draft && String(row.workingDraftBaseRevision) !== String(row.revision);
      const modified = localDateValue(row.modified).replace('T', ' ');
      entry.innerHTML = `<span class="row-title"><strong>${esc(row.title || '无题')}</strong>
        <small>#${esc(row.cid)}${draft ? ' · 修改草稿' + (outdated ? '（基于旧版本）' : '') + '：' + esc(row.workingDraftTitle || '无题') : ''}</small></span>
        <span class="row-state" data-state="${esc(scheduled ? 'scheduled' : state)}">${esc(scheduled ? '定时待发布' : contentLabel(state))}</span>
        <small class="row-modified">${modified ? '修改于 ' + esc(modified) : ''}</small>`;
      entry.addEventListener('click', async () => {
        try {
          if (!mayDiscard()) return;
          const endpoint = listFilters.status === 'draft' && draft ? 'content/working-draft' : 'content/get';
          const data = await api(endpoint + '?cid=' + row.cid);
          if (!data) throw new Error('修改草稿已变化，请重新筛选');
          await openDocument(data, await api('metas/list'));
          document.querySelector('#document').focus();
        } catch (error) { announce(error.message); }
      });
      const selection=document.createElement('input');selection.type='checkbox';selection.dataset.selectCid=row.cid;selection.setAttribute('aria-label','选择 '+(row.title||'无题'));
      selection.disabled=Number(row.parent||0)!==0;selection.checked=selectedContents.has(String(row.cid));
      selection.addEventListener('change',()=>{if(selection.checked){if(selectedContents.size>=100&&!selectedContents.has(String(row.cid))){selection.checked=false;announce('每次最多选择100条');}else selectedContents.set(String(row.cid),row);}else selectedContents.delete(String(row.cid));updateBulkSelection();});
      item.className='content-row';item.append(selection,entry); node.append(item);
    }
    listReady=true;updateBulkSelection();
    const last = rows.at(-1);
    listCursor = last ? editorKind === 'page' ? { afterOrder: last.sortOrder, afterCid: last.cid } : { beforeModified: last.modified, beforeCid: last.cid } : null;
    button.hidden = rows.length < listPageSize;
    status.textContent = node.children.length ? '已显示 ' + node.children.length + ' 条' : '没有符合条件的内容';
  } catch (error) {
    if (generation === listGeneration && error.name !== 'AbortError') { status.textContent = '读取失败，请重新筛选或重试'; throw error; }
  } finally { if (generation === listGeneration) button.disabled = false; }
}

function createLocalRender() {
  const renderer = createBrowserRenderer(),
    render = (body, options) => renderer.render(body, options);
  render.dispose = () => renderer.dispose();
  return render;
}
function arrangeJoeLayout(data, metas) {
  const doc = document.querySelector('#document'),
    heading = document.createElement('h1');
  heading.id = 'editing-heading';
  heading.textContent = (data.row.cid ? '编辑' : '撰写') + editorLabel;
  const subtitle = document.createElement('p');
  subtitle.className = 'editor-subtitle';
  subtitle.id = 'editor-subtitle';
  subtitle.textContent = contentLabel(effectiveStatus(data.row));
  doc.prepend(heading, subtitle);
  const saveState = document.createElement('div');
  saveState.className = 'document-status';
  saveState.append(document.querySelector('#save-status'));
  subtitle.replaceWith(saveState);
  saveState.prepend(subtitle);
  const meta = doc.querySelector('.editor-meta'),
    [title, slug, status] = [...meta.children],
    actions = doc.querySelector('.toolbar'),
    previewBar = document.querySelector('#source-mode').closest('.toolbar'),
    split = doc.querySelector('.split'),
    layout = document.createElement('div');
  layout.className = 'joe-layout';
  const writing = document.createElement('section');
  writing.className = 'joe-writing';
  const options = document.createElement('aside');
  options.id = 'editor-options';
  options.className = 'editor-options';
  const card = document.createElement('div');
  card.className = 'editor-card';
  card.append(previewBar, split);
  title.className = 'title-field';
  title.querySelector('input').placeholder = '输入' + editorLabel + '标题';
  writing.append(title, card);
  slug.firstChild.textContent = '公开路径（首次发布）';
  document.querySelector('#slug').readOnly = isPublished(data.row);
  slug.append(
    Object.assign(document.createElement('small'), {
      textContent:
        ['post', 'post_draft'].includes(data.row.type)
          ? '/posts/ 下的路径标识；发布后沿用原地址'
          : '独立页发布前须登记CID与路径',
    }),
  );
  options.append(status);
  const settings = document.createElement('details');
  settings.className = 'writing-settings';
  settings.open = !matchMedia('(max-width:800px)').matches;
  const summary = document.createElement('summary');
  summary.textContent = '发布设置';
  settings.append(summary, options);
  layout.append(writing, settings);
  meta.replaceWith(layout);
  actions.classList.add('editor-actions');
  actions.classList.add('writing-actions');
  actions.prepend(document.querySelector('#autosave-status'));
  document.querySelector('#save').title = '保存（Ctrl / ⌘ + S）';
  document.querySelector('.advanced .toolbar').append(document.querySelector('#delete'));
  doc.append(actions);
  const taxonomy = document.createElement('div');
  taxonomy.className = 'editor-taxonomy';
  options.append(taxonomy, slug, document.querySelector('#translations'));
  refreshJoeMetaControls(metas);
}

function refreshJoeMetaControls(metas) {
  const holder = document.querySelector('.editor-taxonomy'),
    metaSelect = document.querySelector('#meta-select'),
    previousTags = document.querySelector('#tag-input')?.value,
    selected = new Set([...metaSelect.selectedOptions].map(option => Number(option.value)));
  if (!holder) return;
  const categories = document.createElement('section');
  categories.className = 'category-options';
  categories.innerHTML =
    '<h2>分类</h2><div class="category-checkboxes">' +
    metas
      .filter((m) => m.type === 'category')
      .map(
        (m) =>
          '<label><input type="checkbox" data-category="' +
          m.mid +
          '" ' +
          (selected.has(Number(m.mid)) ? 'checked' : '') +
          '/>' +
          esc(m.name) +
          '</label>',
      )
      .join('') +
    '</div>';
  metaSelect.closest('label').hidden = true;
  categories.querySelectorAll('[data-category]').forEach((input) =>
    input.addEventListener('change', () => {
      const option = [...metaSelect.options].find((o) => o.value === input.dataset.category);
      if (option) option.selected = input.checked;
      markDirty('meta-select');
    }),
  );
  const tagLabel = document.createElement('label');
  tagLabel.textContent = '标签';
  const tagInput = document.createElement('input');
  tagInput.id = 'tag-input';
  tagInput.placeholder = '已登记标签，逗号分隔';
  tagInput.value = previousTags ?? metas
    .filter((m) => m.type === 'tag' && selected.has(Number(m.mid)))
    .map((m) => m.name)
    .join(', ');
  const datalist = document.createElement('datalist');
  datalist.id = 'known-tags';
  for (const m of metas.filter((m) => m.type === 'tag'))
    datalist.append(Object.assign(document.createElement('option'), { value: m.name }));
  tagInput.setAttribute('list', 'known-tags');
  const updateTags = () => {
    const names = tagInput.value
        .split(/[,，]/)
        .map((v) => v.trim())
        .filter(Boolean),
      tags = metas.filter((m) => m.type === 'tag'),
      unknown = names.filter((name) => !tags.some((m) => m.name === name || m.slug === name));
    tagInput.setCustomValidity(
      unknown.length ? '标签尚未登记，请在分类/标签管理中创建：' + unknown.join('、') : '',
    );
    for (const option of metaSelect.options) {
      const m = tags.find((t) => String(t.mid) === option.value);
      if (m) option.selected = names.includes(m.name) || names.includes(m.slug);
    }
  };
  tagInput.addEventListener('input', () => { updateTags(); markDirty('meta-select'); });
  tagLabel.append(tagInput, datalist);
  if (previousTags !== undefined) updateTags();
  holder.replaceChildren(categories, tagLabel);
}

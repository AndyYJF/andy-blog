import { mountManagedPage } from './managed-page-editor.js';
import { effectiveStatus, isPublished } from '../lib/content-status.js';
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
  const [rows, metas] = await Promise.all([api(editorListApi), api('metas/list')]);
  app.innerHTML = `<div class="workspace"><div class="document-nav"><div class="toolbar"><button id="new" class="primary">新建${editorLabel}</button><button id="metas">分类/标签</button></div><details class="sidebar"><summary>选择${editorLabel}</summary><ol>${rows.map((r) => `<li><button data-cid="${r.cid}">${esc(r.title || '无题')}<small>${esc(contentLabel(r.type))} · ${esc(contentLabel(effectiveStatus(r)))} · #${r.cid}</small></button></li>`).join('')}</ol></details></div><section class="editor-panel" id="document"><h1>${editorKind === 'page' ? '管理独立页' : '开始写作'}</h1><p>选择${editorLabel}，或新建草稿。</p></section></div>`;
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
    if (editorKind === 'page') announce('独立页保存后取得 CID；发布前需登记既有路由表');
  });
  on('#metas', 'click', async () => metaDialog(await api('metas/list')));
  document.querySelectorAll('[data-cid]').forEach((button) =>
    button.addEventListener('click', async () => {
      try {
        if (!mayDiscard()) return;
        await openDocument(await api(`content/get?cid=${button.dataset.cid}`), metas);
      } catch (e) {
        announce(e.message);
      }
    }),
  );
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
  if (editorKind === 'page' ? data.row.type !== 'page' : !['post', 'post_draft'].includes(data.row.type))
    throw new Error('请在对应的文章或独立页入口编辑');
  managedEditor?.dispose();
  managedEditor = undefined;
  document.querySelector('.sidebar')?.removeAttribute('open');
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
    `<div class="toolbar"><button id="save" class="primary">保存</button><button id="publish">发布</button><button id="translations" ${data.row.cid ? '' : 'disabled'}>译文</button><button id="delete" class="danger" ${data.row.cid ? '' : 'disabled'}>删除</button><span id="autosave-status" class="status" role="status"></span><span class="status" id="save-status">${data.row.cid ? `#${data.row.cid} · 版本 ${data.revision}` : '新草稿'}</span></div><div class="editor-meta"><label>标题<input id="title" maxlength="200" value="${esc(data.row.title)}"/></label><label>slug<input id="slug" maxlength="200" value="${esc(data.row.slug)}"/></label><label>状态<select id="status">${['draft', 'publish', 'private', 'waiting', 'hidden'].map((s) => `<option ${s === effectiveStatus(data.row) ? 'selected' : ''}>${s}</option>`).join('')}</select></label></div><div class="toolbar"><label><input type="checkbox" id="source-mode"/> 源码模式</label><span id="preview-status">交互预览</span></div><div id="newline-warning" ${model.mixed ? '' : 'hidden'} class="warning">检测到混合换行：${esc(JSON.stringify(model.counts))}。无改动将保留原文。实际编辑需明确规范化。<button id="normalize-lf">统一为 LF</button><button id="normalize-crlf">统一为 CRLF</button><pre id="newline-diff"></pre></div>${data.readOnly ? '<p class="warning">旧 HTML、Moments 或历史子草稿正文只读；原文完整保留。</p>' : ''}<div class="split"><div id="code" class="code"></div><iframe id="preview" title="隔离的交互预览" sandbox="allow-scripts"></iframe></div><details><summary>高级设置与修订历史</summary><div class="advanced"><div class="options"><label><input id="allowComment" type="checkbox" ${data.row.allowComment === '1' || data.row.allowComment === 1 ? 'checked' : ''}/> 允许评论</label><label><input id="allowFeed" type="checkbox" ${data.row.allowFeed === '1' || data.row.allowFeed === 1 ? 'checked' : ''}/> 允许订阅</label></div><label>分类 / 标签<select id="meta-select" multiple>${metas.map((m) => `<option value="${m.mid}" ${data.metaIds.includes(Number(m.mid)) ? 'selected' : ''}>${esc(m.type)} · ${esc(m.name)}</option>`).join('')}</select></label><label>自定义字段（JSON，保留历史值）<textarea id="fields">${esc(
      JSON.stringify(
        data.fields.map(({ cid, ...f }) => f),
        null,
        2,
      ),
    )}</textarea></label><label>${editorLabel}访问密码（留空不设密码）<input id="password" type="password" value="${esc(data.row.password)}" autocomplete="off"/></label><div class="toolbar"><button id="history" ${data.row.cid ? '' : 'disabled'}>查看修订</button><button id="download-raw">导出当前原文</button></div><div id="revision-list"></div></div></details><details><summary>发布记录</summary><p>保存成功、请求已接收和上线是不同状态。202 仅表示请求入队。</p><div id="publish-events"></div></details>`;
  arrangeJoeLayout(data, metas);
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
        markdown(),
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
      if (id === 'title') {
        document.querySelector('#editing-heading').textContent =
          '编辑 ' + document.querySelector('#title').value;
        queuePreview();
      }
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
    a.download = `cms-${current.row.cid || 'draft'}.md`;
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
  addFormalControl();
  enhanceEditorControls();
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
  updateAutosaveStatus();
  queuePreview();
}
function autosaveEligible() {
  return (
    current &&
    !current.readOnly &&
    effectiveStatus(current.row) === 'draft' &&
    document.querySelector('#status')?.value === 'draft'
  );
}
function updateAutosaveStatus(message) {
  const node = document.querySelector('#autosave-status');
  if (!node) return;
  const text =
    message || (autosaveEligible() ? '草稿自动保存 · 停止输入3秒后保存' : '此稿件手动保存');
  node.dataset.state = /暂停|失败/.test(text)
    ? 'error'
    : /正在/.test(text)
      ? 'saving'
      : /已.*保存/.test(text)
        ? 'saved'
        : /等待/.test(text)
          ? 'pending'
          : 'neutral';
  if (node.textContent !== text) node.textContent = text;
}
function markDirty(key) {
  if (key) touched.add(key);
  editEpoch++;
  dirty = true;
  if (!autosaveBlocked) autosavePaused = false;
  document.querySelector('#save-status').textContent = '未保存';
  scheduleAutosave();
}
function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  if (!dirty || !autosaveEligible() || autosavePaused) {
    if (!autosavePaused) updateAutosaveStatus();
    return;
  }
  updateAutosaveStatus('草稿自动保存 · 等待输入结束');
  autosaveTimer = setTimeout(async () => {
    try {
      await save(undefined, { automatic: true });
    } catch (error) {
      autosavePaused = true;
      autosaveBlocked = [401, 409, 503].includes(error.status);
      updateAutosaveStatus('自动保存暂停：' + error.message + '；当前输入已保留');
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
    if (automatic && !dirty) return;
  }
  savingPromise = saveCurrent(status, { automatic });
  try {
    return await savingPromise;
  } catch (error) {
    autosavePaused = true;
    autosaveBlocked = [401, 409, 503].includes(error.status);
    clearTimeout(autosaveTimer);
    updateAutosaveStatus('保存暂停：' + error.message + '；当前输入已保留');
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
  updateAutosaveStatus(automatic ? '草稿自动保存 · 保存中' : '保存中');
  const raw = serializeEditor(model, view.state.doc.toString(), { normalizeTo }),
    patch = {},
    fields = JSON.parse(document.querySelector('#fields').value);
  for (const [key, value] of Object.entries({
    title: document.querySelector('#title').value,
    slug: document.querySelector('#slug').value,
    text: raw,
    status: status || document.querySelector('#status').value,
    allowComment: document.querySelector('#allowComment').checked ? '1' : '0',
    allowFeed: document.querySelector('#allowFeed').checked ? '1' : '0',
    password: document.querySelector('#password').value || null,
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
  const result = await api('content/save', body);
  if (docEpoch !== documentEpoch) return result;
  current = result;
  model = editorModel(String(result.row.text ?? ''));
  if (normalizeTo === savedNormalize) normalizeTo = undefined;
  if (editEpoch === savedEpoch) {
    dirty = false;
    touched.clear();
    document.querySelector('#status').value = result.row.status;
  } else dirty = true;
  document.querySelector('#save-status').textContent = dirty
    ? '未保存'
    : `#${result.row.cid} · 版本 ${result.revision}`;
  document.querySelector('#newline-warning').hidden = !model.mixed;
  for (const key of ['created', 'modified']) {
    const input = document.querySelector('#' + key);
    if (input && !touched.has(key) && document.activeElement !== input)
      input.value = localDateValue(result.row[key]);
  }
  document.querySelector('#slug').readOnly = isPublished(result.row);
  document.querySelector('#editor-subtitle').textContent =
    effectiveStatus(result.row) === 'draft' ? '当前正在编辑的是未发布的草稿' : '当前稿件需手动保存';
  for (const id of ['translations', 'history', 'delete', 'formal-preview']) {
    const node = document.querySelector('#' + id);
    if (node) node.disabled = false;
  }
  const savedAt = new Date().toLocaleTimeString();
  updateAutosaveStatus(automatic ? `草稿已自动保存 · ${savedAt}` : '已保存 · ' + savedAt);
  await refreshArticleList();
  await refreshPublish();
  if (!automatic)
    announce(
      result.noop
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
    node.innerHTML = `${data.statusUrl ? `<p><a href="${esc(data.statusUrl)}" target="_blank" rel="noopener">构建状态页</a></p>` : ''}<ul>${data.events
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
      '</select></label><label>名称<input id="meta-name" required/></label><label>slug<input id="meta-slug" required/></label><label>类型<select id="meta-type"><option value="tag">标签</option><option value="category">分类</option></select></label><label>说明<textarea id="meta-description"></textarea></label><label>排序<input id="meta-order" type="number" min="0" value="0"/></label><p><button class="primary">保存</button> <button id="meta-delete" class="danger" type="button" disabled>删除</button></p></form>',
  );
  on('#meta-id', 'change', (e) => {
    const row = metas.find((m) => String(m.mid) === e.target.value);
    for (const field of ['name', 'slug', 'type', 'description', 'order'])
      document.querySelector('#meta-' + field).value =
        row?.[field] ?? (field === 'type' ? 'tag' : field === 'order' ? '0' : '');
    document.querySelector('#meta-delete').disabled = !row;
  });
  on('#meta-form', 'submit', async (e) => {
    e.preventDefault();
    const row = metas.find((m) => String(m.mid) === document.querySelector('#meta-id').value),
      patch = {};
    for (const key of ['name', 'slug', 'type', 'description', 'order']) {
      const input = document.querySelector('#meta-' + key).value,
        value =
          key === 'order'
            ? Number(input)
            : key === 'description' && !input
              ? (row?.description ?? null)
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

async function translationDialog() {
  if (dirty && autosaveEligible()) await save(undefined, { automatic: true });
  if (dirty) throw new Error('请先保存当前源稿，再编辑译文');
  const cid = current.row.cid,
    state = await api(`translation/get?cid=${cid}`),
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
    `<h2>英文译文</h2><p>当前源版本 ${state.source?.source_revision || 0} · <span id="translation-head">head ${head?.translation_revision || 0}</span> · ${esc(head?.publication_state || '尚无译文')}</p><label>历史版本<select id="translation-version"><option value="">新修订</option>${versions.map((v) => `<option value="${v.version_id}">#${v.version_id} · ${esc(v.author)} ${String(v.version_id) === String(head?.approved_version_id) ? '· 已批准' : ''}</option>`).join('')}</select></label><label>标题<input id="translation-title" maxlength="200"/></label><label>摘要<textarea id="translation-summary"></textarea></label><div class="translation-split"><label>正文<textarea id="translation-body"></textarea></label><div><p id="translation-preview-status" role="status">实时预览 · 自动更新</p><iframe id="translation-preview-frame" title="英文实时预览" sandbox="allow-scripts"></iframe></div></div><p id="translation-save-status" role="status">译文草稿自动保存 · 停止输入3秒后保存</p><p><button id="translation-save">保存译文草稿</button> <button id="translation-approve">批准所选版本</button> <button id="translation-toggle">${head?.publication_state === 'disabled' ? '启用' : '禁用'}英文发布</button></p>`,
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
    await translationDialog();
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
    await translationDialog();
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
  else if (page === 'settings') await settings();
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
          insert: '![' + file.name.replace(/[\[\]\r\n]/g, '') + '](' + data.url + ')',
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
    });
  const moment = current.fields.some(
    (f) => f.name === 'content_kind' && String(f.str_value).trim() === 'moment',
  );
  if (moment)
    for (const id of ['save', 'publish', 'delete'])
      document.querySelector('#' + id).disabled = true;
}
async function refreshArticleList() {
  const rows = await api(editorListApi),
    node = document.querySelector('.sidebar ol');
  if (!node) return;
  node.innerHTML = rows
    .map(
      (r) =>
        '<li><button data-cid="' +
        r.cid +
        '">' +
        esc(r.title || '无题') +
        '<small>' +
        esc(contentLabel(r.type)) +
        ' · ' +
        esc(contentLabel(effectiveStatus(r))) +
        ' · #' +
        r.cid +
        '</small></button></li>',
    )
    .join('');
  node.querySelectorAll('[data-cid]').forEach((button) =>
    button.addEventListener('click', async () => {
      try {
        if (!mayDiscard()) return;
        await openDocument(
          await api('content/get?cid=' + button.dataset.cid),
          await api('metas/list'),
        );
      } catch (e) {
        announce(e.message);
      }
    }),
  );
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
  heading.textContent = '编辑 ' + (data.row.title || '新草稿');
  const subtitle = document.createElement('p');
  subtitle.className = 'editor-subtitle';
  subtitle.id = 'editor-subtitle';
  subtitle.textContent =
    effectiveStatus(data.row) === 'draft' ? '当前正在编辑的是未发布的草稿' : '当前稿件需手动保存';
  doc.prepend(heading, subtitle);
  const saveState = document.createElement('div');
  saveState.className = 'document-status';
  saveState.append(
    document.querySelector('#autosave-status'),
    document.querySelector('#save-status'),
  );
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
  layout.append(writing, options);
  meta.replaceWith(layout);
  actions.classList.add('editor-actions');
  actions.append(
    Object.assign(document.createElement('small'), {
      className: 'save-shortcut',
      textContent: 'Ctrl / ⌘ + S 保存',
    }),
  );
  doc.append(actions);
  const taxonomy = document.createElement('div');
  taxonomy.className = 'editor-taxonomy';
  options.append(taxonomy, slug);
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

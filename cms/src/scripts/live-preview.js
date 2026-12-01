import {
  PREVIEW_THEME_KEY,
  previewThemeFromStorage,
} from '../../../scripts/lib/cms-preview-theme.js';
export function createLivePreview({ frame, status, locale = 'zh', read, render, nonce }) {
  let timer,
    controller,
    sequence = 0,
    ready = false,
    pending,
    disposed = false,
    control;
  frame.dataset.theme = previewThemeFromStorage(localStorage);
  const origin = location.origin;
  function send() {
    if (!ready || !pending || disposed) return;
    frame.dataset.flow = pending.flow;
    frame.contentWindow.postMessage(
      { kind: 'cms-preview', theme: frame.dataset.theme || 'dark', ...pending },
      '*',
    );
    status.textContent = '实时预览 · 图表处理中';
  }
  function message(event) {
    if (disposed || event.source !== frame.contentWindow || event.origin !== 'null') return;
    if (event.data?.kind === 'cms-preview-initialized') {
      ready = true;
      send();
    } else if (event.data?.kind === 'cms-preview-ready' && event.data.flow === frame.dataset.flow)
      status.textContent = '实时预览 · 已更新';
    else if (
      event.data?.kind === 'cms-preview-theme' &&
      ['dark', 'light'].includes(event.data.theme)
    ) {
      frame.dataset.theme = event.data.theme === 'dark' ? 'dark' : 'light';
      try {
        localStorage.setItem(PREVIEW_THEME_KEY, frame.dataset.theme);
      } catch {}
      control.queue();
    }
  }
  addEventListener('message', message);
  frame.srcdoc = `<!doctype html><html lang="${locale === 'en' ? 'en' : 'zh-CN'}" data-theme="light"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src ${origin} 'unsafe-inline'; img-src https: data:; font-src ${origin}; connect-src 'none'; frame-src https://music.163.com https://player.bilibili.com"><link rel="stylesheet" href="${origin}/preview.css"><link rel="stylesheet" href="${origin}/katex/katex.min.css"><style>body{padding:0;margin:0}.astro-preview{min-height:100vh}article{max-width:100%}img,svg{max-width:100%}pre{overflow:auto}</style></head><body class="cm-preview-content"><div class="astro-preview astro-preview-standalone"><div class="astro-preview-toolbar"><button type="button" class="astro-preview-theme" data-astro-preview-theme aria-label="切换预览明暗主题">亮色</button><span class="astro-preview-hint">Astro 预览</span></div><article class="prose reading-prose"></article></div><script nonce="${nonce}" src="${origin}/preview-frame.js"></script></body></html>`;
  async function update(turn) {
    try {
      controller = new AbortController();
      const result = await render({ ...read(), locale }, { signal: controller.signal });
      if (disposed || turn !== sequence) return;
      pending = { html: result.html, flow: crypto.randomUUID() };
      if (ready) send();
      else status.textContent = '实时预览 · 等待组件加载';
    } catch (error) {
      if (!disposed && turn === sequence && error.name !== 'AbortError')
        status.textContent = '预览未更新：' + error.message;
    }
  }
  control = {
    queue() {
      if (disposed) return;
      clearTimeout(timer);
      controller?.abort();
      pending = undefined;
      const turn = ++sequence;
      frame.dataset.flow = '';
      status.textContent = '实时预览 · 更新中';
      timer = setTimeout(() => update(turn), 350);
    },
    dispose() {
      disposed = true;
      sequence++;
      clearTimeout(timer);
      controller?.abort();
      removeEventListener('message', message);
      render.dispose?.();
    },
  };
  return control;
}

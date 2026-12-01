import mermaid from 'mermaid';
mermaid.initialize({
  startOnLoad: false,
  securityLevel: 'strict',
  maxTextSize: 50000,
  maxEdges: 200,
  theme: 'default',
});
let generation = 0,
  currentFlow;
addEventListener('click', (event) => {
  if (event.target.closest?.('[data-astro-preview-theme]'))
    parent.postMessage(
      {
        kind: 'cms-preview-theme',
        theme: document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark',
        flow: currentFlow,
      },
      '*',
    );
});
parent.postMessage({ kind: 'cms-preview-initialized' }, '*');
addEventListener('message', async (event) => {
  if (
    event.source !== parent ||
    !event.data ||
    event.data.kind !== 'cms-preview' ||
    typeof event.data.html !== 'string' ||
    event.data.html.length > 2000000
  )
    return;
  const turn = ++generation,
    flow = event.data.flow;
  document.documentElement.dataset.theme = event.data.theme === 'dark' ? 'dark' : 'light';
  currentFlow = flow;
  const theme = document.documentElement.dataset.theme;
  document.querySelector('.astro-preview').dataset.theme = theme;
  const toggle = document.querySelector('[data-astro-preview-theme]');
  toggle.textContent = theme === 'dark' ? '暗色' : '亮色';
  toggle.setAttribute('aria-pressed', String(theme === 'dark'));
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    maxTextSize: 50000,
    maxEdges: 200,
    theme: theme === 'dark' ? 'dark' : 'default',
  });
  document.querySelector('article').innerHTML = event.data.html;
  const diagrams = [...document.querySelectorAll('pre:has(code.language-mermaid)')];
  for (const [index, pre] of diagrams.entries()) {
    if (index >= 12) {
      pre.textContent = '图表数量超过交互预览上限';
      continue;
    }
    const source = pre.textContent;
    const wrap = document.createElement('div');
    wrap.className = 'beoe astro-preview-mermaid-svg diagram-image';
    pre.replaceWith(wrap);
    try {
      const { svg } = await mermaid.render(`diagram-${turn}-${index}`, source, wrap);
      if (turn !== generation) return;
      wrap.innerHTML = svg;
    } catch {
      if (turn !== generation) return;
      pre.textContent = '图表暂无法绘制；原文已保留';
      wrap.replaceWith(pre);
    }
  }
  if (turn === generation) parent.postMessage({ kind: 'cms-preview-ready', flow }, event.origin);
});

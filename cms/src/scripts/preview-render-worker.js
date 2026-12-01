import { renderInteractiveContent } from '../lib/interactive-render.js';
self.addEventListener('message', async ({ data }) => {
  try {
    self.postMessage({ id: data.id, html: await renderInteractiveContent(data) });
  } catch (error) {
    self.postMessage({ id: data?.id, error: '正文暂无法预览：' + error.message });
  }
});

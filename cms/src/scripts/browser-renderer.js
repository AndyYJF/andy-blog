export function createBrowserRenderer() {
  let worker,
    active,
    queued,
    sequence = 0,
    disposed = false;
  function ensure() {
    if (worker) return;
    worker = new Worker(new URL('./preview-render-worker.js', import.meta.url), { type: 'module' });
    worker.addEventListener('message', ({ data }) => {
      if (!active || data.id !== active.id) return;
      const task = active;
      active = undefined;
      clearTimeout(task.timer);
      task.signal?.removeEventListener('abort', task.abort);
      if (!task.cancelled) {
        if (data.error) task.reject(new Error(data.error));
        else task.resolve({ html: data.html });
      }
      start();
    });
    worker.addEventListener('error', (event) =>
      fail(new Error('浏览器预览组件失败：' + (event.message || '请刷新页面'))),
    );
  }
  function fail(error) {
    worker?.terminate();
    worker = undefined;
    if (active) {
      clearTimeout(active.timer);
      active.signal?.removeEventListener('abort', active.abort);
      if (!active.cancelled) active.reject(error);
      active = undefined;
    }
    start();
  }
  function start() {
    if (disposed || active || !queued) return;
    ensure();
    active = queued;
    queued = undefined;
    active.timer = setTimeout(() => fail(new Error('预览处理超时，请减少复杂公式或正文')), 10000);
    worker.postMessage({ id: active.id, ...active.body });
  }
  return {
    render(body, { signal } = {}) {
      return new Promise((resolve, reject) => {
        if (disposed) {
          reject(new Error('预览已关闭'));
          return;
        }
        if (queued) {
          queued.signal?.removeEventListener('abort', queued.abort);
          queued.reject(new DOMException('已更新输入', 'AbortError'));
        }
        const task = { id: ++sequence, body, signal, resolve, reject, cancelled: false };
        task.abort = () => {
          task.cancelled = true;
          reject(new DOMException('已更新输入', 'AbortError'));
          if (queued === task) queued = undefined;
        };
        if (signal?.aborted) {
          task.abort();
          return;
        }
        signal?.addEventListener('abort', task.abort, { once: true });
        queued = task;
        start();
      });
    },
    dispose() {
      disposed = true;
      worker?.terminate();
      for (const task of [active, queued]) {
        if (!task) continue;
        clearTimeout(task.timer);
        task.signal?.removeEventListener('abort', task.abort);
        if (!task.cancelled) task.reject(new DOMException('预览已关闭', 'AbortError'));
      }
      active = queued = undefined;
    },
  };
}

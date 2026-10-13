import { parentPort, workerData } from 'node:worker_threads';
import { renderInteractiveContent } from './interactive-render.js';
try {
  parentPort.postMessage({ ok: true, html: await renderInteractiveContent(workerData) });
} catch {
  parentPort.postMessage({ ok: false });
}

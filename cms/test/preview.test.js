import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { preview } from '../src/lib/preview.js';
test('isolated preview sanitizes raw HTML, shared transforms and math; cancellation and size bounds', async () => {
  process.env.CMS_REPOSITORY_ROOT = fileURLToPath(new URL('../../', import.meta.url));
  const rendered = await preview({
    text: '<!--markdown-->\n# 标题\n\n<script>parent.document.body.remove()</script>\n\n$x^2$\n\n```mermaid\ngraph LR\n A-->B\n```\n',
    title: '测试',
  });
  assert(!rendered.html.includes('<script'));
  assert(rendered.html.includes('<h2'));
  assert(rendered.html.includes('katex'));
  assert(rendered.html.includes('language-mermaid'));
  await assert.rejects(preview({ text: 'x'.repeat(256001) }), (e) => e.status === 413);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    preview({ text: '<!--markdown-->hello' }, { signal: controller.signal }),
    (e) => e.status === 499,
  );
});

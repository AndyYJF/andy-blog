import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkDirective from 'remark-directive';
import remarkRehype from 'remark-rehype';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import rehypeKatex from 'rehype-katex';
import rehypeSlug from 'rehype-slug';
import rehypeAutolinkHeadings from 'rehype-autolink-headings';
import rehypeStringify from 'rehype-stringify';
import { prepareArticleBody } from '../../../scripts/lib/content-body.js';
import { markdownSanitizeSchema } from '../../../astro/src/lib/markdown-sanitize.js';
import { remarkCustomDirectives } from '../../../astro/src/plugins/remark-directives.js';
import { rehypeDemoteH1 } from '../../../astro/src/plugins/rehype-demote-h1.js';
import { rehypeWrapTables } from '../../../astro/src/plugins/rehype-wrap-tables.js';
const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath)
  .use(remarkDirective)
  .use(remarkCustomDirectives, { network: false })
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRaw)
  .use(rehypeSanitize, markdownSanitizeSchema)
  .use(rehypeKatex)
  .use(rehypeDemoteH1)
  .use(rehypeWrapTables)
  .use(rehypeSlug)
  .use(rehypeAutolinkHeadings, {
    behavior: 'append',
    content: { type: 'text', value: '#' },
    properties: { className: ['anchor'], ariaLabel: '标题链接' },
  })
  .use(rehypeStringify);
// Browser and isolated server previews share the lightweight renderer.
// Full Astro/Shiki/Playwright processing belongs to the formal build.
export async function renderInteractiveContent({ text, cid = 0, title = '', locale = 'zh' }) {
  if (typeof text !== 'string' || new TextEncoder().encode(text).length > 256000)
    throw new Error('实时预览最多256KB');
  const raw = locale === 'en' ? '<!--markdown-->' + text : text;
  const prepared = prepareArticleBody({ cid, title, text: raw }, { translation: locale === 'en' });
  return String(await processor.process(prepared.body));
}

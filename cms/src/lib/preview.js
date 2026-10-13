import { HttpError } from './db.js';
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { repositoryRoot } from './repository.js';
let active = 0;
export async function preview({ text, cid = 0, title = '', locale = 'zh' }, { signal } = {}) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 256000)
    throw new HttpError(413, '交互预览最多 256 KB');
  if (
    !Number.isInteger(cid) ||
    cid < 0 ||
    cid > 4294967295 ||
    typeof title !== 'string' ||
    [...title].length > 200
  )
    throw new HttpError(400, '预览内容标识或标题无效');
  if (!['zh', 'en'].includes(locale)) throw new HttpError(400, '预览语言无效');
  if (active >= 2) throw new HttpError(429, '预览正在处理，请稍后');
  active++;
  try {
    const html = await new Promise((resolve, reject) => {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) =>
            !(
              /^(?:CMS_|DB_|SSH_)/.test(key) ||
              (!key.startsWith('PUBLIC_') && /(?:PASSWORD|SECRET|TOKEN|API_KEY)/.test(key))
            ),
        ),
      );
      const worker = new Worker(path.join(repositoryRoot(), 'cms/src/lib/preview-worker.mjs'), {
        workerData: { text, cid, title, locale },
        env,
        resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
      });
      let settled = false;
      const done = async (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        await worker.terminate();
        error ? reject(error) : resolve(value);
      };
      const abort = () => done(new HttpError(499, '预览已取消')),
        timer = setTimeout(
          () => done(new HttpError(504, '预览处理超时，请减少正文或复杂公式')),
          10000,
        );
      worker.once('message', (message) =>
        message.ok ? done(null, message.html) : done(new HttpError(422, '正文暂无法预览')),
      );
      worker.once('error', () => done(new HttpError(422, '预览处理失败或超出内存限制')));
      worker.once('exit', (code) => {
        if (!settled) done(new HttpError(422, `预览提前结束（${code}）`));
      });
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort, { once: true });
    });
    return {
      html,
      kind: 'interactive',
      warnings: ['交互预览；图表在浏览器绘制，歌曲资料待正式构建补全'],
    };
  } finally {
    active--;
  }
}

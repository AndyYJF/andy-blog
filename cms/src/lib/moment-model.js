import { HttpError } from './db.js';
const fail = (message) => { throw new HttpError(422, message); };
export function momentText(raw) {
  return String(raw ?? '').replace(/^<!--markdown-->\s*/i, '');
}
export function normalizeMoment(input, before, now = Math.floor(Date.now() / 1000)) {
  if (!input || typeof input.text !== 'string') fail('闲话文字无效');
  const text = input.text.trim();
  if (text.length > 1048500) fail('闲话文字过长');
  if (!['draft', 'publish'].includes(input.status)) fail('请选择草稿或公开');
  if (!Array.isArray(input.images) || input.images.length > 9) fail('闲话最多九张图片');
  const images = input.images.map((image) => {
    const src = String(image?.src || image?.url || '').trim();
    let valid = src.startsWith('/') && !src.startsWith('//') && !src.includes('\\');
    try { const url = new URL(src); valid = ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password; } catch {}
    if (!valid || src.length > 4096 || /[\u0000-\u001f]/.test(src)) fail('图片须为 http(s) 或站内路径');
    const value = { src };
    for (const key of ['width', 'height', 'aid']) {
      if (image[key] !== undefined && image[key] !== null) {
        const n = Number(image[key]);
        if (!Number.isSafeInteger(n) || n < 1) fail('图片尺寸或附件编号无效');
        value[key] = n;
      }
    }
    if (image.alt !== undefined) value.alt = [...String(image.alt)].slice(0, 120).join('');
    return value;
  });
  if (!text && !images.length) fail('请输入文字或添加图片');
  if (!Array.isArray(input.topics) || input.topics.length > 100) fail('话题无效');
  const topics = [...new Set(input.topics.map((topic) => [...String(topic).trim()].slice(0, 32).join('')).filter(Boolean))];
  const unchanged = before && text.replace(/\r\n|\r/g, '\n') === momentText(before.row.text).trim().replace(/\r\n|\r/g, '\n');
  const firstLine = text.split(/\r\n|\n|\r/).map((line) => line.trim()).find(Boolean) || '';
  const plain = firstLine.replace(/[#>*_`\[\]()]/g, '').trim();
  const title = unchanged ? before.row.title : plain ? [...plain].slice(0, 40).join('') : `闲话 · ${new Date((now + 28800) * 1000).toISOString().slice(0, 10)}`;
  return { text, images, topics, title, body: unchanged ? before.row.text : '<!--markdown-->' + text, status: input.status };
}

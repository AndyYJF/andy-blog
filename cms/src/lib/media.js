import sharp from 'sharp';
import crypto from 'node:crypto';
import { HttpError, requireAuthoring } from './db.js';
export async function encodeImage(data) {
  if (!Buffer.isBuffer(data) || data.length > 8 * 1024 * 1024 || data.length < 12)
    throw new HttpError(413, '图片大小应为 12 字节至 8 MB');
  const jpeg = data[0] === 255 && data[1] === 216 && data[2] === 255,
    png = data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    webp = data.subarray(0, 4).toString() === 'RIFF' && data.subarray(8, 12).toString() === 'WEBP';
  if (!jpeg && !png && !webp)
    throw new HttpError(415, '仅接收 JPEG、PNG、WebP；SVG、GIF 与动画不支持');
  if (png) {
    let offset = 8;
    while (offset + 12 <= data.length) {
      const length = data.readUInt32BE(offset),
        type = data.subarray(offset + 4, offset + 8).toString('ascii');
      if (type === 'acTL') throw new HttpError(415, '不支持 APNG 动画');
      if (length > data.length - offset - 12) break;
      offset += length + 12;
      if (type === 'IEND') break;
    }
  }
  if (webp) {
    let offset = 12;
    while (offset + 8 <= data.length) {
      const type = data.subarray(offset, offset + 4).toString('ascii'),
        length = data.readUInt32LE(offset + 4);
      if (type === 'ANIM' || type === 'ANMF') throw new HttpError(415, '不支持 WebP 动画');
      if (length > data.length - offset - 8) break;
      offset += 8 + length + (length % 2);
    }
  }
  try {
    const input = sharp(data, { limitInputPixels: 20000000, failOn: 'error', animated: true }),
      metadata = await input.metadata();
    if (!['jpeg', 'png', 'webp'].includes(metadata.format) || Number(metadata.pages || 1) > 1)
      throw new HttpError(415, '不支持动画或伪装格式');
    if (!metadata.width || !metadata.height || Math.max(metadata.width, metadata.height) > 12000)
      throw new HttpError(413, '图片尺寸过大');
    const output = await input
      .rotate()
      .webp({ quality: 85, effort: 4 })
      .timeout({ seconds: 5 })
      .toBuffer({ resolveWithObject: true });
    return {
      data: output.data,
      sha256: crypto.createHash('sha256').update(output.data).digest('hex'),
      width: output.info.width,
      height: output.info.height,
      mime: 'image/webp',
    };
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(415, '图片解码或编码失败');
  }
}
function allowedOrigin(raw) {
  const url = new URL(raw);
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))
  )
    throw new Error('media requires HTTPS or local mock');
  return url;
}
export async function uploadImage(
  db,
  input,
  { apiUrl, publicOrigin, token, fetchImpl = fetch } = {},
) {
  if (!apiUrl || !publicOrigin || !token) throw new HttpError(503, '图床尚未配置');
  const endpoint = allowedOrigin(apiUrl),
    origin = allowedOrigin(publicOrigin).origin,
    image = await encodeImage(input),
    conn = await db.getConnection(),
    lock = `cms-img:${image.sha256.slice(0, 55)}`;
  let acquired = false;
  try {
    const [[lease]] = await conn.query('SELECT GET_LOCK(?,10) acquired', [lock]);
    if (Number(lease.acquired) !== 1) throw new HttpError(429, '同一图片正在处理');
    acquired = true;
    const [[existing]] = await conn.query('SELECT * FROM cms_media WHERE sha256=?', [image.sha256]);
    if (existing) return { ...existing, deduplicated: true };
    await conn.beginTransaction();
    await requireAuthoring(conn);
    const form = new FormData();
    form.set('file', new Blob([image.data], { type: image.mime }), `${image.sha256}.webp`);
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      body: form,
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new HttpError(502, `图床上传失败（${response.status}）`);
    const reader = response.body.getReader();
    let count = 0,
      parts = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      count += value.length;
      if (count > 32000) {
        await reader.cancel();
        throw new HttpError(502, '图床响应过大');
      }
      parts.push(value);
    }
    const result = JSON.parse(Buffer.concat(parts).toString()),
      url = new URL(result?.data?.links?.url);
    if (result.status !== true || url.origin !== origin || url.username || url.password)
      throw new HttpError(502, '图床响应协议或图片来源不匹配');
    const [row] = await conn.query(
      'INSERT INTO cms_media(sha256,url,mime,width,height,created_at) VALUES(?,?,?,?,?,UNIX_TIMESTAMP())',
      [image.sha256, url.href, image.mime, image.width, image.height],
    );
    await conn.commit();
    return {
      media_id: String(row.insertId),
      sha256: image.sha256,
      url: url.href,
      mime: image.mime,
      width: image.width,
      height: image.height,
      deduplicated: false,
    };
  } catch (e) {
    await conn.rollback();
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, '图床响应无效或暂时不可用');
  } finally {
    if (acquired) await conn.query('SELECT RELEASE_LOCK(?)', [lock]);
    conn.release();
  }
}

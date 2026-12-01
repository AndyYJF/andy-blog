import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { formalBuild } from '../../scripts/lib/cms-formal-build.js';
import { containedFile } from '../../scripts/lib/cms-contracts.js';
import { atomicJson } from '../../scripts/lib/cms-package.js';
const root = process.env.CMS_PREVIEW_WORK_ROOT,
  repo = process.env.CMS_PREVIEW_REPOSITORY,
  origin = process.env.CMS_PREVIEW_ORIGIN;
if (!root || !repo || !origin || !path.isAbsolute(root) || !path.isAbsolute(repo))
  throw new Error('absolute private preview work root/repository and dedicated origin required');
const site = new URL(origin);
if (
  site.origin !== origin ||
  (site.protocol !== 'https:' &&
    !(site.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(site.hostname)))
)
  throw new Error('invalid preview origin');
const secret = (await fs.readFile(process.env.CMS_PREVIEW_SECRET_FILE, 'utf8')).trim();
if (secret.length < 32) throw new Error('preview signing secret too short');
await fs.mkdir(root, { recursive: true, mode: 0o700 });
const jobs = new Map(),
  nonces = new Map();
let active = false;
for (const file of await fs.readdir(root)) {
  if (!/^[a-f0-9-]{36}$/.test(file)) continue;
  try {
    const metadata = JSON.parse(await fs.readFile(path.join(root, file, 'job.json'), 'utf8'));
    if (metadata.expiresAt > Date.now()) {
      if (metadata.status === 'building') metadata.status = 'failed';
      jobs.set(file, metadata);
    }
  } catch {}
}
const send = (response, status, data) => {
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  });
  response.end(JSON.stringify(data));
};
async function signedInput(request) {
  let parts = [],
    size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 32 * 1024 * 1024) throw new Error('preview payload too large');
    parts.push(chunk);
  }
  const raw = Buffer.concat(parts),
    signature = request.headers['x-signature'],
    expected = `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`;
  if (
    typeof signature !== 'string' ||
    signature.length !== expected.length ||
    !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
  )
    throw new Error('preview signature invalid');
  const payload = JSON.parse(raw);
  if (
    Math.abs(Math.floor(Date.now() / 1000) - payload.ts) > 120 ||
    !Number.isInteger(payload.ts) ||
    !/^[a-f0-9]{32}$/.test(payload.nonce) ||
    nonces.has(payload.nonce)
  )
    throw new Error('preview freshness/replay check failed');
  const now = Date.now();
  for (const [nonce, time] of nonces) if (time + 300000 < now) nonces.delete(nonce);
  nonces.set(payload.nonce, now);
  return payload;
}
const viewUrl = (job) => `${origin}/preview/${job.id}/${job.token}/`;
http
  .createServer(async (request, response) => {
    try {
      const url = new URL(request.url, origin);
      if (request.method === 'POST' && ['/request', '/status'].includes(url.pathname)) {
        const payload = await signedInput(request);
        if (url.pathname === '/status') {
          const job = jobs.get(payload.jobId);
          if (!job || job.expiresAt <= Date.now())
            return send(response, 404, { error: 'preview expired' });
          return send(response, 200, {
            jobId: job.id,
            status: job.status,
            expiresAt: job.expiresAt,
            previewUrl: job.status === 'ready' ? viewUrl(job) : null,
          });
        }
        if (active) return send(response, 429, { error: 'preview build busy' });
        if (jobs.size >= 20)
          return send(response, 503, {
            error: 'private preview retention limit reached; archive expired jobs first',
          });
        const id = crypto.randomUUID(),
          job = {
            id,
            token: crypto.randomBytes(32).toString('hex'),
            status: 'building',
            expiresAt: Date.now() + 600000,
            cid: payload.cid,
            baseRevision: payload.baseRevision,
          };
        jobs.set(id, job);
        active = true;
        await fs.mkdir(path.join(root, id), { mode: 0o700 });
        await atomicJson(path.join(root, id, 'job.json'), job);
        send(response, 202, { jobId: id, status: 'building', expiresAt: job.expiresAt });
        formalBuild(repo, path.join(root, id, 'work'), payload)
          .then(async (result) => {
            Object.assign(job, result, { status: 'ready' });
            await atomicJson(path.join(root, id, 'job.json'), job);
          })
          .catch(async () => {
            job.status = 'failed';
            await atomicJson(path.join(root, id, 'job.json'), job);
          })
          .finally(() => {
            active = false;
          });
        return;
      }
      const match = /^\/preview\/([a-f0-9-]{36})\/([a-f0-9]{64})\/(.*)$/.exec(url.pathname);
      if (request.method !== 'GET' || !match) return send(response, 404, { error: 'not found' });
      const job = jobs.get(match[1]);
      if (
        !job ||
        job.expiresAt <= Date.now() ||
        !crypto.timingSafeEqual(Buffer.from(job.token), Buffer.from(match[2]))
      )
        return send(response, 403, { error: 'preview access expired or invalid' });
      if (job.status !== 'ready') return send(response, 409, { error: 'preview not ready' });
      const prefix = `/preview/${job.id}/${job.token}/`,
        relative = match[3] || job.html;
      if (
        relative !== job.html &&
        !/^(?:(?:_astro|beoe)\/[a-zA-Z0-9_.-]+|katex\/katex\.min\.css|katex\/fonts\/[a-zA-Z0-9_.-]+)$/.test(
          relative,
        )
      )
        return send(response, 404, { error: 'asset not allowed' });
      const file = await containedFile(job.dist, relative),
        ext = path.extname(file),
        types = {
          '.html': 'text/html; charset=utf-8',
          '.css': 'text/css; charset=utf-8',
          '.svg': 'image/svg+xml',
          '.woff2': 'font/woff2',
          '.woff': 'font/woff',
          '.png': 'image/png',
          '.jpg': 'image/jpeg',
          '.webp': 'image/webp',
        };
      if (!types[ext]) return send(response, 404, { error: 'asset type not allowed' });
      let body = await fs.readFile(file);
      if (ext === '.html') {
        let text = body
          .toString('utf8')
          .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
          .replace(/<link\b[^>]*\brel=["']modulepreload["'][^>]*>/gi, '')
          .replace(
            /(href|src|srcset)="\/(?:_astro|beoe)\//g,
            (_, attribute) =>
              `${attribute}="${prefix}${_.includes('/_astro/') ? '_astro' : 'beoe'}/`,
          );
        text = text.replace(/\bsrc="\/(?!preview\/)([^"]+)"/g, 'src="https://www.andy-y.cn/$1"');
        if (text.includes('class="katex'))
          text = text.replace(
            '</head>',
            `<link rel="stylesheet" href="${prefix}katex/katex.min.css"></head>`,
          );
        body = Buffer.from(text);
      }
      if (ext === '.css')
        body = Buffer.from(
          body
            .toString('utf8')
            .replace(/url\((['"]?)\/(?:_astro|beoe)\//g, (match) =>
              match.replace(/\/(?:_astro|beoe)\//, (pathPart) => prefix + pathPart.slice(1)),
            ),
        );
      response.writeHead(200, {
        'Content-Type': types[ext],
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex,nofollow',
        'Content-Security-Policy':
          "default-src 'none'; script-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox",
      });
      response.end(body);
    } catch {
      send(response, 403, { error: 'preview request rejected' });
    }
  })
  .listen(
    Number(process.env.CMS_PREVIEW_PORT || 4328),
    process.env.CMS_PREVIEW_HOST || '127.0.0.1',
    () => console.log('Private CMS preview service listening.'),
  );

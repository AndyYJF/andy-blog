import crypto from 'node:crypto';
import { defineMiddleware } from 'astro:middleware';
import { securityConfig } from './lib/security.js';
export const onRequest = defineMiddleware(async (context, next) => {
  const nonce = crypto.randomBytes(18).toString('base64'),
    cfg = securityConfig();
  context.locals.cspNonce = nonce;
  let response = await next();
  if (response.headers.get('content-type')?.includes('text/html')) {
    const html = (await response.text()).replace(
      /<script\b(?![^>]*\bnonce=)/gi,
      `<script nonce="${nonce}"`,
    );
    response = new Response(html, { status: response.status, headers: response.headers });
  }
  if (!cfg.secure && process.env.CMS_LOCAL_INSTANCE)
    response.headers.set('X-CMS-Local-Instance', process.env.CMS_LOCAL_INSTANCE);
  const formal = process.env.CMS_FORMAL_PREVIEW_ORIGIN
    ? new URL(process.env.CMS_FORMAL_PREVIEW_ORIGIN).origin
    : '';
  response.headers.set(
    'Content-Security-Policy',
    `default-src 'self'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; font-src 'self' data:; connect-src 'self'; frame-src 'self' about: ${formal}; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'`,
  );
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'no-referrer');
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (cfg.secure) response.headers.set('Strict-Transport-Security', 'max-age=31536000');
  return response;
});

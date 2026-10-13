// Freeze only the already observed music-provider response during shadow builds.
// Normal publication and CMS preview do not load this module.
import fs from 'node:fs';
const file = process.env.SHADOW_NETEASE_METADATA;
if (!file) throw new Error('shadow metadata input required');
const metadata = JSON.parse(fs.readFileSync(file, 'utf8'));
if (!metadata || Array.isArray(metadata) || typeof metadata !== 'object') throw new Error('invalid shadow metadata');
for (const [id, value] of Object.entries(metadata)) {
  if (!/^\d{1,12}$/.test(id) || (value !== null && (typeof value.title !== 'string' || typeof value.artist !== 'string' || !(value.cover === null || typeof value.cover === 'string')))) throw new Error('invalid frozen song metadata');
}
const original = globalThis.fetch;
let missing = false;
process.on('exit', () => { if (missing) process.exitCode = 65; });
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.origin !== 'https://music.163.com' || url.pathname !== '/api/song/detail/') return original(input, init);
  const match = /^\[(\d{1,12})\]$/.exec(url.searchParams.get('ids') || '');
  if (!match || !Object.hasOwn(metadata, match[1])) {
    missing = true;
    throw new Error('music response outside frozen shadow inputs');
  }
  const value = metadata[match[1]];
  const body = { songs: value === null ? [] : [{ name: value.title, artists: [{ name: value.artist }], album: { picUrl: value.cover } }] };
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
};

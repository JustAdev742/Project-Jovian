import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import zlib from 'node:zlib';
import Fastify, { type FastifyInstance } from 'fastify';
import { leanResponses } from '../../middleware/lean';
import { playRoutes } from './play.routes';

let app: FastifyInstance;
before(async () => { app = Fastify({ ignoreTrailingSlash: true }); /* as in index.ts */ leanResponses(app); await app.register(playRoutes); await app.ready(); });
after(() => app.close());

test('the copy that this server hands out is the current one', () => {
  const tool = path.join(__dirname, '../../../../tools/stage-play.mjs');
  if (fs.existsSync(tool)) execFileSync(process.execPath, [tool, '--check'], { stdio: 'pipe' });
});
test('the page, shut off from other sites, and everything it loads', async () => {
  for (const url of ['/play', '/play/', '/play/page']) assert.equal((await app.inject(url)).headers.location, '/play/page/', url);
  const page = await app.inject('/play/page/');
  assert.equal(page.statusCode, 200); assert.match(String(page.headers['content-type']), /html/); assert.match(String(page.headers['content-security-policy']), /default-src 'none'/);
  for (const h of ['cross-origin-opener-policy', 'cross-origin-embedder-policy', 'cross-origin-resource-policy']) assert.ok(page.headers[h], h);
  const todo = ['/play/page/'], seen = new Set<string>(); // follow every import, as a browser does
  while (todo.length) {
    const url = todo.pop()!; if (seen.has(url)) continue; seen.add(url);
    const r = await app.inject(url); assert.equal(r.statusCode, 200, url); if (url.endsWith('.woff2')) continue;
    for (const [, a, b] of r.body.matchAll(/(?:^import\b[^'"\n]*|\bfrom |new Worker\(|url\()['"(]?((?:\.\.?\/)[\w./-]+)['")]|import\('(\.\.?\/[\w./-]+)'\)/gm)) todo.push(new URL(a ?? b, 'http://x' + url).pathname);
  }
  assert.ok(seen.has('/play/carrier.mjs') && seen.has('/play/page/worker.mjs') && seen.has('/play/fonts/plex.woff2') && seen.size > 15, [...seen].join(' '));
});
test('small to send, and not sent twice', async () => {
  const plain = await app.inject('/play/translate.mjs'), packed = await app.inject({ url: '/play/translate.mjs', headers: { 'accept-encoding': 'gzip' } });
  assert.equal(packed.headers['content-encoding'], 'gzip'); assert.ok(packed.rawPayload.length < plain.rawPayload.length / 2); assert.deepEqual(zlib.gunzipSync(packed.rawPayload), plain.rawPayload);
  const again = await app.inject({ url: '/play/translate.mjs', headers: { 'if-none-match': `W/${plain.headers.etag}` } }); assert.equal(again.statusCode, 304); assert.equal(again.rawPayload.length, 0);
});
test('no game, and nothing but the list', async () => {
  const { made, ...offer } = (await app.inject('/play/game/')).json(); assert.deepEqual(offer, { direct: true }); assert.match(made, /^[\w-]{22}$/);
  assert.ok((await app.inject('/play/page/')).body.includes(`<meta name="nova-made" content="${made}">`), 'the page says which one it is');
  // What a device keeps to open the page while the server sleeps: all of it is there, under the tag it says, and nothing big.
  const kept = (await app.inject('/play/files/')).json(); assert.equal(kept.made, made); assert.ok(Object.keys(kept.files).length > 40 && kept.files['page/'] && kept.files['page/always.mjs'] && !Object.keys(kept.files).some((f) => /lock|\.(dll|json|txt)$/.test(f)));
  for (const [f, tag] of Object.entries(kept.files)) { const r = await app.inject('/play/' + f); assert.equal(r.statusCode, 200, f); assert.equal(r.headers.etag, `"${tag}"`, f); }
  assert.equal((await app.inject('/play/page/always.mjs')).headers['service-worker-allowed'], '/play'); assert.equal((await app.inject('/play/page/worker.mjs')).headers['service-worker-allowed'], undefined);
  for (const url of ['/play/../package.json', '/play/%2e%2e/package.json', '/play/serve.mjs', '/play/game/FortniteGame/x.pak', '/play/page/nothing']) assert.equal((await app.inject(url)).statusCode, 404, url);
});
test('it starts whether or not the server ignores a slash at the end', async () => {
  const plain = Fastify(); await plain.register(playRoutes); await plain.ready();
  assert.equal((await plain.inject('/play/')).headers.location, '/play/page/'); assert.equal((await plain.inject('/play/page/')).statusCode, 200); await plain.close();
});

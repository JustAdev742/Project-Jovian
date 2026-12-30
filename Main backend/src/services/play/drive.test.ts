import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';

// The player's own Google Drive: the page may only talk to Google when this server has a client id for it, and only to Google's files.
async function page(client?: string) {
  if (client === undefined) delete process.env.NOVA_GOOGLE_CLIENT; else process.env.NOVA_GOOGLE_CLIENT = client;
  const path = require.resolve('./play.routes'); delete require.cache[path];
  const { playRoutes } = require('./play.routes'), app = Fastify(); await app.register(playRoutes);
  const { made: _made, ...game } = (await app.inject('/play/game/')).json(), rules = String((await app.inject('/play/page/')).headers['content-security-policy']); await app.close();
  return { game, connect: /connect-src ([^;]*)/.exec(rules)?.[1] };
}
test('with a client id the page may use Google Drive, and nothing else', async () => {
  const id = '1234567890-abc123.apps.googleusercontent.com';
  assert.deepEqual(await page(` ${id}\n`), { game: { direct: true, drive: id }, connect: "'self' https://www.googleapis.com" });
});
test('without one, or with something else, it stays closed', async () => {
  for (const x of [undefined, '', 'something', "x.apps.googleusercontent.com; script-src *", 'https://evil.example/.apps.googleusercontent.com'])
    assert.deepEqual(await page(x), { game: { direct: true }, connect: "'self'" }, String(x));
});

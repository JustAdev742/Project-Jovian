/**
 * What the played versions are sent, byte for byte apart from dates and the account.
 *
 * Every rule for another version is a chance to break one that works. If a line here changes on purpose, check it in the
 * real game first, then put the new value in. Recorded 2026-12-26, before the rules for Chapters 1 to 4 went in.
 * Changed since: 1.10's locker says season 1 instead of 7 (the game signed in with it the same day). 2026-12-28: 1.10's
 * settings give a player 240 seconds to load the island (a real match took a player in with them the same day). 2026-12-29:
 * the welcome message no longer names a season (seen in the real 1.10 the same day; 7.40 gets the same text, not seen there).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-pinned-'));
process.env.NOVA_CLOUDSTORAGE_DIR = path.join(DIR, 'cloud');
process.env.NOVA_DB_PATH = path.join(DIR, 'test.db');
const UA = {
  '1.10': 'Fortnite/++Fortnite+Release-Cert-CL-3790078 Windows/10.0.26100.1.768.64bit',
  '7.40': 'Fortnite/++Fortnite+Release-7.40-CL-5046157 Windows/10.0.17763.1.256.64bit',
};
const ME = 'a'.repeat(32);
const PINNED: Record<string, string> = {
  '1.10 athena': 'f0896fb1a346',
  '1.10 campaign': '1fa963e65084',
  '1.10 common_core': '753872fcfd13',
  '1.10 common_public': 'fa46fcc695f9',
  '1.10 content page': '34924bb36c12',
  '1.10 profile0': 'aa33e6939680',
  '1.10 settings list': '64c5cccbc1ec',
  '1.10 timeline': 'ef61a7d29a81',
  '7.40 athena': '69c6fecbc4fe',
  '7.40 campaign': '1fa963e65084',
  '7.40 common_core': '753872fcfd13',
  '7.40 common_public': 'fa46fcc695f9',
  '7.40 content page': 'd95447e059ab',
  '7.40 profile0': 'aa33e6939680',
  '7.40 settings list': 'e4f8c8652d7b',
  '7.40 timeline': 'bf7061cec0b2',
};
let app: any;
before(async () => {
  const { initDatabase } = (await import('../database')) as any;
  await initDatabase();
  const { versionRouter } = (await import('../middleware/version-router')) as any;
  app = (await import('fastify')).default();
  app.addHook('onRequest', versionRouter);
  await app.register(((await import('../services/cloudstorage/cloudstorage.routes')) as any).cloudstorageRoutes);
  await app.register(((await import('../services/social/social.routes')) as any).socialRoutes);
  await app.register(((await import('../services/mcp/mcp.routes')) as any).mcpRoutes);
  await app.ready();
});
after(async () => { await app.close(); try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* still open on Windows */ } });

const REQUESTS: [string, any][] = [
  ['settings list', { url: '/fortnite/api/cloudstorage/system' }],
  ['content page', { url: '/content/api/pages/fortnite-game' }],
  ['timeline', { url: '/fortnite/api/calendar/v1/timeline' }],
  ...['athena', 'common_core', 'common_public', 'campaign', 'profile0'].map((p): [string, any] =>
    [p, { method: 'POST', url: `/fortnite/api/game/v2/profile/${ME}/public/QueryProfile?profileId=${p}&rvn=-1`, payload: {} }]),
];

for (const who of Object.keys(UA) as (keyof typeof UA)[]) test(`${who} gets what it always got`, async () => {
  for (const [name, request] of REQUESTS) {
    const r = await app.inject({ ...request, headers: { 'user-agent': UA[who] } });
    assert.equal(r.statusCode, 200, name);
    const text = r.payload.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'DATE');
    const hash = crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);
    if (process.env.NOVA_PIN) console.log(`  '${who} ${name}': '${hash}',`);
    else assert.equal(hash, PINNED[`${who} ${name}`], `${who} ${name}`);
  }
});

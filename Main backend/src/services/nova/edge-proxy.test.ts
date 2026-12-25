/**
 * The player-side half of Nova's server (nova-proxy/edge.js) against the real routes.
 *
 * The claim being tested is "far less traffic, and the game cannot tell". So every check is either
 * "the answer is identical to asking the server directly" or "this did not reach the server".
 *
 * Run: npm test
 */
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import Fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import formbody from '@fastify/formbody';

const DB = path.join(os.tmpdir(), `nova-edge-${process.pid}.db`);
process.env.NOVA_DB_PATH = DB;
const { createEdge } = require(path.resolve(__dirname, '../../../../nova-proxy/edge.js'));

const UA = 'Fortnite/++Fortnite+Release-7.40-CL-5046157 Windows/10.0.17763';
let app: FastifyInstance;
let direct = '';
let proxied = '';
let edge: any;
let front: http.Server;
let agentSrv: http.Server;
let agentSaw: string[] = [];
let serverSaw: { method: string; url: string; edge?: string; inm?: string }[] = [];
let wire = 0;
let token = '';
let acct = '';
let upstreamDown = false;

const listen = (s: http.Server) => new Promise<string>((r) => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));

before(async () => {
  const load = async (p: string) => (await import(p)) as any;
  await (await load('../../database')).initDatabase();
  app = Fastify({ logger: false, maxParamLength: 10000 });
  await app.register(cors, { origin: true, credentials: true });
  await app.register(formbody);
  app.addHook('onRequest', async (req, reply) => {
    serverSaw.push({ method: req.method, url: req.url, edge: req.headers['x-nova-edge'] as string, inm: req.headers['if-none-match'] as string });
    if (upstreamDown) reply.raw.destroy();
  });
  app.addHook('onRequest', (await load('../../middleware/version-router')).versionRouter);
  (await load('../../middleware/lean')).leanResponses(app);
  app.addHook('onSend', (_q, _r, p, done) => { if (typeof p === 'string' || Buffer.isBuffer(p)) wire += p.length; done(null, p); });
  for (const [m, f] of [['../auth/auth.routes', 'authRoutes'], ['../mcp/mcp.routes', 'mcpRoutes'], ['../social/social.routes', 'socialRoutes'],
    ['../storefront/storefront.routes', 'storefrontRoutes'], ['../cloudstorage/cloudstorage.routes', 'cloudstorageRoutes'],
    ['../matchmaking/matchmaking.routes', 'matchmakingRoutes'], ['./nova.routes', 'novaRoutes']]) await app.register((await load(m))[f]);
  direct = await app.listen({ port: 0, host: '127.0.0.1' });

  agentSrv = http.createServer((req, res) => { agentSaw.push(req.url!); req.resume(); res.writeHead(204).end(); });
  const agent = await listen(agentSrv);
  edge = createEdge({ target: direct, agent, timeoutMs: 5000, log: { log() {} } });
  front = http.createServer((req, res) => {
    if (edge.preflight(req, res)) return;
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c)).on('end', async () => {
      const body = Buffer.concat(chunks);
      if (edge.isFixed(req) && await edge.fromAgent(req, res, body)) return;
      edge.forward(req, res, body).catch((e: any) => { if (!res.headersSent) res.writeHead(502); res.end(String(e?.message)); });
    });
  });
  proxied = await listen(front);

  const t = await (await fetch(`${direct}/account/api/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'password', username: 'edge', password: 'x' }) })).json() as any;
  token = t.access_token; acct = t.account_id;
  assert.ok(await edge.loadBase(), 'the locker set did not load');
});

after(async () => {
  edge?.close(); front?.close(); agentSrv?.close();
  await app?.close();
  for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) { try { fs.unlinkSync(f); } catch { /* fine */ } }
});

beforeEach(() => { serverSaw = []; agentSaw = []; wire = 0; upstreamDown = false; });

const game = (accept?: string) => ({ 'user-agent': UA, ...(accept ? { 'accept-encoding': accept } : { 'accept-encoding': 'identity' }) });
const mcp = (base: string, op: string, body: object, rvn = -1) => fetch(`${base}/fortnite/api/game/v2/profile/${acct}/client/${op}?profileId=athena&rvn=${rvn}`,
  { method: 'POST', headers: { ...game(), authorization: `bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
/** Every timestamp is "now", so two honest answers differ in them. */
const timeless = (o: any) => JSON.parse(JSON.stringify(o).replace(/"\d{4}-\d\d-\d\dT[\d:.]+Z"/g, '"time"'));

describe('lockers', () => {
  test('the game receives exactly the full profile, from a fraction of the bytes', async () => {
    const full: any = await (await mcp(direct, 'QueryProfile', {})).json();
    const fullBytes = wire;
    wire = 0;
    const res = await mcp(proxied, 'QueryProfile', {});
    const viaEdge: any = await res.json();
    assert.deepEqual(timeless(viaEdge), timeless(full));
    assert.ok(Object.keys(viaEdge.profileChanges[0].profile.items).length > 1300);
    assert.equal(viaEdge.profileChanges[0].profile._nova, undefined, 'the compact marker leaked to the game');
    assert.equal(res.headers.get('x-nova-compact'), null);
    assert.ok(wire < fullBytes / 100, `sent ${wire} bytes for a ${fullBytes} byte profile`);
  });

  test('changes survive: an equipped, favourited, seen item is the same through both paths', async () => {
    const skin = 'AthenaCharacter:CID_030_Athena_Commando_M_Halloween';
    await mcp(proxied, 'EquipBattleRoyaleCustomization', { slotName: 'Character', itemToSlot: skin });
    await mcp(proxied, 'SetItemFavoriteStatusBatch', { itemIds: [skin], itemFavStatus: [true] });
    const [a, b]: any[] = await Promise.all([mcp(direct, 'QueryProfile', {}), mcp(proxied, 'QueryProfile', {})].map(async (r) => (await r).json()));
    assert.deepEqual(timeless(b), timeless(a));
    const p = b.profileChanges[0].profile;
    assert.equal(p.items[skin].attributes.favorite, true);
    assert.equal(p.stats.attributes.favorite_character, skin);
  });

  test('a client that is not our proxy always gets the full form', async () => {
    const r = await mcp(direct, 'QueryProfile', {});
    assert.equal(r.headers.get('x-nova-compact'), null);
    assert.equal((await r.json() as any).profileChanges[0].profile._nova, undefined);
  });
});

describe('pages every player shares', () => {
  const PAGES = ['/content/api/pages/fortnite-game', '/fortnite/api/calendar/v1/timeline', '/fortnite/api/storefront/v2/catalog',
    '/fortnite/api/storefront/v2/keychain', '/fortnite/api/cloudstorage/system', '/fortnite/api/cloudstorage/system/DefaultGame.ini'];

  for (const p of PAGES) {
    test(`${p}: same content, downloaded once, then an empty "not changed"`, async () => {
      const straight = await (await fetch(direct + p, { headers: game() })).text();
      serverSaw = [];
      const get = async () => (await fetch(proxied + p, { headers: game() })).text();
      const clean = (s: string) => s.replace(/"(currentTime|_activeDate|lastModified|uploaded)":"[^"]*"/g, '');
      assert.equal(clean(await get()), clean(straight));
      assert.equal(clean(await get()), clean(straight));
      assert.equal(serverSaw.length, 1, 'the second request should not have reached the server');

      for (const e of edge._cache.values()) e.freshUntil = 0;        // its time is up
      wire = 0;
      assert.equal(clean(await get()), clean(straight));
      assert.equal(serverSaw.length, 2);
      assert.ok(serverSaw[1].inm, 'did not ask "has it changed?"');
      assert.equal(wire, 0, 'an unchanged page was sent again');
    });
  }

  test('the timeline still says what time it is NOW', async () => {
    const url = `${proxied}/fortnite/api/calendar/v1/timeline`;
    const a: any = await (await fetch(url, { headers: game() })).json();
    await new Promise((r) => setTimeout(r, 30));
    const b: any = await (await fetch(url, { headers: game() })).json();
    assert.ok(Date.parse(b.currentTime) > Date.parse(a.currentTime));
  });

  test('a changed hotfix list throws away every kept hotfix file', async () => {
    await (await fetch(`${proxied}/fortnite/api/cloudstorage/system`, { headers: game() })).text();
    await (await fetch(`${proxied}/fortnite/api/cloudstorage/system/DefaultGame.ini`, { headers: game() })).text();
    const files = () => [...edge._cache.keys()].filter((k: string) => k.includes('/system/')).length;
    assert.ok(files() > 0);
    for (const [k, e] of edge._cache) if (!k.includes('/system/')) { e.freshUntil = 0; e.tag = '"older"'; }
    await (await fetch(`${proxied}/fortnite/api/cloudstorage/system`, { headers: game() })).text();
    assert.equal(files(), 0, 'an old file could be served beside a new list, and the game rejects the lot');
  });

  test('with the server down, a kept page still works, and anything personal fails honestly', async () => {
    const url = `${proxied}/content/api/pages/fortnite-game`;
    const good = await (await fetch(url, { headers: game() })).text();
    for (const e of edge._cache.values()) e.freshUntil = 0;
    upstreamDown = true;
    assert.equal(await (await fetch(url, { headers: game() })).text(), good);
    assert.equal((await mcp(proxied, 'QueryProfile', {})).status, 502);
  });
});

describe('what never leaves the PC', () => {
  test('telemetry and the other fixed answers go to the local agent', async () => {
    const post = await fetch(`${proxied}/datarouter/api/v1/public/data?AppID=x`, { method: 'POST', headers: { ...game(), 'content-type': 'application/json' }, body: '{"Events":[]}' });
    assert.equal(post.status, 204);
    for (const p of ['/fortnite/api/v2/versioncheck/Windows', '/fortnite/api/game/v2/enabled_features', `/fortnite/api/receipts/v1/account/${acct}/receipts`, '/waitingroom/api/waitingroom']) {
      await (await fetch(proxied + p, { headers: game() })).text();
    }
    assert.equal(serverSaw.length, 0, `reached the server: ${serverSaw.map((s) => s.url)}`);
    assert.equal(agentSaw.length, 5);
  });

  test('bans, friends, tokens and matchmaking are never treated as fixed', () => {
    for (const u of ['/lightswitch/api/service/bulk/status', '/account/api/oauth/verify', '/friends/api/public/friends/x', '/fortnite/api/game/v2/matchmakingservice/ticket/player/x', '/nova/api/pulse']) {
      assert.equal(edge.isFixed({ method: 'GET', url: u }), false, u);
    }
  });

  test('the launcher\'s "may I ask?" checks are answered here, and its requests carry CORS', async () => {
    const pre = await fetch(`${proxied}/nova/api/pulse`, { method: 'OPTIONS', headers: { origin: 'https://tauri.localhost', 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), 'https://tauri.localhost');
    assert.equal(serverSaw.length, 0);
    await (await fetch(`${proxied}/content/api/pages/fortnite-game`, { headers: game() })).text(); // kept from the GAME, no origin
    const web = await fetch(`${proxied}/content/api/pages/fortnite-game`, { headers: { ...game(), origin: 'https://tauri.localhost' } });
    assert.equal(web.headers.get('access-control-allow-origin'), 'https://tauri.localhost');
  });
});

describe('compression', () => {
  test('a client that understands gzip is passed it; one that does not gets plain text', async () => {
    const url = `${proxied}/fortnite/api/game/v2/profile/${acct}/client/QueryProfile?profileId=common_core&rvn=-1`;
    const ask = (accept: string) => new Promise<{ enc?: string; body: Buffer }>((ok, no) => {
      const u = new URL(url);
      const r = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: 'POST', headers: { ...game(accept), authorization: `bearer ${token}`, 'content-type': 'application/json', 'content-length': 2 } },
        (res) => { const c: Buffer[] = []; res.on('data', (d) => c.push(d)).on('end', () => ok({ enc: res.headers['content-encoding'], body: Buffer.concat(c) })); });
      r.on('error', no); r.end('{}');
    });
    const [gz, plain] = await Promise.all([ask('gzip'), ask('identity')]);
    assert.equal(gz.enc, 'gzip');
    assert.equal(plain.enc, undefined);
    assert.deepEqual(timeless(JSON.parse(require('node:zlib').gunzipSync(gz.body))), timeless(JSON.parse(String(plain.body))));
    assert.ok(gz.body.length < plain.body.length / 5);
  });
});

test('THE REGRESSION: a refused request is answered once, even through the compression step', async () => {
  const stray: unknown[] = [];
  const catcher = (e: unknown) => stray.push(e);
  process.on('unhandledRejection', catcher);
  try {
    for (const authorization of ['bearer junk', '']) {
      const r = await fetch(`${direct}/fortnite/api/game/v2/profile/${acct}/client/QueryProfile?profileId=athena&rvn=-1`,
        { method: 'POST', headers: { 'accept-encoding': 'gzip', 'content-type': 'application/json', ...(authorization ? { authorization } : {}) }, body: '{}' });
      assert.equal(r.status, 401);
      await r.text();
    }
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(stray, []);
  } finally { process.off('unhandledRejection', catcher); }
});

describe('/nova/api/pulse', () => {
  test('gives the caller their own numbers in a tiny answer', async () => {
    const r = await fetch(`${proxied}/nova/api/pulse`, { headers: { ...game(), authorization: `bearer ${token}` } });
    const text = await r.text();
    const j = JSON.parse(text);
    assert.equal(j.me.vbucks, 999999);
    assert.ok(j.me.level > 0);
    assert.equal(typeof j.players, 'number');
    assert.ok(text.length < 200, `${text.length} bytes`);
  });
  test('without a valid token it still says the server is up, and nothing personal', async () => {
    for (const h of [{}, { authorization: 'bearer junk' }] as Record<string, string>[]) {
      const r = await fetch(`${proxied}/nova/api/pulse`, { headers: { ...game(), ...h } });
      assert.equal(r.status, 200);
      assert.equal((await r.json() as any).me, undefined);
    }
  });
});

describe('"should I host?" held open', () => {
  const ask = async (extra: string) => {
    const t0 = Date.now();
    const v: any = await (await fetch(`${direct}/nova/api/host/should-i-serve?accountId=${acct}&playlist=playlist_defaultsolo&region=OCE${extra}`)).json();
    return { v, ms: Date.now() - t0 };
  };
  test('no wait, or a different last answer: replies at once (older agents are unaffected)', async () => {
    const first = await ask('');
    assert.ok(first.ms < 500 && first.v.key);
    assert.ok((await ask('&wait=20&seen=')).ms < 500);
  });
  test('nothing new: waits, then says so', async () => {
    const { v } = await ask('');
    const held = await ask(`&wait=2&seen=${encodeURIComponent(v.key)}`);
    assert.ok(held.ms >= 1800 && held.ms < 4000, `${held.ms}ms`);
    assert.equal(held.v.key, v.key);
  });
  test('someone presses Play: the held question is answered within about a second', async () => {
    const mm = (await import('../matchmaking/matchmaking.routes')) as any;
    const { v } = await ask('');
    let id = 0;
    setTimeout(() => { id = mm.matchmakingStarted('playlist_defaultsolo', 'OCE'); }, 300);
    const held = await ask(`&wait=20&seen=${encodeURIComponent(v.key)}`);
    mm.matchmakingEnded(id);
    assert.notEqual(held.v.key, v.key);
    assert.equal(held.v.waiting, 1);
    assert.ok(held.ms < 2500, `${held.ms}ms`);
  });
});

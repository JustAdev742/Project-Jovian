/** Who may see and change what, through the real routes, plus the shared-page rule for the feed. */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import formbody from '@fastify/formbody';

const DB = path.join(os.tmpdir(), `nova-community-routes-${process.pid}.db`);
for (const end of ['', '-wal', '-shm']) fs.rmSync(DB + end, { force: true }); // left by a run that was cut off and had the same number
process.env.NOVA_DB_PATH = DB;
process.env.NOVA_AC_ADMIN_SECRET = 'test-admin';

let app: FastifyInstance;
let store: typeof import('./store');
let token = '';
let me = '';
const admin = { 'x-nova-admin': 'test-admin' };
const post = (url: string, payload: any, headers: any = {}) => app.inject({ method: 'POST', url, payload, headers });
const auth = () => ({ authorization: `bearer ${token}` });

before(async () => {
  const { Config } = await import('../../config');
  assert.ok(path.resolve(Config.DB_PATH).startsWith(path.resolve(os.tmpdir())), 'refusing to run on a real database');
  const d = await import('../../database');
  await d.initDatabase();
  store = await import('./store');
  const { leanResponses } = await import('../../middleware/lean');
  app = Fastify({ logger: false });
  leanResponses(app);
  await app.register(formbody);
  await app.register((await import('../auth/launcher.routes')).launcherAuthRoutes);
  await app.register((await import('./community.routes')).communityRoutes);
  await app.ready();
  const r = (await post('/nova/api/launcher/register', { username: 'voter', email: 'v@example.com', password: 'correct-horse-9' })).json();
  assert.ok(r.token, JSON.stringify(r).slice(0, 200));
  token = r.token; me = r.accountId;
  d.rawDatabase().prepare("UPDATE launcher_accounts SET created_at = datetime('now', '-5 days')").run();
  store.notePlayed(me, store.SOLO);
});
after(async () => { await app?.close(); for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) { try { fs.unlinkSync(f); } catch { /* fine */ } } });

describe('admin page', () => {
  test('asks for the secret, and shows nothing without it', async () => {
    const r = await app.inject({ method: 'GET', url: '/nova/api/admin/community' });
    assert.equal(r.statusCode, 403);
    assert.match(r.body, /Sign in to run the community/);
    assert.doesNotMatch(r.body, /id="state"/);
    assert.equal((await app.inject({ method: 'GET', url: '/nova/api/admin/community/qualify' })).statusCode, 403);
  });
  test('a title cannot break out of the page', async () => {
    const title = '</script><script>alert(1)</script>';
    assert.equal((await post('/nova/api/admin/community/announcements', { title, body: 'x', surfaces: ['launcher'] }, admin)).statusCode, 200);
    const r = await app.inject({ method: 'GET', url: '/nova/api/admin/community', headers: admin });
    assert.equal(r.statusCode, 200);
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.ok(!r.body.includes('<script>alert(1)'));
    const state = JSON.parse(/id="state">([\s\S]*?)<\/script>/.exec(r.body)![1]);
    const mine = state.announcements.find((a: any) => a.title === title);
    assert.ok(mine, 'the title survives, as text');
    await post(`/nova/api/admin/community/announcements/${mine.id}/delete`, {}, admin);
  });
  test('says how many players a vote would let in', async () => {
    const count = async (q: string) => (await app.inject({ method: 'GET', url: `/nova/api/admin/community/qualify?${q}`, headers: admin })).json().count;
    assert.equal(await count('days=1&played=1'), 1);
    assert.equal(await count('days=300&played=1'), 0);
    assert.equal(await count('days=nonsense&played=-4'), 1);
  });
});

describe('admin', () => {
  test('nothing without the secret, and no form posts', async () => {
    for (const url of ['/votes', '/events', '/announcements', '/modes', '/feature', '/switches', '/votes/x/apply', '/votes/x/void']) {
      assert.equal((await post(`/nova/api/admin/community${url}`, {})).statusCode, 403, url);
    }
    for (const url of ['/state', '/votes/x/ballots']) assert.equal((await app.inject(`/nova/api/admin/community${url}`)).statusCode, 403, url);
    assert.equal((await app.inject({ method: 'POST', url: '/nova/api/admin/community/feature', headers: { ...admin, 'content-type': 'application/x-www-form-urlencoded' }, payload: 'mode=Playlist_Blitz_Solo' })).statusCode, 415);
  });
  test('mistakes come back as words, and changes are recorded without the secret', async () => {
    const r = await post('/nova/api/admin/community/feature', { mode: 'Playlist_50v50' }, admin);
    assert.equal(r.statusCode, 400);
    assert.match(r.json().message, /can’t be hosted yet/);
    const ok = await post('/nova/api/admin/community/announcements', { title: 'Hi', body: 'There', surfaces: ['launcher'], secret: 'test-admin' }, {});
    assert.equal(ok.statusCode, 200);
    const state = (await app.inject({ url: '/nova/api/admin/community/state', headers: admin })).json();
    assert.equal(state.announcements.length, 1);
    assert.equal(state.audit[0].action, 'announcement');
    assert.ok(!JSON.stringify(state).includes('test-admin'));
  });
});

describe('players', () => {
  test('vote once, change it, and nobody sees the count until it is final', async () => {
    const v = (await post('/nova/api/admin/community/votes', { title: 'Mode?', closesAt: Date.now() + 3_600_000, applyDelayMinutes: 0, options: [{ mode: 'Playlist_Blitz_Solo' }, { mode: 'Playlist_Snipers_Solo' }] }, admin)).json().result;
    assert.equal(v.status, 'open');
    const url = `/nova/api/community/votes/${v.id}/ballot`;
    assert.equal((await post(url, { optionId: v.options[0].id })).statusCode, 401);
    assert.equal((await post(url, { optionId: 'opt_nope' }, auth())).statusCode, 400);
    assert.deepEqual((await post(url, { optionId: v.options[0].id }, auth())).json(), { ok: true, changed: false });
    assert.deepEqual((await post(url, { optionId: v.options[1].id }, auth())).json(), { ok: true, changed: true });

    const feed = (await app.inject('/nova/api/community')).json();
    assert.equal(feed.votes[0].status, 'open');
    assert.deepEqual(feed.votes[0].options.map((o: any) => o.votes), [null, null]);
    const mine = (await app.inject({ url: '/nova/api/community/me', headers: auth() })).json();
    assert.deepEqual(mine.votes[v.id], { eligible: true, reason: '', choice: v.options[1].id });

    await post(`/nova/api/admin/community/votes/${v.id}/close`, {}, admin);
    const after = (await app.inject('/nova/api/community')).json();
    assert.equal(after.votes[0].status, 'done');
    assert.deepEqual(after.votes[0].options.map((o: any) => o.votes), [0, 1]);
    assert.deepEqual(after.modes.map((m: any) => m.label), ['Solo', 'Sniper Shootout Solo']);
    assert.equal((await post(url, { optionId: v.options[0].id }, auth())).statusCode, 409);
  });
  test('the feed is one shared page: an unchanged one costs nothing to ask for again', async () => {
    const a = await app.inject('/nova/api/community');
    assert.equal(a.headers['x-nova-shared'], '60');
    const b = await app.inject({ url: '/nova/api/community', headers: { 'if-none-match': String(a.headers.etag) } });
    assert.equal(b.statusCode, 304);
    assert.ok(!a.body.includes(me), 'and names nobody');
  });
  test('a script cannot hammer it', async () => {
    const e = (await post('/nova/api/admin/community/events', { title: 'Party', startsAt: Date.now() + 1e6, endsAt: Date.now() + 2e6 }, admin)).json().result;
    const codes: number[] = [];
    for (let i = 0; i < 25; i++) codes.push((await post(`/nova/api/community/events/${e.id}/rsvp`, { going: i % 2 === 0 }, auth())).statusCode);
    assert.equal(codes[0], 200);
    assert.equal(codes.at(-1), 429);
  });
});

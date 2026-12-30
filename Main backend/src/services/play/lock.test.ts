import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { FastifyInstance } from 'fastify';

// The browser version for its owner alone: strangers get one page and nothing else, codes work once, a removed device is out, and
// approved devices get logins for the owner's Google Drive from a stand-in for Google.
const KEY = crypto.randomBytes(32).toString('base64url'), CLIENT = '1234567890-abc.apps.googleusercontent.com', PLAY = path.join(__dirname, '../../../play');
process.env.NOVA_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nova-lock-')), 'nova.db');
process.env.NOVA_PLAY_OWNER = crypto.createHash('sha256').update(KEY).digest('hex'); process.env.NOVA_GOOGLE_CLIENT = CLIENT; process.env.NOVA_GOOGLE_SECRET = 'not a real secret';

let app: FastifyInstance, db: typeof import('../../database'), ip = 0;
const google = { asked: [] as Record<string, string>[], answer: {} as { status?: number; body?: object }, down: false };
const ask = (async (url: string, o: { body: string }) => { if (google.down) throw new Error('down'); google.asked.push({ url: String(url), ...Object.fromEntries(new URLSearchParams(o.body)) }); return new Response(JSON.stringify(google.answer.body ?? {}), { status: google.answer.status ?? 200 }); }) as unknown as typeof fetch;
before(async () => {
  db = await import('../../database'); await db.initDatabase();
  const load = async (f: string) => (await import(f)) as any; app = (await import('fastify')).default({ trustProxy: true, ignoreTrailingSlash: true });
  await app.register((await load('./play.routes')).playRoutes); await app.register((await load('./guest.routes')).guestRoutes); await app.register((await load('./pair.routes')).pairRoutes);
  await app.register((await load('./lock')).lockRoutes); await app.register((await load('./mydrive')).myDriveRoutes(ask)); await app.register((await load('./trail.routes')).trailRoutes); await app.ready();
});
after(() => app.close());
beforeEach(() => { db.setGlobalConfig('play.devices', '[]'); db.setGlobalConfig('play.drive', ''); google.asked = []; google.answer = {}; google.down = false; });

const PHONE = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Mobile Safari/537.36';
async function call(url: string, body?: object, cookie = '', headers: Record<string, string> = {}) {
  const r = await app.inject({ method: body ? 'POST' : 'GET', url, ...(body && { payload: body }), headers: { 'x-forwarded-for': `198.51.100.${++ip % 250}`, host: 'nova.example', 'x-forwarded-proto': 'https', cookie, ...headers } });
  const set = String(r.headers['set-cookie'] ?? ''); return { status: r.statusCode, headers: r.headers, text: r.body, set, cookie: set.split(';')[0], json: () => r.json() };
}
const owner = async () => (await call('/nova/api/play/unlock', { key: KEY })).cookie;
const code = async (o: string) => (await call('/nova/api/play/devices/code', {}, o)).json().code as string;
const join = async (o: string) => (await call('/nova/api/play/unlock', { code: await code(o) }, '', { 'user-agent': PHONE })).cookie;

test('somebody else gets the lock page, two fonts, and nothing more', async () => {
  const all = (dir: string, at = ''): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(path.join(dir, e.name), `${at}${e.name}/`) : [at + e.name]));
  const files = all(PLAY); assert.ok(files.length > 40);
  for (const f of [...files, 'game/', 'page/index.html', 'PAGE/', 'page//', 'fonts/../machine.mjs', 'fonts/%2e%2e/machine.mjs', './page/index.html', 'page/?x=fonts/']) {
    const r = await call(`/play/${f}`); if (f.startsWith('fonts/') && files.includes(f)) { assert.equal(r.status, 200, f); continue; }
    assert.ok([401, 404].includes(r.status), `${f}: ${r.status}`); assert.ok(r.text.length < 100 || (r.text.includes('This page is private') && !r.text.includes('Fortnite')), f);
  }
  const page = await call('/play/page/'); assert.equal(page.status, 401); assert.match(page.text, /This page is private/); assert.equal(page.headers['cache-control'], 'no-store'); assert.match(String(page.headers['content-security-policy']), /connect-src 'self'/);
  assert.equal((await call('/play')).headers.location, '/play/page/');
  for (const [url, body] of [['/nova/api/play/hosts'], ['/nova/api/play/guest', {}], ['/nova/api/play/pair', { offer: 'v=0' }], ['/nova/api/play/pair/take', { code: '123456' }], ['/nova/api/play/devices'], ['/nova/api/play/devices/code', {}], ['/nova/api/play/devices/remove', { id: 'x' }], ['/nova/api/play/drive/token', {}], ['/nova/api/play/drive/connect', { code: 'x' }], ['/nova/api/play/drive/disconnect', {}]] as [string, object?][])
    for (const c of ['', '__Host-nova-device=00000000.' + 'A'.repeat(43)]) assert.equal((await call(url, body, c)).status, 401, url);
  assert.equal(google.asked.length, 0);
});
test('the owner’s key opens it, and only the right one', async () => {
  for (const key of ['', 'x'.repeat(43), process.env.NOVA_PLAY_OWNER!, KEY.slice(1), 5, null]) assert.equal((await call('/nova/api/play/unlock', { key })).status, 403);
  const r = await call('/nova/api/play/unlock', { key: KEY }); assert.equal(r.status, 200); assert.match(r.set, /^__Host-nova-device=[0-9a-f]{8}\.[\w-]{43}; Path=\/; Max-Age=\d+; Secure; HttpOnly; SameSite=Lax$/);
  assert.match((await call('/play/page/', undefined, r.cookie)).text, /Your devices/); assert.equal((await call('/play/machine.mjs', undefined, `a=b; ${r.cookie}; c=d`)).status, 200);
  assert.deepEqual({ ...(await call('/play/game/', undefined, r.cookie)).json(), made: 0 }, { direct: true, made: 0, drive: CLIENT, private: { owner: true, linked: false } });
  assert.equal((await call('/nova/api/play/guest', {}, r.cookie)).status, 200);
  assert.ok(!db.getGlobalConfig('play.devices')!.includes(r.cookie.split('.')[1])); // only a hash of it is kept
});
test('a code approves one device, once, and that one can’t approve others', async () => {
  const o = await owner(), old = await code(o), c = await code(o); assert.match(c, /^[2-9A-Z]{8}$/); assert.equal((await call('/nova/api/play/unlock', { code: old })).status, 403);
  const r = await call('/nova/api/play/unlock', { code: ` ${c.slice(0, 4).toLowerCase()} ${c.slice(4)}` }, '', { 'user-agent': PHONE }); assert.equal(r.status, 200); assert.equal((await call('/nova/api/play/unlock', { code: c })).status, 403);
  assert.deepEqual((await call('/play/game/', undefined, r.cookie)).json().private, { owner: false, linked: false });
  for (const [url, body] of [['/nova/api/play/devices'], ['/nova/api/play/devices/code', {}], ['/nova/api/play/devices/remove', { id: 'x' }], ['/nova/api/play/drive/connect', { code: 'x' }], ['/nova/api/play/drive/disconnect', {}]] as [string, object?][]) assert.equal((await call(url, body, r.cookie)).status, 403, url);
  const l = (await call('/nova/api/play/devices', undefined, o)).json(); assert.deepEqual(l.devices.map((d: any) => [d.name, d.here]), [['Device', true], ['Android phone, Chrome', false]]); assert.ok(!JSON.stringify(l).includes('hash'));
  assert.equal((await call('/nova/api/play/devices/remove', { id: l.devices[0].id }, o)).status, 400); await call('/nova/api/play/devices/remove', { id: l.devices[1].id }, o);
  assert.equal((await call('/play/machine.mjs', undefined, r.cookie)).status, 401); assert.equal((await call('/nova/api/play/drive/token', {}, r.cookie)).status, 401);
});
test('there is room for five, and the owner always gets in', async () => {
  const o = await owner(), first = await join(o); for (let k = 0; k < 3; k++) assert.ok(await join(o));
  assert.equal((await call('/nova/api/play/devices/code', {}, o)).status, 409);
  const l = JSON.parse(db.getGlobalConfig('play.devices')!); l[1].seen -= 5000; db.setGlobalConfig('play.devices', JSON.stringify(l));
  const again = await owner(); assert.ok(again); assert.equal((await call('/play/machine.mjs', undefined, first)).status, 401); assert.equal((await call('/play/machine.mjs', undefined, o)).status, 200);
  assert.equal((await call('/nova/api/play/devices', undefined, o)).json().devices.length, 5);
});
test('codes can’t be guessed, and run out', async (t) => {
  const from = { 'x-forwarded-for': '203.0.113.77' }, o = await owner(); let last = 0; for (let k = 0; k < 11; k++) last = (await call('/nova/api/play/unlock', { code: 'ABCDEFGH' }, '', from)).status; assert.equal(last, 429);
  const c = await code(o); assert.equal((await call('/nova/api/play/unlock', { code: c }, '', from)).status, 429);
  const now = Date.now(); t.mock.method(Date, 'now', () => now + 11 * 60_000); assert.equal((await call('/nova/api/play/unlock', { code: c })).status, 403);
});
test('another website can’t use an approved device', async () => {
  const o = await owner(); for (const site of ['cross-site', 'same-site']) { assert.equal((await call('/nova/api/play/drive/token', {}, o, { 'sec-fetch-site': site })).status, 401); assert.equal((await call('/nova/api/play/unlock', { key: KEY }, '', { 'sec-fetch-site': site })).status, 403); }
  assert.equal((await call('/play/page/', undefined, o, { 'sec-fetch-site': 'cross-site' })).status, 200); // coming back from Google
});
test('Google Drive: connected once by the owner, then every approved device gets a login', async () => {
  const o = await owner(), phone = await join(o), SCOPE = 'https://www.googleapis.com/auth/drive.file';
  assert.equal((await call('/nova/api/play/drive/token', {}, phone)).json().connect, true); assert.equal(google.asked.length, 0);
  google.answer = { status: 400, body: { error: 'invalid_grant' } }; assert.equal((await call('/nova/api/play/drive/connect', { code: 'old' }, o)).status, 400);
  google.answer = { body: { access_token: 'one', refresh_token: 'lasting', expires_in: 3599, scope: 'openid' } }; assert.match((await call('/nova/api/play/drive/connect', { code: 'x' }, o)).json().message, /permission/); assert.equal((await call('/play/game/', undefined, o)).json().private.linked, false);
  google.answer = { body: { access_token: 'one', refresh_token: 'lasting', expires_in: 3599, scope: SCOPE } }; google.asked = []; assert.equal((await call('/nova/api/play/drive/connect', { code: 'good' }, o)).json().ok, true);
  assert.deepEqual(google.asked, [{ url: 'https://oauth2.googleapis.com/token', client_id: CLIENT, client_secret: 'not a real secret', code: 'good', grant_type: 'authorization_code', redirect_uri: 'https://nova.example/play/page/' }]);
  assert.ok(!db.getGlobalConfig('play.drive')!.includes('lasting')); assert.deepEqual((await call('/play/game/', undefined, phone)).json().private, { owner: false, linked: true });
  let t = await call('/nova/api/play/drive/token', {}, phone); assert.equal(t.json().token, 'one'); assert.equal(t.headers['cache-control'], 'no-store'); assert.ok(!t.text.includes('lasting')); assert.equal(google.asked.length, 1);
  google.answer = { body: { access_token: 'two', expires_in: 3599 } }; google.asked = []; // Google refused the first: one new one for everybody who asks
  const both = await Promise.all([1, 2, 3].map(() => call('/nova/api/play/drive/token', { old: 'one' }, phone))); assert.deepEqual(both.map((x) => x.json().token), ['two', 'two', 'two']); assert.equal(google.asked.length, 1); assert.equal(google.asked[0].refresh_token, 'lasting');
  google.down = true; assert.equal((await call('/nova/api/play/drive/token', { old: 'two' }, phone)).status, 502); assert.equal((await call('/play/game/', undefined, phone)).json().private.linked, true); google.down = false;
  google.answer = { status: 400, body: { error: 'invalid_grant' } }; assert.equal((await call('/nova/api/play/drive/token', {}, phone)).json().connect, true); assert.equal((await call('/play/game/', undefined, o)).json().private.linked, false);
});
test('disconnecting forgets the login and tells Google', async () => {
  const o = await owner(); google.answer = { body: { access_token: 'one', refresh_token: 'lasting', scope: 'https://www.googleapis.com/auth/drive.file' } }; await call('/nova/api/play/drive/connect', { code: 'good' }, o); google.asked = [];
  assert.equal((await call('/nova/api/play/drive/disconnect', {}, o)).json().ok, true); assert.deepEqual(google.asked, [{ url: 'https://oauth2.googleapis.com/revoke', token: 'lasting' }]); assert.equal((await call('/nova/api/play/drive/token', {}, o)).json().connect, true);
});
test('a mistake in the setting closes the page, and without it the page is open as before', async () => {
  const was = process.env.NOVA_PLAY_OWNER; try {
    process.env.NOVA_PLAY_OWNER = 'something'; assert.equal((await call('/play/machine.mjs')).status, 401); assert.equal((await call('/nova/api/play/unlock', { key: 'something'.repeat(5) })).status, 403);
    process.env.NOVA_PLAY_OWNER = ''; assert.equal((await call('/play/machine.mjs')).status, 200); assert.deepEqual({ ...(await call('/play/game/')).json(), made: 0 }, { direct: true, made: 0, drive: CLIENT }); assert.equal((await call('/nova/api/play/hosts')).status, 200); assert.equal((await call('/nova/api/play/drive/token', {})).status, 404); assert.equal((await call('/nova/api/play/devices')).status, 404);
  } finally { process.env.NOVA_PLAY_OWNER = was; }
});

test('an approved device leaves its trail, and only the owner reads it', async () => {
  const o = await owner(), p = await join(o), trail = { what: 'Fortnite', at: 5, facts: { cores: 6 }, steps: [[0, 'starts'], [900, 'the program has 512 MB']], more: 'x' };
  assert.equal((await call('/nova/api/play/trail', trail)).status, 401); assert.equal((await call('/nova/api/play/trails')).status, 401); assert.equal((await call('/nova/api/play/trails', undefined, p)).status, 403);
  assert.equal((await call('/nova/api/play/trail', trail, p)).status, 200); assert.equal((await call('/nova/api/play/trail', { what: 'no steps' }, p)).status, 400);
  assert.equal((await call('/nova/api/play/trail', { steps: Array(190).fill([0, 'x'.repeat(200)]) }, p)).status, 413);
  const { trails } = (await call('/nova/api/play/trails', undefined, o)).json(); assert.equal(trails.length, 1); assert.equal(trails[0].name, 'Android phone, Chrome');
  assert.deepEqual(trails[0].trail, { what: 'Fortnite', at: 5, facts: { cores: 6 }, steps: trail.steps });
  for (let k = 0; k < 30; k++) await call('/nova/api/play/trail', { ...trail, at: k }, p); assert.equal((await call('/nova/api/play/trails', undefined, o)).json().trails.length, 24);
});

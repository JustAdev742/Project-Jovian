import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { FastifyInstance } from 'fastify';

const DB = path.join(os.tmpdir(), `nova-guest-${process.pid}.db`);
process.env.NOVA_DB_PATH = DB;

let app: FastifyInstance, dbm: typeof import('../../database'), routes: typeof import('./guest.routes'), ids: typeof import('../../utils/guest'), tokens: typeof import('../auth/token.service');
before(async () => {
  dbm = await import('../../database'); await dbm.initDatabase();
  routes = await import('./guest.routes'); ids = await import('../../utils/guest'); tokens = await import('../auth/token.service');
  app = (await import('fastify')).default({ trustProxy: true });
  await app.register((await import('../auth/launcher.routes')).launcherAuthRoutes); await app.register(routes.guestRoutes); await app.ready();
});
after(async () => { await app.close(); dbm.rawDatabase().close(); for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) { try { fs.unlinkSync(f); } catch { /* fine */ } } });
let place = 0;
const guest = (payload: object, from = `10.0.0.${++place}`) => app.inject({ method: 'POST', url: '/nova/api/play/guest', payload, headers: { 'x-forwarded-for': from } });

test('a guest gets a name, an id that says what it is, and a login the game can use', async () => {
  const r = await guest({}), g = r.json();
  assert.equal(r.statusCode, 200); assert.match(g.displayName, /^Guest-\d{4,5}$/); assert.match(g.accountId, /^[0-9a-f]{32}$/); assert.ok(ids.isGuest(g.accountId));
  const t = tokens.verifyToken(g.token); assert.equal(t?.sub, g.accountId); assert.equal(t?.dn, g.displayName); assert.equal(dbm.getAccount(g.accountId)?.display_name, g.displayName);
  assert.equal((await guest({ name: 'Robin' })).json().displayName, 'Robin');
});
test('a guest cannot take a name that belongs to somebody, or one the game cannot show', async () => {
  await app.inject({ method: 'POST', url: '/nova/api/launcher/register', payload: { username: 'Owner', email: 'owner@example.com', password: 'long enough' } });
  for (const name of ['Owner', 'owner']) { const r = await guest({ name }); assert.equal(r.statusCode, 409, name); assert.equal(r.json().field, 'name'); }
  for (const name of ['ab', 'has space', '<b>x</b>', 'x'.repeat(17), '-dash']) assert.equal((await guest({ name })).statusCode, 400, name);
});
test('the page can ask whether a match can be joined, and hears only numbers and nothing about anyone', async () => {
  const r = await app.inject('/nova/api/play/hosts'); assert.equal(r.statusCode, 200); assert.deepEqual(r.json(), { ok: true, ready: 0, open: 0, joinable: 0 }); assert.equal(r.headers['cache-control'], 'no-store');
});
test('one network cannot fill the server with guests', async () => {
  const all = []; for (let k = 0; k < 14; k++) all.push((await guest({}, '10.9.9.9')).statusCode);
  assert.deepEqual(all.slice(0, 12), Array(12).fill(200)); assert.deepEqual(all.slice(12), [429, 429]);
});
test('after a day a guest is gone with everything they had, and players stay', async () => {
  const g = (await guest({})).json(), player = dbm.getLauncherAccountByUsername('Owner')!.fortnite_account_id;
  dbm.saveAthenaProfileJson(g.accountId, '{}'); dbm.saveAthenaProfileJson(player, '{}'); dbm.addFriend(player, g.accountId);
  assert.equal(routes.sweepGuests(), 0);
  dbm.rawDatabase().prepare("UPDATE accounts SET created_at = datetime('now', '-25 hours')").run();
  assert.ok(routes.sweepGuests() >= 1);
  assert.equal(dbm.getAccount(g.accountId), undefined); assert.equal(dbm.getAthenaProfileJson(g.accountId), null); assert.equal(dbm.getFriends(player).length, 0);
  assert.ok(dbm.getAccount(player)); assert.equal(dbm.getAthenaProfileJson(player), '{}');
});

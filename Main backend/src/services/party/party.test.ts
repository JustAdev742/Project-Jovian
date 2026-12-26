/** Two or three players in one party: who may do what, and what each of them is told over chat. The players are stand-ins. */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-party-'));
process.env.NOVA_DB_PATH = path.join(DIR, 'test.db');
const P = '/party/api/v1/Fortnite';
type Who = { id: string; token: string; sent: string[] };
const users: Record<string, Who> = {};
let app: any; let Clients: any[]; let party: any; let db: any;

before(async () => {
  db = await import('../../database');
  await db.initDatabase();
  ({ Clients } = (await import('../xmpp/xmpp.server')) as any);
  party = await import('./party.routes');
  app = (await import('fastify')).default();
  await app.register((await import('@fastify/formbody')).default);
  await app.register(((await import('../auth/auth.routes')) as any).authRoutes);
  await app.register(party.partyRoutes);
  await app.ready();
  for (const name of ['ann', 'ben', 'cat']) {
    const r = (await app.inject({
      method: 'POST', url: '/account/api/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: `grant_type=password&username=${name}&password=x`,
    })).json();
    users[name] = { id: r.account_id, token: r.access_token, sent: [] };
  }
});
after(async () => { await app.close(); try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* still open on Windows */ } });
beforeEach(async () => {
  Clients.length = 0;
  for (const n of Object.keys(users)) for (const p of (await call(n, 'GET', `/user/${users[n].id}`)).json().current) await call(n, 'DELETE', `/parties/${p.id}/members/${users[n].id}`);
  for (const n of Object.keys(users)) online(n);
});

function online(name: string) {
  const u = users[name];
  u.sent = [];
  Clients.push({ ws: { send: (s: string) => u.sent.push(s) }, accountId: u.id, displayName: name, resource: 'R', jid: `${u.id}@prod.ol.epicgames.com/R`, authenticated: true, joinedMUCs: [], lastPresenceUpdate: { status: '{}' } });
}
const call = (who: string, method: string, url: string, payload?: any) =>
  app.inject({ method, url: P + url, headers: { authorization: `bearer ${users[who].token}` }, ...(payload ? { payload } : {}) });
const info = (who: string) => ({ connection: { id: `${users[who].id}@prod.ol.epicgames.com/R`, meta: { 'urn:epic:member:dn_s': who } }, meta: { 'urn:epic:member:dn_s': who } });
const told = (who: string) => users[who].sent.map((s) => JSON.parse(/<body>([\s\S]*)<\/body>/.exec(s)![1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')));
const kinds = (who: string) => told(who).map((m) => m.type.split('.v0.')[1]);
const create = async (who: string, joinability = 'OPEN', size = 4) => (await call(who, 'POST', '/parties', {
  config: { joinability, max_size: size }, join_info: info(who),
  meta: { 'Default:RawSquadAssignments_j': JSON.stringify({ RawSquadAssignments: [{ memberId: users[who].id, absoluteMemberIdx: 0 }] }) },
})).json();
const read = async (who: string, id: string) => (await call(who, 'GET', `/parties/${id}`)).json();
const enter = (who: string, id: string) => call(who, 'POST', `/parties/${id}/members/${users[who].id}/join`, info(who));

test('one player: the answer has every field the client reads, and is found again', async () => {
  const p = await create('ann');
  for (const f of ['id', 'revision', 'config', 'members', 'invites', 'applicants', 'meta', 'created_at']) assert.ok(f in p, f);
  for (const f of ['invite_ttl', 'join_confirmation', 'joinability', 'max_size']) assert.ok(f in p.config, f);
  for (const f of ['account_id', 'connections', 'joined_at', 'meta', 'revision', 'role']) assert.ok(f in p.members[0], f);
  assert.equal((await call('ann', 'GET', `/user/${users.ann.id}`)).json().current[0].id, p.id);
});

test('joining: everyone is told, seats are filled, and leaving frees them', async () => {
  const p = await create('ann');
  assert.deepEqual((await enter('ben', p.id)).json(), { status: 'JOINED', party_id: p.id });
  assert.deepEqual(kinds('ann'), ['MEMBER_JOINED', 'PARTY_UPDATED']);
  assert.deepEqual(kinds('ben'), ['MEMBER_JOINED', 'PARTY_UPDATED']);
  assert.equal(told('ann')[0].account_dn, 'ben');
  assert.equal((await enter('ben', p.id)).json().status, 'JOINED', 'twice is fine');
  await enter('cat', p.id);
  const seats = async () => JSON.parse((await read('ann', p.id)).meta['Default:RawSquadAssignments_j']).RawSquadAssignments.map((s: any) => [s.memberId, s.absoluteMemberIdx]);
  assert.deepEqual(await seats(), [[users.ann.id, 0], [users.ben.id, 1], [users.cat.id, 2]]);
  assert.equal((await call('ben', 'DELETE', `/parties/${p.id}/members/${users.ben.id}`)).statusCode, 204);
  await enter('ben', p.id);
  assert.deepEqual((await seats()).at(-1), [users.ben.id, 1], 'the free seat, not a double one');
});

test('the leader leaves: the next one leads', async () => {
  const p = await create('ann');
  await enter('ben', p.id);
  users.ben.sent = [];
  await call('ann', 'DELETE', `/parties/${p.id}/members/${users.ann.id}`);
  assert.deepEqual(kinds('ben'), ['MEMBER_LEFT', 'MEMBER_NEW_CAPTAIN', 'PARTY_UPDATED']);
  assert.equal((await read('ben', p.id)).members[0].role, 'CAPTAIN');
  await call('ben', 'DELETE', `/parties/${p.id}/members/${users.ben.id}`);
  assert.equal((await call('ben', 'GET', `/parties/${p.id}`)).statusCode, 404, 'empty: gone');
});

test('only the leader changes the party, kicks and promotes; nobody acts as somebody else', async () => {
  const p = await create('ann');
  await enter('ben', p.id); await enter('cat', p.id);
  const code = async (...a: Parameters<typeof call>) => (await call(...a)).statusCode;
  assert.equal(await code('ben', 'PATCH', `/parties/${p.id}`, { meta: { update: { a_s: 'x' }, delete: [] }, revision: 9 }), 403);
  assert.equal(await code('ben', 'DELETE', `/parties/${p.id}/members/${users.cat.id}`), 403);
  assert.equal(await code('ben', 'POST', `/parties/${p.id}/members/${users.ben.id}/promote`), 403);
  assert.equal(await code('ben', 'PATCH', `/parties/${p.id}/members/${users.cat.id}/meta`, { update: { a_s: 'x' } }), 403);
  assert.equal(await code('ben', 'GET', `/user/${users.cat.id}`), 403);
  assert.equal((await app.inject({ method: 'POST', url: `${P}/parties`, payload: {} })).statusCode, 401);
  users.cat.sent = [];
  assert.equal(await code('ann', 'PATCH', `/parties/${p.id}`, { meta: { update: { a_s: '<x> & "y"', n: 5 }, delete: ['b_s'] }, revision: 9 }), 204);
  assert.deepEqual([told('cat')[0].party_state_updated, told('cat')[0].party_state_removed, told('cat')[0].revision], [{ a_s: '<x> & "y"' }, ['b_s'], 9]);
  assert.equal(await code('ben', 'PATCH', `/parties/${p.id}/members/${users.ben.id}/meta`, { update: { ready_s: 'yes' }, delete: [], revision: 3 }), 204);
  assert.deepEqual(told('cat').at(-1).member_state_updated, { ready_s: 'yes' });
  assert.equal(await code('ann', 'POST', `/parties/${p.id}/members/${users.ben.id}/promote`), 204);
  assert.equal(await code('ben', 'DELETE', `/parties/${p.id}/members/${users.cat.id}`), 204);
  assert.equal(kinds('cat').at(-1), 'MEMBER_KICKED');
});

test('a private party: an invite, a ping or a friend inside lets you in, nothing else; a full one takes nobody', async () => {
  const p = await create('ann', 'INVITE_AND_FORMER', 2);
  assert.equal((await enter('ben', p.id)).statusCode, 403);
  assert.equal((await call('ben', 'POST', `/parties/${p.id}/invites/${users.ben.id}`, {})).statusCode, 403, 'nobody invites themselves');
  assert.equal((await call('ann', 'POST', `/parties/${p.id}/invites/${users.ben.id}?sendPing=true`, {})).statusCode, 204);
  assert.deepEqual(kinds('ben'), ['INITIAL_INVITE', 'PING']);
  assert.deepEqual((await call('ben', 'GET', `/user/${users.ben.id}/notifications/undelivered/count`)).json(), { pings: 1, invites: 1 });
  assert.equal((await call('ben', 'POST', `/parties/${p.id}/invites/${users.ben.id}/decline`, {})).statusCode, 204);
  assert.equal(kinds('ann').at(-1), 'INVITE_DECLINED');
  assert.equal((await call('ben', 'GET', `/user/${users.ben.id}/pings/${users.ann.id}/parties`)).json()[0].id, p.id);
  assert.equal((await call('ben', 'POST', `/user/${users.ben.id}/pings/${users.ann.id}/join`, info('ben'))).json().party_id, p.id);
  db.addFriend(users.cat.id, users.ann.id); db.acceptFriend(users.cat.id, users.ann.id);
  const full = await enter('cat', p.id);
  assert.deepEqual([full.statusCode, full.json().errorCode], [400, 'errors.com.epicgames.social.party.party_is_full']);
  await call('ben', 'DELETE', `/parties/${p.id}/members/${users.ben.id}`);
  assert.equal((await enter('cat', p.id)).statusCode, 200, 'a friend of somebody inside');
  assert.equal((await call('ben', 'POST', `/user/${users.cat.id}/pings/${users.ann.id}`, {})).statusCode, 403, 'nobody pings as somebody else');
});

test('one party at a time, and whoever closed the game is dropped after two minutes', async () => {
  const p = await create('ann');
  await enter('ben', p.id);
  await create('ben');
  assert.equal((await read('ann', p.id)).members.length, 1);
  await enter('ben', p.id);
  assert.equal((await call('ben', 'GET', `/user/${users.ben.id}`)).json().current.length, 1);
  Clients.splice(Clients.findIndex((c) => c.accountId === users.ben.id), 1);
  users.ann.sent = [];
  party.dropTheGone(Date.now() + 60_000);
  assert.equal((await read('ann', p.id)).members.length, 2, 'a short break is fine');
  party.dropTheGone(Date.now() + 180_000);
  assert.equal(kinds('ann')[0], 'MEMBER_EXPIRED');
  assert.equal((await read('ann', p.id)).members.length, 1);
});

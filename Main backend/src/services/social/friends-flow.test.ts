/**
 * The friend-request flow, end to end through the routes 7.40 calls.
 *
 * Research report 01 §E found four defects, none of which the ownership tests could see because
 * each request in isolation "worked":
 *
 *   - the list 7.40 fetches (`?includePending=true`, every call) dropped pending rows, so the
 *     recipient never saw a request;
 *   - re-sending your own request ACCEPTED it on the other player's behalf;
 *   - a blocked player could erase the block by sending a request or removing the blocker;
 *   - nothing was pushed over XMPP, so neither side learned of a change until relog.
 *
 * XMPP sessions are stand-ins pushed into the real `Clients` registry, so what is asserted is the
 * exact stanza text the server would write to the socket.
 *
 * Run: npm test
 */
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify, { FastifyInstance } from 'fastify';
import formbody from '@fastify/formbody';

// Set BEFORE any module that loads config.ts (see friends-auth.test.ts for why this is dynamic).
const DB = path.join(os.tmpdir(), `nova-friends-flow-${process.pid}.db`);
process.env.NOVA_DB_PATH = DB;

let app: FastifyInstance;
let Clients: any[];
const users: Record<'alice' | 'bob', { id: string; token: string; sent: string[] }> = {
  alice: { id: '', token: '', sent: [] },
  bob: { id: '', token: '', sent: [] },
};

before(async () => {
  const { Config } = await import('../../config');
  assert.ok(path.resolve(Config.DB_PATH).startsWith(path.resolve(os.tmpdir())), 'refusing to run on a real database');
  const { initDatabase } = (await import('../../database')) as any;
  const { socialRoutes } = (await import('./social.routes')) as any;
  const { authRoutes } = (await import('../auth/auth.routes')) as any;
  ({ Clients } = (await import('../xmpp/xmpp.server')) as any);
  await initDatabase();
  app = Fastify({ logger: false });
  await app.register(formbody);
  await app.register(authRoutes);
  await app.register(socialRoutes);
  await app.ready();

  for (const name of ['alice', 'bob'] as const) {
    const res = await app.inject({
      method: 'POST', url: '/account/api/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: `grant_type=password&username=${name}&password=x`,
    });
    const body = res.json();
    assert.ok(body.access_token && body.account_id, `no token for ${name}: ${res.body.slice(0, 200)}`);
    users[name].id = body.account_id;
    users[name].token = body.access_token;
  }
});

after(async () => {
  await app?.close();
  for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) { try { fs.unlinkSync(f); } catch { /* fine */ } }
});

beforeEach(() => {
  Clients.length = 0;
  for (const name of ['alice', 'bob'] as const) {
    const u = users[name];
    u.sent = [];
    Clients.push({
      ws: { send: (s: string) => u.sent.push(s) },
      accountId: u.id, displayName: name, resource: 'V2:Fortnite:WIN::TEST',
      jid: `${u.id}@prod.ol.epicgames.com/V2:Fortnite:WIN::TEST`,
      authenticated: true, clientExists: true, joinedMUCs: [], ID: name,
      lastPresenceUpdate: { away: false, status: JSON.stringify({ Status: `${name} in lobby` }) },
    });
  }
});

const A = () => users.alice;
const B = () => users.bob;

function call(method: 'POST' | 'DELETE', who: typeof users.alice, url: string) {
  return app.inject({ method, url, headers: { authorization: `bearer ${who.token}` } });
}
const befriend = (from: typeof users.alice, to: typeof users.alice) =>
  call('POST', from, `/friends/api/public/friends/${from.id}/${to.id}`);
const unfriend = (from: typeof users.alice, to: typeof users.alice) =>
  call('DELETE', from, `/friends/api/public/friends/${from.id}/${to.id}`);
const block = (from: typeof users.alice, to: typeof users.alice) =>
  call('POST', from, `/friends/api/public/blocklist/${from.id}/${to.id}`);
const unblock = (from: typeof users.alice, to: typeof users.alice) =>
  call('DELETE', from, `/friends/api/public/blocklist/${from.id}/${to.id}`);

/** The list exactly as 7.40 asks for it. */
async function list(who: typeof users.alice, includePending = true) {
  const q = includePending ? '?includePending=true' : '';
  return (await app.inject({ method: 'GET', url: `/friends/api/public/friends/${who.id}${q}` })).json() as any[];
}
async function blocked(who: typeof users.alice) {
  return (await app.inject({ method: 'GET', url: `/friends/api/public/blocklist/${who.id}` })).json().blockedUsers as string[];
}

/** Friends-service pushes received by a session, decoded. */
function pushes(who: typeof users.alice) {
  return who.sent
    .filter(s => s.startsWith('<message'))
    .map(s => {
      assert.match(s, /from="xmpp-admin@prod\.ol\.epicgames\.com"/, 'a friends push must come from the admin JID');
      const raw = /<body>([\s\S]*)<\/body>/.exec(s)?.[1] ?? '';
      return JSON.parse(raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
    });
}

async function reset() {
  for (const [x, y] of [[A(), B()], [B(), A()]]) { await unfriend(x, y); await unblock(x, y); }
  for (const u of [A(), B()]) u.sent.length = 0;
}

describe('a friend request', () => {
  beforeEach(reset);

  test('THE REGRESSION: the recipient sees it in the list 7.40 fetches', async () => {
    assert.equal((await befriend(A(), B())).statusCode, 204);
    const bob = await list(B());
    assert.equal(bob.length, 1, 'the recipient\'s list has no pending row: the request is invisible');
    assert.deepEqual(
      { accountId: bob[0].accountId, status: bob[0].status, direction: bob[0].direction },
      { accountId: A().id, status: 'PENDING', direction: 'INBOUND' },
    );
    const alice = await list(A());
    assert.equal(alice[0].status, 'PENDING');
    assert.equal(alice[0].direction, 'OUTBOUND');
    assert.match(alice[0].created, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/, 'created must be ISO 8601');
  });

  test('without includePending the list is friends only', async () => {
    await befriend(A(), B());
    assert.equal((await list(B(), false)).length, 0);
  });

  test('both sides are told at once', async () => {
    await befriend(A(), B());
    const toBob = pushes(B());
    const toAlice = pushes(A());
    assert.equal(toBob.length, 1, 'the recipient got no push');
    assert.equal(toBob[0].type, 'com.epicgames.friends.core.apiobjects.Friend');
    assert.equal(toBob[0].payload.accountId, A().id);
    assert.equal(toBob[0].payload.status, 'PENDING');
    assert.equal(toBob[0].payload.direction, 'INBOUND');
    assert.equal(toAlice[0].payload.direction, 'OUTBOUND');
    assert.ok(!Number.isNaN(Date.parse(toBob[0].timestamp)));
  });

  test('THE REGRESSION: re-sending your own request does NOT accept it for the other player', async () => {
    await befriend(A(), B());
    assert.equal((await befriend(A(), B())).statusCode, 204);
    assert.equal((await list(B()))[0].status, 'PENDING', 'a second send by the requester accepted on the recipient\'s behalf');
  });

  test('the recipient accepting makes both friends, tells both, and swaps presence', async () => {
    await befriend(A(), B());
    for (const u of [A(), B()]) u.sent.length = 0;
    assert.equal((await befriend(B(), A())).statusCode, 204);

    assert.equal((await list(A()))[0].status, 'ACCEPTED');
    assert.equal((await list(B()))[0].status, 'ACCEPTED');
    assert.equal(pushes(A())[0].payload.status, 'ACCEPTED');
    assert.equal(pushes(B())[0].payload.status, 'ACCEPTED');

    const presenceToAlice = A().sent.find(s => s.startsWith('<presence') && s.includes(`from="${B().id}@`));
    assert.ok(presenceToAlice, 'the new friend\'s presence was not sent: they show offline until they change status');
    assert.ok(presenceToAlice.includes('bob in lobby'), 'the presence did not carry the current status');
    assert.ok(B().sent.some(s => s.startsWith('<presence') && s.includes(`from="${A().id}@`)));
  });

  test('re-sending to an existing friend is refused and does not reset the friendship', async () => {
    await befriend(A(), B());
    await befriend(B(), A());
    const res = await befriend(A(), B());
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().errorCode, 'errors.com.epicgames.friends.duplicate_friendship');
    assert.equal((await list(B()))[0].status, 'ACCEPTED', 'the friendship was reset to pending');
  });

  test('to yourself, or to an account that does not exist, is refused', async () => {
    assert.equal((await befriend(A(), A())).statusCode, 400);
    const ghost = await call('POST', A(), `/friends/api/public/friends/${A().id}/${'9'.repeat(32)}`);
    assert.equal(ghost.statusCode, 404);
    assert.equal((await list(A())).length, 0);
  });
});

describe('removing a friend', () => {
  beforeEach(reset);

  test('declining a request clears both sides and tells both', async () => {
    await befriend(A(), B());
    for (const u of [A(), B()]) u.sent.length = 0;
    assert.equal((await unfriend(B(), A())).statusCode, 204);
    assert.equal((await list(A())).length, 0);
    assert.equal((await list(B())).length, 0);
    for (const u of [A(), B()]) {
      const p = pushes(u);
      assert.equal(p[0]?.type, 'com.epicgames.friends.core.apiobjects.FriendRemoval');
      assert.equal(p[0].payload.reason, 'DELETED');
    }
    assert.equal(pushes(A())[0].payload.accountId, B().id);
  });

  test('removing someone you are not friends with is a quiet no-op', async () => {
    assert.equal((await unfriend(A(), B())).statusCode, 204);
    assert.equal(pushes(A()).length + pushes(B()).length, 0);
  });
});

describe('blocking', () => {
  beforeEach(reset);

  test('blocking a friend ends the friendship, tells both, and tells the blocker about the block', async () => {
    await befriend(A(), B());
    await befriend(B(), A());
    for (const u of [A(), B()]) u.sent.length = 0;
    await block(A(), B());
    assert.deepEqual(await blocked(A()), [B().id]);
    assert.equal((await list(B())).length, 0);
    const types = pushes(A()).map(p => p.type);
    assert.ok(types.includes('com.epicgames.friends.core.apiobjects.FriendRemoval'));
    assert.ok(types.includes('com.epicgames.friends.core.apiobjects.BlockListEntryAdded'));
    assert.ok(!pushes(B()).some(p => p.type.includes('BlockList')), 'the blocked player was told about the block');
  });

  test('THE REGRESSION: a blocked player cannot erase the block by sending a request', async () => {
    await block(A(), B());
    A().sent.length = 0; // drop the blocker's own BlockListEntryAdded
    const res = await befriend(B(), A());
    assert.equal(res.statusCode, 204, 'answered like any request, so the block is not revealed');
    assert.deepEqual(await blocked(A()), [B().id], 'the request overwrote the block');
    assert.equal((await list(A())).length, 0, 'the blocker was handed a request from someone they blocked');
    assert.equal(pushes(A()).length, 0, 'the blocker was pushed a request from someone they blocked');
  });

  test('THE REGRESSION: a blocked player cannot erase the block by "removing" the blocker', async () => {
    await block(A(), B());
    await unfriend(B(), A());
    assert.deepEqual(await blocked(A()), [B().id]);
  });

  test('you must unblock before sending a request to someone you blocked', async () => {
    await block(A(), B());
    const res = await befriend(A(), B());
    assert.equal(res.statusCode, 409);
    assert.deepEqual(await blocked(A()), [B().id]);
  });

  test('unblocking lifts only your own block', async () => {
    await block(A(), B());
    await block(B(), A());
    for (const u of [A(), B()]) u.sent.length = 0;
    await unblock(A(), B());
    assert.deepEqual(await blocked(A()), []);
    assert.deepEqual(await blocked(B()), [A().id], 'unblocking erased the other player\'s block');
    assert.equal(pushes(A())[0]?.type, 'com.epicgames.friends.core.apiobjects.BlockListEntryRemoved');
  });
});

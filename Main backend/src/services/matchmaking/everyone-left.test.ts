/**
 * A match stops taking players a minute after its first one. When that player never got in, or has left,
 * they press Play again, and the host's answer used to be "already serving": an empty match nobody can
 * join, and a queue that never ends (found on 1.10, whose first joins all failed).
 *
 * Also: a client turns a match down unless it is told its own build number, and this server used to know
 * that only from the player's last ticket, so not after a restart.
 */
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import formbody from '@fastify/formbody';

const DB = path.join(os.tmpdir(), `nova-left-${process.pid}.db`);
process.env.NOVA_DB_PATH = DB;
process.env.NOVA_HOST_ELECTION = '1';
process.env.NOVA_JOIN_WINDOW_MS = '300';
delete process.env.NOVA_COORDINATOR;
delete process.env.NOVA_REGISTER_SECRET;

const OLD = 'playlist_defaultsolo@1.10';
const UA = 'Fortnite/++Fortnite+Release-Cert-CL-3790078 Windows/10.0.26100.1.768.64bit';
const HOST = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
let app: FastifyInstance;
let mm: typeof import('./matchmaking.routes');
const waiting: number[] = [];
const people: Record<string, { token: string; id: string }> = {};
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const server = (what: 'register' | 'unregister') => app.inject({ method: 'POST', url: `/nova/api/gameserver/${what}`, payload: { address: '100.64.0.1', port: 7777, playlist: what === 'register' ? OLD : '*', region: 'OCE', status: 'ready' } });
const ask = async (up = '0') => (await app.inject(`/nova/api/host/should-i-serve?accountId=${HOST}&playlist=${OLD}&region=OCE&address=100.64.0.1&port=7777&modes=1&up=${up}`)).json();
/** Press Play; returns what lets the player go on to their match. */
const play = async (who: string) => {
  const me = people[who];
  const t = (await app.inject({ url: `/fortnite/api/game/v2/matchmakingservice/ticket/player/${me.id}?bucketId=2078489595:0:OCE:2`, headers: { authorization: `bearer ${me.token}`, 'user-agent': UA } })).json();
  const session = `s${Math.random()}`;
  const handle = mm.matchmakingStarted(mm.claimTicket(`Epic-Signed ${t.ticketType} ${t.payload} ${t.signature}`, session));
  waiting.push(handle);
  return async () => {
    mm.matchmakingEnded(handle);
    await app.inject({ url: `/fortnite/api/matchmaking/session/${session}`, headers: { 'user-agent': UA } });
    await app.inject(`/fortnite/api/game/v2/matchmaking/account/${me.id}/session/${session}`);
  };
};

before(async () => {
  const { Config } = await import('../../config');
  assert.ok(path.resolve(Config.DB_PATH).startsWith(path.resolve(os.tmpdir())), 'refusing to run on a real database');
  await (await import('../../database')).initDatabase();
  mm = await import('./matchmaking.routes');
  app = Fastify({ logger: false });
  await app.register(formbody);
  await app.register((await import('../auth/auth.routes')).authRoutes);
  await app.register(mm.matchmakingRoutes);
  await app.ready();
  for (const who of ['ann', 'ben']) {
    const r = (await app.inject({ method: 'POST', url: '/account/api/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: `grant_type=password&username=${who}&password=x` })).json();
    people[who] = { token: r.access_token, id: r.account_id };
  }
  while (process.uptime() < 5.2) await pause(100); // the server must be younger than this process
});
after(async () => { await app?.close(); for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) { try { fs.unlinkSync(f); } catch { /* fine */ } } });
beforeEach(async () => { for (const h of waiting.splice(0)) mm.matchmakingEnded(h); await server('unregister'); });

// First on purpose: nobody has asked for a ticket yet, as after a restart.
test('1.10 is told its own build number even by a server that has only just started', async () => {
  const r = await app.inject({ url: '/fortnite/api/matchmaking/session/x', headers: { 'user-agent': UA } });
  assert.equal(r.json().buildUniqueId, '2078489595');
});

describe('a match everybody has left', () => {
  test('its only player is back in the queue: a fresh one is started', async () => {
    await server('register');
    await (await play('ann'))();
    await pause(350);
    assert.equal((await ask()).switchMode, undefined, 'ann may still be loading in');
    await play('ann');
    const v = await ask();
    assert.deepEqual([v.serve, v.switchMode, v.reason], [true, true, 'everyone-left']);
  });
  test('the player who started it by queueing counts too: there was no server when they pressed Play', async () => {
    const go = await play('ann');
    await server('register');
    await go();
    await play('ann'); // the window opens with this ticket if it had not before
    await pause(350);
    assert.equal((await ask()).switchMode, true);
  });
  test('while the match still takes players, they are simply sent to it again', async () => {
    await server('register');
    await (await play('ann'))();
    await play('ann');
    assert.equal((await ask()).switchMode, undefined);
    assert.equal(mm.hasLiveGameServer(OLD), true);
  });
  test('never while someone else who was sent there has not come back', async () => {
    await server('register');
    await (await play('ann'))(); await (await play('ben'))();
    await pause(350);
    await play('ann');
    assert.equal((await ask()).switchMode, undefined);
  });
  test('never for a server older than this process, which may hold players it has forgotten', async () => {
    await server('register');
    await (await play('ann'))();
    await pause(350);
    await play('ann');
    assert.equal((await ask('99999')).switchMode, undefined);
  });
  test('a player who presses Play and never arrives closes nothing for the next one', async () => {
    await server('register');
    await play('ann'); // her game closes before it is told where the match is
    await pause(350);
    const go = await play('ben');
    assert.equal(mm.hasLiveGameServer(OLD), true, 'nobody is in it, so it still takes players');
    assert.equal((await ask()).switchMode, undefined, 'and nothing has to be started again');
    await go(); await pause(350);
    assert.equal(mm.hasLiveGameServer(OLD), false, 'its minute counts from the first player who is told');
  });
  test('the new server starts with a clean slate', async () => {
    await server('register');
    await (await play('ann'))();
    await pause(350);
    await play('ann');
    await server('unregister'); await server('register');
    assert.equal(mm.hasLiveGameServer(OLD), true);
    assert.equal((await ask()).switchMode, undefined);
  });
});

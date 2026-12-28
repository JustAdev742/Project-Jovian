/**
 * More than one mode on offer: every player ends up in a server of the mode they picked, one PC never
 * needs to run two servers, and a server with anyone in it is never restarted.
 *
 * With only Solo on offer everything here collapses to the old behaviour, which the other matchmaking
 * tests pin.
 */
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import formbody from '@fastify/formbody';

const DB = path.join(os.tmpdir(), `nova-modes-${process.pid}.db`);
process.env.NOVA_DB_PATH = DB;
process.env.NOVA_HOST_ELECTION = '1';
delete process.env.NOVA_COORDINATOR;
delete process.env.NOVA_REGISTER_SECRET;

const SOLO = 'Playlist_DefaultSolo';
const BLITZ = 'Playlist_Blitz_Solo';
const A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const ip = (acct: string) => (acct === A ? '100.64.0.1' : '100.64.0.2');
let app: FastifyInstance;
let mm: typeof import('./matchmaking.routes');
let store: typeof import('../community/store');
let token = '';
const waiting: number[] = [];

const ask = async (acct: string, extra = '&modes=1') =>
  (await app.inject(`/nova/api/host/should-i-serve?accountId=${acct}&playlist=${SOLO}&region=OCE&address=${ip(acct)}&port=7777${extra}`)).json();
const register = (acct: string, playlist: string, status = 'ready') =>
  app.inject({ method: 'POST', url: '/nova/api/gameserver/register', payload: { address: ip(acct), port: 7777, playlist, region: 'OCE', status } });
const leave = (acct: string) => app.inject({ method: 'POST', url: '/nova/api/gameserver/unregister', payload: { address: ip(acct), port: 7777, playlist: '*' } });
/** Press Play: the ticket, then the queue socket that carries it. */
const UA_110 = 'Fortnite/++Fortnite+Release-Cert-CL-3790078 Windows/10.0.26100.1.768.64bit';
const queue = async (mode: string, ua?: string, net = '1') => {
  const r = (await app.inject({ url: `/fortnite/api/game/v2/matchmakingservice/ticket/player/x?bucketId=${net}:0:OCE:${mode}`, headers: { authorization: `bearer ${token}`, ...(ua ? { 'user-agent': ua } : {}) } })).json();
  const session = `s${Math.random()}`;
  const got = mm.claimTicket(`Epic-Signed ${r.ticketType} ${r.payload} ${r.signature}`, session);
  waiting.push(mm.matchmakingStarted(got));
  return { got, session, ticket: JSON.parse(r.payload) };
};
const session = async (id: string, ua?: string) => (await app.inject({ url: `/fortnite/api/matchmaking/session/${id}`, headers: ua ? { 'user-agent': ua } : {} })).json();

before(async () => {
  const { Config } = await import('../../config');
  assert.ok(path.resolve(Config.DB_PATH).startsWith(path.resolve(os.tmpdir())), 'refusing to run on a real database');
  await (await import('../../database')).initDatabase();
  store = await import('../community/store');
  mm = await import('./matchmaking.routes');
  app = Fastify({ logger: false });
  await app.register(formbody);
  await app.register((await import('../auth/auth.routes')).authRoutes);
  await app.register(mm.matchmakingRoutes);
  await app.ready();
  token = (await app.inject({ method: 'POST', url: '/account/api/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'grant_type=password&username=modes&password=x' })).json().access_token;
  store.featureMode({ mode: BLITZ, hours: 5 });
});
after(async () => { await app?.close(); for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) { try { fs.unlinkSync(f); } catch { /* fine */ } } });
beforeEach(async () => { for (const id of waiting.splice(0)) mm.matchmakingEnded(id); await leave(A); await leave(B); });

describe('picking a mode', () => {
  test('nobody online can host it: Solo, not a queue that can only time out', async () => {
    assert.equal((await queue(BLITZ)).got, SOLO);
  });
  test('a mode that is not on offer is Solo too', async () => {
    await ask(A);
    assert.equal((await queue('Playlist_Snipers_Solo')).got, SOLO);
    assert.equal((await queue('Playlist_50v50')).got, SOLO);
  });
  test('the queue knows its mode from the ticket, whatever order the sockets open in', async () => {
    await ask(A);
    const t = async (m: string) => (await app.inject({ url: `/fortnite/api/game/v2/matchmakingservice/ticket/player/x?bucketId=1:0:OCE:${m}`, headers: { authorization: `bearer ${token}` } })).json().payload;
    const blitz = await t(BLITZ);
    const solo = await t(SOLO);
    assert.equal(mm.claimTicket(`x ${solo}`, 's1'), SOLO);
    assert.equal(mm.claimTicket(`x ${JSON.stringify(blitz)}`, 's2'), BLITZ, 'also when the quotes arrive escaped');
    const again = await t(BLITZ);
    assert.ok(again);
    assert.equal(mm.claimTicket('unreadable', 's3'), BLITZ, 'the oldest unused ticket');
    assert.equal(mm.claimTicket('unreadable', 's4'), SOLO, 'no ticket at all');
  });
});

describe('hosting it', () => {
  test('the host is told which mode, and only that mode’s players are sent there', async () => {
    await ask(A);
    const q = await queue(BLITZ);
    assert.equal(q.got, BLITZ);
    const v = await ask(A);
    assert.deepEqual([v.serve, v.mode, v.options], [true, BLITZ, { teams: false, teamEnd: false }]);
    await register(A, BLITZ, 'starting');
    assert.equal(mm.hasLiveGameServer(BLITZ), false, 'still booting');
    await register(A, BLITZ);
    assert.equal(mm.hasLiveGameServer(BLITZ), true);
    assert.equal(mm.hasLiveGameServer(SOLO), false, 'a Solo player is not dropped into Blitz');
    const s = await session(q.session);
    assert.deepEqual([s.serverAddress, s.attributes.PLAYLISTNAME_s], [ip(A), BLITZ]);
  });
  test('two modes wanted, two machines: one each', async () => {
    await ask(A); await ask(B);
    await queue(BLITZ); await queue(SOLO);
    const a = await ask(A);
    const b = await ask(B);
    assert.deepEqual([a.serve, a.mode, b.serve, b.mode], [true, BLITZ, true, SOLO]);
  });
  test('an older launcher is never asked to host a mode it cannot', async () => {
    await ask(A);
    await queue(BLITZ);
    const v = await ask(B, '');
    assert.deepEqual([v.serve, v.reason], [false, 'no-demand']);
  });
  test('a host that does not name its mode is a Solo host', async () => {
    await register(B, '*');
    assert.equal(mm.hasLiveGameServer(SOLO), true);
    assert.equal(mm.hasLiveGameServer(BLITZ), false);
  });
});

describe('restarting an empty server in another mode', () => {
  const up = '&modes=1&up=0';
  before(async () => { while (process.uptime() < 5.2) await new Promise((r) => setTimeout(r, 200)); });

  test('warmed up for Solo, then its only player picks Blitz', async () => {
    await register(A, SOLO);
    assert.equal((await ask(A, up)).idle, true);
    await queue(BLITZ);
    const v = await ask(A, up);
    assert.deepEqual([v.serve, v.switchMode, v.mode], [true, true, BLITZ]);
  });
  test('never once a player has been sent there, even after they stop counting as waiting', async () => {
    await register(A, SOLO);
    const q = await queue(SOLO);
    await session(q.session);
    for (const id of waiting.splice(0)) mm.matchmakingEnded(id);
    await register(A, SOLO); // heartbeats keep the memory
    await queue(BLITZ);
    const v = await ask(A, up);
    assert.equal(v.switchMode, undefined, JSON.stringify(v));
  });
  test('never if it is older than this coordinator’s memory, or its age is unknown', async () => {
    await register(A, SOLO);
    await queue(BLITZ);
    assert.equal((await ask(A, '&modes=1&up=99999')).switchMode, undefined);
    assert.equal((await ask(A, '&modes=1')).switchMode, undefined);
  });
  test('never while someone is waiting for the mode it has', async () => {
    await register(A, SOLO, 'starting');
    await queue(SOLO); await queue(BLITZ);
    assert.equal((await ask(A, up)).switchMode, undefined);
  });
});

/** 1.10 beside 7.40. A client dropped into another version's match cannot connect, so nothing may cross. */
describe('two versions of the game', () => {
  const OLD = `${SOLO.toLowerCase()}@1.10`;
  const askOld = async (acct: string, extra = '&modes=1') =>
    (await app.inject(`/nova/api/host/should-i-serve?accountId=${acct}&playlist=${OLD}&region=OCE&address=${ip(acct)}&port=7777${extra}`)).json();

  test('only a 7.40 agent hosts a 7.40 player, and only a 1.10 agent a 1.10 one', async () => {
    const q = await queue(BLITZ, UA_110);
    assert.equal(q.got, `${SOLO}@1.10`, 'the modes on offer are 7.40’s, so an older game plays Solo');
    assert.equal(q.ticket.playlistId, SOLO, 'the game itself never sees the version tag');
    assert.deepEqual([(await ask(A)).serve, (await ask(A)).reason, (await ask(A, '')).serve], [false, 'no-demand', false]);
    const v = await askOld(B);
    assert.deepEqual([v.serve, v.mode], [true, SOLO]);
    await queue(SOLO);
    assert.equal((await ask(A)).serve, true, 'the 1.10 reservation does not hold up 7.40');
  });
  test('each player is sent to a match of their own version, with their own build id', async () => {
    const now = await queue(SOLO, undefined, '5046157');
    const old = await queue(SOLO, UA_110, '3785908');
    await register(B, OLD);
    assert.equal(mm.hasLiveGameServer(SOLO), false);
    assert.equal(mm.hasLiveGameServer(`${SOLO}@1.10`), true);
    assert.equal((await session(now.session)).serverAddress, '127.0.0.1', 'no 7.40 match, so not the 1.10 one');
    await register(A, SOLO);
    const [a, b] = [await session(now.session), await session(old.session, UA_110)];
    assert.deepEqual([a.serverAddress, a.buildUniqueId, a.attributes.PLAYLISTNAME_s], [ip(A), '5046157', SOLO]);
    assert.deepEqual([b.serverAddress, b.buildUniqueId, b.attributes.PLAYLISTNAME_s], [ip(B), '3785908', SOLO]);
    assert.equal((await session('never-seen', UA_110)).serverAddress, ip(B), 'known from the game alone, after a restart here');
    assert.equal((await session('never-seen')).serverAddress, ip(A));
  });
  test('a 1.10 host is never restarted for a 7.40 player, or warmed up for one', async () => {
    await register(B, OLD);
    await queue(SOLO); await queue(BLITZ);
    assert.equal((await askOld(B, '&modes=1&up=0')).switchMode, undefined);
    await leave(B);
    assert.equal((await askOld(B)).serve, false);
  });
  test('a player who cannot host hears whether a PC can: the right version, reachable from a tab, and asking right now', async () => {
    const before = mm.hostsFor('1.10', true).ready;
    const poll = (acct: string, playlist: string, relay: string) => app.inject(`/nova/api/host/should-i-serve?accountId=${acct}&playlist=${encodeURIComponent(playlist)}&region=OCE&address=${ip(acct)}&port=7777&modes=1&relay=${relay}`);
    await poll(A, SOLO, '1'); await poll(B, `${SOLO}@1.10`, '0');
    assert.equal(mm.hostsFor('1.10', true).ready, before, 'another version, and one a tab cannot reach');
    assert.ok(mm.hostsFor('1.10', false).ready >= 1);
    await poll(B, `${SOLO}@1.10`, '1');
    assert.equal(mm.hostsFor('1.10', true).ready, before + 1);
    assert.equal(mm.hostsFor('1.10', true).open, 0);
  });
  test('the tag holds a version and nothing else', () => {
    assert.equal(mm.forBuild(SOLO, '7.40'), SOLO);
    assert.equal(mm.forBuild(SOLO, 'unknown'), SOLO);
    assert.equal(mm.forBuild(`${SOLO}@1.10`, ''), SOLO);
    assert.equal(mm.forBuild(`${SOLO}@1.10`, '2.5'), `${SOLO}@2.5`);
    assert.equal(mm.modeKey('Playlist_Evil@1.10:x'), SOLO.toLowerCase());
    assert.equal(mm.modeKey(`${BLITZ}@1.7.2`), 'playlist_defaultsolo@1.7.2');
  });
});

test('the game server is given an asset path from our own list, and nothing else', async () => {
  const { modeEnv } = await import('./hostRunner');
  assert.deepEqual(modeEnv(BLITZ), { NOVA_PLAYLIST: '/Game/Athena/Playlists/Blitz/Playlist_Blitz_Solo.Playlist_Blitz_Solo', NOVA_TEAMS: '', NOVA_TEAM_END: '' });
  assert.equal(modeEnv('Playlist_Blitz_Squad').NOVA_PLAYLIST, '/Game/Athena/Playlists/Blitz/Playlist_Blitz_Squads.Playlist_Blitz_Squads');
  assert.deepEqual(modeEnv('/Game/Evil', { teams: 'yes', teamEnd: true }), { NOVA_PLAYLIST: '', NOVA_TEAMS: '', NOVA_TEAM_END: '1' });
});

// A match on this PC, a host's agent, the server, and players in a browser tab: does what one says arrive at the other?
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import jwt from 'jsonwebtoken';
import { WebSocket } from 'ws';

process.env.NOVA_DB_PATH ||= path.join(os.tmpdir(), `nova-relay-${process.pid}.db`);
process.env.NOVA_JWT_SECRET ||= 'only-for-this-test-0123456789abcdef';
process.env.NOVA_HOST_ELECTION = '1';

let server: http.Server, port = 0, match: dgram.Socket, matchPort = 0, host: any, relay: any, routes: any, logs: string[] = [];
const seen = new Set<number>();
const wait = async (what: () => unknown, ms = 4000) => { const until = Date.now() + ms; while (!what()) { if (Date.now() > until) throw new Error('waited too long for ' + what); await new Promise((r) => setTimeout(r, 10)); } };
const token = (id: string, more = {}) => 'eg1~' + jwt.sign({ sub: id, dn: id, t: 's', ...more }, process.env.NOVA_JWT_SECRET!);
const hello = (pass: string) => ['nova', 'nova.' + Buffer.from(JSON.stringify({ authorization: `bearer ${pass}`, 'user-agent': 'Fortnite/++Fortnite+Release-1.10-CL-3790078 Windows/10' })).toString('base64url')];
const tab = async (pass: string) => { const ws = new WebSocket(`ws://127.0.0.1:${port}/nova/api/relay/play`, hello(pass)); const got: Buffer[] = []; ws.on('message', (m: Buffer) => got.push(m)); await once(ws, 'open'); return { ws, got }; };
const to = (place: { address: string; port: number }, text: string) => { const b = Buffer.alloc(6); place.address.split('.').forEach((n, k) => { b[k] = Number(n); }); b.writeUInt16BE(place.port, 4); return Buffer.concat([b, Buffer.from(text)]); };

before(async () => {
  const log = console.log; console.log = (...a: unknown[]) => { logs.push(a.join(' ')); if (process.env.SHOW) log(...a); };
  match = dgram.createSocket('udp4'); match.on('message', (m, from) => { seen.add(from.port); match.send(`${m} from ${from.port}`, from.port, from.address); });
  match.bind(0, '127.0.0.1'); await once(match, 'listening'); matchPort = (match.address() as AddressInfo).port;
  server = http.createServer();
  relay = await import('./relay'); routes = await import('../matchmaking/matchmaking.routes');
  (await import('../xmpp/xmpp.server')).attachXmppWebSocket(server, 'test');
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); port = (server.address() as AddressInfo).port;
  const { RelayHost } = await import('../matchmaking/relayHost');
  host = new RelayHost(`http://127.0.0.1:${port}`); host.start(matchPort);
  await wait(() => relay.reachable(host.key));
});
after(() => { host.stop(); match.close(); server.closeAllConnections(); server.close(); setTimeout(() => process.exit(), 200).unref(); });

test('two players in tabs reach the match, each from an address of its own', async () => {
  const place = relay.placeOf(host.key, matchPort), a = await tab(token('player-a')), b = await tab(token('player-b'));
  assert.match(place.address, /^10\.110\./);
  assert.deepEqual(relay.placeOf(host.key, matchPort), place, 'the address stays the same');
  a.ws.send(to(place, 'one')); await wait(() => a.got.length === 1);
  b.ws.send(to(place, 'two')); await wait(() => b.got.length === 1);
  a.ws.send(to(place, 'three')); await wait(() => a.got.length === 2);
  assert.deepEqual(a.got[0].subarray(0, 6), to(place, ''), 'an answer says where it comes from');
  assert.match(String(a.got[0].subarray(6)), /^one from \d+$/); assert.match(String(b.got[0].subarray(6)), /^two from \d+$/);
  assert.equal(String(a.got[0].subarray(6)).split(' ')[2], String(a.got[1].subarray(6)).split(' ')[2], 'a player keeps its address');
  assert.equal(seen.size, 2);
  a.ws.close(); b.ws.close();
});

test('nobody gets in without a login, and a login never reaches the log', async () => {
  const refused = async (protocols: string[], where = 'play') => { const ws = new WebSocket(`ws://127.0.0.1:${port}/nova/api/relay/${where}`, protocols); const [e] = await once(ws, 'error'); return String(e.message); };
  assert.match(await refused(['nova']), /401/); assert.match(await refused(hello('eg1~nonsense')), /401/);
  assert.match(await refused(hello(token('', { ic: true, sub: 'client' }))), /401/, 'a program without a player');
  assert.match(await refused(['nova'], 'host'), /401/); assert.match(await refused(['nova'], 'other'), /404/);
  assert.ok(!logs.some((l) => l.includes('eg1~') || /nova\.[A-Za-z0-9_-]{20}/.test(l)), 'the log shows a login');
});

test('only to a match: other addresses and ports go nowhere', async () => {
  const place = relay.placeOf(host.key, matchPort), a = await tab(token('player-c'));
  for (const wrong of [{ ...place, port: place.port + 1 }, { ...place, address: '10.110.200.200' }, { ...place, address: '127.0.0.1' }]) a.ws.send(to(wrong, 'no'));
  a.ws.send(to(place, 'yes')); await wait(() => a.got.length === 1); await new Promise((r) => setTimeout(r, 50));
  assert.equal(a.got.length, 1); assert.match(String(a.got[0].subarray(6)), /^yes/); a.ws.close();
});

test('a match goes on after the host lost its connection for a moment', async () => {
  const place = relay.placeOf(host.key, matchPort), a = await tab(token('player-d'));
  a.ws.send(to(place, 'before')); await wait(() => a.got.length === 1);
  host.ws.terminate(); await wait(() => !relay.reachable(host.key)); await wait(() => relay.reachable(host.key));
  assert.deepEqual(relay.placeOf(host.key, matchPort), place);
  a.ws.send(to(place, 'after')); await wait(() => a.got.length === 2); assert.match(String(a.got[1].subarray(6)), /^after/); a.ws.close();
});

test('a player in a tab waits for a host it can reach, and an older agent is not asked for one', () => {
  const mode = 'playlist_defaultsolo@1.10', id = routes.matchmakingStarted(mode, undefined, true);
  routes.registerDynamicServer('100.64.0.9', 7777, mode, '*', 'without a relay', 'ready');
  assert.equal(routes.hasLiveGameServer(mode), true); assert.equal(routes.hasLiveGameServer(mode, undefined, true), false);
  assert.equal(routes.getHostDemand(mode, undefined, true).needsHost, true); assert.equal(routes.getHostDemand(mode, undefined, false).waiting, 0);
  routes.matchmakingEnded(id); routes.unregisterDynamicServer('100.64.0.9', 7777, mode);
});

test('a match in somebody\'s tab: other tabs find it and get in, and nobody else is sent there', async () => {
  const key = 'ab'.repeat(24), mode = 'playlist_defaultsolo@1.11', app = (await import('fastify')).default();
  await app.register(routes.matchmakingRoutes);
  const post = (path: string, more = {}) => app.inject({ method: 'POST', url: `/nova/api/gameserver/${path}`, payload: { tab: true, relay: key, port: 7777, playlist: mode, players: 1, ...more } });
  assert.equal((await post('register')).statusCode, 409, 'the relay comes first');
  const mine = new WebSocket(`ws://127.0.0.1:${port}/nova/api/relay/host`, ['nova', 'nova.' + Buffer.from(JSON.stringify({ 'x-nova-relay': key })).toString('base64url')]), heard: Buffer[] = [];
  mine.on('message', (m: Buffer) => { heard.push(m); if (m.length > 2) mine.send(Buffer.concat([m.subarray(0, 2), Buffer.from('hello ' + m.subarray(2))])); }); await once(mine, 'open');
  assert.equal((await post('register')).statusCode, 200);
  assert.equal(routes.hostsFor('1.11', true).joinable, 1); assert.equal(routes.hostsFor('1.11', false).joinable, 0);
  assert.equal(routes.hasLiveGameServer(mode, undefined, true), true); assert.equal(routes.hasLiveGameServer(mode), false, 'a game on a PC could not reach it');
  const place = relay.placeOf(key, 7777), a = await tab(token('player-e'));
  a.ws.send(to(place, 'you')); await wait(() => a.got.length === 1);
  assert.equal(String(a.got[0].subarray(6)), 'hello you'); a.ws.close(); await wait(() => heard.at(-1)?.length === 2);
  await post('register', { closed: true }); // the bus has left
  assert.equal(routes.hostsFor('1.11', true).joinable, 0); assert.equal(routes.hostsFor('1.11', true).open, 1); assert.equal(routes.hasLiveGameServer(mode, undefined, true), false);
  assert.equal((await post('unregister')).json().removed, 1); assert.equal(routes.hostsFor('1.11', true).open, 0);
  const list = (await app.inject('/nova/api/gameservers')).body; assert.ok(!list.includes(key), 'the key is nobody else\'s business');
  mine.close(); await app.close();
});

/**
 * The end of the queue, over a real socket. 1.10 joins its match only when the server closes the socket
 * with 1000 after Play; 7.40 joins on Play itself and must keep its socket as before.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import formbody from '@fastify/formbody';
import { WebSocket } from 'ws';

const DB = path.join(os.tmpdir(), `nova-mm-play-${process.pid}.db`);
process.env.NOVA_DB_PATH = DB;
process.env.NOVA_HOST_ELECTION = '1';
delete process.env.NOVA_COORDINATOR;
delete process.env.NOVA_REGISTER_SECRET;

const UA_110 = 'Fortnite/++Fortnite+Release-Cert-CL-3790078 Windows/10.0.26100.1.768.64bit';
const UA_740 = 'Fortnite/++Fortnite+Release-7.40-CL-5046157 Windows/10.0.26100.1.768.64bit';
let app: FastifyInstance;
let server: http.Server;
let token = '';

/** Queue like the game does and note what the socket says, until it closes or `ms` after Play. */
async function queue(ua: string, bucket: string, ms: number) {
  const headers = { authorization: `bearer ${token}`, 'user-agent': ua };
  const t = (await app.inject({ url: `/fortnite/api/game/v2/matchmakingservice/ticket/player/x?bucketId=${bucket}`, headers })).json();
  const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/`, { headers: { authorization: `Epic-Signed ${t.ticketType} ${t.payload} ${t.signature}` } });
  const said: any[] = [];
  const code = await new Promise<number | null>((resolve, reject) => {
    ws.on('message', (d) => { const m = JSON.parse(String(d)); said.push(m); if (m.name === 'Play') setTimeout(() => resolve(null), ms); });
    ws.on('close', (c) => resolve(c));
    ws.on('error', reject);
  });
  ws.terminate();
  return { last: said[said.length - 1], code };
}

before(async () => {
  const { Config } = await import('../../config');
  assert.ok(path.resolve(Config.DB_PATH).startsWith(path.resolve(os.tmpdir())), 'refusing to run on a real database');
  await (await import('../../database')).initDatabase();
  const mm = await import('../matchmaking/matchmaking.routes');
  app = Fastify({ logger: false });
  await app.register(formbody);
  await app.register((await import('../auth/auth.routes')).authRoutes);
  await app.register(mm.matchmakingRoutes);
  await app.ready();
  token = (await app.inject({ method: 'POST', url: '/account/api/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'grant_type=password&username=mmplay&password=x' })).json().access_token;
  for (const [address, playlist] of [['100.64.0.1', 'Playlist_DefaultSolo'], ['100.64.0.2', 'Playlist_DefaultSolo@1.10']])
    await app.inject({ method: 'POST', url: '/nova/api/gameserver/register', payload: { address, port: 7777, playlist, region: 'OCE', status: 'ready' } });
  server = http.createServer();
  (await import('./xmpp.server')).attachXmppWebSocket(server, 'test');
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
});
after(async () => { server?.close(); await app?.close(); for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) { try { fs.unlinkSync(f); } catch { /* fine */ } } });

test('1.10: Play, then the server closes with 1000, which is what makes it join', async () => {
  const r = await queue(UA_110, '2078489595:0:OCE:2', 2000);
  assert.equal(r.last.name, 'Play');
  assert.ok(r.last.payload.sessionId.length > 1);
  assert.equal(r.code, 1000);
});
test('7.40: Play, and the socket is left alone', async () => {
  const r = await queue(UA_740, '5046157:0:OCE:playlist_defaultsolo', 2000);
  assert.equal(r.last.name, 'Play');
  assert.equal(r.code, null);
});

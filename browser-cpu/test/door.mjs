// node test/door.mjs : the ways out of a tab that needs nothing on this PC (door.mjs, and carrier.mjs with `nova`).
// Node's own HTTP client and the ws library stand in for the game: they talk to the door as if it were a server.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import { Worker } from 'node:worker_threads';
import { doors } from '../door.mjs';
import * as chat from '../chat.mjs';
import { CELL, CLOSE, DATA, END, FAILED, OPEN, Ring, UDP, datagram, place } from '../wire.mjs';

const need = createRequire(new URL('../../Main backend/package.json', import.meta.url)), { WebSocket, WebSocketServer } = need('ws'), old = createRequire(import.meta.url)('../../nova-proxy/old-chat.js');
const done = [], check = async (name, what) => { await what(); done.push(name); }, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what) => { for (let k = 0; k < 400; k++) { if (what()) return; await sleep(10); } throw new Error(`waited too long: ${what}`); };
const said = (list) => { const entry = list.find((p) => p.startsWith('nova.')); return entry && JSON.parse(Buffer.from(entry.slice(5), 'base64url')); };

// ---- what stands in for Nova's server
let asked = [], hellos = [], told = [], host = null;
const nova = http.createServer((q, r) => {
  asked.push(`${q.method} ${q.url}`);
  if (q.url === '/none') { r.writeHead(204).end(); return; }
  if (q.url === '/large') { r.end(Buffer.alloc(3 << 20, 7)); return; }
  if (q.url === '/missing') { r.writeHead(404, { 'content-type': 'application/json', 'x-epic-error-name': 'errors.nova.none' }).end('{"no":1}'); return; }
  let body = []; q.on('data', (d) => body.push(d)); q.on('end', () => q.url.startsWith('/nova/api/gameserver/') ? (told.push([q.url.split('/').at(-1), JSON.parse(Buffer.concat(body))]), r.end('{}')) : setTimeout(() => r.end(JSON.stringify({ url: q.url, method: q.method, agent: q.headers['x-nova-agent'], pass: q.headers.authorization, own: q.headers['x-own'], body: Buffer.concat(body).toString() })), q.url === '/slow' ? 80 : 0));
});
const sockets = new WebSocketServer({ server: nova, handleProtocols: (p) => (p.has('xmpp') ? 'xmpp' : p.has('nova') ? 'nova' : false) });
sockets.on('connection', (s, q) => {
  const list = (q.headers['sec-websocket-protocol'] ?? '').split(',').map((p) => p.trim()); hellos.push({ url: q.url, list, said: said(list) });
  if (q.url === '/bye') { s.close(1000); return; }
  if (q.url === '/nova/api/relay/play') { s.on('message', (m) => { s.send(Buffer.concat([m.subarray(0, 6), Buffer.from(m.subarray(6)).reverse()])); }); return; }
  if (q.url === '/nova/api/relay/host') { host = { s, got: [], open: true }; s.on('message', (m) => host.got.push(m)); s.on('close', () => { host.open = false; }); return; }
  s.send('first'); s.on('message', (m, binary) => s.send(m, { binary }));
});
nova.listen(0, '127.0.0.1'); await once(nova, 'listening'); const server = `http://127.0.0.1:${nova.address().port}`;

// ---- the door, with an ordinary connection in front of it
const notes = [], behind = (port, to) => { const make = doors({ nova: to, log: (t) => notes.push(t), Socket: globalThis.WebSocket }); return net.createServer({ allowHalfOpen: true }, (line) => { line.on('error', () => {}); const d = make(port, { send: (b) => line.write(b), end: () => line.end(), fail: () => line.destroy() }); line.on('data', (b) => d.data(new Uint8Array(b))); line.on('end', () => d.end()); line.on('close', () => d.close()); }).listen(0, '127.0.0.1'); };
const web = behind(3551, server), talk = behind(3553, server), down = behind(3551, 'http://127.0.0.1:9'); await Promise.all([web, talk, down].map((s) => once(s, 'listening')));
const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
const ask = (path, { method = 'GET', body, headers = {}, to = web } = {}) => new Promise((yes, no) => { const q = http.request({ port: to.address().port, host: '127.0.0.1', path, method, agent, headers: { 'user-agent': 'Fortnite/1.10', ...headers } }, (r) => { const all = []; r.on('data', (d) => all.push(d)); r.on('end', () => yes({ status: r.statusCode, headers: r.headers, body: Buffer.concat(all) })); }); q.on('error', no); if (Array.isArray(body)) { for (const b of body) q.write(b); q.end(); } else q.end(body); });

await check('a question, with the game\'s version and login', async () => { const r = JSON.parse((await ask('/a?b=1', { headers: { authorization: 'bearer x', 'x-own': 'yes' } })).body); assert.deepEqual([r.url, r.method, r.agent, r.pass, r.own], ['/a?b=1', 'GET', 'Fortnite/1.10', 'bearer x', 'yes']); });
await check('a body, whole and in pieces', async () => { assert.equal(JSON.parse((await ask('/b', { method: 'POST', body: 'whole' })).body).body, 'whole'); assert.equal(JSON.parse((await ask('/b', { method: 'POST', body: ['in ', 'three ', 'pieces'] })).body).body, 'in three pieces'); });
await check('answers without a body, with an error, and a large one', async () => { assert.equal((await ask('/none')).status, 204); const r = await ask('/missing'); assert.deepEqual([r.status, r.headers['x-epic-error-name'], String(r.body)], [404, 'errors.nova.none', '{"no":1}']); assert.equal((await ask('/large')).body.length, 3 << 20); });
await check('two questions at once are answered in order', async () => {
  const s = net.connect(web.address().port, '127.0.0.1'); let all = ''; s.on('data', (d) => { all += d; }); s.write('GET /slow HTTP/1.1\r\nhost: x\r\n\r\nGET /fast HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n'); await once(s, 'end'); s.end();
  assert.ok(all.indexOf('/slow') > 0 && all.indexOf('/slow') < all.indexOf('/fast'));
});
await check('what nobody reads stays here', async () => { asked = []; assert.equal((await ask('/datarouter/api/v1/public/data?x=1', { method: 'POST', body: 'a report' })).status, 204); assert.deepEqual(asked, []); });
await check('a server that is away gives an answer, not silence, and its log hides logins', async () => { assert.equal((await ask('/account/eg1~abc.def', { method: 'DELETE', to: down })).status, 502); assert.ok(notes.length && !notes.some((n) => n.includes('abc'))); });
await check('a WebSocket: hello, login, messages both ways, goodbye', async () => {
  hellos = []; const s = new WebSocket(`ws://127.0.0.1:${web.address().port}/`, { headers: { authorization: 'Epic-Signed mms-player x y', 'user-agent': 'Fortnite/1.10' } }), got = []; s.on('message', (m, binary) => got.push(binary ? m : String(m))); await once(s, 'open');
  s.send('hi'); s.send(Buffer.alloc(70000, 5)); s.send('par', { fin: false }); s.send('ts', { fin: true }); await until(() => got.length === 4);
  assert.deepEqual([got[0], got[1], got[2].length, got[3]], ['first', 'hi', 70000, 'parts']); assert.deepEqual(hellos[0].said, { authorization: 'Epic-Signed mms-player x y', 'user-agent': 'Fortnite/1.10' });
  s.close(1000); assert.equal((await once(s, 'close'))[0], 1000);
  const x = new WebSocket(`ws://127.0.0.1:${web.address().port}/`, 'xmpp'); await once(x, 'open'); assert.equal(x.protocol, 'xmpp'); x.close();
  const bye = new WebSocket(`ws://127.0.0.1:${web.address().port}/bye`); assert.equal((await once(bye, 'close'))[0], 1000); // what makes 1.10 join its match
});
await check('the old chat: its stream becomes messages', async () => {
  hellos = []; const s = net.connect(talk.address().port, '127.0.0.1'); let all = ''; s.on('data', (d) => { all += d; }); s.write("<?xml version='1.0'?><stream:stream to='prod.ol.epicgames.com' xmlns='jabber:client' xmlns:stream='http://etherx.jabber.org/streams' version='1.0'>"); await until(() => hellos.length && all.includes('first'));
  assert.ok(hellos[0].list.includes('xmpp')); s.destroy();
});
await check('chat.mjs says the same as the launcher\'s old-chat.js', () => {
  for (const name of ['createSplitter', 'plainNames', 'toStream']) { assert.ok(old[name] ?? true); if (old[name]) assert.equal(String(chat[name]).replace(/\s+/g, ' '), String(old[name]).replace(/\s+/g, ' '), name); }
  assert.ok(fs.existsSync(new URL('../../nova-proxy/old-chat.js', import.meta.url)));
});
await check('the carrier without a go-between: a question, a match, and a port with nothing behind it', async () => {
  hellos = []; const bell = new Int32Array(new SharedArrayBuffer(4)), out = Ring.make(1 << 17), back = Ring.make(1 << 17), w = new Worker(new URL('../carrier.mjs', import.meta.url)), got = []; w.postMessage({ out: out.buffer, back: back.buffer, bell: bell.buffer, at: 0, nova: server, token: 'secret', agent: 'Fortnite/1.10' });
  const enc = new TextEncoder(), dec = new TextDecoder(), take = async (enough) => { for (let k = 0; k < 400 && !enough(); k++) { let r; while ((r = back.take())) got.push(r); if (!enough()) await sleep(10); } assert.ok(enough(), 'nothing came'); };
  out.push(1, OPEN, enc.encode('127.0.0.1 3551')); out.push(2, OPEN, enc.encode('127.0.0.1 80')); out.push(3, OPEN, enc.encode(UDP)); await take(() => got.length === 3); assert.deepEqual(got.map((r) => [r.id, r.kind]), [[1, OPEN], [2, FAILED], [3, OPEN]]);
  out.push(1, DATA, enc.encode('GET /large HTTP/1.1\r\nhost: x\r\n\r\n')); await take(() => got.filter((r) => r.id === 1 && r.kind === DATA).reduce((s, r) => s + r.data.length, 0) > 3 << 20);
  const ip = new DataView(Uint8Array.of(10, 110, 0, 9).buffer).getUint32(0, true); let round = 0;
  await take(() => { if (round++ % 10 === 0) out.push(3, DATA, datagram(ip, 7777, enc.encode('abc'))); return got.some((r) => r.id === 3 && r.kind === DATA); });
  const answer = place(got.find((r) => r.id === 3 && r.kind === DATA).data); assert.deepEqual([answer.ip, answer.port, dec.decode(answer.data)], [ip, 7777, 'cba']); assert.equal(hellos.find((h) => h.url.endsWith('/play')).said.authorization, 'bearer secret');
  out.push(1, END); out.push(1, CLOSE); await w.terminate(); void CELL;
});
// ---- a tab that runs its own match answers the game's matchmaker itself, and Nova's server hears nothing of it
await check('a match in this tab', async () => {
  let began = 0, go; const own = (match) => net.createServer({ allowHalfOpen: true }, (line) => { line.on('error', () => {}); const d = doors({ nova: server, Socket: globalThis.WebSocket, match })(3551, { send: (b) => line.write(b), end: () => line.end(), fail: () => line.destroy() }); line.on('data', (b) => d.data(new Uint8Array(b))); line.on('end', () => d.end()); line.on('close', () => d.close()); });
  const one = own(() => { began++; return new Promise((r) => { go = r; }); }); one.listen(0, '127.0.0.1'); await once(one, 'listening'); const before = hellos.length, at = `ws://127.0.0.1:${one.address().port}/`;
  const s = new WebSocket(at, { headers: { authorization: 'Epic-Signed mms-player e30= abc' } }), heard = []; let closed = 0; s.on('message', (m) => heard.push(JSON.parse(m))); s.on('close', (c) => { closed = c; });
  await until(() => began === 1 && heard.length > 2); assert.deepEqual(heard.map((m) => m.payload.state), ['Connecting', 'Waiting', 'Queued']); assert.ok(heard.every((m) => m.name === 'StatusUpdate')); assert.match(heard[2].payload.ticketId, /^nova-ticket-/);
  await sleep(100); assert.equal(closed, 0); assert.equal(hellos.length, before); // it waits for as long as the match server needs
  go('it is not there'); await until(() => closed); assert.equal(closed, 1013); // and the game goes back to its lobby when that fails
  const chat = new WebSocket(at); await once(chat, 'message'); assert.equal(hellos.length, before + 1); chat.close(); // everything else still goes to the server
  const left = new WebSocket(at, { headers: { authorization: 'Epic-Signed mms-player e30= abc' } }); await once(left, 'open'); left.close(); await once(left, 'close'); await sleep(1400); assert.equal(began, 1); // a player who changed their mind
  one.close();
});
await check('a match elsewhere comes before one of this tab\'s own', async () => {
  let began = 0; const one = net.createServer({ allowHalfOpen: true }, (line) => { line.on('error', () => {}); const d = doors({ nova: server, Socket: globalThis.WebSocket, match: async () => { began++; return ''; }, elsewhere: async () => true })(3551, { send: (b) => line.write(b), end: () => line.end(), fail: () => line.destroy() }); line.on('data', (b) => d.data(new Uint8Array(b))); line.on('close', () => d.close()); });
  one.listen(0, '127.0.0.1'); await once(one, 'listening'); const before = hellos.length, s = new WebSocket(`ws://127.0.0.1:${one.address().port}/`, { headers: { authorization: 'Epic-Signed mms-player e30= abc' } });
  assert.equal(String((await once(s, 'message'))[0]), 'first'); assert.equal(hellos.length, before + 1); assert.equal(began, 0); s.close(); one.close();
});
await check('others join a match of this tab through the relay', async () => {
  const bell = new Int32Array(new SharedArrayBuffer(4)), out = Ring.make(1 << 17), back = Ring.make(1 << 17), w = new Worker(new URL('../carrier.mjs', import.meta.url)), got = [], enc = new TextEncoder(), dec = new TextDecoder();
  const came = async (enough) => { for (let k = 0; k < 400 && !enough(); k++) { let r; while ((r = back.take())) got.push(r); if (!enough()) await sleep(10); } assert.ok(enough(), `nothing came: ${enough}`); };
  w.postMessage({ out: out.buffer, back: back.buffer, bell: bell.buffer, at: 0, nova: server, token: 'secret', agent: 'Fortnite/1.10', hosts: '1.10' }); out.push(5, OPEN, enc.encode(`${UDP} 7777`)); await came(() => got.length === 1); assert.equal(host, null);
  w.postMessage({ how: [2, 1] }); await came(() => told.length); const key = hellos.at(-1).said['x-nova-relay']; assert.match(key, /^[0-9a-f]{48}$/); assert.equal(hellos.at(-1).said.authorization, undefined);
  assert.deepEqual([told[0][0], told[0][1].tab, told[0][1].relay, told[0][1].playlist, told[0][1].closed], ['register', true, key, 'playlist_defaultsolo@1.10', false]);
  host.s.send(Buffer.from([7, 1, 104, 105])); await came(() => got.length === 2); const from = place(got[1].data); assert.equal(got[1].id, 5); assert.equal(dec.decode(from.data), 'hi'); assert.equal(from.ip, new DataView(Uint8Array.of(10, 111, 1, 7).buffer).getUint32(0, true));
  out.push(5, DATA, datagram(from.ip, from.port, enc.encode('hello'))); await came(() => host.got.length); assert.deepEqual([...host.got[0]], [7, 1, ...enc.encode('hello')]);
  w.postMessage({ how: [3, 2] }); await came(() => told.length === 2); assert.deepEqual([told[1][1].closed, told[1][1].players], [true, 2]); // the bus has left: nobody new, but the one who is here stays
  host.s.send(Buffer.from([7, 1])); await sleep(50); w.postMessage({ how: [4, 1] }); await came(() => told.length === 3 && !host.open); assert.equal(told[2][0], 'unregister'); // nobody is left
  w.postMessage({ how: [2, 1] }); await came(() => host.open); w.postMessage({ how: [3, 1] }); await came(() => !host.open); // nobody came at all
  await w.terminate();
});

console.log(`${done.length} checks, all right: ${done.join('; ')}`); process.exit(0);

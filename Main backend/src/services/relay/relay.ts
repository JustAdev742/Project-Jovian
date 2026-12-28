import type { IncomingMessage } from 'http';
import type { Duplex } from 'stream';
import { WebSocket, WebSocketServer } from 'ws';
import { chooseProtocol } from '../../middleware/tab';
import { verifyToken } from '../auth/token.service';

//==================================================================================================
//  THE RELAY — how a game in a browser tab gets into a match.
//
//  A match talks in datagrams (UDP), which a page cannot send, and a host's PC is not reachable from the internet.
//  Both CAN open a WebSocket to this server. So the host's agent keeps one open while it hosts, a player in a tab
//  opens one when the game sends its first datagram, and each datagram is one message, passed from one to the other.
//
//    tab  -> here : [address, 4 bytes][port, 2][data]     the address stands for a match, see `placeOf`
//    here -> host : [player, 2][data]                     no data: that player has gone
//    host -> here : [player, 2][data]
//    here -> tab  : [address, 4][port, 2][data]
//
//  A late datagram is worth less than a lost one: when a connection cannot keep up, what comes next is dropped, just
//  as a network would, and the game asks again for what mattered.
//==================================================================================================

const PLACE = 6;
const LARGEST = 4096;            // no datagram of this game is larger than about 1,400 bytes
const LATE = 128 * 1024;         // bytes still waiting to leave
const RATE = 96 * 1024;          // bytes a second for one player, each way: several times what a match needs
const PLAYERS = 100;
const BEAT_MS = 25_000;
const FORGET_MS = 120_000;       // a host whose connection broke for a moment keeps its address

interface Player { id: number; ws: WebSocket; accountId: string; place: Buffer; room: number; at: number; bytes: number; since: number }
interface Host { key: string; ws: WebSocket; players: Map<number, Player>; next: number }

const hosts = new Map<string, Host>();           // key -> the agent's connection
const numbers = new Map<string, number>();       // key -> the number in its address
const keys = new Map<number, string>();
const ports = new Map<string, number>();
const playing = new Map<string, WebSocket>();    // account -> its connection: a player is in one place at a time
let lastNumber = 0;

export const KEY = /^[0-9a-f]{32,64}$/;

/** The address a tab is given for this match. 10.110.x.y means nothing on any network: only the relay knows it. */
export function placeOf(key: string, port: number): { address: string; port: number } {
  let n = numbers.get(key);
  if (!n) {
    do lastNumber = (lastNumber % 65_000) + 1; while (keys.has(lastNumber) && keys.size < 65_000);
    n = lastNumber; numbers.set(key, n); keys.set(n, key);
  }
  ports.set(key, port);
  return { address: `10.110.${n >> 8}.${n & 255}`, port };
}

/** Can a player get to this host through here right now? */
export const reachable = (key?: string): boolean => !!key && hosts.get(key)?.ws.readyState === WebSocket.OPEN;

function forgetPlace(key: string): void {
  if (hosts.has(key)) return; // it came back
  const n = numbers.get(key);
  if (n !== undefined) keys.delete(n);
  numbers.delete(key); ports.delete(key);
}

const room = (p: Player, size: number): boolean => { // a bucket that fills with RATE bytes a second
  const now = Date.now();
  p.room = Math.min(RATE, p.room + ((now - p.at) * RATE) / 1000); p.at = now;
  if (p.room < size) return false;
  p.room -= size; return true;
};

function hostArrives(ws: WebSocket, key: string): void {
  hosts.get(key)?.ws.close(4000, 'replaced');
  const host: Host = { key, ws, players: new Map(), next: 0 };
  hosts.set(key, host);
  console.log(`[Relay] a host is connected (${hosts.size} now)`);
  ws.on('message', (m: Buffer, binary) => {
    if (!binary || m.length < 3) return;
    const p = host.players.get(m.readUInt16LE(0));
    if (!p || p.ws.readyState !== WebSocket.OPEN || p.ws.bufferedAmount > LATE || !room(p, m.length)) return;
    p.bytes += m.length;
    p.ws.send(Buffer.concat([p.place, m.subarray(2)]));
  });
  ws.on('close', () => {
    if (hosts.get(key) === host) { hosts.delete(key); setTimeout(forgetPlace, FORGET_MS, key).unref(); }
    // The players' connections stay: a host that is back in a moment goes on with the match, and each of them gets a
    // new number with its next datagram. If it does not come back, their game notices the silence by itself.
    host.players.clear();
    console.log(`[Relay] a host has left (${hosts.size} now)`);
  });
}

function playerArrives(ws: WebSocket, accountId: string): void {
  playing.get(accountId)?.close(4000, 'replaced');
  playing.set(accountId, ws);
  const at = new Map<Host, Player>();
  ws.on('message', (m: Buffer, binary) => {
    if (!binary || m.length <= PLACE || m[0] !== 10 || m[1] !== 110) return;
    const key = keys.get(m.readUInt16BE(2)), host = key ? hosts.get(key) : undefined;
    if (!host || host.ws.readyState !== WebSocket.OPEN || m.readUInt16BE(4) !== ports.get(host.key)) return;
    let p = at.get(host);
    if (!p) {
      if (host.players.size >= PLAYERS) return;
      do host.next = (host.next + 1) & 0xffff; while (host.players.has(host.next));
      const now = Date.now();
      p = { id: host.next, ws, accountId, place: Buffer.from(m.subarray(0, PLACE)), room: RATE, at: now, bytes: 0, since: now };
      host.players.set(p.id, p); at.set(host, p);
      console.log(`[Relay] ${accountId.slice(0, 8)} joins through the relay (${host.players.size} in this match)`);
    }
    if (host.ws.bufferedAmount > LATE * 4 || !room(p, m.length)) return;
    p.bytes += m.length;
    const to = Buffer.allocUnsafe(2 + m.length - PLACE);
    to.writeUInt16LE(p.id, 0); m.copy(to, 2, PLACE);
    host.ws.send(to);
  });
  ws.on('close', () => {
    if (playing.get(accountId) === ws) playing.delete(accountId);
    for (const [host, p] of at) {
      host.players.delete(p.id);
      if (host.ws.readyState === WebSocket.OPEN) { const gone = Buffer.allocUnsafe(2); gone.writeUInt16LE(p.id, 0); host.ws.send(gone); }
      console.log(`[Relay] ${accountId.slice(0, 8)} left after ${Math.round((Date.now() - p.since) / 1000)}s: ${(p.bytes / 1024 / 1024).toFixed(1)} MB`);
    }
  });
}

const wss = new WebSocketServer({ noServer: true, maxPayload: LARGEST, handleProtocols: chooseProtocol });
const alive = new WeakSet<WebSocket>();
setInterval(() => { // a connection that died without saying so would hold its place for good
  for (const ws of wss.clients) { if (!alive.has(ws)) { ws.terminate(); continue; } alive.delete(ws); ws.ping(); }
}, BEAT_MS).unref();

/** Answers the relay's own two addresses. False: this upgrade is for somebody else. */
export function relayUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
  const path = String(req.url || '').split('?')[0];
  if (!path.startsWith('/nova/api/relay/')) return false;
  const refuse = (status: string) => { socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); return true; };
  let open: (ws: WebSocket) => void;
  if (path === '/nova/api/relay/host') {
    const key = String(req.headers['x-nova-relay'] || '');
    if (!KEY.test(key)) return refuse('401 Unauthorized');
    open = (ws) => hostArrives(ws, key);
  } else if (path === '/nova/api/relay/play') {
    const token = /^bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''))?.[1];
    const who = token ? verifyToken(token) : null;
    const accountId = who && !who.ic ? String(who.sub || '') : '';
    if (!accountId) return refuse('401 Unauthorized');
    open = (ws) => playerArrives(ws, accountId);
  } else return refuse('404 Not Found');
  wss.handleUpgrade(req, socket, head, (ws) => { alive.add(ws); ws.on('pong', () => alive.add(ws)); ws.on('error', () => { }); open(ws); });
  return true;
}

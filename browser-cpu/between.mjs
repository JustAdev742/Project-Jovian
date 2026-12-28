// The go-between: opens the connections that a page may not open itself. It runs on this PC, beside the page's own server.
//
// It is not a way out to the internet. A program can reach only the doors it is given, each a port the program asks for
// and the place on this PC it really leads to. And only the page may use it: a browser lets any website call a server
// on this PC, but it always says which website that is.
import { createHash } from 'node:crypto';
import udp from 'node:dgram';
import net from 'node:net';
import { CLOSE, DATA, END, FAILED, OPEN, PIECE, PLACE, UDP, datagram, pack, place, unpack } from './wire.mjs';

const REFUSED = 10061, LOST = 10054, MOST = PIECE + 5, MANY = 256, FULL = 4 << 20;
const code = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };

// A message as the browser wants it: from the server it is never scrambled.
function frame(kind, data) {
  const n = data.length, head = n < 126 ? Buffer.from([0x80 | kind, n]) : n < 65536 ? Buffer.from([0x80 | kind, 126, n >> 8, n & 255]) : Buffer.alloc(10);
  if (n >= 65536) { head[0] = 0x80 | kind; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([head, data]);
}
// Cuts what arrives into messages. Gives each to `use(kind, data)`; anything against the rules ends the connection.
function reader(use, bad) {
  let rest = Buffer.alloc(0), parts = [], first = 0;
  return (more) => {
    rest = rest.length ? Buffer.concat([rest, more]) : more;
    for (;;) {
      if (rest.length < 2) return;
      const last = rest[0] & 0x80, kind = rest[0] & 15; let n = rest[1] & 127, at = 2;
      if (!(rest[1] & 0x80) || n === 127 || (rest[0] & 0x70)) { if (n !== 127 || !(rest[1] & 0x80)) return bad(); if (rest.length < 10) return; n = Number(rest.readBigUInt64BE(2)); at = 10; } else if (n === 126) { if (rest.length < 4) return; n = rest.readUInt16BE(2); at = 4; }
      if (n > MOST) return bad();
      if (rest.length < at + 4 + n) return;
      const key = rest.subarray(at, at + 4), data = Buffer.from(rest.subarray(at + 4, at + 4 + n)); for (let k = 0; k < n; k++) data[k] ^= key[k & 3];
      rest = rest.subarray(at + 4 + n);
      if (kind >= 8) { use(kind, data); continue; }
      if (kind) { first = kind; parts = []; } parts.push(data);
      if (parts.reduce((s, p) => s + p.length, 0) > MOST) return bad();
      if (last) { use(first, parts.length === 1 ? parts[0] : Buffer.concat(parts)); parts = []; }
    }
  };
}

const dotted = (ip) => [0, 8, 16, 24].map((n) => (ip >>> n) & 255).join('.'), number = (s) => s.split('.').reduce((v, x, k) => (v | (Number(x) << (k * 8))) >>> 0, 0);
// Datagrams to and from this PC's own network. known(address, port) says, now or later, whether a match is there: nobody
// else is written to, and nobody else is heard.
export const direct = (known) => (got) => {
  const s = udp.createSocket('udp4'), yes = new Set(); s.on('error', () => {}); // a machine that is not there is no reason to stop
  s.on('message', (data, { address, port }) => { if (yes.has(`${address} ${port}`)) got(number(address), port, data); });
  return {
    async send(ip, port, data) { const to = dotted(ip), key = `${to} ${port}`; if (!port) return; if (!yes.has(key)) { if (!(await known(to, port))) return; yes.add(key); } try { s.send(data, port, to); } catch { /* it was closed meanwhile */ } },
    close() { try { s.close(); } catch { /* already */ } },
  };
};

// origins: the pages that may use it. doors: Map of port -> { host, port }. datagrams: who carries those (direct, above);
// without one, none are carried.
export function between(server, { path = '/net', origins, doors, datagrams }) {
  server.on('upgrade', (q, line) => {
    line.on('error', () => line.destroy());
    const key = q.headers['sec-websocket-key'];
    if (new URL(q.url, 'http://x').pathname !== path || !origins.includes(q.headers.origin) || !key) { line.end('HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n'); return; }
    line.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')}\r\n\r\n`);
    line.setNoDelay(true);
    const open = new Map(), loose = new Map(), say = (id, kind, data = new Uint8Array(0)) => line.writable && line.write(frame(2, pack(id, kind, data)));
    const all = (what) => { for (const s of open.values()) s[what](); };
    line.on('drain', () => all('resume')); line.on('close', () => { all('destroy'); open.clear(); for (const d of loose.values()) d.close(); loose.clear(); });
    line.on('data', reader((kind, data) => {
      if (kind === 8) { line.end(frame(8, data.subarray(0, 2))); return; }
      if (kind === 9) { line.write(frame(10, data)); return; }
      if (kind !== 2 || data.length < 5) return;
      const r = unpack(data), s = open.get(r.id), d = loose.get(r.id);
      if (d) { if (r.kind === DATA && r.data.length >= PLACE) { const { ip, port, data } = place(r.data); void d.send(ip, port, data); } else if (r.kind === CLOSE) { loose.delete(r.id); d.close(); } return; }
      if (r.kind === OPEN && Buffer.from(r.data).toString('latin1') === UDP) {
        if (!datagrams || s || loose.size >= 16) { say(r.id, FAILED, code(REFUSED)); return; }
        loose.set(r.id, datagrams((ip, port, data) => { if (line.writableLength < FULL >> 4) say(r.id, DATA, datagram(ip, port, data)); })); say(r.id, OPEN);
      } else if (r.kind === OPEN) {
        const [, port] = Buffer.from(r.data).toString('latin1').split(' '), door = doors.get(Number(port));
        if (s || !door || open.size >= MANY) { say(r.id, FAILED, code(REFUSED)); return; }
        const c = net.connect({ ...door, noDelay: true, allowHalfOpen: true }); open.set(r.id, c); let there = false;
        const over = (kind, data) => { if (open.get(r.id) !== c) return; open.delete(r.id); say(r.id, kind, data); };
        c.on('connect', () => { there = true; say(r.id, OPEN); });
        c.on('data', (d) => { for (let k = 0; k < d.length; k += PIECE) say(r.id, DATA, d.subarray(k, k + PIECE)); if (line.writableLength > FULL) c.pause(); });
        c.on('end', () => say(r.id, END));
        c.on('error', () => { over(FAILED, code(there ? LOST : REFUSED)); c.destroy(); }); c.on('close', () => over(CLOSE));
      } else if (!s) return;
      else if (r.kind === DATA) s.write(r.data); else if (r.kind === END) s.end();
      else if (r.kind === CLOSE) { open.delete(r.id); s.end(); setTimeout(() => s.destroy(), 5000).unref(); }
    }, () => line.destroy()));
  });
}

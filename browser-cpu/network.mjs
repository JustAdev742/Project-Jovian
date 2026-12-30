// The network a program sees: WinSock's functions. Connections go through the carrier (wire.mjs) to the doors that the
// go-between has, and nowhere else. Datagrams go the same way, to the matches it knows. What a program sends to itself
// never leaves its memory.
import { redirect } from './redirect.mjs';
import { CLOSE, DATA, END, FAILED, OPEN, PIECE, PLACE, Ring, UDP, datagram, place } from './wire.mjs';

const ERROR = 0xffffffff, NONE = -1, INET = 2, STREAM = 1, DGRAM = 2, HOME = 0x0100007f; // HOME: 127.0.0.1
const E = { STOPPED: 10004, ENDED: 10053, BAD: 10022, WAIT: 10035, BUSY: 10036, NOT: 10038, LONG: 10040, OPTION: 10042, FAMILY: 10047, USED: 10048, NOWHERE: 10051, RESET: 10054, ALREADY: 10056, OPEN: 10057, SHUT: 10058, LATE: 10060, REFUSED: 10061, HOST: 11001 };
const READ = 1, WRITE = 2, ACCEPT = 8, CONNECT = 16, OVER = 32; // what a program can ask to be told of
const ROOM = 1 << 20; // so many bytes of datagrams wait for a program that is busy, and no more
const NOTHING = new Uint8Array(0), text = new TextEncoder(), swap = (n) => ((n & 255) << 8) | ((n >> 8) & 255);

export class Net {
  constructor(windows, { out, back, bell }) { this.w = windows; this.out = new Ring(out); this.back = new Ring(back); this.bell = bell; this.next = 1; this.open = new Map(); this.ports = new Map(); this.port = 49152; }

  // For the game: its requests go to Nova. It can only be done once the program has unpacked itself, so this is asked again.
  lead() { const { nova } = this.w.host; if (!nova || this.led) return; this.led = redirect(this.w, nova); if (this.led) this.w.host.note?.(this.led); }

  make(kind) { return { socket: true, kind, block: true, state: 'new', port: 0, peer: null, id: 0, parts: [], size: 0, over: false, shut: false, error: 0, queue: null, options: new Map(), mask: 0, event: 0, news: 0, codes: [0, 0, 0, 0, 0, 0], full: false }; }
  free() { do { this.port = this.port >= 65535 ? 49152 : this.port + 1; } while (this.ports.has(this.port)); return this.port; }
  take(s, port) { s.port = port || this.free(); s.bound = true; }

  // Something happened that the program may have asked to be told of.
  tell(s, bit, code = 0) {
    if (!(s.mask & bit)) return;
    s.news |= bit; s.codes[Math.log2(bit)] = code; this.w.common.set(s.event);
  }
  came(s, data, from) { if (s.kind === DGRAM) s.parts.push({ data, from }); else if (data.length) s.parts.push(data); s.size += data.length; this.tell(s, READ); }
  end(s, code = 0) { if (s.over) return; s.over = true; if (code) s.error = code; this.tell(s, OVER, code); }

  // What the carrier has brought. Called before anything looks at a connection, and when every thread waits.
  pull() {
    this.heard = Atomics.load(this.bell.cells, this.bell.at); let any = false, r;
    while ((r = this.back.take())) {
      any = true; const s = this.open.get(r.id); if (!s) continue;
      if (s.kind === DGRAM) { if (r.kind === DATA) { if (r.data.length < PLACE) continue; const { ip, port, data } = place(r.data); if (s.size + data.length <= ROOM) this.came(s, data, [ip, port]); } else if (r.kind !== OPEN) { this.open.delete(r.id); s.id = 0; } continue; }
      if (r.kind === OPEN) { s.state = 'open'; this.tell(s, CONNECT); this.tell(s, WRITE); }
      else if (r.kind === DATA) this.came(s, r.data);
      else if (r.kind === END || r.kind === CLOSE) { this.end(s); if (r.kind === CLOSE) this.open.delete(r.id); }
      else if (r.kind === FAILED) { const code = r.data.length < 4 ? E.RESET : new DataView(r.data.buffer).getUint32(0, true); this.open.delete(r.id); if (s.state === 'going') { s.state = 'failed'; s.error = code; this.tell(s, CONNECT, code); } else { s.parts = []; s.size = 0; this.end(s, code); } }
    }
    return any;
  }

  connect(s, address, port) {
    if (!s.bound) this.take(s); s.peer = [address, port];
    const l = this.ports.get(port); // the program's own?
    if ((address === HOME || !address) && l) {
      if (l.queue.length >= 128) { s.state = 'failed'; s.error = E.REFUSED; this.tell(s, CONNECT, s.error); return; }
      const o = this.make(STREAM); o.port = port; o.bound = true; o.peer = [HOME, s.port]; o.state = s.state = 'open'; o.other = s; s.other = o; o.block = l.block;
      l.queue.push(o); this.tell(l, ACCEPT); this.tell(s, CONNECT); this.tell(s, WRITE); return;
    }
    s.state = 'going'; s.id = this.next++; this.open.set(s.id, s);
    this.out.push(s.id, OPEN, text.encode(`${[0, 8, 16, 24].map((n) => (address >>> n) & 255).join('.')} ${port}`));
  }
  send(s, data) {
    if (s.other) { if (!s.other.gone) this.came(s.other, data.slice()); return; }
    for (let k = 0; k < data.length; k += PIECE) if (!this.out.push(s.id, DATA, data.subarray(k, k + PIECE))) { this.open.delete(s.id); this.end(s, E.RESET); return; } // nobody takes it any more
  }
  // A port the program chose itself: there others may speak first. The carrier hears of it when this tab can run a match.
  waits(s) { if (!s.id && this.w.host.match) { s.id = this.next++; this.open.set(s.id, s); this.out.push(s.id, OPEN, text.encode(`${UDP} ${s.port}`)); } }
  // A datagram that leaves the program. When there is no room it is lost, which may happen to any datagram.
  away(s, [ip, port], data) {
    if (!s.id) { s.id = this.next++; this.open.set(s.id, s); this.out.push(s.id, OPEN, text.encode(UDP)); }
    this.out.put(s.id, DATA, datagram(ip, port, data));
  }
  finish(s) { if (s.shut) return; s.shut = true; if (s.other) this.end(s.other); else if (s.id && s.state === 'open') this.out.push(s.id, END); }
  close(s) {
    s.gone = true; if (s.queue) { this.ports.delete(s.port); for (const o of s.queue) this.close(o); }
    if (s.kind === DGRAM && this.ports.get('u' + s.port) === s) this.ports.delete('u' + s.port);
    if (s.other) this.end(s.other); else if (s.id && this.open.has(s.id)) { this.out.push(s.id, CLOSE); this.open.delete(s.id); }
  }
  // Takes up to n bytes out of what has come.
  read(s, n, keep) {
    const out = new Uint8Array(Math.min(n, s.size)); let at = 0, k = 0;
    while (at < out.length) { const p = s.parts[k], part = p.subarray(0, out.length - at); out.set(part, at); at += part.length; if (keep) k++; else if (part.length === p.length) s.parts.shift(); else s.parts[0] = p.subarray(part.length); }
    if (!keep) { s.size -= at; if (s.size) this.tell(s, READ); } return out;
  }
}

const net = (w) => (w.host.wire ? (w.net ??= new Net(w, w.host.wire)) : null);
// A function about one connection: without a network, or without that connection, it fails as on Windows.
const about = (call, bad = ERROR) => function (h, ...a) { const n = net(this); if (!n) return this.fail(10050, bad); const s = this.handles.get(h); if (!s?.socket) return this.fail(E.NOT, bad); n.pull(); return call.call(this, n, s, ...a); };
const until = (w, ready, ms, why) => w.threads.wait(() => { w.net.pull(); return ready(); }, ms, why);
const then = (value, next) => (value instanceof Promise ? value.then(next) : next(value));
const patience = (s, name) => { const ms = s.options.get('65535 ' + name)?.[0]; return ms || Infinity; };
const LATE = 0x1006, LATE_SENDING = 0x1005;

const address = (w, p, n) => (n < 16 || w.u16(p) !== INET ? null : [w.u32(p + 4), swap(w.u16(p + 2))]);
function putAddress(w, p, n, [ip, port]) { if (!p || !n) return; if (w.i32(n) >= 16) { w.zero(p, 16); w.set16(p, INET); w.set16(p + 2, swap(port)); w.set32(p + 4, ip); } w.set32(n, 16); }
const dotted = (s) => { const p = s.split('.').map((x) => (/^\d{1,3}$/.test(x) ? Number(x) : 256)); return p.length === 4 && p.every((x) => x < 256) ? (p[0] | (p[1] << 8) | (p[2] << 16) | (p[3] << 24)) >>> 0 : null; };
const lookUp = (s) => (!s || /^(localhost|nova)$/i.test(s) ? HOME : dotted(s));

function socket(family, kind) {
  const n = net(this); if (!n) return this.fail(10050, NONE); if (!n.started) return this.fail(10093, NONE); if (this.exe.size > 1 << 24) n.lead(); if (family !== INET && family) return this.fail(E.FAMILY, NONE);
  if (kind !== STREAM && kind !== DGRAM) return this.fail(10044, NONE); return this.handle(n.make(kind));
}
const canRead = (s) => (s.queue ? s.queue.length > 0 : s.parts.length > 0 || s.over), canWrite = (s) => (s.kind === DGRAM ? true : s.state === 'open' && !s.shut), failed = (s) => s.state === 'failed', LOOKS = [canRead, canWrite, failed];
function receive(n, s, p, room, flags, from, length) {
  if (s.kind === STREAM && s.state !== 'open') return this.fail(E.OPEN, ERROR);
  if (s.kind === DGRAM && !s.bound) return this.fail(E.BAD, ERROR);
  const ready = () => (canRead(s) || s.gone ? true : undefined); let value = ready();
  if (!value) { if (!s.block) return this.fail(E.WAIT, ERROR); value = until(this, ready, patience(s, LATE), 'data from the network'); }
  return then(value, (some) => {
    if (s.gone) return this.fail(s.kind === DGRAM ? E.STOPPED : E.ENDED, ERROR); if (!some) return this.fail(E.LATE, ERROR);
    if (s.kind === DGRAM) { const d = s.parts[0]; if (!(flags & 2)) { s.parts.shift(); s.size -= d.data.length; if (s.parts.length) n.tell(s, READ); } this.m.bytes.set(d.data.subarray(0, room), p); putAddress(this, from, length, d.from); return d.data.length > room ? this.fail(E.LONG, ERROR) : d.data.length; }
    if (!s.size) return s.error ? this.fail(s.error, ERROR) : 0;
    const d = n.read(s, room, flags & 2); this.m.bytes.set(d, p); return d.length;
  });
}
function sendTo(n, s, p, length, flags, to, size) {
  const at = to ? address(this, to, size) : s.peer; if (!at) return this.fail(to ? E.BAD : 10039, ERROR);
  if (!s.bound) { n.take(s); n.ports.set('u' + s.port, s); }
  if (length > 65507) return this.fail(E.LONG, ERROR);
  const o = n.ports.get('u' + at[1]), home = at[0] === HOME || !at[0]; if (o && home) n.came(o, this.m.bytes.slice(p, p + length), [HOME, s.port]); else n.away(s, [home ? HOME : at[0], at[1]], this.m.bytes.subarray(p, p + length));
  return length;
}
const size = (w, p, length, v) => { w.set32(p, v); w.set32(length, 4); return 0; };

export const NETWORK = {
  socket, WSASocketW: socket,
  closesocket: about(function (n, s) { n.close(s); for (const [h, o] of this.handles) if (o === s) { this.handles.delete(h); break; } return 0; }),
  bind: about(function (n, s, p, length) {
    const at = address(this, p, length); if (!at) return this.fail(10014, ERROR); if (s.bound) return this.fail(E.BAD, ERROR);
    const key = s.kind === DGRAM ? 'u' + at[1] : at[1]; if (at[1] && n.ports.has(key)) return this.fail(E.USED, ERROR);
    n.take(s, at[1]); s.at = at[0]; if (s.kind === DGRAM) { n.ports.set('u' + s.port, s); if (at[1]) n.waits(s); } return 0;
  }),
  listen: about(function (n, s) { if (s.kind !== STREAM) return this.fail(10045, ERROR); if (!s.bound) return this.fail(E.BAD, ERROR); if (!s.queue) { s.queue = []; n.ports.set(s.port, s); } return 0; }),
  accept: about(function (n, s, p, length) {
    if (!s.queue) return this.fail(E.BAD, NONE); const ready = () => s.queue.shift() ?? (s.gone ? NOTHING : undefined); let o = ready();
    if (!o) { if (!s.block) return this.fail(E.WAIT, NONE); o = until(this, ready, Infinity, 'somebody to connect'); }
    return then(o, (o) => { if (o === NOTHING) return this.fail(E.STOPPED, NONE); if (s.queue.length) n.tell(s, ACCEPT); putAddress(this, p, length, o.peer); return this.handle(o); });
  }, NONE),
  connect: about(function (n, s, p, length) {
    const at = address(this, p, length); if (!at) return this.fail(length < 16 ? 10014 : E.FAMILY, ERROR);
    if (s.kind === DGRAM) { s.peer = at; if (!s.bound) { n.take(s); n.ports.set('u' + s.port, s); } return 0; }
    if (s.queue) return this.fail(E.BAD, ERROR); if (s.state === 'open') return this.fail(E.ALREADY, ERROR); if (s.state === 'going') return this.fail(10037, ERROR);
    if (!at[1]) return this.fail(10049, ERROR);
    n.connect(s, at[0] || HOME, at[1]); const ready = () => (s.gone ? 'gone' : s.state === 'going' ? undefined : s.state);
    if (!s.block) return this.fail(E.WAIT, ERROR);
    return then(until(this, ready, Infinity, 'a connection'), (state) => { if (state === 'open') return 0; if (state === 'gone') return this.fail(E.STOPPED, ERROR); const code = s.error; s.error = 0; s.state = 'new'; return this.fail(code, ERROR); });
  }),
  send: about(function (n, s, p, length) {
    if (s.kind === DGRAM) return sendTo.call(this, n, s, p, length, 0, 0, 0);
    if (s.state !== 'open') return this.fail(E.OPEN, ERROR); if (s.shut) return this.fail(E.SHUT, ERROR); if (s.error) return this.fail(s.error, ERROR);
    n.send(s, this.m.bytes.subarray(p, p + length)); return length;
  }),
  sendto: about(function (n, s, p, length, flags) { return s.kind === DGRAM ? sendTo.call(this, n, s, p, length, flags, this.ptr(4), this.arg(5)) : s.state !== 'open' ? this.fail(E.OPEN, ERROR) : (n.send(s, this.m.bytes.subarray(p, p + length)), length); }),
  recv: about(function (n, s, p, room, flags) { return receive.call(this, n, s, p, room, flags ?? 0, 0, 0); }),
  recvfrom: about(function (n, s, p, room, flags) { return receive.call(this, n, s, p, room, flags, this.ptr(4), this.ptr(5)); }),
  shutdown: about(function (n, s, how) { if (s.state !== 'open') return this.fail(E.OPEN, ERROR); if (how) n.finish(s); return 0; }),
  WSASendDisconnect: about(function (n, s) { if (s.state !== 'open') return this.fail(E.OPEN, ERROR); n.finish(s); return 0; }),

  ioctlsocket: about(function (n, s, what, p) {
    what >>>= 0; if (what === 0x8004667e) { if (!this.u32(p) && s.mask) return this.fail(E.BAD, ERROR); s.block = !this.u32(p); return 0; }
    if (what === 0x4004667f) { this.set32(p, s.kind === DGRAM ? s.parts[0]?.data.length ?? 0 : s.size); return 0; }
    return this.fail(E.BAD, ERROR);
  }),
  WSAIoctl: about(function () { return this.fail(10045, ERROR); }), // the rarer orders: a program goes on without them
  setsockopt: about(function (n, s, level, name, p) { const length = this.arg(4); s.options.set(`${level & 0xffff} ${name}`, [length >= 4 ? this.i32(p) : length ? this.u8(p) : 0, length >= 8 ? this.i32(p + 4) : 0, length]); return 0; }),
  getsockopt: about(function (n, s, level, name, p) {
    const length = this.ptr(4), put = (v) => { if (this.i32(length) >= 4) return size(this, p, length, v); this.m.view.setUint8(p, v); this.set32(length, 1); return 0; }, set = s.options.get(`${level & 0xffff} ${name}`);
    if ((level & 0xffff) === 0xffff) switch (name) {
      case 0x1007: { const v = s.error; if (s.state !== 'failed') s.error = 0; return put(v); }
      case 0x1008: return put(s.kind); case 2: return put(s.queue ? 1 : 0);
      case 0x1001: case 0x1002: return put(set?.[0] ?? 65536);
      case 0x80: if (this.i32(length) >= 4) { this.set16(p, set?.[0] ?? 0); this.set16(p + 2, (set?.[0] ?? 0) >>> 16); this.set32(length, 4); } return 0;
      default: return put(set?.[0] ?? 0);
    }
    return put(set?.[0] ?? 0);
  }),
  getsockname: about(function (n, s, p, length) { if (!s.bound) return this.fail(E.BAD, ERROR); if (this.i32(length) < 16) return this.fail(10014, ERROR); putAddress(this, p, length, [s.peer ? HOME : s.at ?? 0, s.port]); return 0; }),
  getpeername: about(function (n, s, p, length) { if (!s.peer || (s.kind === STREAM && s.state !== 'open')) return this.fail(E.OPEN, ERROR); if (this.i32(length) < 16) return this.fail(10014, ERROR); putAddress(this, p, length, s.peer); return 0; }),

  select(count, reads, writes, faults) {
    const n = net(this), late = this.ptr(4), ms = late ? this.i32(late) * 1000 + this.i32(late + 4) / 1000 : Infinity; if (!n) return this.fail(10050, ERROR);
    const sets = [reads, writes, faults].map((p) => (p ? Array.from({ length: Math.min(this.u32(p), 64) }, (_, k) => this.u64(p + 8 + k * 8)) : []));
    if (!sets.some((l) => l.length)) return this.fail(E.BAD, ERROR);
    const all = sets.map((l) => l.map((h) => [h, this.handles.get(h)])); if (all.some((l) => l.some(([, s]) => !s?.socket))) return this.fail(E.NOT, ERROR);
    const ready = () => { // asked each time the turn passes on, so it makes no lists before there is something. One that is closed meanwhile can be read, says Windows
      for (let k = 0; k < 3; k++) for (let j = 0; j < all[k].length; j++) { const s = all[k][j][1]; if (s.gone && k) return ERROR; if (s.gone || LOOKS[k](s)) return all.map((l, k) => l.filter(([, s]) => (s.gone ? !k : LOOKS[k](s)))); } return undefined;
    };
    return then(until(this, ready, ms, 'the network (select)'), (found) => {
      if (found === ERROR) return this.fail(E.NOT, ERROR); // one of them was closed meanwhile
      let total = 0; [reads, writes, faults].forEach((p, k) => { if (!p) return; const l = found?.[k] ?? []; this.set32(p, l.length); l.forEach(([h], j) => this.set64(p + 8 + j * 8, h)); total += l.length; }); return total;
    });
  },
  __WSAFDIsSet(h, p) { for (let k = this.u32(p); k--;) if (this.u64(p + 8 + k * 8) === h) return 1; return 0; },
  WSAEventSelect: about(function (n, s, event, mask) {
    s.event = event; s.mask = mask; s.news = 0; if (mask) s.block = false;
    if (s.parts.length) n.tell(s, READ); if (s.queue?.length) n.tell(s, ACCEPT); if (s.state === 'open') n.tell(s, WRITE); if (s.over) n.tell(s, OVER, s.error); return 0;
  }),
  WSAEnumNetworkEvents: about(function (n, s, event, p) { if (event) this.common.set(event, 0); this.zero(p, 44); this.set32(p, s.news); s.codes.forEach((c, k) => { if (s.news & (1 << k)) this.set32(p + 4 + k * 4, c); }); s.news = 0; s.codes.fill(0); return 0; }),

  getaddrinfo(name, service, hints, to) {
    const n = net(this); if (!n) return E.HOST; const host = name ? this.narrow(name) : '', door = service ? this.narrow(service) : '0';
    const flags = hints ? this.u32(hints) : 0, family = hints ? this.i32(hints + 4) : 0, kind = hints ? this.i32(hints + 8) : 0, protocol = hints ? this.i32(hints + 12) : 0;
    const ip = name ? (flags & 4 ? dotted(host) : lookUp(host)) : flags & 1 ? 0 : HOME, port = /^\d+$/.test(door) ? Number(door) : { http: 80, https: 443 }[door];
    if ((family && family !== INET) || ip === null) return E.HOST; if (port === undefined) return 10109;
    const p = this.allocate(48 + 16 + 256, true), at = p + 48; this.set32(p + 4, INET); this.set32(p + 8, kind); this.set32(p + 12, protocol); this.set64(p + 16, 16); this.set64(p + 32, at);
    if (flags & 2 && host) { this.putNarrow(p + 64, host.slice(0, 250)); this.set64(p + 24, p + 64); }
    this.set16(at, INET); this.set16(at + 2, swap(port)); this.set32(at + 4, ip); this.set64(to, p); return 0;
  },
  freeaddrinfo(p) { while (p) { const next = this.u64(p + 40); this.release(p); p = next; } },
  gethostbyname(p) {
    const n = net(this), name = p ? this.narrow(p) : '', ip = n ? lookUp(name) : null; if (ip === null) return this.fail(E.HOST);
    const h = (this.looked ??= this.allocate(400, true)); this.zero(h, 400); this.putNarrow(h + 100, name.slice(0, 250)); this.set64(h, h + 100); this.set64(h + 8, h + 40); this.set16(h + 16, INET); this.set16(h + 18, 4); this.set64(h + 24, h + 48); this.set64(h + 48, h + 64); this.set32(h + 64, ip); return h;
  },
  WSAStartup(version, p) { this.zero(p, 408); this.set16(p, 0x202); this.set16(p + 2, 0x202); const n = net(this); if (n) { n.started = true; n.lead(); } return 0; },
  inet_ntop(family, p, to, room) { if (family !== INET) return this.fail(E.FAMILY); const s = [0, 1, 2, 3].map((k) => this.u8(p + k)).join('.'); if (room <= s.length) return this.fail(87); this.putNarrow(to, s); return to; },
};
export const NETWORK_WAITS = ['WSAWaitForMultipleEvents', 'accept', 'connect', 'recv', 'recvfrom', 'select'];

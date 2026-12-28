// The part of Windows that a program sees: its memory, files, clock, windows and messages. Written from Microsoft's public
// documentation. A function that is not here stops the program with its name, so it is always clear what is missing.
import { THREAD, OWN, OWNS } from './decode.mjs';
import { Modules } from './modules.mjs';
import { PAUSES } from './machine.mjs';
import { FAULT, ODD, REGS, XMMS } from './translate.mjs';
import { BEGAN, Ended, TURN, Threads, after } from './threads.mjs';
import { F64 } from './wasm.mjs';
import { MORE, ORDINALS, SCREEN, SYSTEM_WAITS, frame } from './system.mjs';
import { NETWORK, NETWORK_WAITS } from './network.mjs';
import { Space, whole } from './space.mjs';
import { DRAWING } from './drawing.mjs';
import { OBJECTS, at, back } from './objects.mjs';
import { DIRECT3D, GRAPHICS_WAITS, bridge } from './direct3d.mjs';

const dllName = (name) => name.toLowerCase().replace(/^.*[\\/]/, '').replace(/\.dll$/, '');
const HARMLESS = new Set([0x406d1388, 0x40010006, 0x4001000a]); // these only tell a debugger something: the name of a thread, a line of text
const SHARED = 0x7ffe0000, PROCESS = THREAD + 0x1000, GB4 = 4294967296, LAST = GB4 - 65536; // LAST: where the memory that a program can have ends
const OUT = 0x14, ERR = 0x18, IN = 0x10; // the three standard handles
const NOT_FOUND = 2, NO_MODULE = 126, NO_FUNCTION = 127, BAD_HANDLE = 6, BAD_ARGUMENT = 87, TOO_SMALL = 122, NO_MORE = 18;
const WM = { CREATE: 1, DESTROY: 2, SIZE: 5, ACTIVATE: 6, ACTIVATEAPP: 0x1c, SETFOCUS: 7, KILLFOCUS: 8, PAINT: 0xf, CLOSE: 0x10, QUIT: 0x12, ERASE: 0x14, NCCREATE: 0x81, INPUT: 0xff, KEYDOWN: 0x100, KEYUP: 0x101, CHAR: 0x102, TIMER: 0x113, MOVE: 0x200, WHEEL: 0x20a };
const latin = new TextDecoder('windows-1252'), utf8 = new TextDecoder(), TO_LATIN = new Map(Array.from({ length: 256 }, (_, k) => [latin.decode(new Uint8Array([k])), k]));

export class Exit extends Error { constructor(code) { super('the program ended with ' + code); this.code = code; } }

// Files the program can see, by their full path in small letters. What it writes stays here until the page saves it.
export class Disk {
  constructor() { this.files = new Map(); }
  // read(from, bytes to fill) -> how many. soon(from, how many) -> null when read() has it at hand, or a promise: of the bytes, or of nothing when read() has it then
  add(path, size, read, soon) { this.files.set(path.toLowerCase(), { path, size, read, soon }); }
  keep(path, data = new Uint8Array(0)) {
    const f = { path, size: data.length, data, changed: true, read: (from, to) => { const part = f.data.subarray(from, Math.min(f.size, from + to.length)); to.set(part); return part.length; } };
    f.write = (from, bytes) => {
      if (from + bytes.length > f.data.length) { const more = new Uint8Array(Math.max(from + bytes.length, f.data.length * 2)); more.set(f.data); f.data = more; }
      f.data.set(bytes, from); f.size = Math.max(f.size, from + bytes.length);
    };
    this.files.set(path.toLowerCase(), f); return f;
  }
  own(f) { if (f.write) return f; const all = new Uint8Array(f.size); f.read(0, all); return this.keep(f.path, all); } // the original is never changed
  folder(path) { const p = path.toLowerCase().replace(/\\?$/, '\\'); return [...this.files.keys()].some((k) => k.startsWith(p)); }
}

// host: { print(text), wait(milliseconds), disk, screen } ; screen: { open, title, frame, next(milliseconds), hold }
const FREE = 0; // see places()
export class Windows {
  constructor(machine, host) {
    if (host.size) [SCREEN[0], SCREEN[1]] = host.size;
    this.m = machine; this.host = host; this.disk = host.disk ?? new Disk();
    this.home = this.cwd = 'C:\\nova'; this.near = []; this.extra = ''; this.handles = new Map(); this.free = 0x100; this.slots = 1; this.cleaners = new Map(); this.sleepers = []; this.homes = []; this.known = new Map(); this.modules = new Modules(this, PROCESS); this.functions = FUNCTIONS;
    this.pools = new Map(); this.sizes = new Map(); this.space = new Space((size) => machine.reserve(size)); machine.left = (at, size) => this.space.put(at, size); this.variables = new Map([['SystemRoot', 'C:\\Windows'], ['TEMP', 'C:\\nova\\temp']]);
    this.classes = new Map(); this.windows = new Map(); this.queue = []; this.quits = new Map(); this.timers = new Map(); this.keys = new Uint8Array(256); this.pointer = [0, 0]; this.moves = new Map(); this.used = new Map();
    this.kin = (o, id) => bridge(this, o, id); this.libraries = new Map(); this.unstarted = []; // DLLs from the program's own folder
    this.began = performance.now();
    this.threads = new Threads(machine, { idle: (ms) => this.idle(ms), away: (ms) => this.away(ms), breathe: host.breathe, due: () => { let soon = Infinity; for (const t of this.timers.values()) soon = Math.min(soon, t.next); return soon; } });
    this.threads.guest = () => (this.gpu?.compiling ?? 0) > 0;
    this.handlers = []; machine.raise = () => { const v = machine.view, [at, on, code] = [0, 8, 16].map((n) => Number(v.getBigUint64(FAULT + n, true))); return this.raise(code, at, on, Number(machine.regs[4]), 0, code !== 0x80000003 ? [] : [at === on ? 0 : machine.regs[0]]); };
    machine.spin = () => { this.clock(); return this.threads.yield(true); }; this.threads.turn = () => { this.clock(); this.net?.pull(); };
  }
  get locals() { return new BigUint64Array(this.m.bytes.buffer, OWN, OWNS); } // what the running thread keeps for itself by number
  get me() { return this.threads.now; }
  idle(ms) { // every thread waits: until the player does something, the network brings something, or that time has passed
    if (this.net) { if (this.net.pull()) return true; if (this.net.open.size) ms = Math.min(ms, 1000); }
    if (this.host.screen && this.windows.size) { const e = this.host.screen.next(Math.min(ms, 1000)); if (e) this.happened(e); return true; }
    if (ms === Infinity) return false;
    this.host.wait(Math.min(ms, 1000)); return true;
  }

  async away(ms) { // the same while the browser has something to finish for a thread, such as a picture. It can only do that when nothing holds it up
    if (this.net?.pull()) return; const e = this.host.screen && this.windows.size ? this.host.screen.next(0) : null; if (e) { this.happened(e); return; }
    await (this.host.rest ?? ((n) => new Promise((r) => { setTimeout(r, n); })))(Math.min(ms, 50));
  }
  readIn(f, o, to, n, done, bytes, h = -1) { // the end of ReadFile
    let got = 0; const take = (from, size) => { if (!bytes) return f.file.read(from, this.m.bytes.subarray(to, to + size)); this.m.bytes.set(bytes, to); return bytes.length; };
    if (o && f?.file) {
      const from = this.u32(o + 16) + this.u32(o + 20) * GB4; got = from < f.file.size ? take(from, Math.min(n, f.file.size - from)) : 0;
      const none = n > 0 && !got; this.set64(o, none ? 0xc0000011 : 0); this.set64(o + 8, got); const e = this.handles.get(this.u64(o + 24)); if (e) e.set = true;
      if (done) this.set32(done, got); return none ? this.fail(38) : TRUE;
    }
    if (h === IN) got = 0; else if (!f?.file) return this.fail(BAD_HANDLE); else { got = take(f.at, Math.min(n, Math.max(0, f.file.size - f.at))); f.at += got; }
    if (done) this.set32(done, got); return TRUE;
  }
  outside(value, why) { return value instanceof Promise ? this.threads.outside(value, why) : value; }

  // ---- memory, seen from the program's side
  u8(p) { return this.m.view.getUint8(p); }
  u16(p) { return this.m.view.getUint16(p, true); }
  u32(p) { return this.m.view.getUint32(p, true); }
  i32(p) { return this.m.view.getInt32(p, true); }
  u64(p) { const v = this.m.view; return v.getUint32(p, true) + v.getUint32(p + 4, true) * GB4; }
  set16(p, v) { this.m.view.setUint16(p, v, true); }
  set32(p, v) { this.m.view.setUint32(p, v, true); }
  set64(p, v) { const m = this.m.view; if (Number.isSafeInteger(v)) { m.setUint32(p, v, true); m.setInt32(p + 4, Math.floor(v / GB4), true); } else m.setBigInt64(p, BigInt(v), true); }
  wide(p, n = -1) { let s = ''; if (!p) return s; for (let k = 0; n < 0 || k < n; k++) { const c = this.u16(p + k * 2); if (!c && n < 0) break; s += String.fromCharCode(c); } return s; }
  narrow(p, n = -1) { if (!p) return ''; if (n < 0) for (n = 0; this.u8(p + n); n++); return latin.decode(this.m.bytes.slice(p, p + n)); }
  putWide(p, s, end = true) { for (let k = 0; k < s.length; k++) this.set16(p + k * 2, s.charCodeAt(k)); if (end) this.set16(p + s.length * 2, 0); }
  putNarrow(p, s) { const b = this.toBytes(s, 1252); this.m.bytes.set(b, p); this.m.bytes[p + b.length] = 0; }
  toBytes(s, page) { return page === 65001 ? new TextEncoder().encode(s) : Uint8Array.from([...s], (c) => TO_LATIN.get(c) ?? 63); }
  zero(p, n) { this.m.bytes.fill(0, p, p + n); }

  // ---- what a function was called with, past the first four; and the exact bits where they matter
  at(n) { return this.m.words[(REGS >> 2) + 8] + 8 + n * 8; } // register 4 is the stack, which lies in the first 4 GB
  arg(n) { return this.i32(this.at(n)); }
  ptr(n) { const v = this.m.view, p = this.at(n); return v.getUint32(p, true) + v.getInt32(p + 4, true) * GB4; }
  raw(n) { return n < 4 ? this.m.regs[[1, 2, 8, 9][n]] : this.m.view.getBigInt64(this.at(n), true); }
  fail(code, result = 0) { this.set32(THREAD + 0x68, code); return result; }

  // ---- blocks of memory. Sizes are rounded up so that a freed block fits the next one of about its size.
  roomy(n) { if (n <= 1024) return Math.max(16, (n + 15) & ~15); const step = 2 ** (Math.floor(Math.log2(n - 1)) - 2); return Math.ceil(n / step) * step; }
  allocate(n, clear) {
    const size = this.roomy(n), pool = this.pools.get(size);
    let p = pool?.pop();
    if (p === undefined) {
      if (size > 65536) { const s = this.space.take(size); p = s.at; if (clear && s.used) this.zero(p, size); } else {
        if (!(this.fresh + size <= this.limit)) { this.fresh = this.m.reserve(1 << 20); this.limit = this.fresh + (1 << 20); }
        p = this.fresh; this.fresh += size;
      }
    } else if (clear) this.zero(p, size);
    this.sizes.set(p, [n, size]);
    return p;
  }
  release(p) { const s = this.sizes.get(p); if (!s) return false; this.sizes.delete(p); if (s[1] > 65536) return this.space.give(p); const pool = this.pools.get(s[1]); if (pool) pool.push(p); else this.pools.set(s[1], [p]); return true; }

  handle(what) { const h = this.free; this.free += 4; this.handles.set(h, what); return h; }
  path(p) { p = p.replace(/\//g, '\\').replace(/^\\\\\?\\/, ''); if (!/^[a-z]:/i.test(p)) p = p.startsWith('\\') ? 'C:' + p : this.cwd + '\\' + p; const out = []; for (const part of p.split('\\')) if (part === '..') out.pop(); else if (part && part !== '.') out.push(part); return out.join('\\'); }
  time() { return (BigInt(Date.now()) + 11644473600000n) * 10000n; }

  // ---- finding functions by name
  find(dll, name) {
    if (name[0] === '#') name = ORDINALS[dll.toLowerCase().replace(/\.dll$/, '')]?.[name.slice(1)] ?? name;
    const own = this.library(dll)?.names[name];
    if (typeof own === 'number') return own;
    if (own) { const cut = own.lastIndexOf('.'); return this.find(own.slice(0, cut), own.slice(cut + 1)); }
    const id = Object.hasOwn(FUNCTIONS, name) ? name : dll.toLowerCase().replace(/\.dll$/, '') + '!' + name; // the same address, whichever module it was asked of
    let a = this.known.get(id);
    if (a === undefined) {
      a = this.entry(name, FUNCTIONS[name], dll);
      this.known.set(id, a);
    }
    return a;
  }
  entry(name, call, dll, quick = call && Object.hasOwn(QUICK, name) ? QUICK[name] : null) { // an address that the program can call
    const count = { calls: 0 };
    this.used.set(name, count);
    const timed = call && this.meter ? (...v) => { const from = performance.now(); try { return call.call(this, ...v); } finally { count.ms = (count.ms ?? 0) + performance.now() - from; } } : call; // for finding waste
    return this.m.host(call ? (a, b, c, d) => { if (!(count.calls++ & 63)) this.clock(); if (this.trace) this.trace(name, [a, b, c, d]); return timed.call(this, a, b, c, d) ?? 0; } : () => { throw new Error(`a Windows function this layer does not have yet: ${name} (${dll})`); }, WAITS.has(name), LEAPS.has(name), quick);
  }
  // A DLL that came with the program. Windows' own are never loaded, also where a program brings a copy: they talk to
  // the real Windows underneath. The C runtime is an ordinary DLL behind a dozen names.
  library(name) {
    let id = dllName(name);
    if (id.startsWith('api-ms-win-crt-')) id = 'ucrtbase';
    if (this.libraries.has(id)) return this.libraries.get(id);
    if (/^(api-ms-|ext-ms-)/.test(id) || SYSTEM.test(id)) return null;
    const places = [this.home, ...this.near]; if (/[\\/]/.test(name)) places.unshift(this.path(name).replace(/\\[^\\]*$/, '')); if (this.extra) places.push(this.extra);
    const f = places.map((p) => this.disk.files.get(`${p}\\${id}.dll`.toLowerCase())).find(Boolean);
    if (!f) return null;
    const file = new Uint8Array(f.size), lib = { path: f.path, names: {} }; f.read(0, file);
    this.libraries.set(id, lib); // before its own needs are looked up: two may need each other
    this.near.unshift(f.path.replace(/\\[^\\]*$/, '')); // what it needs is often beside it
    try { Object.assign(lib, this.m.load(file, (dll, n) => this.find(dll, n))); } finally { this.near.shift(); }
    this.modules.add(lib, f.path);
    this.unstarted.push(lib); return lib;
  }
  async start(stack) { // lets the DLLs that were just loaded get ready, the ones others need first
    for (let lib; (lib = this.unstarted.shift());) { this.own(lib); if (lib.entry !== lib.base && !Number(BigInt.asIntN(32, await this.m.go(lib.entry, stack, lib.base, 1, 1)))) throw new Error('a DLL would not start: ' + lib.path); lib.ready = true; }
  }
  own({ tls }) { // the memory every thread has to itself, one block for each file that asks for one
    if (!tls) return;
    this.set32(tls.index, this.homes.length); this.homes.push(tls);
    for (const t of this.threads.all) if (t.list) this.block(t, this.homes.length - 1);
  }
  block(t, k) {
    const tls = this.homes[k], n = tls.to - tls.from, p = this.allocate(n + tls.zeroes + 16, true);
    this.m.bytes.copyWithin(p, tls.from, tls.to); this.set64(t.list + k * 8, p); t.blocks.push(p);
  }
  // ---- threads. Each has a stack, its own block at gs (exchanged when the turn passes on) and its own copy of thread memory.
  thread(size, body, held = false) {
    const h = this.handle({}), t = this.threads.add(h, body, held ? 1 : 0), room = Math.ceil(Math.max(size, 65536) / 65536) * 65536, low = this.region(room + 65536), gs = new DataView(t.saved[1].buffer);
    const put = (at, v) => gs.setBigInt64(at, BigInt(v), true);
    t.stack = low + room; t.low = low; t.blocks = []; t.list = this.allocate(8 * 64, true); t.handle = h; this.handles.set(h, { thread: t });
    put(8, low + room + 4096); put(0x10, low); put(0x30, THREAD); put(0x40, 4); put(0x48, h); put(0x58, t.list); put(0x60, PROCESS);
    this.homes.forEach((_, k) => this.block(t, k));
    return t;
  }
  // All of memory as a list of places, each up to the next: a block that was handed out, a gap, a program or DLL, or what
  // the layer keeps for itself. Made anew only when something has changed, for programs walk through all of it.
  places() {
    const s = this.space, m = this.m, files = [this.exe, ...this.libraries.values()].filter((f) => f?.size), key = `${s.changes} ${files.length} ${m.top}`;
    if (this.map?.key === key) return this.map;
    const known = [[0, 65536, FREE], ...[...s.used].map(([at, n]) => [at, at + n, 0x20000]), ...[...s.starts].map(([at, n]) => [at, at + n, FREE]), ...files.map((f) => [f.base, f.base + whole(f.size), 0x1000000])];
    if (m.fixed && m.fixed.from >= m.top) known.push([m.fixed.from, m.fixed.to, 0x20000]); known.sort((a, b) => a[0] - b[0]);
    const list = []; let at = 0; const rest = (to) => { for (const [end, kind] of [[Math.min(to, m.top), 0x20000], [to, FREE]]) if (end > at) { list.push([at, end, kind]); at = end; } };
    for (const [from, to, kind] of known) { rest(from); if (to > at) { list.push([at, to, kind]); at = to; } }
    rest(LAST); return (this.map = { key, list });
  }
  query(p, to, n) { // VirtualQuery
    if (n < 48) return this.fail(24); if (p >= LAST || p < 0) return this.fail(87);
    const { list } = this.places(); let a = 0, b = list.length - 1; while (a < b) { const k = (a + b + 1) >> 1; if (list[k][0] <= p) a = k; else b = k - 1; }
    const [at, end, kind] = list[a], page = p - (p % 4096), free = kind === FREE; this.zero(to, 48);
    this.set64(to, page); this.set64(to + 24, end - page); this.set32(to + 32, free ? 0x10000 : 0x1000); this.set32(to + 36, free ? 1 : 4);
    if (!free) { this.set64(to + 8, at); this.set32(to + 16, 4); this.set32(to + 40, kind); } return 48;
  }
  region(size) { return FUNCTIONS.VirtualAlloc.call(this, 0, size, 0x3000); }
  async told(why) { // tells the program's files that a thread begins (2) or ends (3), as Windows does
    for (const lib of this.libraries.values()) if (lib.ready && !lib.quiet && lib.entry !== lib.base) await this.m.go(lib.entry, undefined, lib.base, why, 0);
    if (this.exe.tls?.calls) for (let p = this.exe.tls.calls, f; (f = this.u64(p)); p += 8) await this.m.go(f, undefined, this.exe.base, why, 0);
  }
  async life(t, start, ...values) { // a thread of the program, from its first to its last instruction
    this.m.regs[4] = BigInt(t.stack);
    await this.told(2);
    let code;
    try { code = Number(BigInt.asIntN(32, await this.m.go(start, undefined, ...values))) >>> 0; } catch (e) { if (!(e instanceof Ended)) throw e; code = e.code >>> 0; this.m.regs[4] = BigInt(t.stack); }
    for (const [n, clean] of this.cleaners) if (clean && this.locals[n]) { const v = this.locals[n]; this.locals[n] = 0n; await this.m.go(clean, undefined, v); }
    await this.told(3);
    for (const w of [...this.windows.values()]) if (w.thread === t.id) this.gone(w); // Windows takes them away with their thread
    this.queue = this.queue.filter((q) => q.to !== t.id); this.quits.delete(t.id);
    for (const p of [...t.blocks, t.list]) this.release(p);
    FUNCTIONS.VirtualFree.call(this, t.low, 0, 0x8000);
    return code;
  }
  // What kind of error a C++ program throws: the name of its type, and its message if it is one of the standard ones.
  thrown(code, list) {
    if (code !== 0xe06d7363) return '0x' + code.toString(16);
    const what = this.u64(list + 8), base = this.u64(list + 24), kinds = base + this.u32(this.u64(list + 16) + 12), names = [];
    for (let k = 0; k < Math.min(this.u32(kinds), 8); k++) names.push(this.narrow(base + this.u32(base + this.u32(kinds + 4 + k * 4) + 4) + 16).replace(/^\.\?A[VU]|@+$/g, '').split('@').filter(Boolean).reverse().join('::'));
    const text = names.includes('std::exception') ? this.narrow(this.u64(what + 8)) : '';
    return names[0] + (text ? ': ' + text : '');
  }
  // ---- errors: what happened and all registers are put below the stack, and the program's handlers are asked in turn.
  // One that says "go on" may have changed any register, also where the program goes on. Handlers that belong to a
  // place in the program (__try, catch) are not asked yet.
  context(p, on, sp) {
    const m = this.m; this.zero(p, 1232); this.set32(p + 0x30, 0x10001f); this.set32(p + 0x34, 0x1f80); [0x33, 0x2b, 0x2b, 0x53, 0x2b, 0x2b].forEach((v, k) => this.set16(p + 0x38 + k * 2, v)); this.set32(p + 0x44, 0x246);
    for (let r = 0; r < 16; r++) this.set64(p + 0x78 + r * 8, r === 4 ? sp : m.regs[r]);
    this.set64(p + 0xf8, on); this.set16(p + 0x100, 0x27f); this.set32(p + 0x118, 0x1f80); this.set32(p + 0x11c, 0xffff); m.bytes.copyWithin(p + 0x1a0, XMMS, XMMS + 256);
  }
  goOn(p) { const m = this.m; for (let r = 0; r < 16; r++) m.regs[r] = m.view.getBigInt64(p + 0x78 + r * 8, true); m.bytes.copyWithin(XMMS, p + 0x1a0, p + 0x2a0); m.view.setBigUint64(ODD, m.view.getBigUint64(p + 0xf8, true), true); }
  async raise(code, at, on, sp, flags = 0, more = []) {
    const m = this.m, base = sp - 0x700 - (sp % 16), record = base + 0x20, p = base + 0x100;
    this.context(p, on, sp); this.zero(base, 0x100); this.set64(base, record); this.set64(base + 8, p);
    this.set32(record, code); this.set32(record + 4, flags); this.set64(record + 16, at); this.set32(record + 24, more.length); more.forEach((v, k) => this.set64(record + 32 + k * 8, v));
    m.regs[4] = BigInt(base);
    for (const h of [...this.handlers]) if (Number(BigInt.asIntN(32, await m.go(h.call, undefined, base))) === -1) { this.goOn(p); return; }
    if ((flags & 0x80) && HARMLESS.has(code)) { this.goOn(p); return; }
    throw new Error(`the program reported an error of its own (${this.thrown(code, record + 32)}) at 0x${at.toString(16)}, and no handler took it`);
  }
  module(name, load = true) { // the address of a DLL, loading it if it isn't there yet
    if (this.file && name.toLowerCase().replace(/^.*[\\/]/, '') === this.file.toLowerCase().replace(/^.*\\/, '')) return this.exe.base;
    const file = dllName(name), lib = load ? this.library(name) : this.libraries.get(file.startsWith('api-ms-win-crt-') ? 'ucrtbase' : file);
    if (lib) return this.unstarted.length ? this.start().then(() => lib.base) : lib.base;
    const id = file; if (!SYSTEM.test(id)) return 0;
    return this.modules.system(id);
  }

  // ---- running a program: file is its bytes. Returns the number it ends with.
  async run(file, { name = 'program.exe', args = '' } = {}) {
    if (!PAUSES) throw new Error('this browser cannot pause a running program, which threads need');
    const m = this.m, exe = this.exe = m.load(file, (dll, f) => this.find(dll, f));
    m.apart(0x4000000); this.cwd = this.home; // a place for DLLs, so that each is at the same address every time and its translated code still fits
    this.file = this.home + '\\' + name; this.line = `"${this.file}"` + (args ? ' ' + args : '');
    this.set64(PROCESS + 0x10, exe.base); this.own(exe); this.modules.begin(exe, this.file); for (const lib of this.libraries.values()) this.modules.add(lib, lib.path);
    if (m.wary.length) this.page();
    const main = this.thread(Math.max(1 << 20, exe.stack), async () => {
      m.regs[4] = BigInt(main.stack);
      await this.start();
      if (exe.tls?.calls) for (let p = exe.tls.calls, f; (f = this.u64(p)); p += 8) await m.go(f, undefined, exe.base, 1, 0);
      const code = await m.go(exe.entry, undefined, PROCESS);
      throw new Exit(Number(BigInt.asIntN(32, code)));
    });
    try { await this.threads.run(); return main.code; } catch (e) { if (e instanceof Exit) return e.code; throw e; }
  }

  // Windows shows every program the same page at the same address, with the time and what kind of computer it is. Few
  // programs read it themselves. It lies high up, so there is only one when the program changes its own code: those do.
  page() {
    const v = (at, n) => this.set32(SHARED + at, n);
    this.m.fixed = { from: SHARED - (SHARED % 65536), to: SHARED - (SHARED % 65536) + 65536 }; this.m.room(SHARED + 0x1000); this.common = true;
    v(4, 0x0fa00000); v(0x260, 19045); v(0x264, 1); v(0x26c, 10); v(0x270, 0); this.putWide(SHARED + 0x30, 'C:\\Windows');
    for (const n of [2, 6, 10, 12, 13, 14]) this.m.bytes[SHARED + 0x274 + n] = 1; // kinds of instructions, as in IsProcessorFeaturePresent
    this.m.bytes[SHARED + 0x268] = 1; this.set16(SHARED + 0x26a, 9); this.set64(SHARED + 0x300, 10000000); this.clock();
  }
  clock() {
    if (!this.common) return;
    const put = (at, t) => { const low = Number(t & 0xffffffffn), high = Number(t >> 32n); this.set32(SHARED + at + 8, high); this.set32(SHARED + at, low); this.set32(SHARED + at + 4, high); }, ms = performance.now() + 1e6;
    put(8, BigInt(Math.round(ms * 10000))); put(0x14, this.time()); put(0x320, BigInt(Math.round(ms / 15.625)));
  }

  // ---- windows and messages. A message is for the thread that made the window, and only that thread can take it.
  send(w, message, a = 0, b = 0) { return this.m.go(w.proc, undefined, w.id, message, a, b); } // a promise: the window's own function is part of the program
  post(w, message, a = 0, b = 0, more) { this.queue.push({ to: this.windows.get(w?.id)?.thread ?? this.me.id, w: w?.id ?? 0, message, a, b, more, time: performance.now() - this.began }); }
  spot(x, y) { return ((y & 0xffff) << 16) | (x & 0xffff); }
  held() { const k = this.keys; return (k[1] >> 7) | ((k[2] >> 7) << 1) | ((k[16] >> 7) << 2) | ((k[17] >> 7) << 3) | ((k[4] >> 7) << 4); }
  // Something the player did, from the page: turns into the messages Windows would send.
  happened(e) {
    const w = this.focus; if (!w) return;
    switch (e.kind) {
      case 'key': {
        const { code, scan, press, char } = e, was = this.keys[code] >> 7;
        this.keys[code] = press ? 0x80 | (was ? this.keys[code] & 1 : ~this.keys[code] & 1) : this.keys[code] & 1;
        if (this.moves.has(6)) this.raw_(w, { key: code, scan, press });
        this.post(w, press ? WM.KEYDOWN : WM.KEYUP, code, (1 | ((scan & 0xff) << 16) | (scan & 0x100 ? 1 << 24 : 0) | (was ? 1 << 30 : 0) | (press ? 0 : 1 << 31)) >>> 0, char); break;
      }
      case 'move':
        this.pointer = [e.x, e.y];
        if (this.moves.has(2) && (e.dx || e.dy)) this.raw_(w, { dx: e.dx, dy: e.dy, buttons: 0 });
        { const last = this.queue.at(-1); if (last?.message === WM.MOVE && last.w === w.id) last.b = this.spot(e.x, e.y); else this.post(w, WM.MOVE, this.held(), this.spot(e.x, e.y)); } break;
      case 'button': {
        this.pointer = [e.x, e.y]; const code = [1, 4, 2][e.button]; if (!code) break;
        this.keys[code] = e.press ? 0x80 : 0;
        if (this.moves.has(2)) this.raw_(w, { dx: 0, dy: 0, buttons: { 1: 1, 2: 4, 4: 16 }[code] << (e.press ? 0 : 1) });
        this.post(w, { 1: 0x201, 2: 0x204, 4: 0x207 }[code] + (e.press ? 0 : 1), this.held(), this.spot(e.x, e.y)); break;
      }
      case 'wheel': this.post(w, WM.WHEEL, ((e.by << 16) | this.held()) >>> 0, this.spot(e.x, e.y)); break;
      case 'focus': if (!e.on) this.keys.fill(0); this.post(w, e.on ? WM.SETFOCUS : WM.KILLFOCUS); break;
      case 'size': w.width = e.width; w.height = e.height; w.stale = true; this.post(w, WM.SIZE, 0, this.spot(e.width, e.height)); break;
      case 'close': this.post(w, WM.CLOSE); break;
    }
  }
  raw_(w, data) { const h = this.handle({ data }); this.inputs = [...(this.inputs ?? []).slice(-63), h]; for (const old of this.handles.keys()) if (this.handles.get(old).data && !this.inputs.includes(old)) this.handles.delete(old); this.post(w, WM.INPUT, 0, h); }
  // The next message, or undefined. next() waits for one.
  message(only = 0, me = this.me.id) {
    for (let e; (e = this.host.screen?.next(0));) this.happened(e);
    const n = this.queue.findIndex((q) => q.to === me && (!only || q.w === only));
    if (n >= 0) return this.queue.splice(n, 1)[0];
    if (this.quits.has(me)) { const code = this.quits.get(me); this.quits.delete(me); return { to: me, w: 0, message: WM.QUIT, a: code, b: 0, time: 0 }; }
    const now = performance.now();
    for (const w of this.windows.values()) if (w.thread === me && w.stale && w.shown && (!only || w.id === only)) return { to: me, w: w.id, message: WM.PAINT, a: 0, b: 0, time: now - this.began };
    for (const [id, t] of this.timers) if (t.to === me && t.next <= now) { t.next = now + t.every; return { to: me, w: t.w, message: WM.TIMER, a: id, b: t.call, time: now - this.began }; }
    return undefined;
  }
  appear(w) { // the page follows the windows that show: programs also make hidden ones, to try something out
    if (this.front === w) return; this.front = w; this.host.screen?.open(w.title, w.width, w.height, frame(w.style).top < 2);
  }
  gone(w) { // the window is no more: neither are its messages, and the keyboard goes to the newest one that shows
    this.windows.delete(w.id); if (this.front === w) this.front = undefined; this.queue = this.queue.filter((q) => q.w !== w.id); if (this.focus !== w) return;
    this.focus = [...this.windows.values()].reverse().find((o) => o.shown); if (this.focus) { this.appear(this.focus); this.post(this.focus, WM.ACTIVATE, 1); this.post(this.focus, WM.SETFOCUS); }
  }
  next(only = 0) { const me = this.me.id; return this.threads.wait(() => this.message(only, me), Infinity, 'waiting for a message'); }
  tell(p, q) { this.set64(p, q.w); this.set32(p + 8, q.message); this.set64(p + 16, q.a); this.set64(p + 24, q.b); this.set32(p + 32, q.time >>> 0); this.set32(p + 36, this.pointer[0]); this.set32(p + 40, this.pointer[1]); this.me.last = q; }
  rect(p, x, y, r, b) { [x, y, r, b].forEach((v, k) => this.set32(p + k * 4, v)); }

  // Pixels from the program to the page: 32 bits each, blue first, rows from the bottom up unless the height is negative.
  picture(w, width, height, bits, info, sx = 0, sy = 0) {
    const across = this.i32(info + 4), rows = this.i32(info + 8), depth = this.u16(info + 14), H = Math.abs(rows);
    if (depth !== 32 || this.u32(info + 16)) throw new Error(`a picture with ${depth} bits a pixel, which this layer cannot show yet`);
    const from = new Uint32Array(this.m.memory.buffer, bits, across * H), out = new Uint32Array(width * height);
    for (let y = 0; y < height; y++) {
      let s = (rows < 0 ? sy + y : H - 1 - sy - y) * across + sx;
      for (let d = y * width, end = d + width; d < end; d++, s++) { const c = from[s]; out[d] = 0xff000000 | ((c & 0xff) << 16) | (c & 0xff00) | ((c >>> 16) & 0xff); }
    }
    this.host.screen.frame(out, width, height);
  }
}

const SYSTEM = /^(kernel32|kernelbase|user32|gdi32|ntdll|advapi32|winmm|shell32|ole32|oleaut32|ws2_32|shlwapi|version|psapi|dbghelp|msvcrt|x3daudio1_7|xapofx1_5|xaudio2_7|xinput1_3|dsound|dxgi|d3d9|d3d11|opengl32|setupapi|dwmapi|imm32|hid|bcrypt|powrprof|iphlpapi|wininet|winhttp|wldap32|normaliz)$/; // sound and controllers too: those are for the page to do
const TRUE = 1, nothing = () => 0, yes = () => TRUE;
const both = (name, wide) => ({ [name + 'W']: function (...a) { return wide.call(this, (p, n) => this.wide(p, n), ...a); }, [name + 'A']: function (...a) { return wide.call(this, (p, n) => this.narrow(p, n), ...a); } });

function open(file, access, how) {
  const path = this.path(file); let f = this.disk.files.get(path.toLowerCase());
  if (/^conout\$$/i.test(file)) return OUT;
  if (!f && (how === 3 || how === 5)) return this.fail(NOT_FOUND, -1);
  if (f && how === 1) return this.fail(80, -1);
  const was = !!f;
  if (!f || how === 2 || how === 5) f = this.disk.keep(path);
  this.fail(was && (how === 2 || how === 4) ? 183 : 0);
  return this.handle({ file: f, at: 0, write: !!(access & 0x40000000 || access & 0x10000000) });
}
// ---- waiting for things. Each kind of thing can be had or not; having it may change it.
function has(o, t) { return o.thread ? o.thread.over : o.owner !== undefined ? !o.owner || o.owner === t : o.count !== undefined ? o.count > 0 : o.set === undefined || o.set; }
function take(o, t) { if (o.owner !== undefined) { o.owner = t; o.depth++; } else if (o.count !== undefined) o.count--; else if (o.auto) o.set = false; }
const forever = (ms) => (ms === 0xffffffff || ms < 0 ? Infinity : ms);
function wait(h, ms) {
  const o = h === -1 ? {} : this.handles.get(h), t = this.me; if (!o) return this.fail(BAD_HANDLE, 0xffffffff);
  if (h === -1) return after(this.threads.wait(() => undefined, forever(ms), 'waiting for the program itself'), () => 258);
  return after(this.threads.wait(() => { if (!has(o, t)) return undefined; take(o, t); return 0; }, forever(ms), `waiting for ${o.name ?? (o.thread ? 'thread ' + o.thread.id : o.owner !== undefined ? 'a mutex' : o.count !== undefined ? 'a semaphore' : 'an event')} (${h})`), (v) => v ?? 258);
}
function waitMany(n, list, all, ms) {
  const things = Array.from({ length: n }, (_, k) => this.handles.get(this.u64(list + k * 8))), t = this.me; if (things.includes(undefined)) return this.fail(BAD_HANDLE, 0xffffffff);
  return after(this.threads.wait(() => {
    if (all) { if (!things.every((o) => has(o, t))) return undefined; things.forEach((o) => take(o, t)); return 0; }
    const k = things.findIndex((o) => has(o, t)); if (k < 0) return undefined; take(things[k], t); return k;
  }, forever(ms), `waiting for ${all ? 'all' : 'one'} of ${n} things`), (v) => v ?? 258);
}
// A lock lies in the program's memory: who has it at +16, how many times at +12, and at +8 what older code looks at.
const slot = function () { return this.slots < OWNS ? this.slots++ : this.fail(1450, 0xffffffff); };
// The functions that games call millions of times a second, as WebAssembly (see objects.mjs for how they are written).
const owned = (c) => { // the thread's own value number rcx
  at(c, 1).i32(OWNS).op('i32.lt_u').if(); c.i32(0).i32(0).mem('i32.store', THREAD + 0x68); back(c, () => at(c, 1).i32(3).op('i32.shl').mem('i64.load', OWN)).end();
};
const taken = (answer) => (c) => { // a lock that is free, or that this thread has already
  at(c, 1).mem('i64.load', 16).op('i64.eqz'); at(c, 1).mem('i64.load', 16).i32(0).mem('i64.load', THREAD + 0x48).op('i64.eq', 'i32.or').if();
  at(c, 1).i32(0).mem('i64.load', THREAD + 0x48).mem('i64.store', 16); at(c, 1); at(c, 1).mem('i32.load', 12).i32(1).op('i32.add').mem('i32.store', 12); at(c, 1).i32(0).mem('i32.store', 8); back(c, () => c.i64(answer)).end();
};
const kept = (c) => { at(c, 1).i32(OWNS).op('i32.lt_u').if(); at(c, 1).i32(3).op('i32.shl').get(2).mem('i64.store', OWN); back(c, () => c.i64(1)).end(); }; // puts rdx there
const QUICK = {
  TlsSetValue: kept, FlsSetValue: kept,
  QueryPerformanceCounter(c) { // unless the thread's turn is over
    const t = c.local(F64); c.call(1).tee(t).i32(0).mem('f64.load', BEGAN).op('f64.sub').f64(TURN).op('f64.lt').if();
    at(c, 1).get(t).f64(1e6).op('f64.add').f64(10000).op('f64.mul', 'i64.trunc_sat_f64_s').mem('i64.store'); back(c, () => c.i64(1)).end();
  },
  TlsGetValue: owned, FlsGetValue: owned, EnterCriticalSection: taken(0), TryEnterCriticalSection: taken(1),
  LeaveCriticalSection(c) {
    at(c, 1).mem('i32.load', 12).i32(1).op('i32.gt_s').if(); at(c, 1); at(c, 1).mem('i32.load', 12).i32(1).op('i32.sub').mem('i32.store', 12); c.op('else'); // had it more than once
    at(c, 1).i32(0).mem('i32.store', 12); at(c, 1).i64(0).mem('i64.store', 16); at(c, 1).i32(-1).mem('i32.store', 8); c.end(); back(c, () => c.i64(0));
  },
  GetCurrentThreadId: (c) => back(c, () => c.i32(0).mem('i64.load', THREAD + 0x48)), GetLastError: (c) => back(c, () => c.i32(0).mem('i32.load', THREAD + 0x68).op('i64.extend_i32_u')),
  SetLastError(c) { c.i32(0); at(c, 1).mem('i32.store', THREAD + 0x68); back(c, () => c.i64(0)); },
};
function lock(p) {
  const id = this.me.id;
  return after(this.threads.wait(() => { const who = this.u64(p + 16); if (who && who !== id) return undefined; this.set64(p + 16, id); this.set32(p + 12, this.i32(p + 12) + 1); this.set32(p + 8, 0); return 0; }, Infinity, 'waiting for a lock'), () => 0);
}
function unlock(p) { const n = this.i32(p + 12) - 1; this.set32(p + 12, Math.max(0, n)); if (n <= 0) { this.set64(p + 16, 0); this.set32(p + 8, -1); } return 0; }
// The small kind of lock: 0 when free, 1 when one thread has it, and 2 for every thread that only reads.
const alone = function (p) { return after(this.threads.wait(() => { if (this.u64(p)) return undefined; this.set64(p, 1); return 0; }, Infinity, 'waiting for a lock'), () => 0); };
const shared = function (p) { return after(this.threads.wait(() => { const n = this.u64(p); if (n & 1) return undefined; this.set64(p, n + 2); return 0; }, Infinity, 'waiting for a lock'), () => 0); };
// Waits to be woken: gives up the lock, sleeps, and takes the lock again.
function sleep(p, ms, free, again) {
  const s = { p, woken: false }; this.sleepers.push(s); free();
  return after(this.threads.wait(() => (s.woken ? 1 : undefined), forever(ms), 'waiting to be woken'), (v) => { this.sleepers = this.sleepers.filter((o) => o !== s); if (!v) this.fail(1460); return after(again(), () => (v ? 1 : 0)); });
}
const pause = function (ms) { return ms > 0 ? after(this.threads.wait(() => undefined, forever(ms), 'sleeping'), () => 0) : this.threads.yield(true); };
const ready = function (p) { this.zero(p, 40); this.set32(p + 8, -1); return TRUE; };
async function once(p, call, value, to) { // 0: not yet, 1: somebody is at it, 2: done
  await this.threads.wait(() => (this.u64(p) === 1 ? undefined : 0), Infinity, 'waiting for something that is done once');
  if (this.u64(p) % 4 === 2) { if (to) this.set64(to, this.u64(p) - 2); return TRUE; }
  this.set64(p, 1); const ok = BigInt.asIntN(32, await this.m.go(call, undefined, p, value, to)); this.set64(p, ok ? 2 + (to ? this.u64(to) : 0) : 0); return ok ? TRUE : 0;
}
function named(name, make) { // things with a name are shared by whoever asks for that name
  const old = name && [...this.handles.values()].find((o) => o.name === name); this.fail(old ? 183 : 0);
  return this.handle(old || Object.assign(make(), name ? { name } : {}));
}
function wake(p, all) { for (const s of this.sleepers) if (s.p === p && !s.woken) { s.woken = true; if (!all) return; } }
function toWide(page, flags, from, n, to, room) { // MultiByteToWideChar
  const size = n < 0 ? (() => { let k = 0; while (this.u8(from + k)) k++; return k + 1; })() : n, b = this.m.bytes.slice(from, from + size), s = (page === 65001 ? utf8 : latin).decode(b);
  if (!room) return s.length; if (s.length > room) return this.fail(TOO_SMALL);
  this.putWide(to, s, false); return s.length;
}
function fromWide(page, flags, from, n, to, room) {
  const s = n < 0 ? this.wide(from) + '\0' : this.wide(from, n), b = this.toBytes(s, page);
  if (!room) return b.length; if (b.length > room) return this.fail(TOO_SMALL);
  this.m.bytes.set(b, to); return b.length;
}
function letters(flags, from, n, to, room) { // LCMapString: upper and lower case only
  let s = n < 0 ? this.wide(from) + '\0' : this.wide(from, n);
  if (flags & 0x400) return this.fail(BAD_ARGUMENT); // sort keys
  s = [...s].map((c) => { const u = flags & 0x200 ? c.toUpperCase() : flags & 0x100 ? c.toLowerCase() : c; return u.length === 1 ? u : c; }).join('');
  if (!room) return s.length; if (s.length > room) return this.fail(TOO_SMALL);
  this.putWide(to, s, false); return s.length;
}
function kind(which, from, n, to) { // GetStringType
  const s = n < 0 ? this.wide(from) + '\0' : this.wide(from, n);
  [...s].forEach((c, k) => {
    let t = 0; const o = c.charCodeAt(0);
    if (which === 1) { if (/\p{Lu}/u.test(c)) t |= 0x101; if (/\p{Ll}/u.test(c)) t |= 0x102; if (/\p{Nd}/u.test(c)) t |= 4; if (/[\t-\r \x85\xa0]/.test(c)) t |= 8; if (/\p{P}|\p{S}/u.test(c)) t |= 0x10; if (o < 32 || (o >= 127 && o < 160)) t |= 0x20; if (c === ' ' || c === '\t' || o === 0xa0) t |= 0x40; if (/[0-9a-f]/i.test(c)) t |= 0x80; if (/\p{Lo}/u.test(c)) t |= 0x100; t |= 0x200; }
    this.set16(to + k * 2, t);
  });
  return TRUE;
}
function found(p, f) { this.zero(p, 592); this.set32(p, 0x80); this.set32(p + 28, Math.floor(f.size / GB4)); this.set32(p + 32, f.size >>> 0); this.putWide(p + 44, f.path.replace(/^.*\\/, '').slice(0, 259)); }
async function front(w, first = false) { // the window that gets the keyboard and the mouse
  const old = this.focus; this.focus = w; if (old && old !== w && old.shown) { this.post(old, WM.ACTIVATE, 0); this.post(old, WM.KILLFOCUS); }
  if (!first && old === w) return; const tell = (m, a) => (w.thread === this.me.id ? this.send(w, m, a) : this.post(w, m, a));
  await tell(WM.ACTIVATEAPP, 1); await tell(WM.ACTIVATE, 1); await tell(WM.SETFOCUS, 0);
}
async function make(name, title, style, x, y, width, height, parent, instance, param) {
  const c = this.classes.get(name); if (!c) return this.fail(1407);
  const usual = -2147483648, w = { id: 0, proc: c.proc, data: new Map(), style, title, shown: false, stale: true, thread: this.me.id };
  if (width === usual) { width = 976; height = 579; }
  const { side, top } = frame(style); w.width = Math.max(1, width - 2 * side); w.height = Math.max(1, height - top - side);
  w.id = this.handle({ window: w }); this.windows.set(w.id, w); this.focus ??= w;
  const p = this.allocate(80, true); // what the window's own function is told about it
  this.set64(p, param); this.set64(p + 8, instance); this.set32(p + 32, height); this.set32(p + 36, width); this.set32(p + 48, style);
  if (style & 0x10000000) this.appear(w);
  if (!(await this.send(w, WM.NCCREATE, 0, p)) || BigInt.asIntN(32, await this.send(w, WM.CREATE, 0, p)) === -1n) { this.windows.delete(w.id); return 0; }
  this.release(p); return w.id;
}
function load(text, p) { return after(this.module(text(p)), (h) => h || this.fail(NO_MODULE)); }
const register = (text, proc, name) => function (p) { const n = this.u64(p + name), id = this.free; const s = n < 65536 ? n : text.call(this, n).toLowerCase(); this.free += 4; const c = { proc: this.u64(p + proc) }; this.classes.set(s, c); this.classes.set(id, c); return id; };
const className = (text, p) => (p < 65536 ? p : text(p).toLowerCase());

// Functions during which others may go on, or that call the program back: these are the ones that may return a promise.
const LEAPS = new Set(['RaiseException']);
const WAITS = new Set(('ReadFile ExitThread LoadLibraryA LoadLibraryW LoadLibraryExA LoadLibraryExW EnterCriticalSection TryEnterCriticalSection AcquireSRWLockExclusive AcquireSRWLockShared SleepConditionVariableCS SleepConditionVariableSRW WaitOnAddress WaitForThreadpoolWorkCallbacks '
  + 'WaitForSingleObject WaitForSingleObjectEx WaitForMultipleObjects WaitForMultipleObjectsEx Sleep SleepEx SwitchToThread InitOnceExecuteOnce InitOnceBeginInitialize QueryPerformanceCounter CreateWindowExW CreateWindowExA DefWindowProcW DefWindowProcA DestroyWindow ShowWindow SetFocus SetForegroundWindow '
  + 'UpdateWindow GetMessageW GetMessageA PeekMessageW PeekMessageA DispatchMessageW DispatchMessageA SendMessageW').split(' '));
export // How many processor cores a program is told of. Threads take turns on one, but with fewer than two Unreal makes no thread
// for drawing, and then a texture that is still loading waits for itself.
const CORES = 2;
const FUNCTIONS = {
  // ---- the program itself
  ExitProcess(code) { throw new Exit(code | 0); }, TerminateProcess(h, code) { throw new Exit(code | 0); },
  GetCurrentProcess: () => -1, GetCurrentThread: () => -2, GetCurrentProcessId: () => 4, GetCurrentThreadId() { return this.me.id; },
  GetLastError() { return this.u32(THREAD + 0x68); }, SetLastError(code) { this.set32(THREAD + 0x68, code >>> 0); },
  GetStartupInfoW(p) { this.zero(p, 104); this.set32(p, 104); }, IsDebuggerPresent: nothing, OutputDebugStringW: nothing, OutputDebugStringA: nothing, SetErrorMode: nothing,
  IsProcessorFeaturePresent: (n) => (n === 2 || n === 6 || n === 10 || n === 12 ? 1 : 0),
  GetCommandLineW() { if (!this.lineW) { this.lineW = this.allocate(this.line.length * 2 + 2); this.putWide(this.lineW, this.line); } return this.lineW; },
  GetCommandLineA() { if (!this.lineA) { this.lineA = this.allocate(this.line.length + 1); this.putNarrow(this.lineA, this.line); } return this.lineA; },
  GetEnvironmentStringsW() { const s = [...this.variables].map(([k, v]) => `${k}=${v}\0`).join('') + '\0', p = this.allocate(s.length * 2 + 2); this.putWide(p, s); return p; },
  FreeEnvironmentStringsW(p) { this.release(p); return TRUE; },
  GetEnvironmentVariableW(name, to, room) { const v = this.variables.get(this.wide(name)); if (v === undefined) return this.fail(203); if (v.length >= room) return v.length + 1; this.putWide(to, v); return v.length; },
  SetEnvironmentVariableW(name, value) { if (value) this.variables.set(this.wide(name), this.wide(value)); else this.variables.delete(this.wide(name)); return TRUE; },
  ...both('GetModuleHandle', function (text, p) { if (!p) return this.exe.base; return this.module(text(p), false) || this.fail(NO_MODULE); }),
  GetModuleHandleExW(flags, p, to) { const a = flags & 4 ? [...this.libraries.values()].find((l) => p >= l.base && p < l.base + l.size)?.base ?? this.exe.base : p ? this.module(this.wide(p), false) : this.exe.base; this.set64(to, a); return a ? TRUE : this.fail(NO_MODULE); },
  GetModuleFileNameW(h, to, room) { const s = ([...this.libraries.values()].find((l) => l.base === h)?.path ?? this.file).slice(0, room - 1); this.putWide(to, s); return s.length; },
  GetModuleFileNameA(h, to, room) { const s = this.file.slice(0, room - 1); this.putNarrow(to, s); return s.length; },
  ...both('LoadLibrary', load), ...both('LoadLibraryEx', load), FreeLibrary: yes, FreeLibraryAndExitThread(h, code) { throw new Ended(code); },
  GetProcAddress(h, name) {
    const s = name < 65536 ? '#' + name : this.narrow(name), lib = [...this.libraries].find(([, l]) => l.base === h);
    if (lib) return lib[1].names[s] !== undefined ? this.find(lib[0], s) : this.fail(NO_FUNCTION);
    return Object.hasOwn(FUNCTIONS, s) ? this.find('kernel32', s) : this.fail(NO_FUNCTION);
  },
  DisableThreadLibraryCalls(h) { for (const l of this.libraries.values()) if (l.base === h) l.quiet = true; return TRUE; }, SetDllDirectoryW(p) { this.extra = p ? this.path(this.wide(p)) : ''; return TRUE; }, GetDllDirectoryW(room, to) { if (room <= this.extra.length) return this.extra.length + 1; this.putWide(to, this.extra); return this.extra.length; }, AreFileApisANSI: yes, SetConsoleCtrlHandler: yes, SetThreadErrorMode: yes, SetHandleInformation: yes,
  SetCriticalSectionSpinCount: nothing, AddVectoredExceptionHandler(front, call) { const h = { id: this.handle({ handler: true }), call }; if (front) this.handlers.unshift(h); else this.handlers.push(h); return h.id; }, RemoveVectoredExceptionHandler(id) { const k = this.handlers.findIndex((h) => h.id === id); if (k < 0) return 0; this.handlers.splice(k, 1); this.handles.delete(id); return TRUE; }, HeapQueryInformation(h, what, to, n) { if (what || n < 4) return this.fail(TOO_SMALL); this.set32(to, 2); return TRUE; },
  GetVersion: () => 0x23f00206, GetVersionExW(p) { this.set32(p + 4, 6); this.set32(p + 8, 2); this.set32(p + 12, 9200); this.set32(p + 16, 2); this.set16(p + 20, 0); return TRUE; }, // what Windows 10 says to programs that do not know it
  GetVersionExA(p) { return FUNCTIONS.GetVersionExW.call(this, p); },
  GetStartupInfoA(p) { FUNCTIONS.GetStartupInfoW.call(this, p); }, GetEnvironmentStrings() { const s = [...this.variables].map(([k, v]) => `${k}=${v}\0`).join('') + '\0', p = this.allocate(s.length + 1); this.putNarrow(p, s); return p; }, FreeEnvironmentStringsA(p) { this.release(p); return TRUE; },
  GetEnvironmentVariableA(name, to, room) { const v = this.variables.get(this.narrow(name)); if (v === undefined) return this.fail(203); if (v.length >= room) return v.length + 1; this.putNarrow(to, v); return v.length; },
  FlsGetValue2(n) { return this.locals[n] ?? 0; }, TlsGetValue2(n) { return this.locals[n] ?? 0; }, SetHandleCount: (n) => n, GetSystemDirectoryA(to, room) { const s = 'C:\\Windows\\System32'; if (room > s.length) this.putNarrow(to, s); return s.length; },
  GetSystemWindowsDirectoryW(to, room) { if (room > 10) this.putWide(to, 'C:\\Windows'); return 10; }, GetWindowsDirectoryW(to, room) { return FUNCTIONS.GetSystemWindowsDirectoryW.call(this, to, room); },
  LCMapStringA(locale, flags, from, n) { const t = this.narrow(from, n | 0) + ((n | 0) < 0 ? '\0' : ''), to = this.ptr(4), room = this.arg(5), b = this.toBytes(flags & 0x200 ? t.toUpperCase() : flags & 0x100 ? t.toLowerCase() : t, 1252); if (!room) return b.length; if (b.length > room) return this.fail(TOO_SMALL); this.m.bytes.set(b, to); return b.length; },
  RtlCaptureContext(p) { const sp = Number(this.m.regs[4]); this.context(p, this.u64(sp), sp + 8); }, CoInitialize: nothing, CoInitializeEx: nothing, CoUninitialize: nothing, CoTaskMemAlloc(n) { return this.allocate(n); }, CoTaskMemFree(p) { if (p) this.release(p); },
  K32GetProcessMemoryInfo(h, p, n) { const used = this.m.top; this.zero(p + 4, n - 4); this.set32(p, n); for (const at of [8, 16, 56, 64]) if (at + 8 <= n) this.set64(p + at, used); return TRUE; },
  GetProcessTimes(h, began, ended, inside) { for (const p of [began, ended, inside, this.ptr(4)]) if (p) this.set64(p, 0); return TRUE; }, GetProcessHandleCount(h, p) { this.set32(p, this.handles.size); return TRUE; },
  GlobalMemoryStatus(p) { this.zero(p, 56); this.set32(p, 56); this.set32(p + 4, 25); [4, 3, 4, 3, 4, 3].forEach((gb, k) => this.set64(p + 8 + k * 8, gb * 2 ** 30)); },
  GetExitCodeProcess(h, p) { this.set32(p, 259); return TRUE; }, GetExitCodeThread(h, p) { const t = h === -2 ? this.me : this.handles.get(h)?.thread; if (!t) return this.fail(BAD_HANDLE); this.set32(p, t.code); return TRUE; }, SetProcessShutdownParameters: yes, SetPriorityClass: yes, GetPriorityClass: () => 0x20,
  GetSystemDefaultLCID: () => 1033, GetThreadLocale: () => 1033, GetUserGeoID: () => 244, GetUserDefaultLocaleName(to, room) { if (room < 6) return this.fail(TOO_SMALL); this.putWide(to, 'en-US'); return 6; }, GetUserPreferredUILanguages() { return this.fail(BAD_ARGUMENT); },
  FormatMessageW(flags, from, code, language) { const s = `Windows error ${code}`, to = this.ptr(4); if (flags & 0x100) { const p = this.allocate(s.length * 2 + 2); this.putWide(p, s); this.set64(to, p); } else { if (this.arg(5) <= s.length) return this.fail(TOO_SMALL); this.putWide(to, s); } return s.length; },
  GetConsoleWindow: nothing, AllocConsole: nothing, FreeConsole: yes, AttachConsole: nothing, GetConsoleScreenBufferInfo() { return this.fail(BAD_HANDLE); },
  CoCreateGuid(p) { const b = crypto.getRandomValues(new Uint8Array(16)); b[7] = (b[7] & 15) | 0x40; b[8] = (b[8] & 63) | 0x80; this.m.bytes.set(b, p); return 0; }, OleInitialize: nothing, OleUninitialize: nothing, CoSetProxyBlanket: nothing,
  StringFromGUID2(p, to, room) { if (room < 39) return 0; const x = (v, n) => v.toString(16).toUpperCase().padStart(n, '0'), b = (k) => x(this.u8(p + k), 2); this.putWide(to, `{${x(this.u32(p), 8)}-${x(this.u16(p + 4), 4)}-${x(this.u16(p + 6), 4)}-${b(8)}${b(9)}-${[10, 11, 12, 13, 14, 15].map(b).join('')}}`); return 39; },
  BCryptGenRandom(h, to, n) { for (let k = 0; k < n; k += 65536) crypto.getRandomValues(this.m.bytes.subarray(to + k, to + Math.min(n, k + 65536))); return 0; }, SystemFunction036(to, n) { FUNCTIONS.BCryptGenRandom.call(this, 0, to, n); return 1; },
  VerSetConditionMask() { return this.raw(0) | (BigInt(this.arg(2) & 7) << BigInt(3 * Math.max(0, Math.log2(Number(this.raw(1)) || 1)))); }, VerifyVersionInfoW: yes, VerifyVersionInfoA: yes,
  GetProcessAffinityMask(h, own, all) { this.set64(own, 2 ** CORES - 1); this.set64(all, 2 ** CORES - 1); return TRUE; }, SetProcessAffinityMask: yes, SetThreadAffinityMask: () => 2 ** CORES - 1, GetThreadPriority: nothing,
  GetLogicalProcessorInformation(p, size) { const n = 32 * CORES, room = this.u32(size); this.set32(size, n); if (room < n) return this.fail(TOO_SMALL); this.zero(p, n); for (let k = 0; k < CORES; k++) this.set64(p + k * 32, 2 ** k); return TRUE; },
  DuplicateHandle(from, h, into, to) { const o = h === -2 ? { thread: this.me } : this.handles.get(h); if (to) this.set64(to, o ? this.handle(o) : h); if (this.arg(6) & 1) this.handles.delete(h); return TRUE; },
  // The registry is empty: programs use what they do without it.
  RegOpenKeyExW: () => NOT_FOUND, RegOpenKeyExA: () => NOT_FOUND, RegGetValueW: () => NOT_FOUND, RegQueryValueExW: () => NOT_FOUND, RegQueryValueExA: () => NOT_FOUND, RegCloseKey: nothing,
  EncodePointer() { return this.raw(0); }, DecodePointer() { return this.raw(0); },
  SetUnhandledExceptionFilter: nothing, UnhandledExceptionFilter: yes,
  RtlPcToFileHeader(p, to) { const f = [this.exe, ...this.libraries.values()].find((l) => p >= l.base && p < l.base + l.size)?.base ?? 0; this.set64(to, f); return f; },
  RaiseException(code, flags, n, list) {
    const sp = Number(this.m.regs[4]), back = this.u64(sp); code >>>= 0;
    if (!this.handlers.length && HARMLESS.has(code)) { this.m.regs[4] = BigInt(sp + 8); this.set64(ODD, back); return; }
    return this.raise(code, back, back, sp + 8, (flags & 1) | 0x80, list ? Array.from({ length: Math.min(n, 15) }, (_, k) => this.m.view.getBigInt64(list + k * 8, true)) : []);
  },
  GetSystemInfo(p) { this.zero(p, 48); this.set16(p, 9); this.set32(p + 4, 4096); this.set64(p + 8, 65536); this.set64(p + 16, LAST - 1); this.set64(p + 24, 2 ** CORES - 1); this.set32(p + 32, CORES); this.set32(p + 36, 8664); this.set32(p + 40, 65536); },
  GetNativeSystemInfo(p) { FUNCTIONS.GetSystemInfo.call(this, p); },
  GlobalMemoryStatusEx(p) { // what the device has, up to the 4 GB that a tab can give: a program with settings for less memory chooses them by this
    const all = Math.max(1, Math.min(4, this.host.memory ?? 4)); this.zero(p + 4, 60); this.set32(p + 4, 25); [all, all * 0.75, 4, 3, 4, 3].forEach((gb, k) => this.set64(p + 8 + k * 8, gb * 2 ** 30)); return TRUE;
  },

  // ---- memory
  GetProcessHeap: () => 1, HeapCreate: () => 1, HeapDestroy: yes, HeapSetInformation: yes, HeapValidate: yes,
  HeapAlloc(h, flags, n) { return this.allocate(n, !!(flags & 8)); }, HeapSize(h, flags, p) { return this.sizes.get(p)?.[0] ?? -1; }, HeapFree(h, flags, p) { if (p) this.release(p); return TRUE; },
  HeapReAlloc(h, flags, p, n) {
    const [old, room] = this.sizes.get(p) ?? [0, 0];
    if (n <= room) { if (flags & 8 && n > old) this.zero(p + old, n - old); this.sizes.set(p, [n, room]); return p; }
    if (flags & 16) return 0;
    const q = this.allocate(n, !!(flags & 8)); this.m.bytes.copyWithin(q, p, p + old); this.release(p); return q;
  },
  LocalAlloc(flags, n) { return this.allocate(n, !!(flags & 0x40)); }, LocalFree(p) { this.release(p); return 0; }, GlobalAlloc(flags, n) { return this.allocate(n, !!(flags & 0x40)); }, GlobalFree(p) { this.release(p); return 0; },
  VirtualAlloc(p, n, how) {
    if (p) return p - (p % 4096); // already set aside: every page is ready from the start
    const { at, used } = this.space.take(n); if (used) this.zero(at, whole(n)); return at;
  },
  VirtualFree(p, n, how) { if (how & 0x8000) this.space.give(p); return TRUE; },
  VirtualProtect(p, n, how, old) { this.set32(old, 4); this.m.forget(p - (p % 4096), Math.ceil((p + n) / 4096) * 4096); return TRUE; },
  VirtualQuery(p, to, n) { return this.query(p, to, n); },

  // ---- threads, and waiting for each other
  CreateThread(attributes, size, start) {
    const value = this.raw(3), flags = this.arg(4), to = this.ptr(5), t = this.thread(size || this.exe.stack, () => this.life(t, start, value), !!(flags & 4));
    if (to) this.set32(to, t.id); return t.handle;
  },
  // Windows' own pool of threads: here every piece of work gets a thread for as long as it takes.
  CreateThreadpoolWork(call) { return this.handle({ call, value: this.raw(1), busy: 0 }); }, CloseThreadpoolWork(h) { this.handles.delete(h); },
  SubmitThreadpoolWork(h) { const o = this.handles.get(h), t = this.thread(this.exe.stack, async () => { const code = await this.life(t, o.call, 0, o.value, h); o.busy--; this.handles.delete(t.handle); return code; }); o.busy++; },
  WaitForThreadpoolWorkCallbacks(h) { const o = this.handles.get(h); return after(this.threads.wait(() => (o?.busy ? undefined : 0), Infinity, 'waiting for work to be done'), () => 0); }, FreeLibraryWhenCallbackReturns: nothing,
  ExitThread(code) { throw new Ended(code); }, ResumeThread(h) { const t = this.handles.get(h)?.thread; if (!t) return this.fail(BAD_HANDLE, 0xffffffff); const was = t.held; t.held = Math.max(0, was - 1); return was; },
  SuspendThread(h) { const t = this.handles.get(h)?.thread; if (!t || t === this.me) return this.fail(BAD_HANDLE, 0xffffffff); return t.held++; }, OpenThread(access, inherit, id) { const t = this.threads.all.find((o) => o.id === id); return t ? this.handle({ thread: t }) : this.fail(BAD_ARGUMENT); }, GetThreadId(h) { return h === -2 ? this.me.id : this.handles.get(h)?.thread?.id ?? 0; },
  InitializeCriticalSection(p) { ready.call(this, p); }, InitializeCriticalSectionAndSpinCount(p) { return ready.call(this, p); }, InitializeCriticalSectionEx(p) { return ready.call(this, p); }, DeleteCriticalSection(p) { ready.call(this, p); },
  EnterCriticalSection(p) { return lock.call(this, p); }, LeaveCriticalSection(p) { return unlock.call(this, p); }, TryEnterCriticalSection(p) { const who = this.u64(p + 16); if (who && who !== this.me.id) return after(this.threads.yield(), () => 0); return after(lock.call(this, p), () => 1); },
  InitializeSRWLock(p) { this.set64(p, 0); }, AcquireSRWLockExclusive(p) { return alone.call(this, p); }, AcquireSRWLockShared(p) { return shared.call(this, p); }, ReleaseSRWLockExclusive(p) { this.set64(p, 0); }, ReleaseSRWLockShared(p) { this.set64(p, Math.max(0, this.u64(p) - 2)); },
  TryAcquireSRWLockExclusive(p) { if (this.u64(p)) return 0; this.set64(p, 1); return 1; }, TryAcquireSRWLockShared(p) { const n = this.u64(p); if (n & 1) return 0; this.set64(p, n + 2); return 1; },
  InitializeConditionVariable(p) { this.set64(p, 0); }, WakeConditionVariable(p) { wake.call(this, p, false); }, WakeAllConditionVariable(p) { wake.call(this, p, true); },
  SleepConditionVariableCS(p, l, ms) { return sleep.call(this, p, ms, () => unlock.call(this, l), () => lock.call(this, l)); },
  SleepConditionVariableSRW(p, l, ms, flags) { return sleep.call(this, p, ms, () => (flags & 1 ? FUNCTIONS.ReleaseSRWLockShared : FUNCTIONS.ReleaseSRWLockExclusive).call(this, l), () => (flags & 1 ? shared : alone).call(this, l)); },
  WaitOnAddress(p, than, n, ms) { const same = () => { for (let k = 0; k < n; k++) if (this.u8(p + k) !== this.u8(than + k)) return false; return true; }; return same() ? sleep.call(this, p, ms, nothing, nothing) : TRUE; }, WakeByAddressSingle(p) { wake.call(this, p, false); }, WakeByAddressAll(p) { wake.call(this, p, true); },
  ...both('CreateEvent', function (text, attributes, manual, set, name) { return named.call(this, text(name), () => ({ set: !!set, auto: !manual })); }), ...both('CreateEventEx', function (text, attributes, name, flags) { return named.call(this, text(name), () => ({ set: !!(flags & 2), auto: !(flags & 1) })); }),
  SetEvent(h) { const e = this.handles.get(h); if (!e) return this.fail(BAD_HANDLE); e.set = true; return TRUE; }, ResetEvent(h) { const e = this.handles.get(h); if (!e) return this.fail(BAD_HANDLE); e.set = false; return TRUE; },
  ...both('CreateMutex', function (text, attributes, mine, name) { return named.call(this, text(name), () => ({ owner: mine ? this.me : null, depth: mine ? 1 : 0 })); }), ReleaseMutex(h) { const o = this.handles.get(h); if (!o || o.owner !== this.me) return this.fail(288); if (--o.depth === 0) o.owner = null; return TRUE; },
  ...both('CreateSemaphore', function (text, attributes, count, most, name) { return named.call(this, text(name), () => ({ count, most })); }), ReleaseSemaphore(h, n, was) { const o = this.handles.get(h); if (!o) return this.fail(BAD_HANDLE); if (o.count + n > o.most) return this.fail(298); if (was) this.set32(was, o.count); o.count += n; return TRUE; },
  WaitForSingleObject(h, ms) { return wait.call(this, h, ms); }, WaitForSingleObjectEx(h, ms) { return wait.call(this, h, ms); }, WaitForMultipleObjects(n, list, all, ms) { return waitMany.call(this, n, list, all, ms); }, WaitForMultipleObjectsEx(n, list, all, ms) { return waitMany.call(this, n, list, all, ms); },
  Sleep(ms) { return pause.call(this, ms); }, SleepEx(ms) { return pause.call(this, ms); }, SwitchToThread() { return after(this.threads.yield(true), () => (this.threads.all.length > 1 ? 1 : 0)); }, SetThreadPriority: yes,
  InitOnceExecuteOnce(p, call, value, to) { return once.call(this, p, call, value, to); }, InitOnceInitialize(p) { this.set64(p, 0); },
  InitOnceBeginInitialize(p, flags, pending, to) {
    if (flags & 1) { if (this.u64(p) % 4 !== 2) return this.fail(31); this.set32(pending, 0); if (to) this.set64(to, this.u64(p) - 2); return TRUE; }
    return after(this.threads.wait(() => (this.u64(p) === 1 ? undefined : 0), Infinity, 'waiting for something that is done once'), () => { const done = this.u64(p) % 4 === 2; this.set32(pending, done ? 0 : 1); if (done) { if (to) this.set64(to, this.u64(p) - 2); } else this.set64(p, 1); return TRUE; });
  },
  InitOnceComplete(p, flags, value) { this.set64(p, flags & 4 ? 0 : value + 2); return TRUE; },
  TlsAlloc() { return slot.call(this); }, TlsGetValue(n) { this.fail(0); return this.locals[n] ?? 0; }, TlsSetValue(n) { if (n >= OWNS) return this.fail(87); this.locals[n] = BigInt.asUintN(64, BigInt(this.raw(1))); return TRUE; }, TlsFree: yes,
  FlsAlloc(clean) { const n = slot.call(this); if (n < OWNS) this.cleaners.set(n, clean); return n; }, FlsGetValue(n) { this.fail(0); return this.locals[n] ?? 0; }, FlsSetValue(n) { if (n >= OWNS) return this.fail(87); this.locals[n] = BigInt.asUintN(64, BigInt(this.raw(1))); return TRUE; }, FlsFree(n) { this.cleaners.delete(n); return TRUE; },
  InitializeSListHead(p) { this.zero(p, 16); }, QueryDepthSList(p) { return this.u32(p); },
  InterlockedPushEntrySList(p, e) { const old = this.u64(p + 8); this.set64(e, old); this.set64(p + 8, e); this.set32(p, this.u32(p) + 1); return old; },
  InterlockedPopEntrySList(p) { const e = this.u64(p + 8); if (e) { this.set64(p + 8, this.u64(e)); this.set32(p, this.u32(p) - 1); } return e; }, InterlockedFlushSList(p) { const e = this.u64(p + 8); this.zero(p, 16); return e; },

  // ---- time
  QueryPerformanceFrequency(p) { this.set64(p, 10000000); return TRUE; }, QueryPerformanceCounter(p) { return after(this.threads.yield(), () => { this.set64(p, Math.round((performance.now() + 1e6) * 10000)); return TRUE; }); },
  GetTickCount() { return (performance.now() + 1e6) >>> 0; }, GetTickCount64() { return Math.floor(performance.now() + 1e6); }, timeGetTime() { return (performance.now() + 1e6) >>> 0; }, timeBeginPeriod: nothing, timeEndPeriod: nothing,
  GetSystemTimeAsFileTime(p) { this.set64(p, this.time()); }, GetSystemTimePreciseAsFileTime(p) { this.set64(p, this.time()); },
  GetSystemTime(p) { const d = new Date(); [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDay(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()].forEach((v, k) => this.set16(p + k * 2, v)); },
  GetLocalTime(p) { const d = new Date(); [d.getFullYear(), d.getMonth() + 1, d.getDay(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()].forEach((v, k) => this.set16(p + k * 2, v)); },

  GetTimeZoneInformation(p) { this.zero(p, 172); this.set32(p, new Date().getTimezoneOffset()); return 0; },
  FileTimeToSystemTime(from, p) { const d = new Date(Number(this.m.view.getBigInt64(from, true) / 10000n - 11644473600000n)); [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDay(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()].forEach((v, k) => this.set16(p + k * 2, v)); return TRUE; },
  SystemTimeToFileTime(p, to) { const n = (k) => this.u16(p + k * 2); this.set64(to, (BigInt(Date.UTC(n(0), n(1) - 1, n(3), n(4), n(5), n(6), n(7))) + 11644473600000n) * 10000n); return TRUE; },

  // ---- files and text on the console
  ...both('CreateFile', function (text, name, access, share) { return open.call(this, text(name), access, this.arg(4)); }),
  CloseHandle(h) { return this.handles.delete(h) ? TRUE : this.fail(BAD_HANDLE); }, GetFileType(h) { return h === OUT || h === ERR || h === IN ? 3 : this.handles.get(h)?.file ? 1 : this.fail(BAD_HANDLE); },
  GetStdHandle: (n) => ({ '-10': IN, '-11': OUT, '-12': ERR })[n | 0] ?? -1, SetStdHandle: yes, GetConsoleMode() { return this.fail(BAD_HANDLE); }, GetConsoleOutputCP: () => 65001, GetConsoleCP: () => 65001, SetConsoleOutputCP: yes, FlushFileBuffers: yes,
  WriteFile(h, from, n, done) {
    n >>>= 0; const b = this.m.bytes.slice(from, from + n), f = this.handles.get(h);
    if (h === OUT || h === ERR) this.host.print(utf8.decode(b)); else if (f?.file && f.write) { f.file = this.disk.own(f.file); f.file.write(f.at, b); f.at += n; } else return this.fail(5);
    if (done) this.set32(done, n); return TRUE;
  },
  WriteConsoleW(h, from, n, done) { this.host.print(this.wide(from, n)); if (done) this.set32(done, n); return TRUE; },
  ReadFile(h, to, n, done) { // only the thread that asked waits for the file
    const f = this.handles.get(h), o = this.ptr(4), file = f?.file; n >>>= 0;
    if (file?.soon) {
      const from = o ? this.u32(o + 16) + this.u32(o + 20) * GB4 : f.at, size = Math.min(n, file.size - from), wait = size > 0 ? file.soon(from, size) : null;
      if (wait) return this.outside(wait, 'reading a file').then((bytes) => this.readIn(f, o, to, n, done, bytes));
    }
    return this.readIn(f, o, to, n, done, null, h);
  },
  SetFilePointerEx(h, by, to, from) { const f = this.handles.get(h); if (!f?.file) return this.fail(BAD_HANDLE); const p = by + (from === 1 ? f.at : from === 2 ? f.file.size : 0); if (p < 0) return this.fail(131); f.at = p; if (to) this.set64(to, p); return TRUE; },
  GetFileSizeEx(h, to) { const f = this.handles.get(h); if (!f?.file) return this.fail(BAD_HANDLE); this.set64(to, f.file.size); return TRUE; },
  SetEndOfFile(h) { const f = this.handles.get(h); if (!f?.write) return this.fail(5); f.file = this.disk.own(f.file); f.file.size = f.at; return TRUE; },
  ...both('GetFileAttributes', function (text, name) { const p = this.path(text(name)); return this.disk.files.has(p.toLowerCase()) ? 0x80 : this.disk.folder(p) ? 0x10 : this.fail(NOT_FOUND, -1); }),
  ...both('DeleteFile', function (text, name) { return this.disk.files.delete(this.path(text(name)).toLowerCase()) ? TRUE : this.fail(NOT_FOUND); }), ...both('CreateDirectory', yes),
  FindFirstFileExW(name, level, to) {
    const p = this.path(this.wide(name)).toLowerCase(), cut = p.lastIndexOf('\\'), like = new RegExp('^' + p.slice(cut + 1).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
    const list = [...this.disk.files].filter(([k]) => k.lastIndexOf('\\') === cut && k.startsWith(p.slice(0, cut + 1)) && like.test(k.slice(cut + 1))).map(([, f]) => f);
    if (!list.length) return this.fail(NOT_FOUND, -1); found.call(this, to, list[0]); return this.handle({ list, n: 1 });
  },
  FindFirstFileW(name, to) { return FUNCTIONS.FindFirstFileExW.call(this, name, 0, to); }, FindNextFileW(h, to) { const s = this.handles.get(h); if (!s?.list || s.n >= s.list.length) return this.fail(NO_MORE); found.call(this, to, s.list[s.n++]); return TRUE; }, FindClose(h) { this.handles.delete(h); return TRUE; },
  GetFileAttributesExW(name, level, to) { const p = this.path(this.wide(name)), f = this.disk.files.get(p.toLowerCase()); if (!f && !this.disk.folder(p)) return this.fail(NOT_FOUND); this.zero(to, 36); this.set32(to, f ? 0x80 : 0x10); if (f) { this.set32(to + 28, Math.floor(f.size / GB4)); this.set32(to + 32, f.size >>> 0); } return TRUE; },
  GetFileAttributesExA(name, level, to) { const s = this.narrow(name), p = this.allocate(s.length * 2 + 2); this.putWide(p, s); const r = FUNCTIONS.GetFileAttributesExW.call(this, p, level, to); this.release(p); return r; },
  SetFileAttributesW: yes, SetFileTime: yes, GetDriveTypeW: () => 3, GetTempPathW(room, to) { const s = 'C:\\nova\\temp\\'; if (room > s.length) this.putWide(to, s); return s.length; },
  GetSystemDirectoryW(to, room) { const s = 'C:\\Windows\\System32'; if (room > s.length) this.putWide(to, s); return s.length; }, SetCurrentDirectoryW(p) { this.cwd = this.path(this.wide(p)).replace(/\\$/, ''); return TRUE; },
  GetDiskFreeSpaceExW(name, a, b, c) { for (const p of [a, b, c]) if (p) this.set64(p, 2 ** 36); return TRUE; },
  GetFileSize(h, high) { const f = this.handles.get(h); if (!f?.file) return this.fail(BAD_HANDLE, 0xffffffff); if (high) this.set32(high, Math.floor(f.file.size / GB4)); return f.file.size >>> 0; },
  GetUserNameW(to, size) { this.putWide(to, 'Player'); this.set32(size, 7); return TRUE; }, GetComputerNameW(to, size) { this.putWide(to, 'NOVA'); this.set32(size, 4); return TRUE; },
  lstrlenA(p) { let n = 0; while (this.u8(p + n)) n++; return n; },
  GetCurrentDirectoryW(room, to) { if (room <= this.cwd.length) return this.cwd.length + 1; this.putWide(to, this.cwd); return this.cwd.length; },
  GetFullPathNameW(name, room, to, last) { const s = this.path(this.wide(name)); if (s.length >= room) return s.length + 1; this.putWide(to, s); if (last) this.set64(last, to + (s.lastIndexOf('\\') + 1) * 2); return s.length; },

  // ---- letters
  GetACP: () => 1252, GetOEMCP: () => 437, IsValidCodePage: (n) => (n === 1252 || n === 437 || n === 65001 ? 1 : 0), GetCPInfo(page, p) { this.zero(p, 20); this.set32(p, page === 65001 ? 4 : 1); this.m.bytes[p + 4] = 63; return TRUE; },
  MultiByteToWideChar(page, flags, from, n) { return toWide.call(this, page, flags, from, n | 0, this.ptr(4), this.arg(5)); }, WideCharToMultiByte(page, flags, from, n) { return fromWide.call(this, page, flags, from, n | 0, this.ptr(4), this.arg(5)); },
  GetStringTypeW(which, from, n, to) { return kind.call(this, which, from, n | 0, to); }, LCMapStringW(locale, flags, from, n) { return letters.call(this, flags, from, n | 0, this.ptr(4), this.arg(5)); }, LCMapStringEx(locale, flags, from, n) { return letters.call(this, flags, from, n | 0, this.ptr(4), this.arg(5)); },
  GetUserDefaultLCID: () => 1033, GetUserDefaultLangID: () => 1033, IsValidLocale: yes, GetLocaleInfoW() { return this.fail(BAD_ARGUMENT); }, GetLocaleInfoEx() { return this.fail(BAD_ARGUMENT); },
  CompareStringW(locale, flags, a, n) { let s = this.wide(a, n | 0), t = this.wide(this.ptr(4), this.arg(5)); if (flags & 1) { s = s.toLowerCase(); t = t.toLowerCase(); } return s < t ? 1 : s > t ? 3 : 2; },

  // ---- windows
  RegisterClassExW: register(function (p) { return this.wide(p); }, 8, 64), RegisterClassExA: register(function (p) { return this.narrow(p); }, 8, 64), RegisterClassW: register(function (p) { return this.wide(p); }, 8, 64), RegisterClassA: register(function (p) { return this.narrow(p); }, 8, 64), UnregisterClassW: yes,
  ...both('CreateWindowEx', function (text, ex, name, title, style) { return make.call(this, className(text, name), text(title), style, this.arg(4), this.arg(5), this.arg(6), this.arg(7), this.ptr(8), this.ptr(10), this.ptr(11)); }),
  DefWindowProcW(id, message, a, b) { const w = this.windows.get(id); if (message === WM.CLOSE && w) return FUNCTIONS.DestroyWindow.call(this, id); if (message === WM.PAINT && w) w.stale = false; return message === WM.NCCREATE ? 1 : 0; },
  DefWindowProcA(...a) { return FUNCTIONS.DefWindowProcW.apply(this, a); },
  async DestroyWindow(id) { const w = this.windows.get(id); if (!w) return this.fail(1400); if (w.thread !== this.me.id) return this.fail(5); await this.send(w, WM.DESTROY); this.gone(w); return TRUE; },
  async ShowWindow(id, how) { const w = this.windows.get(id), was = w?.shown; if (w && how && !was) { w.shown = true; this.appear(w); await this.send(w, WM.SIZE, 0, this.spot(w.width, w.height)); if (![4, 7, 8].includes(how)) await front.call(this, w, true); } return was ? 1 : 0; },
  async UpdateWindow(id) { const w = this.windows.get(id); if (w?.stale) await this.send(w, WM.PAINT); return TRUE; }, InvalidateRect(id) { const w = this.windows.get(id); if (w) w.stale = true; return TRUE; },
  GetMessageW(p, id) { return after(this.next(id), (q) => { this.tell(p, q); return q.message === WM.QUIT ? 0 : 1; }); }, 
  // The upper half says which kinds are wanted. Only what other programs send directly (0x40) never comes here, and Unreal asks for just that while it loads.
  PeekMessageW(p, id) { const flags = this.arg(4), kinds = flags >>> 16; return after(this.threads.yield(), () => { if (kinds === 0x40) return 0; const q = this.message(id); if (!q) return 0; this.tell(p, q); if (!(flags & 1)) this.queue.unshift(q); return 1; }); },
  GetMessageA(...a) { return FUNCTIONS.GetMessageW.apply(this, a); }, PeekMessageA(...a) { return FUNCTIONS.PeekMessageW.apply(this, a); },
  TranslateMessage(p) { const q = this.me.last; if (q?.message !== WM.KEYDOWN || !q.more) return 0; this.queue.unshift({ ...q, message: WM.CHAR, a: q.more, more: 0 }); return 1; },
  DispatchMessageW(p) { const id = this.u64(p), w = this.windows.get(id), message = this.u32(p + 8), a = this.m.view.getBigInt64(p + 16, true), b = this.m.view.getBigInt64(p + 24, true); if (message === WM.TIMER && b) return this.m.go(Number(b), undefined, id, message, a, 0); return w ? this.send(w, message, a, b) : 0; },
  DispatchMessageA(p) { return FUNCTIONS.DispatchMessageW.call(this, p); },
  PostQuitMessage(code) { this.quits.set(this.me.id, code | 0); }, PostMessageW(id, message) { if (id && id !== 0xffff && !this.windows.has(id)) return this.fail(1400); if (id !== 0xffff) this.post({ id }, message, this.raw(2), this.raw(3)); return TRUE; }, PostMessageA(id, message) { return FUNCTIONS.PostMessageW.call(this, id, message); },
  PostThreadMessageW(to, message) { if (!this.threads.all.some((t) => t.id === to && !t.over)) return this.fail(1444); this.queue.push({ to, w: 0, message, a: this.raw(2), b: this.raw(3), time: performance.now() - this.began }); return TRUE; }, PostThreadMessageA(to, message) { return FUNCTIONS.PostThreadMessageW.call(this, to, message); },
  SendMessageW(id, message) { const w = this.windows.get(id); return w ? this.send(w, message, this.raw(2), this.raw(3)) : 0; },
  SetTimer(id, n, every, call) { this.timers.set(n || 1, { to: this.windows.get(id)?.thread ?? this.me.id, w: id, every, call, next: performance.now() + every }); return n || 1; }, KillTimer(id, n) { this.timers.delete(n); return TRUE; },
  GetClientRect(id, p) { const w = this.windows.get(id); if (!w) return this.fail(1400); this.rect(p, 0, 0, w.width, w.height); return TRUE; }, GetWindowRect(id, p) { return FUNCTIONS.GetClientRect.call(this, id, p); },
  AdjustWindowRect(p, style) { const { side, top } = frame(style); this.rect(p, this.i32(p) - side, this.i32(p + 4) - top, this.i32(p + 8) + side, this.i32(p + 12) + side); return TRUE; }, AdjustWindowRectEx(p, style) { return FUNCTIONS.AdjustWindowRect.call(this, p, style); },
  ...both('SetWindowText', function (text, id, p) { const w = this.windows.get(id); if (!w) return this.fail(1400); w.title = text(p); if (w === this.front) this.host.screen?.title(w.title); return TRUE; }), ...both('MessageBox', function (text, id, body, title) { this.host.print(`[${text(title)}] ${text(body)}\n`); return 1; }),
  SetWindowLongPtrW(id, n) { const d = this.windows.get(id)?.data, old = d?.get(n) ?? 0n; d?.set(n, this.raw(2)); return old; }, GetWindowLongPtrW(id, n) { return this.windows.get(id)?.data.get(n) ?? 0; },
  LoadCursorW: () => 0x20, LoadCursorA: () => 0x20, LoadIconW: () => 0x24, LoadIconA: () => 0x24, SetCursor: () => 0x20, SetCapture(id) { const old = this.captured ?? 0; this.captured = id; return old; }, GetCapture() { return this.captured ?? 0; }, ReleaseCapture() { this.captured = 0; return TRUE; }, ShowCursor(on) { this.cursor = (this.cursor ?? 0) + (on ? 1 : -1); this.host.screen?.hold(this.cursor < 0); return this.cursor; }, ClipCursor: yes, SetCursorPos: yes, GetCursorPos(p) { this.set32(p, this.pointer[0]); this.set32(p + 4, this.pointer[1]); return TRUE; }, ScreenToClient: yes, ClientToScreen: yes,
  
  // 78 and 79 are the size of all screens together. Unreal lays its map for finding the button under the mouse over that:
  // with 0 by 0 every click misses.
  GetSystemMetrics: (n) => ({ 0: SCREEN[0], 1: SCREEN[1], 4: 23, 5: 1, 6: 1, 7: 8, 8: 8, 11: 32, 12: 32, 13: 32, 14: 32, 19: 1, 36: 4, 37: 4, 43: 3, 49: 16, 50: 16, 68: 4, 69: 4, 75: 1, 78: SCREEN[0], 79: SCREEN[1], 80: 1, 81: 1 })[n] ?? 0, GetForegroundWindow() { return this.focus?.id ?? 0; }, GetFocus() { return this.focus?.id ?? 0; }, async SetFocus(id) { const old = this.focus?.id ?? 0, w = this.windows.get(id); if (w && w.id !== old) await front.call(this, w); return old; }, GetActiveWindow() { return this.focus?.id ?? 0; }, async SetForegroundWindow(id) { const w = this.windows.get(id); if (!w) return this.fail(1400); if (w !== this.focus) await front.call(this, w); return TRUE; },
  GetKeyState(n) { const k = this.keys[n & 255]; return (k & 0x80 ? 0xff80 : 0) | (k & 1); }, GetAsyncKeyState(n) { for (let e; (e = this.host.screen?.next(0));) this.happened(e); return this.keys[n & 255] & 0x80 ? 0x8000 : 0; },
  RegisterRawInputDevices(p, n) { for (let k = 0; k < n; k++) { const at = p + k * 16, what = this.u16(at + 2); if (this.u32(at + 4) & 1) this.moves.delete(what); else this.moves.set(what, true); } return TRUE; },
  GetRawInputData(h, what, to, size) {
    const d = this.handles.get(h)?.data; if (!d) return this.fail(BAD_HANDLE, -1); const mouse = d.key === undefined, n = what === 0x10000005 ? 24 : mouse ? 48 : 40;
    if (!to) { this.set32(size, n); return 0; } if (this.u32(size) < n) return this.fail(TOO_SMALL, -1);
    this.zero(to, n); this.set32(to, mouse ? 0 : 1); this.set32(to + 4, mouse ? 48 : 40); this.set64(to + 8, 0x10001);
    if (n > 24) { if (mouse) { this.set16(to + 28, d.buttons); this.set32(to + 36, d.dx); this.set32(to + 40, d.dy); } else { this.set16(to + 24, d.scan & 0xff); this.set16(to + 26, (d.press ? 0 : 1) | (d.scan & 0x100 ? 2 : 0)); this.set16(to + 30, d.key); this.set32(to + 32, d.press ? WM.KEYDOWN : WM.KEYUP); } } return n;
  },

  // ---- drawing
  GetDC: (id) => id || 1, GetStockObject: (n) => 0x30 + n, CreateSolidBrush: () => 0x40, DeleteObject(h) { if (this.handles.get(h)?.outline) this.handles.delete(h); return TRUE; }, FillRect: yes,
  BeginPaint(id, p) { const w = this.windows.get(id); this.zero(p, 72); this.set64(p, id); if (w) { w.stale = false; this.rect(p + 12, 0, 0, w.width, w.height); } return id; },
  StretchDIBits(dc, x, y, width) {
    const height = this.arg(4), across = this.arg(7), down = this.arg(8);
    this.picture(this.windows.get(dc), across, down, this.ptr(9), this.ptr(10), this.arg(5), this.arg(6)); return height; // the page stretches it to the window
  },
};
Object.assign(FUNCTIONS, MORE, NETWORK, DRAWING, OBJECTS, DIRECT3D);
FUNCTIONS.WSAWaitForMultipleEvents = function (n, list, all, ms) { this.net?.pull(); return waitMany.call(this, n, list, all, ms); };
for (const name of [...SYSTEM_WAITS, ...NETWORK_WAITS, ...GRAPHICS_WAITS]) WAITS.add(name);
WAITS.add('RaiseException');

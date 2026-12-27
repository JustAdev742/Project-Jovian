// The part of Windows that a program sees: its memory, files, clock, windows and messages. Written from Microsoft's public
// documentation. A function that is not here stops the program with its name, so it is always clear what is missing.
import { THREAD } from './decode.mjs';

const PROCESS = THREAD + 0x1000, GB4 = 4294967296;
const OUT = 0x14, ERR = 0x18, IN = 0x10; // the three standard handles
const NOT_FOUND = 2, NO_MODULE = 126, NO_FUNCTION = 127, BAD_HANDLE = 6, BAD_ARGUMENT = 87, TOO_SMALL = 122, NO_MORE = 18;
const WM = { CREATE: 1, DESTROY: 2, SIZE: 5, SETFOCUS: 7, KILLFOCUS: 8, PAINT: 0xf, CLOSE: 0x10, QUIT: 0x12, ERASE: 0x14, NCCREATE: 0x81, INPUT: 0xff, KEYDOWN: 0x100, KEYUP: 0x101, CHAR: 0x102, TIMER: 0x113, MOVE: 0x200, WHEEL: 0x20a };
const latin = new TextDecoder('windows-1252'), utf8 = new TextDecoder(), TO_LATIN = new Map(Array.from({ length: 256 }, (_, k) => [latin.decode(new Uint8Array([k])), k]));

export class Exit extends Error { constructor(code) { super('the program ended with ' + code); this.code = code; } }

// Files the program can see, by their full path in small letters. What it writes stays here until the page saves it.
export class Disk {
  constructor() { this.files = new Map(); }
  add(path, size, read) { this.files.set(path.toLowerCase(), { path, size, read }); } // read(from, bytes to fill) -> how many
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
export class Windows {
  constructor(machine, host) {
    this.m = machine; this.host = host; this.disk = host.disk ?? new Disk();
    this.home = 'C:\\nova'; this.handles = new Map(); this.free = 0x100; this.locals = [null]; this.known = new Map(); this.modules = new Map();
    this.pools = new Map(); this.sizes = new Map(); this.regions = new Map(); this.spare = []; this.variables = new Map([['SystemRoot', 'C:\\Windows'], ['TEMP', 'C:\\nova\\temp']]);
    this.classes = new Map(); this.windows = new Map(); this.queue = []; this.timers = new Map(); this.keys = new Uint8Array(256); this.pointer = [0, 0]; this.moves = new Map(); this.used = new Map();
    this.libraries = new Map(); this.unstarted = []; // DLLs from the program's own folder
    this.began = performance.now();
  }

  // ---- memory, seen from the program's side
  u8(p) { return this.m.view.getUint8(p); }
  u16(p) { return this.m.view.getUint16(p, true); }
  u32(p) { return this.m.view.getUint32(p, true); }
  i32(p) { return this.m.view.getInt32(p, true); }
  u64(p) { return Number(this.m.view.getBigUint64(p, true)); }
  set16(p, v) { this.m.view.setUint16(p, v, true); }
  set32(p, v) { this.m.view.setUint32(p, v, true); }
  set64(p, v) { this.m.view.setBigInt64(p, BigInt(v), true); }
  wide(p, n = -1) { let s = ''; if (!p) return s; for (let k = 0; n < 0 || k < n; k++) { const c = this.u16(p + k * 2); if (!c && n < 0) break; s += String.fromCharCode(c); } return s; }
  narrow(p, n = -1) { if (!p) return ''; if (n < 0) for (n = 0; this.u8(p + n); n++); return latin.decode(this.m.bytes.slice(p, p + n)); }
  putWide(p, s, end = true) { for (let k = 0; k < s.length; k++) this.set16(p + k * 2, s.charCodeAt(k)); if (end) this.set16(p + s.length * 2, 0); }
  putNarrow(p, s) { const b = this.toBytes(s, 1252); this.m.bytes.set(b, p); this.m.bytes[p + b.length] = 0; }
  toBytes(s, page) { return page === 65001 ? new TextEncoder().encode(s) : Uint8Array.from([...s], (c) => TO_LATIN.get(c) ?? 63); }
  zero(p, n) { this.m.bytes.fill(0, p, p + n); }

  // ---- what a function was called with, past the first four; and the exact bits where they matter
  at(n) { return Number(this.m.regs[4]) + 8 + n * 8; }
  arg(n) { return this.i32(this.at(n)); }
  ptr(n) { return Number(this.m.view.getBigInt64(this.at(n), true)); }
  raw(n) { return n < 4 ? this.m.regs[[1, 2, 8, 9][n]] : this.m.view.getBigInt64(this.at(n), true); }
  fail(code, result = 0) { this.set32(THREAD + 0x68, code); return result; }

  // ---- blocks of memory. Sizes are rounded up so that a freed block fits the next one of about its size.
  roomy(n) { if (n <= 1024) return Math.max(16, (n + 15) & ~15); const step = 2 ** (Math.floor(Math.log2(n - 1)) - 2); return Math.ceil(n / step) * step; }
  allocate(n, clear) {
    const size = this.roomy(n), pool = this.pools.get(size);
    let p = pool?.pop();
    if (p === undefined) {
      if (size > 65536) p = this.m.reserve(size); else {
        if (!(this.fresh + size <= this.limit)) { this.fresh = this.m.reserve(1 << 20); this.limit = this.fresh + (1 << 20); }
        p = this.fresh; this.fresh += size;
      }
    } else if (clear) this.zero(p, size);
    this.sizes.set(p, [n, size]);
    return p;
  }
  release(p) { const s = this.sizes.get(p); if (!s) return false; this.sizes.delete(p); const pool = this.pools.get(s[1]); if (pool) pool.push(p); else this.pools.set(s[1], [p]); return true; }

  handle(what) { const h = this.free; this.free += 4; this.handles.set(h, what); return h; }
  path(p) { p = p.replace(/\//g, '\\').replace(/^\\\\\?\\/, ''); if (!/^[a-z]:/i.test(p)) p = p.startsWith('\\') ? 'C:' + p : this.home + '\\' + p; const out = []; for (const part of p.split('\\')) if (part === '..') out.pop(); else if (part && part !== '.') out.push(part); return out.join('\\'); }
  time() { return (BigInt(Date.now()) + 11644473600000n) * 10000n; }

  // ---- finding functions by name
  find(dll, name) {
    const own = this.library(dll)?.names[name];
    if (typeof own === 'number') return own;
    if (own) { const cut = own.lastIndexOf('.'); return this.find(own.slice(0, cut), own.slice(cut + 1)); }
    const id = dll.toLowerCase().replace(/\.dll$/, '') + '!' + name;
    let a = this.known.get(id);
    if (a === undefined) {
      const call = FUNCTIONS[name], count = { calls: 0 };
      this.used.set(name, count);
      a = this.m.host(call ? (m, ...v) => { count.calls++; return call.call(this, Number(v[0]), Number(v[1]), Number(v[2]), Number(v[3])) ?? 0; } : () => { throw new Error(`a Windows function this layer does not have yet: ${name} (${dll})`); });
      this.known.set(id, a);
    }
    return a;
  }
  // A DLL that came with the program. Windows' own are never loaded, also where a program brings a copy: they talk to
  // the real Windows underneath. The C runtime is an ordinary DLL behind a dozen names.
  library(name) {
    let id = name.toLowerCase().replace(/^.*\\/, '').replace(/\.dll$/, '');
    if (id.startsWith('api-ms-win-crt-')) id = 'ucrtbase';
    if (this.libraries.has(id)) return this.libraries.get(id);
    const f = /^(api-ms-|ext-ms-)/.test(id) || SYSTEM.test(id) ? null : this.disk.files.get(`${this.home}\\${id}.dll`.toLowerCase());
    if (!f) return null;
    const file = new Uint8Array(f.size), lib = { path: f.path, names: {} }; f.read(0, file);
    this.libraries.set(id, lib); // before its own needs are looked up: two may need each other
    Object.assign(lib, this.m.load(file, (dll, n) => this.find(dll, n)));
    this.unstarted.push(lib); return lib;
  }
  start() { // lets the DLLs that were just loaded get ready, the ones others need first
    for (let lib; (lib = this.unstarted.shift());) { this.own(lib); if (lib.entry !== lib.base && !Number(BigInt.asIntN(32, this.m.call(lib.entry, lib.base, 1, 1)))) throw new Error('a DLL would not start: ' + lib.path); }
  }
  own({ tls }) { // the memory a thread has to itself, one block for each file that asks for one
    if (!tls) return;
    const n = tls.to - tls.from, block = this.allocate(n + tls.zeroes + 16, true), k = this.blocks++;
    this.m.bytes.copyWithin(block, tls.from, tls.to); this.set32(tls.index, k); this.set64(this.list + k * 8, block);
  }
  // What kind of error a C++ program throws: the name of its type, and its message if it is one of the standard ones.
  thrown(code, list) {
    if (code !== 0xe06d7363) return '0x' + code.toString(16);
    const what = this.u64(list + 8), base = this.u64(list + 24), kinds = base + this.u32(this.u64(list + 16) + 12), names = [];
    for (let k = 0; k < Math.min(this.u32(kinds), 8); k++) names.push(this.narrow(base + this.u32(base + this.u32(kinds + 4 + k * 4) + 4) + 16).replace(/^\.\?A[VU]|@+$/g, '').split('@').filter(Boolean).reverse().join('::'));
    const text = names.includes('std::exception') ? this.narrow(this.u64(what + 8)) : '';
    return names[0] + (text ? ': ' + text : '');
  }
  module(name) {
    const lib = this.library(name); if (lib) { this.start(); return lib.base; }
    const id = name.toLowerCase().replace(/^.*\\/, '').replace(/\.dll$/, '');
    if (!SYSTEM.test(id)) return 0;
    if (!this.modules.has(id)) this.modules.set(id, 0x7f000000 + this.modules.size * 0x10000);
    return this.modules.get(id);
  }

  // ---- running a program: file is its bytes. Returns the number it ends with.
  run(file, { name = 'program.exe', args = '' } = {}) {
    const m = this.m, exe = this.exe = m.load(file, (dll, f) => this.find(dll, f));
    this.file = this.home + '\\' + name; this.line = `"${this.file}"` + (args ? ' ' + args : '');
    const size = Math.max(1 << 20, exe.stack), low = m.reserve(size + 65536);
    m.stack = low + size;
    this.set64(THREAD + 8, low + size + 4096); this.set64(THREAD + 0x10, low); this.set64(THREAD + 0x30, THREAD);
    this.set64(THREAD + 0x40, 4); this.set64(THREAD + 0x48, 8); this.set64(THREAD + 0x60, PROCESS); this.set64(PROCESS + 0x10, exe.base);
    this.list = this.allocate(8 * 64, true); this.blocks = 0; this.set64(THREAD + 0x58, this.list); this.own(exe);
    try {
      this.start();
      if (exe.tls?.calls) for (let p = exe.tls.calls, f; (f = this.u64(p)); p += 8) m.call(f, exe.base, 1, 0);
      return Number(BigInt.asIntN(32, m.call(exe.entry, PROCESS)));
    } catch (e) { if (e instanceof Exit) return e.code; throw e; }
  }

  // ---- windows and messages
  send(w, message, a = 0, b = 0) { return this.m.call(w.proc, w.id, message, a, b); }
  post(w, message, a = 0, b = 0, more) { this.queue.push({ w: w?.id ?? 0, message, a, b, more, time: performance.now() - this.began }); }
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
        { const last = this.queue.at(-1); if (last?.message === WM.MOVE) last.b = this.spot(e.x, e.y); else this.post(w, WM.MOVE, this.held(), this.spot(e.x, e.y)); } break;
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
  // The next message, or null after waiting that long. Infinity: until there is one.
  next(wait, only = 0) {
    for (const until = performance.now() + wait; ;) {
      for (let e; (e = this.host.screen?.next(0));) this.happened(e);
      const n = this.queue.findIndex((q) => !only || q.w === only);
      if (n >= 0) return this.queue.splice(n, 1)[0];
      if (this.ended !== undefined) { const code = this.ended; this.ended = undefined; return { w: 0, message: WM.QUIT, a: code, b: 0, time: 0 }; }
      const now = performance.now();
      for (const w of this.windows.values()) if (w.stale && w.shown) return { w: w.id, message: WM.PAINT, a: 0, b: 0, time: now - this.began };
      let soon = until;
      for (const [id, t] of this.timers) { if (t.next <= now) { t.next = now + t.every; return { w: t.w, message: WM.TIMER, a: id, b: t.call, time: now - this.began }; } soon = Math.min(soon, t.next); }
      if (now >= until) return null;
      if (!this.host.screen) throw new Error('the program waits for something that cannot happen here');
      const e = this.host.screen.next(soon - now); if (e) this.happened(e);
    }
  }
  tell(p, q) { this.set64(p, q.w); this.set32(p + 8, q.message); this.set64(p + 16, q.a); this.set64(p + 24, q.b); this.set32(p + 32, q.time >>> 0); this.set32(p + 36, this.pointer[0]); this.set32(p + 40, this.pointer[1]); this.last = q; }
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

const SYSTEM = /^(kernel32|kernelbase|user32|gdi32|ntdll|advapi32|winmm|shell32|ole32|oleaut32|ws2_32|shlwapi|version|psapi|dbghelp|msvcrt|x3daudio1_7|xapofx1_5|xaudio2_7|xinput1_3)$/; // sound and controllers too: those are for the page to do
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
function wait(h, ms) {
  const o = this.handles.get(h); if (!o) return this.fail(BAD_HANDLE, 0xffffffff);
  if (o.set === undefined || o.set) { if (o.auto) o.set = false; return 0; }
  if (ms === 0xffffffff || ms < 0) throw new Error('the program waits for another thread, and threads are not here yet');
  this.host.wait(ms); return 258;
}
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
function make(name, title, style, x, y, width, height, parent, instance, param) {
  const c = this.classes.get(name); if (!c) return this.fail(1407);
  const usual = -2147483648, w = { id: 0, proc: c.proc, data: new Map(), style, title, shown: false, stale: true };
  if (width === usual) { width = 976; height = 579; }
  const framed = style & 0x00c00000; w.width = Math.max(1, width - (framed ? 16 : 0)); w.height = Math.max(1, height - (framed ? 39 : 0));
  w.id = this.handle({ window: w }); this.windows.set(w.id, w); this.focus ??= w;
  const p = this.allocate(80, true); // what the window's own function is told about it
  this.set64(p, param); this.set64(p + 8, instance); this.set32(p + 32, height); this.set32(p + 36, width); this.set32(p + 48, style);
  this.host.screen?.open(title, w.width, w.height);
  if (!this.send(w, WM.NCCREATE, 0, p) || this.send(w, WM.CREATE, 0, p) === -1n) { this.windows.delete(w.id); return 0; }
  this.release(p); return w.id;
}
const register = (text, proc, name) => function (p) { const n = this.u64(p + name), id = this.free; const s = n < 65536 ? n : text.call(this, n).toLowerCase(); this.free += 4; const c = { proc: this.u64(p + proc) }; this.classes.set(s, c); this.classes.set(id, c); return id; };
const className = (text, p) => (p < 65536 ? p : text(p).toLowerCase());

const FUNCTIONS = {
  // ---- the program itself
  ExitProcess(code) { throw new Exit(code | 0); }, TerminateProcess(h, code) { throw new Exit(code | 0); },
  GetCurrentProcess: () => -1, GetCurrentThread: () => -2, GetCurrentProcessId: () => 4, GetCurrentThreadId: () => 8,
  GetLastError() { return this.u32(THREAD + 0x68); }, SetLastError(code) { this.set32(THREAD + 0x68, code >>> 0); },
  GetStartupInfoW(p) { this.zero(p, 104); this.set32(p, 104); }, IsDebuggerPresent: nothing, OutputDebugStringW: nothing, OutputDebugStringA: nothing, SetErrorMode: nothing,
  IsProcessorFeaturePresent: (n) => (n === 2 || n === 6 || n === 10 || n === 12 ? 1 : 0),
  GetCommandLineW() { if (!this.lineW) { this.lineW = this.allocate(this.line.length * 2 + 2); this.putWide(this.lineW, this.line); } return this.lineW; },
  GetCommandLineA() { if (!this.lineA) { this.lineA = this.allocate(this.line.length + 1); this.putNarrow(this.lineA, this.line); } return this.lineA; },
  GetEnvironmentStringsW() { const s = [...this.variables].map(([k, v]) => `${k}=${v}\0`).join('') + '\0', p = this.allocate(s.length * 2 + 2); this.putWide(p, s); return p; },
  FreeEnvironmentStringsW(p) { this.release(p); return TRUE; },
  GetEnvironmentVariableW(name, to, room) { const v = this.variables.get(this.wide(name)); if (v === undefined) return this.fail(203); if (v.length >= room) return v.length + 1; this.putWide(to, v); return v.length; },
  SetEnvironmentVariableW(name, value) { if (value) this.variables.set(this.wide(name), this.wide(value)); else this.variables.delete(this.wide(name)); return TRUE; },
  ...both('GetModuleHandle', function (text, p) { if (!p) return this.exe.base; return this.module(text(p)) || this.fail(NO_MODULE); }),
  GetModuleHandleExW(flags, p, to) { const a = flags & 4 ? [...this.libraries.values()].find((l) => p >= l.base && p < l.base + l.size)?.base ?? this.exe.base : p ? this.module(this.wide(p)) : this.exe.base; this.set64(to, a); return a ? TRUE : this.fail(NO_MODULE); },
  GetModuleFileNameW(h, to, room) { const s = ([...this.libraries.values()].find((l) => l.base === h)?.path ?? this.file).slice(0, room - 1); this.putWide(to, s); return s.length; },
  GetModuleFileNameA(h, to, room) { const s = this.file.slice(0, room - 1); this.putNarrow(to, s); return s.length; },
  ...both('LoadLibrary', function (text, p) { return this.module(text(p)) || this.fail(NO_MODULE); }), ...both('LoadLibraryEx', function (text, p) { return this.module(text(p)) || this.fail(NO_MODULE); }), FreeLibrary: yes,
  GetProcAddress(h, name) {
    const s = name < 65536 ? '#' + name : this.narrow(name), lib = [...this.libraries].find(([, l]) => l.base === h);
    if (lib) return lib[1].names[s] !== undefined ? this.find(lib[0], s) : this.fail(NO_FUNCTION);
    return Object.hasOwn(FUNCTIONS, s) ? this.find('kernel32', s) : this.fail(NO_FUNCTION);
  },
  DisableThreadLibraryCalls: yes, SetDllDirectoryW: yes, AreFileApisANSI: yes, SetConsoleCtrlHandler: yes, SetThreadErrorMode: yes, SetHandleInformation: yes,
  SetCriticalSectionSpinCount: nothing, AddVectoredExceptionHandler: () => 0x50, RemoveVectoredExceptionHandler: yes, HeapQueryInformation(h, what, to, n) { if (what || n < 4) return this.fail(TOO_SMALL); this.set32(to, 2); return TRUE; },
  GetVersion: () => 0x23f00206, GetVersionExW(p) { this.set32(p + 4, 6); this.set32(p + 8, 2); this.set32(p + 12, 9200); this.set32(p + 16, 2); this.set16(p + 20, 0); return TRUE; }, // what Windows 10 says to programs that do not know it
  GetVersionExA(p) { return FUNCTIONS.GetVersionExW.call(this, p); },
  GetStartupInfoA(p) { FUNCTIONS.GetStartupInfoW.call(this, p); }, GetEnvironmentStrings() { const s = [...this.variables].map(([k, v]) => `${k}=${v}\0`).join('') + '\0', p = this.allocate(s.length + 1); this.putNarrow(p, s); return p; }, FreeEnvironmentStringsA(p) { this.release(p); return TRUE; },
  GetEnvironmentVariableA(name, to, room) { const v = this.variables.get(this.narrow(name)); if (v === undefined) return this.fail(203); if (v.length >= room) return v.length + 1; this.putNarrow(to, v); return v.length; },
  FlsGetValue2(n) { return this.locals[n] ?? 0; }, SetHandleCount: (n) => n, GetSystemDirectoryA(to, room) { const s = 'C:\\Windows\\System32'; if (room > s.length) this.putNarrow(to, s); return s.length; },
  GetSystemWindowsDirectoryW(to, room) { if (room > 10) this.putWide(to, 'C:\\Windows'); return 10; }, GetWindowsDirectoryW(to, room) { return FUNCTIONS.GetSystemWindowsDirectoryW.call(this, to, room); },
  LCMapStringA(locale, flags, from, n) { const t = this.narrow(from, n | 0) + ((n | 0) < 0 ? '\0' : ''), to = this.ptr(4), room = this.arg(5), b = this.toBytes(flags & 0x200 ? t.toUpperCase() : flags & 0x100 ? t.toLowerCase() : t, 1252); if (!room) return b.length; if (b.length > room) return this.fail(TOO_SMALL); this.m.bytes.set(b, to); return b.length; },
  RtlCaptureContext(p) { this.zero(p, 1232); }, CoInitialize: nothing, CoInitializeEx: nothing, CoUninitialize: nothing, CoTaskMemAlloc(n) { return this.allocate(n); }, CoTaskMemFree(p) { if (p) this.release(p); },
  K32GetProcessMemoryInfo(h, p, n) { const used = this.m.top; this.zero(p + 4, n - 4); this.set32(p, n); for (const at of [8, 16, 56, 64]) if (at + 8 <= n) this.set64(p + at, used); return TRUE; },
  GetProcessTimes(h, began, ended, inside) { for (const p of [began, ended, inside, this.ptr(4)]) if (p) this.set64(p, 0); return TRUE; }, GetProcessHandleCount(h, p) { this.set32(p, this.handles.size); return TRUE; },
  GlobalMemoryStatus(p) { this.zero(p, 56); this.set32(p, 56); this.set32(p + 4, 25); [4, 3, 4, 3, 4, 3].forEach((gb, k) => this.set64(p + 8 + k * 8, gb * 2 ** 30)); },
  GetExitCodeProcess(h, p) { this.set32(p, 259); return TRUE; }, GetExitCodeThread(h, p) { this.set32(p, 259); return TRUE; }, SetProcessShutdownParameters: yes, SetPriorityClass: yes, GetPriorityClass: () => 0x20,
  GetSystemDefaultLCID: () => 1033, GetThreadLocale: () => 1033, GetUserGeoID: () => 244, GetUserDefaultLocaleName(to, room) { if (room < 6) return this.fail(TOO_SMALL); this.putWide(to, 'en-US'); return 6; }, GetUserPreferredUILanguages() { return this.fail(BAD_ARGUMENT); },
  FormatMessageW(flags, from, code, language) { const s = `Windows error ${code}`, to = this.ptr(4); if (flags & 0x100) { const p = this.allocate(s.length * 2 + 2); this.putWide(p, s); this.set64(to, p); } else { if (this.arg(5) <= s.length) return this.fail(TOO_SMALL); this.putWide(to, s); } return s.length; },
  GetConsoleWindow: nothing, AllocConsole: nothing, FreeConsole: yes, AttachConsole: nothing, GetConsoleScreenBufferInfo() { return this.fail(BAD_HANDLE); },
  CoCreateGuid(p) { const b = crypto.getRandomValues(new Uint8Array(16)); b[7] = (b[7] & 15) | 0x40; b[8] = (b[8] & 63) | 0x80; this.m.bytes.set(b, p); return 0; }, OleInitialize: nothing, OleUninitialize: nothing, CoCreateInstance: () => 0x80040154, CoSetProxyBlanket: nothing,
  StringFromGUID2(p, to, room) { if (room < 39) return 0; const x = (v, n) => v.toString(16).toUpperCase().padStart(n, '0'), b = (k) => x(this.u8(p + k), 2); this.putWide(to, `{${x(this.u32(p), 8)}-${x(this.u16(p + 4), 4)}-${x(this.u16(p + 6), 4)}-${b(8)}${b(9)}-${[10, 11, 12, 13, 14, 15].map(b).join('')}}`); return 39; },
  BCryptGenRandom(h, to, n) { for (let k = 0; k < n; k += 65536) crypto.getRandomValues(this.m.bytes.subarray(to + k, to + Math.min(n, k + 65536))); return 0; }, SystemFunction036(to, n) { FUNCTIONS.BCryptGenRandom.call(this, 0, to, n); return 1; },
  VerSetConditionMask() { return this.raw(0) | (BigInt(this.arg(2) & 7) << BigInt(3 * Math.max(0, Math.log2(Number(this.raw(1)) || 1)))); }, VerifyVersionInfoW: yes, VerifyVersionInfoA: yes,
  GetProcessAffinityMask(h, own, all) { this.set64(own, 1); this.set64(all, 1); return TRUE; }, SetProcessAffinityMask: yes, SetThreadAffinityMask: yes, GetThreadPriority: nothing,
  GetLogicalProcessorInformation(p, size) { if (this.u32(size) < 32) { this.set32(size, 32); return this.fail(TOO_SMALL); } this.zero(p, 32); this.set64(p, 1); this.set32(size, 32); return TRUE; }, // one processor
  DuplicateHandle(from, h) { this.set64(this.ptr(3), h); return TRUE; },
  // The registry is empty: programs use what they do without it.
  RegOpenKeyExW: () => NOT_FOUND, RegOpenKeyExA: () => NOT_FOUND, RegGetValueW: () => NOT_FOUND, RegQueryValueExW: () => NOT_FOUND, RegQueryValueExA: () => NOT_FOUND, RegCloseKey: nothing,
  EncodePointer() { return this.raw(0); }, DecodePointer() { return this.raw(0); },
  SetUnhandledExceptionFilter: nothing, UnhandledExceptionFilter: yes,
  RtlPcToFileHeader(p, to) { const f = [this.exe, ...this.libraries.values()].find((l) => p >= l.base && p < l.base + l.size)?.base ?? 0; this.set64(to, f); return f; },
  RaiseException(code, flags, n, list) { throw new Error(`the program reported an error of its own (${this.thrown(code >>> 0, list)}), and handling those is not here yet`); },
  GetSystemInfo(p) { this.zero(p, 48); this.set16(p, 9); this.set32(p + 4, 4096); this.set64(p + 8, 65536); this.set64(p + 16, 0x7ffeffff); this.set64(p + 24, 1); this.set32(p + 32, 1); this.set32(p + 36, 8664); this.set32(p + 40, 65536); },
  GetNativeSystemInfo(p) { FUNCTIONS.GetSystemInfo.call(this, p); },
  GlobalMemoryStatusEx(p) { this.zero(p + 4, 60); this.set32(p + 4, 25); [4, 3, 4, 3, 4, 3].forEach((gb, k) => this.set64(p + 8 + k * 8, gb * 2 ** 30)); return TRUE; },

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
    const size = Math.ceil(n / 65536) * 65536, k = this.spare.findIndex((r) => r[1] === size);
    if (k >= 0) { const [q] = this.spare.splice(k, 1)[0]; this.zero(q, size); this.regions.set(q, size); return q; }
    const q = this.m.reserve(size); this.regions.set(q, size); return q;
  },
  VirtualFree(p, n, how) { if (how & 0x8000 && this.regions.has(p)) { this.spare.push([p, this.regions.get(p)]); this.regions.delete(p); } return TRUE; },
  VirtualProtect(p, n, how, old) { this.set32(old, 4); this.m.forget(p - (p % 4096), Math.ceil((p + n) / 4096) * 4096); return TRUE; },
  VirtualQuery(p, to, n) { this.zero(to, 48); this.set64(to, p - (p % 4096)); this.set64(to + 8, p - (p % 65536)); this.set32(to + 16, 4); this.set64(to + 24, 4096); this.set32(to + 32, 0x1000); this.set32(to + 36, 4); this.set32(to + 40, 0x20000); return 48; },

  // ---- one thread, so a lock is never in the way
  InitializeCriticalSection: nothing, InitializeCriticalSectionAndSpinCount: yes, InitializeCriticalSectionEx: yes, EnterCriticalSection: nothing, LeaveCriticalSection: nothing, TryEnterCriticalSection: yes, DeleteCriticalSection: nothing,
  InitializeSRWLock(p) { this.set64(p, 0); }, AcquireSRWLockExclusive: nothing, ReleaseSRWLockExclusive: nothing, AcquireSRWLockShared: nothing, ReleaseSRWLockShared: nothing, TryAcquireSRWLockExclusive: yes,
  InitializeConditionVariable(p) { this.set64(p, 0); }, WakeConditionVariable: nothing, WakeAllConditionVariable: nothing,
  ...both('CreateEvent', function (text, attributes, manual, set) { return this.handle({ set: !!set, auto: !manual }); }), SetEvent(h) { const e = this.handles.get(h); if (e) e.set = true; return TRUE; }, ResetEvent(h) { const e = this.handles.get(h); if (e) e.set = false; return TRUE; },
  ...both('CreateMutex', function () { this.fail(0); return this.handle({ set: true }); }), ReleaseMutex: yes, WaitForSingleObject(h, ms) { return wait.call(this, h, ms); }, WaitForSingleObjectEx(h, ms) { return wait.call(this, h, ms); },
  ...both('CreateSemaphore', function (text, attributes, count) { return this.handle({ set: count > 0 }); }), ReleaseSemaphore: yes,
  CreateThread() { throw new Error('the program starts a second thread, and threads are not here yet'); },
  Sleep(ms) { if (ms > 0) this.host.wait(ms); }, SleepEx(ms) { if (ms > 0) this.host.wait(ms); return 0; }, SwitchToThread: nothing, SetThreadPriority: yes,
  TlsAlloc() { this.locals.push(0n); return this.locals.length - 1; }, TlsGetValue(n) { this.fail(0); return this.locals[n] ?? 0; }, TlsSetValue(n) { this.locals[n] = this.raw(1); return TRUE; }, TlsFree(n) { this.locals[n] = 0n; return TRUE; },
  FlsAlloc() { this.locals.push(0n); return this.locals.length - 1; }, FlsGetValue(n) { this.fail(0); return this.locals[n] ?? 0; }, FlsSetValue(n) { this.locals[n] = this.raw(1); return TRUE; }, FlsFree(n) { this.locals[n] = 0n; return TRUE; },
  InitializeSListHead(p) { this.zero(p, 16); }, QueryDepthSList(p) { return this.u32(p); },
  InterlockedPushEntrySList(p, e) { const old = this.u64(p + 8); this.set64(e, old); this.set64(p + 8, e); this.set32(p, this.u32(p) + 1); return old; },
  InterlockedPopEntrySList(p) { const e = this.u64(p + 8); if (e) { this.set64(p + 8, this.u64(e)); this.set32(p, this.u32(p) - 1); } return e; }, InterlockedFlushSList(p) { const e = this.u64(p + 8); this.zero(p, 16); return e; },

  // ---- time
  QueryPerformanceFrequency(p) { this.set64(p, 10000000); return TRUE; }, QueryPerformanceCounter(p) { this.set64(p, Math.round((performance.now() + 1e6) * 10000)); return TRUE; },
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
  ReadFile(h, to, n, done) {
    const f = this.handles.get(h); n >>>= 0; let got = 0;
    if (h === IN) got = 0; else if (!f?.file) return this.fail(BAD_HANDLE); else { got = f.file.read(f.at, this.m.bytes.subarray(to, to + Math.min(n, Math.max(0, f.file.size - f.at)))); f.at += got; }
    if (done) this.set32(done, got); return TRUE;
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
  SetFileAttributesW: yes, SetFileTime: yes, GetDriveTypeW: () => 3, GetTempPathW(room, to) { const s = 'C:\\nova\\temp\\'; if (room > s.length) this.putWide(to, s); return s.length; },
  GetSystemDirectoryW(to, room) { const s = 'C:\\Windows\\System32'; if (room > s.length) this.putWide(to, s); return s.length; }, SetCurrentDirectoryW: yes,
  GetDiskFreeSpaceExW(name, a, b, c) { for (const p of [a, b, c]) if (p) this.set64(p, 2 ** 36); return TRUE; },
  GetFileSize(h, high) { const f = this.handles.get(h); if (!f?.file) return this.fail(BAD_HANDLE, 0xffffffff); if (high) this.set32(high, Math.floor(f.file.size / GB4)); return f.file.size >>> 0; },
  GetUserNameW(to, size) { this.putWide(to, 'Player'); this.set32(size, 7); return TRUE; }, GetComputerNameW(to, size) { this.putWide(to, 'NOVA'); this.set32(size, 4); return TRUE; },
  lstrlenA(p) { let n = 0; while (this.u8(p + n)) n++; return n; },
  GetCurrentDirectoryW(room, to) { if (room <= this.home.length) return this.home.length + 1; this.putWide(to, this.home); return this.home.length; },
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
  DestroyWindow(id) { const w = this.windows.get(id); if (!w) return this.fail(1400); this.send(w, WM.DESTROY); this.windows.delete(id); if (this.focus === w) this.focus = undefined; return TRUE; },
  ShowWindow(id, how) { const w = this.windows.get(id), was = w?.shown; if (w && how && !was) { w.shown = true; this.send(w, WM.SIZE, 0, this.spot(w.width, w.height)); this.send(w, WM.SETFOCUS); } return was ? 1 : 0; },
  UpdateWindow(id) { const w = this.windows.get(id); if (w?.stale) this.send(w, WM.PAINT); return TRUE; }, InvalidateRect(id) { const w = this.windows.get(id); if (w) w.stale = true; return TRUE; },
  GetMessageW(p, id) { const q = this.next(Infinity, id); this.tell(p, q); return q.message === WM.QUIT ? 0 : 1; }, PeekMessageW(p, id, low, high) { const q = this.next(0, id); if (!q) return 0; this.tell(p, q); if (!(this.arg(4) & 1)) this.queue.unshift(q); return 1; },
  GetMessageA(...a) { return FUNCTIONS.GetMessageW.apply(this, a); }, PeekMessageA(...a) { return FUNCTIONS.PeekMessageW.apply(this, a); },
  TranslateMessage(p) { const q = this.last; if (q?.message !== WM.KEYDOWN || !q.more) return 0; this.queue.unshift({ ...q, message: WM.CHAR, a: q.more, more: 0 }); return 1; },
  DispatchMessageW(p) { const id = this.u64(p), w = this.windows.get(id), message = this.u32(p + 8), a = this.m.view.getBigInt64(p + 16, true), b = this.m.view.getBigInt64(p + 24, true); if (message === WM.TIMER && b) return this.m.call(Number(b), id, message, a, 0); return w ? this.send(w, message, a, b) : 0; },
  DispatchMessageA(p) { return FUNCTIONS.DispatchMessageW.call(this, p); },
  PostQuitMessage(code) { this.ended = code | 0; }, PostMessageW(id, message) { this.post({ id }, message, this.raw(2), this.raw(3)); return TRUE; }, SendMessageW(id, message) { const w = this.windows.get(id); return w ? this.send(w, message, this.raw(2), this.raw(3)) : 0; },
  SetTimer(id, n, every, call) { this.timers.set(n || 1, { w: id, every, call, next: performance.now() + every }); return n || 1; }, KillTimer(id, n) { this.timers.delete(n); return TRUE; },
  GetClientRect(id, p) { const w = this.windows.get(id); if (!w) return this.fail(1400); this.rect(p, 0, 0, w.width, w.height); return TRUE; }, GetWindowRect(id, p) { return FUNCTIONS.GetClientRect.call(this, id, p); },
  AdjustWindowRect(p, style) { if (style & 0x00c00000) this.rect(p, this.i32(p) - 8, this.i32(p + 4) - 31, this.i32(p + 8) + 8, this.i32(p + 12) + 8); return TRUE; }, AdjustWindowRectEx(p, style) { return FUNCTIONS.AdjustWindowRect.call(this, p, style); },
  ...both('SetWindowText', function (text, id, p) { this.host.screen?.title(text(p)); return TRUE; }), ...both('MessageBox', function (text, id, body, title) { this.host.print(`[${text(title)}] ${text(body)}\n`); return 1; }),
  SetWindowLongPtrW(id, n) { const d = this.windows.get(id)?.data, old = d?.get(n) ?? 0n; d?.set(n, this.raw(2)); return old; }, GetWindowLongPtrW(id, n) { return this.windows.get(id)?.data.get(n) ?? 0; },
  LoadCursorW: () => 0x20, LoadIconW: () => 0x24, SetCursor: () => 0x20, SetCapture: nothing, ReleaseCapture: yes, ShowCursor(on) { this.cursor = (this.cursor ?? 0) + (on ? 1 : -1); this.host.screen?.hold(this.cursor < 0); return this.cursor; }, ClipCursor: yes, SetCursorPos: yes, GetCursorPos(p) { this.set32(p, this.pointer[0]); this.set32(p + 4, this.pointer[1]); return TRUE; }, ScreenToClient: yes, ClientToScreen: yes,
  GetSystemMetrics: (n) => ({ 0: 1920, 1: 1080, 5: 1, 6: 1, 7: 8, 8: 8, 4: 23 })[n] ?? 0, GetForegroundWindow() { return this.focus?.id ?? 0; }, GetFocus() { return this.focus?.id ?? 0; }, SetFocus(id) { return id; }, GetActiveWindow() { return this.focus?.id ?? 0; }, SetForegroundWindow: yes,
  GetKeyState(n) { const k = this.keys[n & 255]; return (k & 0x80 ? 0xff80 : 0) | (k & 1); }, GetAsyncKeyState(n) { for (let e; (e = this.host.screen?.next(0));) this.happened(e); return this.keys[n & 255] & 0x80 ? 0x8000 : 0; },
  RegisterRawInputDevices(p, n) { for (let k = 0; k < n; k++) this.moves.set(this.u16(p + k * 16 + 2), true); return TRUE; },
  GetRawInputData(h, what, to, size) {
    const d = this.handles.get(h)?.data; if (!d) return this.fail(BAD_HANDLE, -1); const mouse = d.key === undefined, n = what === 0x10000005 ? 24 : mouse ? 48 : 40;
    if (!to) { this.set32(size, n); return 0; } if (this.u32(size) < n) return this.fail(TOO_SMALL, -1);
    this.zero(to, n); this.set32(to, mouse ? 0 : 1); this.set32(to + 4, mouse ? 48 : 40); this.set64(to + 8, 0x10001);
    if (n > 24) { if (mouse) { this.set16(to + 28, d.buttons); this.set32(to + 36, d.dx); this.set32(to + 40, d.dy); } else { this.set16(to + 24, d.scan & 0xff); this.set16(to + 26, (d.press ? 0 : 1) | (d.scan & 0x100 ? 2 : 0)); this.set16(to + 30, d.key); this.set32(to + 32, d.press ? WM.KEYDOWN : WM.KEYUP); } } return n;
  },

  // ---- drawing
  GetDC: (id) => id || 1, ReleaseDC: yes, GetStockObject: (n) => 0x30 + n, CreateSolidBrush: () => 0x40, DeleteObject: yes, FillRect: yes,
  BeginPaint(id, p) { const w = this.windows.get(id); this.zero(p, 72); this.set64(p, id); if (w) { w.stale = false; this.rect(p + 12, 0, 0, w.width, w.height); } return id; }, EndPaint: yes,
  StretchDIBits(dc, x, y, width) {
    const height = this.arg(4), across = this.arg(7), down = this.arg(8);
    this.picture(this.windows.get(dc), across, down, this.ptr(9), this.ptr(10), this.arg(5), this.arg(6)); return height; // the page stretches it to the window
  },
};

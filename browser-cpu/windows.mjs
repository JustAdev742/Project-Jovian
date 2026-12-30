// The part of Windows that a program sees: its memory, files, clock, windows and messages. Written from Microsoft's public
// documentation. A function that is not here stops the program with its name, so it is always clear what is missing.
import { JUMPS } from './jumps.mjs';
import { free, litter } from './tidy.mjs';
import { turns } from './turns.mjs';
import { CELL, CORE, COUNT, LEFT, MANY, PROCESS, Stop, now } from './core.mjs';
import { CALL, Common, doze, FIRST, KIND, LATER, LIFE, THING, THINGS, USE } from './common.mjs';
import { THREAD, OWN, OWNS } from './decode.mjs';
import { Modules } from './modules.mjs';
import { PAUSES } from './machine.mjs';
import { FAULT, ODD, REGS, XMMS } from './translate.mjs';
import { BEGAN, Ended, KEPT, TURN, Threads, after } from './threads.mjs';
import { F64, I32 } from './wasm.mjs';
import { MORE, ORDINALS, SCREEN, SYSTEM_WAITS, frame } from './system.mjs';
import { NETWORK, NETWORK_WAITS } from './network.mjs';
import { DRAWING } from './drawing.mjs';
import { METHODS, OBJECTS, at, back } from './objects.mjs';
import { Desk } from './mixer.mjs';
import { SOUND, SOUNDS } from './sound.mjs';
import { DIRECT3D, GRAPHICS_WAITS, bridge } from './direct3d.mjs';

const dllName = (name) => name.toLowerCase().replace(/^.*[\\/]/, '').replace(/\.dll$/, '');
const HARMLESS = new Set([0x406d1388, 0x40010006, 0x4001000a]); // these only tell a debugger something: the name of a thread, a line of text
const SHARED = 0x7ffe0000, ENDS = 2, GB4 = 4294967296, LAST = GB4 - 65536; // LAST: where the memory that a program can have ends
const OUT = 0x14, ERR = 0x18, IN = 0x10; // the three standard handles
const NOT_FOUND = 2, NO_MODULE = 126, NO_FUNCTION = 127, BAD_HANDLE = 6, BAD_ARGUMENT = 87, TOO_SMALL = 122, NO_MORE = 18;
const WM = { CREATE: 1, DESTROY: 2, SIZE: 5, ACTIVATE: 6, ACTIVATEAPP: 0x1c, SETFOCUS: 7, KILLFOCUS: 8, PAINT: 0xf, CLOSE: 0x10, QUIT: 0x12, ERASE: 0x14, NCCREATE: 0x81, INPUT: 0xff, KEYDOWN: 0x100, KEYUP: 0x101, CHAR: 0x102, TIMER: 0x113, MOVE: 0x200, WHEEL: 0x20a };
const latin = new TextDecoder('windows-1252'), utf8 = new TextDecoder(), TO_LATIN = new Map(Array.from({ length: 256 }, (_, k) => [latin.decode(new Uint8Array([k])), k]));

// What a function answers that is not here: that it did not work, in the way its part of Windows says so. A program is ready
// for that, because some of these are missing on real PCs as well. -> [the answer, what GetLastError gives]
const HRESULTS = /^(ole32|oleaut32|combase|d3d.*|dxgi|dxcore|dwmapi|uxtheme|propsys|shcore|xaudio.*|x3daudio.*|xapofx.*|mf.*|mmdevapi|dsound|dinput8?|windowscodecs|dwrite|d2d1|dcomp|urlmon|api-ms-win-core-(com|winrt).*|api-ms-win-shcore.*)$/, NO_CODE = /^(Sys|CoTaskMem|OpenTheme|Direct3DCreate9$|D3DPERF|DllMain)/;
export function absent(name, dll) {
  const id = dllName(dll); if (name.includes('::')) return [0x80004001, 0];
  if (/^(Nt|Zw|Rtl)[A-Z]/.test(name) || /^(ntdll|bcrypt|ncrypt)$/.test(id)) return [0xc0000002, 0];
  if (/^(ws2_32|wsock32|mswsock)$/.test(id)) return [/^(gethost|getserv|getproto|inet_ntoa|WSACreateEvent)/.test(name) ? 0 : -1, 10045];
  if (/^Reg[A-Z]/.test(name)) return [NOT_FOUND, 0]; if (/^xinput/.test(id)) return [1167, 0]; if (id === 'iphlpapi') return [50, 0]; // not found, no controller, not supported
  if (id === 'winmm') return [/Num(Devs|Devices)|^time/.test(name) ? 0 : 6, 0]; // no such device
  if ((HRESULTS.test(id) && !NO_CODE.test(name)) || (id === 'shell32' && /^SH[A-Z]/.test(name))) return [0x80004001, 0];
  return [/^(CreateFile[2AWT]|FindFirst|CreateNamedPipe|CreateToolhelp|CreateMailslot|SetupDiGetClassDevs|DialogBox)/.test(name) ? -1 : 0, 120];
}
const ends = (e) => e instanceof Stop || e instanceof Exit || e instanceof Ended || e instanceof WebAssembly.RuntimeError || /call stack/.test(e?.message); // these are about the program, not about one function
const NEEDED = /Render|RHI|TaskGraph|Pool|Loading|Main/i; // threads that a game cannot do without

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

// With several cores (see core.mjs) the first one is home to the windows, files, the network and whatever else is kept in
// here. A function that needs none of that runs on the core that called it (HERE), one that draws on the core with the
// graphics card, and everything else is sent home, see remote().
// host.missing(kind, text): is told once of each thing that is not here or went wrong, and the program goes on without it.
// Without that function everything of the kind stops the program, which is what the tests want.
// host: { print(text), wait(milliseconds, bell), disk, screen, bells } ; screen: { open, title, frame, next(milliseconds, bell), hold }
export class Windows {
  constructor(machine, host) {
    if (host.size) [SCREEN[0], SCREEN[1]] = host.size;
    this.m = machine; this.host = host; this.disk = host.disk ?? new Disk();
    this.common = new Common(machine, host.bells); this.home = this.cwd = 'C:\\nova'; this.near = []; this.extra = ''; this.handles = new Map(); this.free = LATER + CORE * 0x1000000; this.homes = []; this.names = new Map(); this.sent = new Set(); this.known = new Map(); this.modules = new Modules(this, PROCESS); this.functions = FUNCTIONS;
    this.variables = new Map([['SystemRoot', 'C:\\Windows'], ['TEMP', 'C:\\nova\\temp']]);
    this.classes = new Map(); this.windows = new Map(); this.queue = []; this.inputs = []; this.spared = []; this.quits = new Map(); this.timers = new Map(); this.keys = new Uint8Array(256); this.pointer = [0, 0]; this.moves = new Map(); this.used = new Map();
    this.kin = (o, id) => bridge(this, o, id); this.libraries = new Map(); this.unstarted = []; // DLLs from the program's own folder
    if (CORE) this.windows = { get: (id) => this.common.view(id), values: () => [], size: 0 };
    this.ticked = -1; this.began = performance.now(); this.sound = host.sound ? new Desk(host.sound) : null; // where its voices are, see mixer.mjs
    this.threads = new Threads(machine, { idle: (ms, bell) => this.idle(ms, bell), away: (ms, bell) => this.away(ms, bell), breathe: host.breathe, room: (n) => this.allocate(n, true), drop: (p) => this.release(p), due: () => { let soon = Infinity; for (const t of this.timers.values()) soon = Math.min(soon, t.next); return soon; } });
    machine.fresh = PAUSES && !JUMPS; machine.litter = litter; // Safari: little call stack, and it hardly ever cleans up (tidy.mjs)
    this.threads.guest = () => (this.gpu?.compiling ?? 0) > 0;
    if (MANY) { const { common: c, threads: t } = this; t.quiet = () => c.quiet(); t.busy = () => c.busy(); t.waiting = () => c.waiting() || machine.cells[CELL.NEWS] !== c.heard; t.serve = () => this.tend(); machine.lacks = (index) => this.adopt(index); }
    else if (host.heard) { this.threads.quiet = host.heard; this.threads.waiting = () => false; } // a painter beside the program (brush.mjs) wakes it: so it looks once more before it sleeps
    this.handlers = []; machine.raise = () => { const v = machine.view, [at, on, code] = [0, 8, 16].map((n) => Number(v.getBigUint64(FAULT + n, true))), again = machine.outdated(code); if (again) { this.set64(ODD, again); return undefined; } return this.raise(code, at, on, Number(machine.regs[4]), 0, code !== 0x80000003 ? [] : [at === on ? (code === 0xc0000005 ? 8 : 0) : machine.regs[0], ...(code === 0xc0000005 ? [at] : [])]); };
    this.noticed = new Set(); this.called = new Map(); if (host.missing) machine.missed = (kind, text) => this.notice(kind, text); machine.short = () => { host.short?.(); this.gpu?.short?.(); };
    if (!CORE) this.entry('$ends', FUNCTIONS.$ends, null, '', 0, ENDS);
    this.ahead = Math.round(now() - performance.now()); machine.spin = () => { this.clock(); if (MANY) this.tend(); return this.threads.yield(true); }; this.threads.turn = () => { this.clock(this.threads.seen + this.ahead); this.net?.pull(); };
  }
  get locals() { return new BigUint64Array(this.m.bytes.buffer, OWN, OWNS); } // what the running thread keeps for itself by number
  get me() { return this.acting ?? this.threads.now; }
  idle(ms, bell) { // every thread waits: until the player does something, the network brings something, or that time has passed
    if (this.net) { if (this.net.pull()) return true; if (this.net.open.size) ms = Math.min(ms, 1000); }
    if (this.host.screen && this.windows.size) { const e = this.host.screen.next(Math.min(ms, 1000), bell); if (e) this.happened(e); return true; }
    if (MANY && !this.host.wait) { doze(...this.common.bell(CORE), bell, Math.min(ms, 1000)); return true; }
    if (ms === Infinity && !MANY) return false;
    this.host.wait(Math.min(ms, 1000), bell); return true;
  }

  async away(ms, bell) { // the same while the browser has something to finish for a thread, such as a picture. It can only do that when nothing holds it up
    if (this.net?.pull()) return; const e = this.host.screen && this.windows.size ? this.host.screen.next(0) : null; if (e) { this.happened(e); return; }
    await (this.host.rest ?? ((n) => (MANY ? Atomics.waitAsync(...this.common.bell(CORE), bell, n).value : new Promise((r) => { setTimeout(r, n); }))))(Math.min(ms, 50), bell);
  }
  readIn(f, o, to, n, done, bytes, h = -1) { // the end of ReadFile
    let got = 0; const take = (from, size) => { if (!bytes) return f.file.read(from, this.m.bytes.subarray(to, to + size)); this.m.bytes.set(bytes, to); const n = bytes.length; free(bytes); return n; };
    if (o && f?.file) {
      const from = this.u32(o + 16) + this.u32(o + 20) * GB4; got = from < f.file.size ? take(from, Math.min(n, f.file.size - from)) : 0;
      const none = n > 0 && !got; this.set64(o, none ? 0xc0000011 : 0); this.set64(o + 8, got); this.common.set(this.u64(o + 24));
      if (done) this.set32(done, got); return none ? this.fail(38) : TRUE;
    }
    if (h === IN) got = 0; else if (!f?.file) return this.fail(BAD_HANDLE); else { got = take(f.at, Math.min(n, Math.max(0, f.file.size - f.at))); f.at += got; }
    if (done) this.set32(done, got); return TRUE;
  }
  notice(kind, text, more = '') { // once for each
    if (this.noticed.has(text)) return; this.noticed.add(text); if (this.noticed.size <= 200) this.host.missing?.(kind, text, more);
  }
  lack(name, dll) { // a function that the layer does not have
    const text = `a Windows function this layer does not have yet: ${name} (${dll})`; if (!this.host.missing) throw new Stop(text);
    this.notice('function', text); return this.refuse(name, dll);
  }
  refuse(name, dll) { const [value, code] = absent(name, dll); if (code) this.fail(code); return value; }
  steady(name, dll) { // a mistake of the layer in one function: that function has failed, and the program goes on
    return (e) => { if (ends(e)) throw e; this.notice('fault', `${name}: ${e?.message ?? e}`, String(e?.stack ?? '')); return this.refuse(name, dll); };
  }
  // A thread that failed ends alone when the game can do without it. The others, and one that has no name, are too much to lose.
  spare(t, e) {
    const name = this.called.get(t.id); if (!this.host.missing || !name || NEEDED.test(name) || !(e instanceof Stop || e instanceof WebAssembly.RuntimeError)) return false;
    this.notice('thread', `the thread ${name} ended early: ${e.message}`, String(e.stack)); return true;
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

  // ---- blocks of memory, see common.mjs
  allocate(n, clear) { return this.common.allocate(n, clear); }
  release(p) { return this.common.release(p); }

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
    if (a === undefined) this.known.set(id, a = this.entry(name, FUNCTIONS[name], QUICK[name], dll, CARD.has(name) ? Math.min(1, COUNT - 1) : 0));
    return a;
  }
  // An address that the program can call. core: where the function is at home. index: its number, when another core gave it one.
  entry(name, call, quick, dll, core = 0, index) {
    const count = { calls: 0 }, far = core !== CORE && !HERE.has(name) && !PLAIN.test(call);
    if (index === undefined) { index = Atomics.add(this.m.cells, CELL.HOSTS, 1); if (MANY) this.common.name(index, { name, dll, core }); }
    this.used.set(name, count);
    if (far) return this.m.host(() => { count.calls++; return this.remote(core, index, name); }, true, LEAPS.has(name), name.includes('::') ? quick : null, index);
    const timed = call && this.meter ? (...v) => { const from = performance.now(); try { return call.call(this, ...v); } finally { count.ms = (count.ms ?? 0) + performance.now() - from; } } : call; // for finding waste
    const over = this.host.missing && !LEAPS.has(name) ? this.steady(name, dll) : (e) => { throw e; };
    const run = !call ? () => this.lack(name, dll) : (a, b, c, d) => {
      let v; try { if (MANY) { this.tend(); this.index = index; } if (!(count.calls++ & 63)) this.clock(); if (this.trace) this.trace(name, [a, b, c, d]); v = timed.call(this, a, b, c, d); } catch (e) { return over(e); }
      return typeof v === 'number' ? v : v instanceof Promise ? v.catch(over) : v ?? 0;
    };
    return this.m.host(run, WAITS.has(name), LEAPS.has(name), quick, index);
  }
  adopt(index) { // a function that another core made known
    const o = this.common.named(index); if (!o) return;
    const [call, quick] = METHODS.get(o.name) ?? (Object.hasOwn(FUNCTIONS, o.name) ? [FUNCTIONS[o.name], QUICK[o.name]] : []); this.entry(o.name, call, quick, o.dll, o.core, index);
  }

  // ---- calls to another core. The thread waits here, with its registers and its own values in a place that both cores see.
  // There the function runs in its name: at once, or as a thread that takes turns with the others when it may have to wait.
  remote(core, index, name = '') {
    const { common, m } = this, me = this.me, n = common.lines.pop(); if (n === undefined) return this.threads.leave(() => (common.lines.length ? 0 : undefined), Infinity, 'a free line to another core').then(() => this.remote(core, index, name));
    const p = common.line(n), w = p / 4, c = m.cells;
    m.bytes.copyWithin(p + CALL.REGS, REGS, REGS + 0x200); m.bytes.copyWithin(p + CALL.OWN, OWN, OWN + OWNS * 8);
    c[w + CALL.FROM] = CORE; c[w + CALL.WHAT] = index; c[w + CALL.ID] = me.id; c[w + CALL.LIFE] = me.k; c[w + CALL.ERROR] = this.i32(THREAD + 0x68); Atomics.store(c, w, 1); common.post(core, n);
    return this.threads.leave(() => (Atomics.load(this.m.cells, w) === 2 ? 0 : undefined), Infinity, `waiting for core ${core} to do ${name}`).then(() => {
      this.tend(); this.set32(THREAD + 0x68, this.u32((w + CALL.ERROR) * 4)); m.bytes.copyWithin(OWN, p + CALL.OWN, p + CALL.OWN + OWNS * 8);
      const value = m.view.getBigInt64(p + CALL.REGS, true); common.lines.push(n); return value;
    });
  }
  far() { return this.remote(0, this.index); } // for a function that found out that it has to be done at home
  tend() { // what other cores want from this one
    const { common, m } = this; m.look(); if (m.cells[CELL.NEWS] !== common.heard) common.hear((o) => this.learn(o));
    while (common.waiting()) { const v = common.next(); if (v < 0) this.begin(-1 - v); else if (v !== null) this.answer(v); }
  }
  answer(n) {
    const { common, m } = this, p = common.line(n), w = p / 4, c = m.cells, [from, index, id, k] = [CALL.FROM, CALL.WHAT, CALL.ID, CALL.LIFE].map((x) => c[w + x]);
    if (!m.hosts[index]) this.adopt(index); const run = m.hosts[index], given = () => run(...[1, 2, 8, 9].map((r) => Number(m.regs[r])));
    const done = (value) => { m.view.setBigInt64(p + CALL.REGS, BigInt.asIntN(64, BigInt(value ?? 0)), true); m.cells[w + CALL.ERROR] = this.i32(THREAD + 0x68); Atomics.store(m.cells, w, 2); if ((Atomics.load(m.cells, CELL.IDLE) >> from) & 1) common.ring(from); };
    if (m.waits.has(run)) {
      const t = this.threads.add(id, async () => { const value = await given(); m.bytes.copyWithin(p + CALL.OWN, OWN, OWN + OWNS * 8); done(value); return 0; });
      this.dress(t, k); m.bytes.copyWithin(t.at + KEPT.REGS, p + CALL.REGS, p + CALL.REGS + 0x200); m.bytes.copyWithin(t.at + KEPT.OWN, p + CALL.OWN, p + CALL.OWN + OWNS * 8); this.set32(t.at + KEPT.THREAD + 0x68, m.cells[w + CALL.ERROR]); return;
    }
    const kept = m.bytes.slice(REGS, REGS + 0x200), error = this.i32(THREAD + 0x68), was = this.acting;
    m.bytes.copyWithin(REGS, p + CALL.REGS, p + CALL.REGS + 0x200); this.set32(THREAD + 0x68, c[w + CALL.ERROR]); this.acting = { id, k };
    try { done(given()); } finally { this.acting = was; m.bytes.set(kept, REGS); this.set32(THREAD + 0x68, error); }
  }
  learn(o) { // something that every core has to know
    const { m } = this, find = (base) => [...this.libraries.values()].find((l) => l.base === base);
    if (o.file) { if (o.exe) this.exe = o.file; else this.libraries.set(o.file.path, o.file); m.images.push(...o.images); m.wary.push(...o.wary); m.image ??= o.image; if (o.map) m.map ??= { ...o.map, at: o.map.at + CORE * o.map.count * 4 }; }
    if (o.ready) find(o.ready).ready = true; if (o.quiet) find(o.quiet).quiet = true; if (o.handlers) this.handlers = o.handlers; if (o.called) this.called.set(...o.called); if (o.forget) m.forget(...o.forget); if (o.turnable) m.turnable(o.turnable); if (o.turn) m.turn(...o.turn); if (o.fixed) { m.fixed = o.fixed; this.paged = true; }
  }
  loaded(file, find) { // loads a program or a DLL; `news` is what the other cores have to know of it
    const { m } = this, map = m.map, f = m.load(file, find), { base, size, entry, stack, tls } = f, fresh = (l) => l.filter((o) => !this.sent.has(o) && this.sent.add(o)); this.common.mark(base, whole(size), USE.FILE);
    f.news = { file: { base, size, entry, stack, tls: tls && { calls: tls.calls } }, images: fresh(m.images), wary: fresh(m.wary), image: m.image, map: map ? null : m.map }; if (!map) f.turns = turns(file, base); return f;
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
    try { Object.assign(lib, this.loaded(file, (dll, n) => this.find(dll, n))); lib.news.file.path = f.path; this.common.tell(lib.news); delete lib.news; } finally { this.near.shift(); } free(file); // it is in the program's memory now
    this.modules.add(lib, f.path);
    this.unstarted.push(lib); return lib;
  }
  async start(stack) { // lets the DLLs that were just loaded get ready, the ones others need first
    for (let lib; (lib = this.unstarted.shift());) { this.own(lib); if (lib.entry !== lib.base && !Number(BigInt.asIntN(32, await this.m.go(lib.entry, stack, lib.base, 1, 1)))) throw new Error('a DLL would not start: ' + lib.path); lib.ready = true; this.common.tell({ ready: lib.base }); }
  }
  own({ tls }) { // the memory every thread has to itself, one block for each file that asks for one
    if (!tls) return;
    this.set32(tls.index, this.homes.length); this.homes.push(tls);
    for (const p of this.common.living()) this.block(p, this.homes.length - 1);
  }
  block(p, n) { // p: the thread's place in the list
    const list = this.m.cells[p + LIFE.LIST] >>> 0, tls = this.homes[n], size = tls.to - tls.from; if (!list) return;
    const at = this.allocate(size + tls.zeroes + 16, true); this.m.bytes.copyWithin(at, tls.from, tls.to); this.set64(list + n * 8, at);
  }
  // ---- threads. Each has a stack, its own block at gs (exchanged when the turn passes on) and its own copy of thread memory.
  // They are all made at home, and live on the core that they were made for. body: for what is not a function of the program.
  thread(size, { start = 0, value = 0n, held = 0, work = 0, core = 0, body = null } = {}) { // -> its handle, which is also its number
    const { common } = this, room = Math.ceil(Math.max(size, 65536) / 65536) * 65536, id = common.make(KIND.THREAD, 0, held); let k; try { k = common.born(id, core); } catch (e) { common.close(id); throw e; } const low = this.region(room + 65536), p = common.life(k), at = common.own(id), list = this.allocate(8 * 64, true), c = this.m.cells;
    common.stay(at); c[at + THING.OWNER] = k; c[at + THING.CODE] = 259; c[p + LIFE.LOW] = low; c[p + LIFE.STACK] = low + room; c[p + LIFE.WORK] = work; c[p + LIFE.LIST] = list;
    this.m.view.setBigInt64((p + LIFE.START) * 4, BigInt(start), true); this.m.view.setBigInt64((p + LIFE.VALUE) * 4, BigInt.asIntN(64, BigInt(value)), true);
    this.homes.forEach((_, n) => this.block(p, n));
    if (core === CORE) this.begin(k, body); else { this.spread = true; common.post(core, -1 - k); }
    return id;
  }
  begin(k, body) {
    const { common } = this, id = this.m.cells[common.life(k)], at = common.own(id), t = this.threads.add(id, body ?? (() => this.life(t)), () => this.m.cells[at + THING.TOP]);
    return this.dress(t, k);
  }
  dress(t, k) { // gives a thread what gs points at
    const p = this.common.life(k), c = this.m.cells, put = (at, v) => this.set64(t.at + KEPT.THREAD + at, v); t.k = k; t.low = c[p + LIFE.LOW] >>> 0; t.stack = c[p + LIFE.STACK] >>> 0;
    put(8, t.stack + 4096); put(0x10, t.low); put(0x30, THREAD); put(0x40, 4); put(0x48, t.id); put(0x58, c[p + LIFE.LIST] >>> 0); put(0x60, PROCESS); return t;
  }
  // Which core a new thread lives on: drawing has one, together with the graphics card, and everything that helps shares the
  // rest. Unreal hands over the name it gives a thread, so that name is on the stack of whoever makes it.
  seat() {
    if (COUNT === 1) return 0; if (this.host.seat) return this.host.seat(); const sp = this.m.words[(REGS >> 2) + 8], top = this.m.top; let name = '';
    for (let k = 40; k < 60 && !name; k++) { const p = this.u64(sp + k * 8); if (p > 65536 && p < top) { let s = ''; for (let n = 0; n < 40; n++) { const x = this.u16(p + n * 2); if (!x) break; if (x < 32 || x > 126) { s = ''; break; } s += String.fromCharCode(x); } if (/^[A-Z]\w*(Thread|HeartBeat|Writer|Worker)/.test(s)) name = s; } }
    if (/^(RenderThread|RHIThread)/.test(name) || COUNT === 2) return 1;
    return COUNT === 3 ? 2 : 2 + ((this.seats = (this.seats ?? 0) + 1) % (COUNT - 2));
  }
  query(p, to, n) { // VirtualQuery
    if (n < 48) return this.fail(24); if (p >= LAST || p < 0) return this.fail(87);
    const [at, end, kind] = this.common.around(p), page = p - (p % 4096), free = kind === USE.FREE; this.zero(to, 48);
    this.set64(to, page); this.set64(to + 24, Math.min(end, LAST) - page); this.set32(to + 32, free ? 0x10000 : 0x1000); this.set32(to + 36, free ? 1 : 4);
    if (!free) { this.set64(to + 8, at); this.set32(to + 16, 4); this.set32(to + 40, kind === USE.FILE ? 0x1000000 : 0x20000); } return 48;
  }
  region(n) { const { at, used } = this.common.region(n); if (used) this.zero(at, whole(n)); return at; }
  async told(why) { // tells the program's files that a thread begins (2) or ends (3), as Windows does
    for (const lib of this.libraries.values()) if (lib.ready && !lib.quiet && lib.entry !== lib.base) await this.m.go(lib.entry, undefined, lib.base, why, 0);
    if (this.exe.tls?.calls) for (let p = this.exe.tls.calls, f; (f = this.u64(p)); p += 8) await this.m.go(f, undefined, this.exe.base, why, 0);
  }
  async life(t) { // a thread of the program, from its first to its last instruction
    const { common, m } = this, p = common.life(t.k), at = common.own(t.id), work = m.cells[p + LIFE.WORK], [start, value] = [LIFE.START, LIFE.VALUE].map((n) => m.view.getBigInt64((p + n) * 4, true));
    m.regs[4] = BigInt(t.stack);
    await this.told(2);
    let code;
    try { code = Number(BigInt.asIntN(32, await m.go(Number(start), undefined, ...(work ? [0, value, work] : [value])))) >>> 0; } catch (e) { if (e instanceof Ended) code = e.code >>> 0; else if (this.spare(t, e)) code = 1; else throw e; m.regs[4] = BigInt(t.stack); }
    for (let n = 1; n < Math.min(OWNS, m.cells[CELL.SLOTS]); n++) { const clean = this.u64(CELL.CLEAN * 4 + n * 8), v = this.locals[n]; if (clean && v) { this.locals[n] = 0n; await m.go(clean, undefined, v); } }
    await this.told(3);
    if (m.cells[p + LIFE.WINDOWS] || work) { m.regs[1] = BigInt(t.id); m.regs[2] = BigInt(work); if (CORE) await this.remote(0, ENDS, 'the end of a thread'); else FUNCTIONS.$ends.call(this, t.id, work); if (work) common.close(t.id); }
    const list = m.cells[p + LIFE.LIST] >>> 0; m.cells[p + LIFE.LIST] = 0; for (let n = 0, q; n < 64 && (q = this.u64(list + n * 8)); n++) this.release(q); this.release(list);
    this.release(t.low);
    m.cells[at + THING.CODE] = code | 0; Atomics.store(m.cells, at + THING.VALUE, 1); common.died(t.k); common.leave(at); common.stir();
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
    throw new Stop(code === 0xc000001d && this.noticed.size ? [...this.noticed].at(-1) : `the program reported an error of its own (${this.thrown(code, record + 32)}) at 0x${at.toString(16)}, and no handler took it`);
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
    const m = this.m, bytes = typeof file === 'function' ? file() : null, exe = this.exe = this.loaded(bytes ?? file, (dll, f) => this.find(dll, f)); free(bytes); file = null;
    m.apart(0x4000000); this.cwd = this.home; // a place for DLLs, so that each is at the same address every time and its translated code still fits
    this.file = this.home + '\\' + name; this.line = `"${this.file}"` + (args ? ' ' + args : '');
    this.set64(PROCESS + 0x10, exe.base); this.own(exe); this.modules.begin(exe, this.file); for (const lib of this.libraries.values()) this.modules.add(lib, lib.path);
    if (m.wary.length) this.page();
    const turnable = this.host.turns?.(exe) ?? exe.turns; if (turnable.length) m.turnable(turnable); // before the first of its functions is translated
    this.common.tell({ ...exe.news, turnable, exe: true }); delete exe.news;
    this.thread(Math.max(1 << 20, exe.stack), { body: async () => {
      m.regs[4] = BigInt(main.stack);
      await this.start();
      if (exe.tls?.calls) for (let p = exe.tls.calls, f; (f = this.u64(p)); p += 8) await m.go(f, undefined, exe.base, 1, 0);
      const code = await m.go(exe.entry, undefined, PROCESS);
      throw new Exit(Number(BigInt.asIntN(32, code)));
    } }); const main = this.threads.all[0];
    try { await this.threads.run(); return main.code; } catch (e) { if (e instanceof Exit) return e.code; throw e; }
  }

  // What a core does that has no program of its own to run: the threads that are given to it, for as long as there are any.
  async help() { await this.threads.run(true); }

  // Windows shows every program the same page at the same address, with the time and what kind of computer it is. Few
  // programs read it themselves. It lies high up, so there is only one when the program changes its own code: those do.
  page() {
    const v = (at, n) => this.set32(SHARED + at, n);
    this.m.fixed = { from: SHARED - (SHARED % 65536), to: SHARED - (SHARED % 65536) + 65536 }; this.m.room(SHARED + 0x1000); this.paged = true; this.common.tell({ fixed: this.m.fixed });
    v(4, 0x0fa00000); v(0x260, 19045); v(0x264, 1); v(0x26c, 10); v(0x270, 0); this.putWide(SHARED + 0x30, 'C:\\Windows');
    for (const n of [2, 6, 10, 12, 13, 14]) this.m.bytes[SHARED + 0x274 + n] = 1; // kinds of instructions, as in IsProcessorFeaturePresent
    this.m.bytes[SHARED + 0x268] = 1; this.set16(SHARED + 0x26a, 9); this.set64(SHARED + 0x300, 10000000); this.clock();
  }
  clock(time = now()) { // asked often, and Windows changes it a few thousand times a second at most
    if (!this.paged || Math.abs(time - this.ticked) < 0.25) return; this.ticked = time; const ms = time + 1e6, since = Math.round(ms * 10000);
    const over = Math.floor(since / GB4); this.tick(8, over, since - over * GB4); const high = moment(Date.now()); this.tick(0x14, high, low); this.tick(0x320, 0, Math.round(ms / 15.625));
  }
  tick(at, high, low) { const v = this.m.view; v.setUint32(SHARED + at + 8, high, true); v.setUint32(SHARED + at, low, true); v.setUint32(SHARED + at + 4, high, true); } // in this order, so that who reads it meanwhile sees that it changes

  // ---- windows and messages. A message is for the thread that made the window, and only that thread can take it.
  send(w, message, a = 0, b = 0) { return this.m.go(w.proc, undefined, w.id, message, a, b); } // a promise: the window's own function is part of the program
  post(w, message, a = 0, b = 0, more) { this.queue.push({ to: this.windows.get(w?.id)?.thread ?? this.me.id, w: w?.id ?? 0, message, a, b, more, time: performance.now() - this.began }); }
  spot(x, y) { return ((y & 0xffff) << 16) | (x & 0xffff); }
  held() { const k = this.keys; return (k[1] >> 7) | ((k[2] >> 7) << 1) | ((k[16] >> 7) << 2) | ((k[17] >> 7) << 3) | ((k[4] >> 7) << 4); }
  // A DLL for a program that is already running, on a thread of its own: Nova's match server, when the player's game is going
  // to run the match it plays in. Each match has a copy of its own.
  bring(path) {
    this.libraries.delete(dllName(path)); // the one of the match before has stopped, and is not used again: a fresh one knows nothing of it
    this.thread(1 << 20, { body: async () => {
      this.m.regs[4] = BigInt(this.me.stack);
      try { if (!this.library(path)) throw new Error('it is not there'); await this.start(); } catch (e) { if (e instanceof Ended || e instanceof Exit) throw e; this.notice('match', `the match server would not start: ${e.message}`); this.host.brought?.(e.message); return 1; }
      this.host.brought?.(''); return 0;
    } });
  }

  // Something the player did, from the page: turns into the messages Windows would send.
  happened(e) {
    if (e.kind === 'match') { this.bring(this.host.match); return; }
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
      case 'size': w.width = e.width; w.height = e.height; w.stale = true; this.common.window(w.id, w.width, w.height); this.post(w, WM.SIZE, 0, this.spot(e.width, e.height)); break;
      case 'close': this.post(w, WM.CLOSE); break;
    }
  }
  // Does the program have the mouse to itself? Some hide the pointer. Unreal gives it no shape, and asks how far the mouse went instead of where it is.
  holds() { const on = (this.cursor ?? 0) < 0 || this.shape === 0 && this.moves.has(2); if (on !== (this.caught ?? false)) { this.caught = on; this.host.screen?.hold(on); } }
  raw_(w, data) { const h = this.handle({ data }), l = this.inputs; l.push(h); if (l.length > 64) this.handles.delete(l.shift()); this.post(w, WM.INPUT, 0, h); }
  // The next message, or undefined. next() waits for one.
  message(only = 0, me = this.me.id) {
    for (let e; (e = this.host.screen?.next(0));) this.happened(e);
    const n = this.queue.findIndex((q) => q.to === me && (!only || q.w === only));
    if (n >= 0) return this.queue.splice(n, 1)[0];
    if (this.quits.has(me)) { const code = this.quits.get(me); this.quits.delete(me); return { to: me, w: 0, message: WM.QUIT, a: code, b: 0, time: 0 }; }
    const now = performance.now();
    for (const w of this.windows.values()) if (w.thread === me && w.stale && w.shown && (!only || w.id === only)) return { to: me, w: w.id, message: WM.PAINT, a: 0, b: 0, time: now - this.began };
    for (const t of this.timers.values()) if (t.to === me && t.next <= now) { t.next = now + t.every; return { to: me, w: t.w, message: WM.TIMER, a: t.n, b: t.call, time: now - this.began }; }
    return undefined;
  }
  appear(w) { // the page follows the windows that show: programs also make hidden ones, to try something out
    if (this.front === w) return; this.front = w; this.host.screen?.open(w.title, w.width, w.height, frame(w.style).top < 2);
  }
  gone(w) { // the window is no more: neither are its messages, and the keyboard goes to the newest one that shows
    this.common.window(w.id, 0, 0); this.handles.delete(w.id); for (const [k, t] of this.timers) if (t.w === w.id) this.timers.delete(k);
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

const whole = (n) => Math.ceil(n / 65536) * 65536, PLAIN = /^(function )?\(\) => \(?-?(0x)?[\da-f]+\)?$/i; // a function that always gives the same number
const SYSTEM = /^(kernel32|kernelbase|user32|gdi32|ntdll|advapi32|winmm|shell32|ole32|oleaut32|ws2_32|shlwapi|version|psapi|dbghelp|msvcrt|x3daudio1_7|xapofx1_5|xaudio2_7|xinput1_3|dsound|dxgi|d3d9|d3d11|opengl32|setupapi|dwmapi|imm32|hid|bcrypt|powrprof|iphlpapi|wininet|winhttp|wldap32|normaliz)$/; // controllers too: those are for the page to do
const TRUE = 1, nothing = () => 0, yes = () => 1;
// A moment the way Windows counts them, in tenths of a microsecond since 1601. That is too large for a number, so it comes in halves: the upper one is given back, the lower one is in `low`.
let low = 0; const M24 = 2 ** 24; // no %, which is slow for numbers this large
const moment = (ms) => { const n = ms + 11644473600000, a = Math.floor(n / M24), b = (n - a * M24) * 10000, d = Math.floor(b / M24), c = a * 10000 + d, high = Math.floor(c / 256); low = (c - high * 256) * M24 + b - d * M24; return high; };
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
// ---- waiting for things, see common.mjs. A handle for anything else, such as a file, counts as something that is there.
const threadOf = (w, h) => { const p = w.common.at(h === -2 ? w.me.id : h); return p && w.m.cells[p] === KIND.THREAD ? p : 0; };
const forever = (ms) => (ms === 0xffffffff || ms < 0 ? Infinity : ms);
const SORTS = ['', 'an event', 'an event', 'a semaphore', 'a mutex', 'a thread'];
function wait(h, ms) {
  const { common } = this, id = this.me.id, p = common.at(h);
  if (!p) { if (h === -1) return after(this.threads.wait(() => undefined, forever(ms), 'waiting for the program itself'), () => 258); if (CORE) return this.far(); return this.handles.has(h) ? 0 : this.fail(BAD_HANDLE, 0xffffffff); }
  if (common.take(p, id)) return 0; if (!ms) return after(this.threads.yield(), () => (common.take(p, id) ? 0 : 258)); // one that only looks, over and over, lets others go first when its turn is over
  common.stay(p); return this.threads.leave(() => (common.take(p, id) ? 0 : undefined), forever(ms), `waiting for ${SORTS[this.m.cells[p]]} (${h})`).then((v) => { common.leave(p); return v ?? 258; }); // it stays, also when another thread closes it meanwhile
}
function waitMany(n, list, all, ms) {
  const { common } = this, id = this.me.id, handles = Array.from({ length: n }, (_, k) => this.u64(list + k * 8)), things = handles.map((h) => common.at(h));
  if (things.includes(0)) { if (CORE) return this.far(); if (handles.some((h, k) => !things[k] && !this.handles.has(h))) return this.fail(BAD_HANDLE, 0xffffffff); }
  const real = things.filter(Boolean);
  return after(this.threads.wait(() => {
    if (all) return common.takeAll(real, id) ? 0 : undefined;
    const k = things.findIndex((p) => !p || common.take(p, id)); return k < 0 ? undefined : k;
  }, forever(ms), `waiting for ${all ? 'all' : 'one'} of ${n} things (${handles.join(' ')})`), (v) => v ?? 258);
}
// A lock lies in the program's memory: who has it at +16, how many times at +12, at +8 what older code looks at, and at
// +24 how many threads wait for it. Whoever leaves it looks at that number afterwards, and tells the other cores.
const slot = function () { const n = this.spared.pop() ?? Atomics.add(this.m.cells, CELL.SLOTS, 1); return n < OWNS ? n : this.fail(1450, 0xffffffff); };
const unslot = function (n) { // whoever gets this number next finds nothing under it, in no thread. With several cores one can't reach the threads of the others, so there a number is used once
  if (n >= OWNS || n < 1 || n >= this.m.cells[CELL.SLOTS] || this.spared.includes(n)) return this.fail(87); if (MANY) return TRUE;
  for (const t of this.threads.all) if (!t.over) this.set64(t.at + KEPT.OWN + n * 8, 0); this.set64(OWN + n * 8, 0); this.spared.push(n); return TRUE;
};
// The functions that games call millions of times a second, as WebAssembly (see objects.mjs for how they are written).
const owned = (c) => { // the thread's own value number rcx
  at(c, 1).i32(OWNS).op('i32.lt_u').if(); c.i32(0).i32(0).mem('i32.store', THREAD + 0x68); back(c, () => at(c, 1).i32(3).op('i32.shl').mem('i64.load', OWN)).end();
};
const taken = MANY ? (answer) => (c) => { // a lock that is free, or that this thread has already
  const id = c.local(I32), was = c.local(I32); c.i32(0).mem('i32.load', THREAD + 0x48).set(id);
  at(c, 1).i32(0).get(id).atomic('i32.atomic.rmw.cmpxchg', 16).tee(was).op('i32.eqz').get(was).get(id).op('i32.eq', 'i32.or').if();
  at(c, 1); at(c, 1).mem('i32.load', 12).i32(1).op('i32.add').mem('i32.store', 12); at(c, 1).i32(0).mem('i32.store', 8); back(c, () => c.i64(answer)).end();
} : (answer) => (c) => {
  at(c, 1).mem('i64.load', 16).op('i64.eqz'); at(c, 1).mem('i64.load', 16).i32(0).mem('i64.load', THREAD + 0x48).op('i64.eq', 'i32.or').if();
  at(c, 1).i32(0).mem('i64.load', THREAD + 0x48).mem('i64.store', 16); at(c, 1); at(c, 1).mem('i32.load', 12).i32(1).op('i32.add').mem('i32.store', 12); at(c, 1).i32(0).mem('i32.store', 8); back(c, () => c.i64(answer)).end();
};
// In Safari a call during which a thread may be paused takes a microsecond even when it is not, and any other a twentieth of
// that. So whatever can be answered at once is answered here, before such a call is made.
const early = (c) => c.call(1).i32(0).mem('f64.load', BEGAN).op('f64.sub').f64(TURN).op('f64.lt'); // is the thread's turn not over yet?
const thing = (c, then) => { // then(where it is, its kind) for the thing with handle rcx
  const p = c.local(I32), kind = c.local(I32); c.get(1).i64(FIRST).op('i64.sub').i64(THINGS * 4).op('i64.lt_u').if();
  at(c, 1).i32(FIRST).op('i32.sub').i32(-4).op('i32.and').i32(3).op('i32.shl').i32(0).mem('i32.load', CELL.HANDLES * 4).i32(2).op('i32.shl', 'i32.add').tee(p).mem('i32.load').set(kind); then(p, kind); c.end();
};
const fetched = (c, offset) => (MANY ? c.atomic('i32.atomic.load', offset) : c.mem('i32.load', offset)), stored = (c, offset) => (MANY ? c.atomic('i32.atomic.store', offset) : c.mem('i32.store', offset));
const waits = (c) => thing(c, (p, kind) => {
  const V = THING.VALUE * 4, there = () => back(c, () => c.i64(0));
  c.get(kind).i32(KIND.AUTO).op('i32.eq').if(); // lets one through
  if (MANY) c.get(p).i32(1).i32(0).atomic('i32.atomic.rmw.cmpxchg', V).i32(1).op('i32.eq').if(); else c.get(p).mem('i32.load', V).if().get(p).i32(0).mem('i32.store', V);
  there(); c.end().end(); c.get(kind).i32(KIND.EVENT).op('i32.eq').get(kind).i32(KIND.THREAD).op('i32.eq', 'i32.or').if(); fetched(c.get(p), V).if(); there(); c.end().end();
  if (!MANY) { c.get(kind).i32(KIND.EVENT).op('i32.eq').get(kind).i32(KIND.AUTO).op('i32.eq', 'i32.or').get(2).op('i32.wrap_i64', 'i32.eqz', 'i32.and').if(); early(c).if(); back(c, () => c.i64(258)); c.end().end(); } // only looks. With other cores it also has to see what they want
});
const sets = (on) => (c) => thing(c, (p, kind) => { c.get(kind).i32(KIND.EVENT).op('i32.eq').get(kind).i32(KIND.AUTO).op('i32.eq', 'i32.or').if(); stored(c.get(p).i32(on), THING.VALUE * 4); back(c, () => c.i64(1)).end(); });
const kept = (c) => { at(c, 1).i32(OWNS).op('i32.lt_u').if(); at(c, 1).i32(3).op('i32.shl').get(2).mem('i64.store', OWN); back(c, () => c.i64(1)).end(); }; // puts rdx there
const QUICK = {
  TlsSetValue: kept, FlsSetValue: kept,
  QueryPerformanceCounter(c) { // unless the thread's turn is over
    const t = c.local(F64); c.call(1).tee(t).i32(0).mem('f64.load', BEGAN).op('f64.sub').f64(TURN).op('f64.lt').if();
    at(c, 1).get(t).f64(1e6).op('f64.add').f64(10000).op('f64.mul', 'i64.trunc_sat_f64_s').mem('i64.store'); back(c, () => c.i64(1)).end();
  },
  TlsGetValue: owned, FlsGetValue: owned, EnterCriticalSection: taken(0), TryEnterCriticalSection: taken(1),
  LeaveCriticalSection: MANY ? (c) => {
    at(c, 1).mem('i32.load', 12).i32(1).op('i32.gt_s').if(); at(c, 1); at(c, 1).mem('i32.load', 12).i32(1).op('i32.sub').mem('i32.store', 12); back(c, () => c.i64(0)).end();
    at(c, 1).i32(0).mem('i32.store', 12); at(c, 1).i32(-1).mem('i32.store', 8); at(c, 1).i32(0).atomic('i32.atomic.store', 16);
    at(c, 1).atomic('i32.atomic.load', 24).op('i32.eqz').if(); back(c, () => c.i64(0)).end(); c.i32(0).i32(1).mem('i32.store', LEFT);
  } : (c) => {
    at(c, 1).mem('i32.load', 12).i32(1).op('i32.gt_s').if(); at(c, 1); at(c, 1).mem('i32.load', 12).i32(1).op('i32.sub').mem('i32.store', 12); c.op('else'); // had it more than once
    at(c, 1).i32(0).mem('i32.store', 12); at(c, 1).i64(0).mem('i64.store', 16); at(c, 1).i32(-1).mem('i32.store', 8); c.end(); back(c, () => c.i64(0));
  },
  WaitForSingleObject: waits, WaitForSingleObjectEx: waits, ResetEvent: sets(0), ...(MANY ? {} : { SetEvent: sets(1) }), // with other cores, those that sleep have to be told
  AcquireSRWLockExclusive(c) {
    if (MANY) at(c, 1).i32(0).i32(1).atomic('i32.atomic.rmw.cmpxchg').op('i32.eqz').if(); else { at(c, 1).mem('i32.load').op('i32.eqz').if(); at(c, 1).i32(1).mem('i32.store'); } back(c, () => c.i64(0)).end();
  },
  AcquireSRWLockShared(c) {
    const n = c.local(I32); fetched(at(c, 1)).tee(n).i32(1).op('i32.and', 'i32.eqz').if();
    if (MANY) at(c, 1).get(n).get(n).i32(2).op('i32.add').atomic('i32.atomic.rmw.cmpxchg').get(n).op('i32.eq').if(); else at(c, 1).get(n).i32(2).op('i32.add').mem('i32.store'); back(c, () => c.i64(0)); if (MANY) c.end(); c.end();
  },
  GetCurrentThreadId: (c) => back(c, () => c.i32(0).mem('i64.load', THREAD + 0x48)), GetLastError: (c) => back(c, () => c.i32(0).mem('i32.load', THREAD + 0x68).op('i64.extend_i32_u')),
  SetLastError(c) { c.i32(0); at(c, 1).mem('i32.store', THREAD + 0x68); back(c, () => c.i64(0)); },
};
function lock(p) {
  const id = this.me.id, k = p >>> 2, get = () => { const c = this.m.cells, o = Atomics.compareExchange(c, k + 4, 0, id); if (o && o !== id) return undefined; c[k + 3]++; c[k + 2] = 0; return 0; };
  if (get() === 0) return 0;
  if (MANY) { // most locks are held for a moment only: when another core has it, look a few more times before letting others go first
    const c = this.m.cells, { common } = this, thing = common.at(Atomics.load(c, k + 4)); if (thing && c[thing] === KIND.THREAD && c[common.life(c[thing + THING.OWNER]) + LIFE.CORE] !== CORE) for (let n = 0; n < 200; n++) { Atomics.pause?.(); if (!Atomics.load(c, k + 4) && get() === 0) return 0; }
  }
  Atomics.add(this.m.cells, k + 6, 1);
  return this.threads.leave(get, Infinity, 'waiting for a lock').then(() => { Atomics.sub(this.m.cells, k + 6, 1); return 0; });
}
function unlock(p) {
  const c = this.m.cells, k = p >>> 2; if (c[LEFT >> 2]) { c[LEFT >> 2] = 0; this.common.stir(); return 0; } // its quick form did the rest
  if (c[k + 3] > 1) { c[k + 3]--; return 0; } c[k + 3] = 0; c[k + 2] = -1; Atomics.store(c, k + 4, 0); if (Atomics.load(c, k + 6)) this.common.stir(); return 0;
}
// The small kind of lock: 0 when free, 1 when one thread has it, and 2 for every thread that only reads. At +4 how many wait.
function small(p, get) {
  if (get() === 0) return 0; if (MANY) for (let n = 0; n < 100; n++) { Atomics.pause?.(); if (get() === 0) return 0; }
  Atomics.add(this.m.cells, (p >>> 2) + 1, 1); return this.threads.leave(get, Infinity, 'waiting for a lock').then(() => { Atomics.sub(this.m.cells, (p >>> 2) + 1, 1); return 0; });
}
const one = (w, p) => (Atomics.load(w.m.cells, p >>> 2) === 0 && Atomics.compareExchange(w.m.cells, p >>> 2, 0, 1) === 0 ? 0 : undefined);
const more = (w, p) => { for (;;) { const c = w.m.cells, n = Atomics.load(c, p >>> 2); if (n & 1) return undefined; if (Atomics.compareExchange(c, p >>> 2, n, n + 2) === n) return 0; } };
const alone = function (p) { return small.call(this, p, () => one(this, p)); }, shared = function (p) { return small.call(this, p, () => more(this, p)); };
function open_(p, by) { const c = this.m.cells; if (by) { if (Atomics.load(c, p >>> 2) > 1) Atomics.sub(c, p >>> 2, by); } else Atomics.store(c, p >>> 2, 0); if (Atomics.load(c, (p >>> 2) + 1)) this.common.stir(); }
// Waits to be woken: gives up the lock, sleeps, and takes the lock again.
function sleep(p, ms, free, again) {
  const { common } = this, { k } = this.me; common.asleep(k, p); free();
  return after(this.threads.wait(() => (common.woken(k) ? 1 : undefined), forever(ms), 'waiting to be woken'), () => { const v = common.awake(k); if (!v) this.fail(1460); return after(again(), () => (v ? 1 : 0)); });
}
const pause = function (ms) { return ms > 0 ? after(this.threads.wait(() => undefined, forever(ms), 'sleeping'), () => 0) : this.threads.yield(true); };
const ready = function (p) { this.zero(p, 40); this.set32(p + 8, -1); return TRUE; };
// Something that is done once. 0: not yet, 1: somebody is at it, and otherwise 2 more than what it gave.
const begins = (w, p) => { const n = Atomics.compareExchange(w.m.cells, p >>> 2, 0, 1); return n === 1 ? undefined : n === 0 ? 1 : 2; }; // 1: this thread is to do it, 2: it is done
function finish(p, v) { this.set32(p + 4, Math.floor(v / GB4)); Atomics.store(this.m.cells, p >>> 2, v | 0); this.common.stir(); }
async function once(p, call, value, to) {
  if ((await this.threads.wait(() => begins(this, p), Infinity, 'waiting for something that is done once')) === 1) {
    const ok = BigInt.asIntN(32, await this.m.go(call, undefined, p, value, to)); finish.call(this, p, ok ? 2 + (to ? this.u64(to) : 0) : 0); return ok ? TRUE : 0;
  }
  if (to) this.set64(to, this.u64(p) - 2); return TRUE;
}
function named(name, ...what) { // things with a name are shared by whoever asks for that name, and those are kept at home
  if (!name) { this.fail(0); return this.common.make(...what); } if (CORE) return this.far();
  const { common } = this, old = this.names.get(name), p = old && common.at(old.h), same = p && this.m.cells[p + THING.CODE] === old.stamp; this.fail(same ? 183 : 0); if (same) return common.again(old.h);
  const h = common.make(...what), stamp = (this.stamp = (this.stamp ?? 0) + 1); this.m.cells[common.at(h) + THING.CODE] = stamp; this.names.set(name, { h, stamp }); return h;
}
const wake = function (p, all) { this.common.wake(p, all); };
// Nearly every text is made of letters below 128, which are the same in all of these and need nobody to translate them. Byte by
// byte, for Safari takes three times as long to read two at once through a DataView.
const plainBytes = (b, p, n) => { for (const end = p + n; p < end; p++) if (b[p] > 127) return false; return true; }, plainWide = (b, p, n) => { for (const end = p + n * 2; p < end; p += 2) if (b[p] > 127 || b[p + 1]) return false; return true; };
const longBytes = (b, p) => { let k = p; while (b[k]) k++; return k + 1 - p; }, longWide = (b, p) => { let k = p; while (b[k] || b[k + 1]) k += 2; return (k - p) / 2 + 1; }; // with the 0 at the end
function toWide(page, flags, from, n, to, room) { // MultiByteToWideChar
  const { bytes } = this.m; if (n < 0) n = longBytes(bytes, from);
  if (plainBytes(bytes, from, n)) { if (!room) return n; if (n > room) return this.fail(TOO_SMALL); for (let k = 0; k < n; k++, to += 2) { bytes[to] = bytes[from + k]; bytes[to + 1] = 0; } return n; }
  const s = (page === 65001 ? utf8 : latin).decode(bytes.slice(from, from + n));
  if (!room) return s.length; if (s.length > room) return this.fail(TOO_SMALL);
  this.putWide(to, s, false); return s.length;
}
function fromWide(page, flags, from, n, to, room) {
  const { bytes } = this.m; if (n < 0) n = longWide(bytes, from);
  if (plainWide(bytes, from, n)) { if (!room) return n; if (n > room) return this.fail(TOO_SMALL); for (let k = 0; k < n; k++, from += 2) bytes[to + k] = bytes[from]; return n; }
  const b = this.toBytes(this.wide(from, n), page);
  if (!room) return b.length; if (b.length > room) return this.fail(TOO_SMALL);
  bytes.set(b, to); return b.length;
}
function letters(flags, from, n, to, room) { // LCMapString: upper and lower case only
  if (flags & 0x400) return this.fail(BAD_ARGUMENT); // sort keys
  const { bytes } = this.m, up = flags & 0x200, down = flags & 0x100; if (n < 0) n = longWide(bytes, from); if (!room) return n; if (n > room) return this.fail(TOO_SMALL);
  for (let k = 0; k < n; k++, from += 2, to += 2) {
    let c = bytes[from] | (bytes[from + 1] << 8); if (c < 128) { if (up ? c > 96 && c < 123 : down && c > 64 && c < 91) c ^= 32; } else if ((up || down) && (c < 0xd800 || c > 0xdfff)) { const s = String.fromCharCode(c), u = up ? s.toUpperCase() : s.toLowerCase(); if (u.length === 1) c = u.charCodeAt(0); }
    bytes[to] = c; bytes[to + 1] = c >> 8;
  }
  return n;
}
const sort = (o) => { // what kind of letter it is, as GetStringType(1) says it
  const c = String.fromCharCode(o); let t = 0x200; if (/\p{Lu}/u.test(c)) t |= 0x101; if (/\p{Ll}/u.test(c)) t |= 0x102; if (/\p{Nd}/u.test(c)) t |= 4; if (/[\t-\r \x85\xa0]/.test(c)) t |= 8; if (/\p{P}|\p{S}/u.test(c)) t |= 0x10; if (o < 32 || (o >= 127 && o < 160)) t |= 0x20; if (c === ' ' || c === '\t' || o === 0xa0) t |= 0x40; if (/[0-9a-f]/i.test(c)) t |= 0x80; if (/\p{Lo}/u.test(c)) t |= 0x100; return t;
};
const SORT = new Uint16Array(256); // the first ones, once they have been asked for
function kind(which, from, n, to) { // GetStringType
  const { bytes } = this.m; if (n < 0) n = longWide(bytes, from);
  for (let k = 0; k < n; k++, from += 2, to += 2) { const o = bytes[from] | (bytes[from + 1] << 8), t = which !== 1 ? 0 : o < 256 ? SORT[o] ||= sort(o) : sort(o); bytes[to] = t; bytes[to + 1] = t >> 8; }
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
  const usual = -2147483648, w = { id: 0, proc: c.proc, data: new Map(), style, title, shown: false, stale: true, thread: this.me.id, parent };
  if (width === usual) { width = 976; height = 579; }
  const { side, top } = frame(style); w.width = Math.max(1, width - 2 * side); w.height = Math.max(1, height - top - side);
  w.id = this.handle({ window: w }); this.windows.set(w.id, w); this.focus ??= w; this.common.window(w.id, w.width, w.height); this.m.cells[this.common.life(this.me.k) + LIFE.WINDOWS] = 1;
  const p = this.allocate(80, true); // what the window's own function is told about it
  this.set64(p, param); this.set64(p + 8, instance); this.set32(p + 32, height); this.set32(p + 36, width); this.set32(p + 48, style);
  if (style & 0x10000000) this.appear(w);
  const wanted = await this.send(w, WM.NCCREATE, 0, p) && BigInt.asIntN(32, await this.send(w, WM.CREATE, 0, p)) !== -1n; this.release(p);
  if (!wanted) { this.gone(w); return 0; } return w.id;
}
function load(text, p) { return after(this.module(text(p)), (h) => h || this.fail(NO_MODULE)); }
const register = (text, proc, name) => function (p) { // its number has 16 bits, and the program only looks at those
  const n = this.u64(p + name), s = n < 65536 ? n : text.call(this, n).toLowerCase(), c = { proc: this.u64(p + proc), id: this.classes.get(s)?.id ?? 0xc000 + this.classes.size }; this.classes.set(s, c); this.classes.set(c.id, c); return c.id;
};
async function destroy(w) { // and with it those that belong to it, as Windows does: the ones it owns before it hears of it, the ones inside it afterwards
  const others = async (inside) => { for (const o of [...this.windows.values()]) if (o.parent === w.id && !(o.style & 0x40000000) !== inside && this.windows.has(o.id)) { if (o.thread === this.me.id) await destroy.call(this, o); else this.gone(o); } };
  await others(false); await this.send(w, WM.DESTROY); await others(true); this.gone(w);
}
const className = (text, p) => (p < 65536 ? p : text(p).toLowerCase());

// What runs on the core that calls it: these need only the program's memory, the thread's own block and what all cores share.
const HERE = new Set(('NovaTurn GetModuleHandleA GetModuleHandleW TlsAlloc TlsGetValue TlsSetValue TlsFree TlsGetValue2 FlsAlloc FlsGetValue FlsSetValue FlsFree FlsGetValue2 GetCurrentThreadId GetLastError SetLastError '
  + 'InitializeCriticalSection InitializeCriticalSectionAndSpinCount InitializeCriticalSectionEx DeleteCriticalSection EnterCriticalSection LeaveCriticalSection TryEnterCriticalSection InitializeSRWLock AcquireSRWLockExclusive AcquireSRWLockShared ReleaseSRWLockExclusive ReleaseSRWLockShared '
  + 'TryAcquireSRWLockExclusive TryAcquireSRWLockShared InitializeConditionVariable WakeConditionVariable WakeAllConditionVariable SleepConditionVariableCS SleepConditionVariableSRW WaitOnAddress WakeByAddressSingle WakeByAddressAll CreateEventA CreateEventW CreateEventExA CreateEventExW SetEvent ResetEvent '
  + 'CreateMutexA CreateMutexW ReleaseMutex CreateSemaphoreA CreateSemaphoreW ReleaseSemaphore WaitForSingleObject WaitForSingleObjectEx WaitForMultipleObjects WaitForMultipleObjectsEx Sleep SleepEx SwitchToThread InitOnceExecuteOnce InitOnceInitialize InitOnceBeginInitialize InitOnceComplete '
  + 'InitializeSListHead QueryDepthSList InterlockedPushEntrySList InterlockedPopEntrySList InterlockedFlushSList ExitThread FreeLibraryAndExitThread ResumeThread SuspendThread OpenThread GetThreadId GetExitCodeThread CloseHandle DuplicateHandle RaiseException RtlCaptureContext RtlPcToFileHeader '
  + 'QueryPerformanceCounter QueryPerformanceFrequency GetTickCount GetTickCount64 timeGetTime GetSystemTimeAsFileTime GetSystemTimePreciseAsFileTime GetSystemTime GetLocalTime GetTimeZoneInformation FileTimeToSystemTime SystemTimeToFileTime '
  + 'HeapAlloc HeapSize HeapFree HeapReAlloc LocalAlloc LocalFree GlobalAlloc GlobalFree VirtualAlloc VirtualFree VirtualProtect VirtualQuery CoTaskMemAlloc CoTaskMemFree SysAllocString SysFreeString VariantInit VariantClear BCryptGenRandom SystemFunction036 CoCreateGuid UuidCreate '
  + 'EncodePointer DecodePointer MultiByteToWideChar WideCharToMultiByte LCMapStringW LCMapStringA LCMapStringEx GetStringTypeW IsProcessorFeaturePresent GetSystemInfo GetNativeSystemInfo GetProcessAffinityMask SetThreadAffinityMask GlobalMemoryStatusEx GlobalMemoryStatus K32GetProcessMemoryInfo '
  + 'WSACreateEvent WSACloseEvent WSASetEvent WSAResetEvent WSAGetLastError WSASetLastError htons ntohs htonl ntohl StringFromGUID2 VerSetConditionMask').split(' ').concat(SOUNDS));
const CARD = new Set(Object.keys(DIRECT3D)); // and these where the graphics card is
const ASKS = 'CreateEventA CreateEventW CreateEventExA CreateEventExW CreateMutexA CreateMutexW CreateSemaphoreA CreateSemaphoreW CloseHandle DuplicateHandle GetModuleHandleA GetModuleHandleW'.split(' '); // may have to go home all the same

// Functions during which others may go on, or that call the program back: these are the ones that may return a promise.
const LEAPS = new Set(['RaiseException']);
const WAITS = new Set(('ReadFile ExitThread LoadLibraryA LoadLibraryW LoadLibraryExA LoadLibraryExW EnterCriticalSection TryEnterCriticalSection AcquireSRWLockExclusive AcquireSRWLockShared SleepConditionVariableCS SleepConditionVariableSRW WaitOnAddress WaitForThreadpoolWorkCallbacks '
  + 'WaitForSingleObject WaitForSingleObjectEx WaitForMultipleObjects WaitForMultipleObjectsEx Sleep SleepEx SwitchToThread InitOnceExecuteOnce InitOnceBeginInitialize QueryPerformanceCounter CreateWindowExW CreateWindowExA DefWindowProcW DefWindowProcA DestroyWindow ShowWindow SetFocus SetForegroundWindow '
  + 'UpdateWindow GetMessageW GetMessageA PeekMessageW PeekMessageA DispatchMessageW DispatchMessageA SendMessageW').split(' '));
export // How many processor cores a program is told of. Threads take turns on one, but with fewer than two Unreal makes no thread
// for drawing, and then a texture that is still loading waits for itself.
const CORES = COUNT > 3 ? 4 : 2;
export const FUNCTIONS = {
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
  ...both('GetModuleHandle', function (text, p) { if (!p) return this.exe.base; if (CORE) return this.far(); return this.module(text(p), false) || this.fail(NO_MODULE); }),
  GetModuleHandleExW(flags, p, to) { const a = flags & 4 ? [...this.libraries.values()].find((l) => p >= l.base && p < l.base + l.size)?.base ?? this.exe.base : p ? this.module(this.wide(p), false) : this.exe.base; this.set64(to, a); return a ? TRUE : this.fail(NO_MODULE); },
  GetModuleFileNameW(h, to, room) { const s = ([...this.libraries.values()].find((l) => l.base === h)?.path ?? this.file).slice(0, room - 1); this.putWide(to, s); return s.length; },
  GetModuleFileNameA(h, to, room) { const s = this.file.slice(0, room - 1); this.putNarrow(to, s); return s.length; },
  ...both('LoadLibrary', load), ...both('LoadLibraryEx', load), FreeLibrary: yes, FreeLibraryAndExitThread(h, code) { throw new Ended(code); },
  GetProcAddress(h, name) {
    const s = name < 65536 ? '#' + name : this.narrow(name), lib = [...this.libraries].find(([, l]) => l.base === h);
    if (lib) return lib[1].names[s] !== undefined ? this.find(lib[0], s) : this.fail(NO_FUNCTION);
    return Object.hasOwn(FUNCTIONS, s) ? this.find('kernel32', s) : this.fail(NO_FUNCTION);
  },
  DisableThreadLibraryCalls(h) { for (const l of this.libraries.values()) if (l.base === h) { l.quiet = true; this.common.tell({ quiet: h }); } return TRUE; }, SetDllDirectoryW(p) { this.extra = p ? this.path(this.wide(p)) : ''; return TRUE; }, GetDllDirectoryW(room, to) { if (room <= this.extra.length) return this.extra.length + 1; this.putWide(to, this.extra); return this.extra.length; }, AreFileApisANSI: yes, SetConsoleCtrlHandler: yes, SetThreadErrorMode: yes, SetHandleInformation: yes,
  SetCriticalSectionSpinCount: nothing, AddVectoredExceptionHandler(front, call) { const h = { id: this.handle({ handler: true }), call }; if (front) this.handlers.unshift(h); else this.handlers.push(h); this.common.tell({ handlers: this.handlers }); return h.id; }, RemoveVectoredExceptionHandler(id) { const k = this.handlers.findIndex((h) => h.id === id); if (k < 0) return 0; this.handlers.splice(k, 1); this.common.tell({ handlers: this.handlers }); this.handles.delete(id); return TRUE; }, HeapQueryInformation(h, what, to, n) { if (what || n < 4) return this.fail(TOO_SMALL); this.set32(to, 2); return TRUE; },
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
  GetExitCodeProcess(h, p) { this.set32(p, 259); return TRUE; }, GetExitCodeThread(h, p) { const t = threadOf(this, h); if (!t) return this.fail(BAD_HANDLE); this.set32(p, this.m.cells[t + THING.CODE]); return TRUE; }, SetProcessShutdownParameters: yes, SetPriorityClass: yes, GetPriorityClass: () => 0x20,
  GetSystemDefaultLCID: () => 1033, GetThreadLocale: () => 1033, GetUserGeoID: () => 244, GetUserDefaultLocaleName(to, room) { if (room < 6) return this.fail(TOO_SMALL); this.putWide(to, 'en-US'); return 6; }, GetUserPreferredUILanguages() { return this.fail(BAD_ARGUMENT); },
  FormatMessageW(flags, from, code, language) { const s = `Windows error ${code}`, to = this.ptr(4); if (flags & 0x100) { const p = this.allocate(s.length * 2 + 2); this.putWide(p, s); this.set64(to, p); } else { if (this.arg(5) <= s.length) return this.fail(TOO_SMALL); this.putWide(to, s); } return s.length; },
  GetConsoleWindow: nothing, AllocConsole: nothing, FreeConsole: yes, AttachConsole: nothing, GetConsoleScreenBufferInfo() { return this.fail(BAD_HANDLE); },
  CoCreateGuid(p) { const b = crypto.getRandomValues(new Uint8Array(16)); b[7] = (b[7] & 15) | 0x40; b[8] = (b[8] & 63) | 0x80; this.m.bytes.set(b, p); return 0; }, OleInitialize: nothing, OleUninitialize: nothing, CoSetProxyBlanket: nothing,
  StringFromGUID2(p, to, room) { if (room < 39) return 0; const x = (v, n) => v.toString(16).toUpperCase().padStart(n, '0'), b = (k) => x(this.u8(p + k), 2); this.putWide(to, `{${x(this.u32(p), 8)}-${x(this.u16(p + 4), 4)}-${x(this.u16(p + 6), 4)}-${b(8)}${b(9)}-${[10, 11, 12, 13, 14, 15].map(b).join('')}}`); return 39; },
  BCryptGenRandom(h, to, n) { for (let k = 0; k < n; k += 65536) this.m.bytes.set(crypto.getRandomValues(new Uint8Array(Math.min(n - k, 65536))), to + k); return 0; }, SystemFunction036(to, n) { FUNCTIONS.BCryptGenRandom.call(this, 0, to, n); return 1; },
  VerSetConditionMask() { return this.raw(0) | (BigInt(this.arg(2) & 7) << BigInt(3 * Math.max(0, Math.log2(Number(this.raw(1)) || 1)))); }, VerifyVersionInfoW: yes, VerifyVersionInfoA: yes,
  GetProcessAffinityMask(h, own, all) { this.set64(own, 2 ** CORES - 1); this.set64(all, 2 ** CORES - 1); return TRUE; }, SetProcessAffinityMask: yes, SetThreadAffinityMask: () => 2 ** CORES - 1, GetThreadPriority: nothing,
  GetLogicalProcessorInformation(p, size) { const n = 32 * CORES, room = this.u32(size); this.set32(size, n); if (room < n) return this.fail(TOO_SMALL); this.zero(p, n); for (let k = 0; k < CORES; k++) this.set64(p + k * 32, 2 ** k); return TRUE; },
  DuplicateHandle(from, h, into, to) {
    const { common } = this, from_ = h === -2 ? this.me.id : h, gone = !!(this.arg(6) & 1);
    if (common.at(from_)) { if (to) this.set64(to, common.again(from_)); if (gone) common.close(h); return TRUE; }
    if (CORE) return this.far(); const o = this.handles.get(h); if (to) this.set64(to, o ? this.handle(o) : h); if (gone) this.handles.delete(h); return TRUE;
  },
  // The registry is empty: programs use what they do without it.
  RegOpenKeyExW: () => NOT_FOUND, RegOpenKeyExA: () => NOT_FOUND, RegGetValueW: () => NOT_FOUND, RegQueryValueExW: () => NOT_FOUND, RegQueryValueExA: () => NOT_FOUND, RegCloseKey: nothing,
  EncodePointer() { return this.raw(0); }, DecodePointer() { return this.raw(0); },
  SetUnhandledExceptionFilter: nothing, UnhandledExceptionFilter: yes,
  RtlPcToFileHeader(p, to) { const f = [this.exe, ...this.libraries.values()].find((l) => p >= l.base && p < l.base + l.size)?.base ?? 0; this.set64(to, f); return f; },
  RaiseException(code, flags, n, list) {
    const sp = Number(this.m.regs[4]), back = this.u64(sp); code >>>= 0;
    if (code === 0x406d1388 && n > 2) { const id = this.u32(list + 16), called = [id === 0xffffffff ? this.me.id : id, this.narrow(this.u64(list + 8))]; this.called.set(...called); if (MANY) this.common.tell({ called }); } // a thread gets its name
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
  HeapAlloc(h, flags, n) { return this.allocate(n, !!(flags & 8)); }, HeapSize(h, flags, p) { return this.common.size(p)?.[0] ?? -1; }, HeapFree(h, flags, p) { if (p) this.release(p); return TRUE; },
  HeapReAlloc(h, flags, p, n) { return this.common.resize(p, n, !!(flags & 8), !!(flags & 16)); },
  LocalAlloc(flags, n) { return this.allocate(n, !!(flags & 0x40)); }, LocalFree(p) { this.release(p); return 0; }, GlobalAlloc(flags, n) { return this.allocate(n, !!(flags & 0x40)); }, GlobalFree(p) { this.release(p); return 0; },
  VirtualAlloc(p, n, how) {
    if (p) return p - (p % 4096); // already set aside: every page is ready from the start
    return this.region(n);
  },
  VirtualFree(p, n, how) { if (how & 0x8000) this.release(p); return TRUE; },
  // Not a function of Windows: how Nova's match server (Project-Reboot-DLL, tab.cpp) answers for a function of the game.
  // Gives back where the game's own is from now on, and 1, or 2 when some calls to it may have been made direct already.
  GetThreadDesktop: () => 0x40, // there is one, and it is not looked at
  NovaTell(phase, players) { this.host.told?.(phase, players); return TRUE; }, // the match server: how its match is going
  NovaTurn(a, to, own) { const early = this.m.far.has(a); this.m.turn(a, to); this.common.tell({ turn: [a, to] }); if (own) this.set64(own, this.m.far.get(a)); if (!early) this.notice('redirect', `a function was redirected that is not in turns.mjs: ${(a - this.exe.base).toString(16)}`); return early ? 1 : 2; },
  VirtualProtect(p, n, how, old) { this.set32(old, 4); const all = [p - (p % 4096), Math.ceil((p + n) / 4096) * 4096]; this.m.forget(...all); if (CORE || this.spread) this.common.tell({ forget: all }); return TRUE; },
  VirtualQuery(p, to, n) { return this.query(p, to, n); },

  // ---- threads, and waiting for each other
  CreateThread(attributes, size, start) {
    const value = this.raw(3), held = this.arg(4) & 4 ? 1 : 0, to = this.ptr(5), id = this.thread(size || this.exe.stack, { start, value, held, core: this.seat() }); if (to) this.set32(to, id); return id;
  },
  // Windows' own pool of threads: here every piece of work gets a thread for as long as it takes.
  CreateThreadpoolWork(call) { return this.handle({ call, value: this.raw(1), busy: 0 }); }, CloseThreadpoolWork(h) { this.handles.delete(h); },
  SubmitThreadpoolWork(h) { const o = this.handles.get(h); if (!o) return; o.busy++; this.thread(this.exe.stack, { start: o.call, value: o.value, work: h, core: this.seat() }); },
  WaitForThreadpoolWorkCallbacks(h) { const o = this.handles.get(h); return after(this.threads.wait(() => (o?.busy ? undefined : 0), Infinity, 'waiting for work to be done'), () => 0); }, FreeLibraryWhenCallbackReturns: nothing,
  $ends(id, work) { // a thread is over: Windows takes its windows away with it
    for (const w of [...this.windows.values()]) if (w.thread === id) this.gone(w); for (const [k, t] of this.timers) if (t.to === id) this.timers.delete(k); this.queue = this.queue.filter((q) => q.to !== id); this.quits.delete(id); const o = work && this.handles.get(work); if (o) o.busy--;
  },
  ExitThread(code) { throw new Ended(code); },
  ResumeThread(h) { const p = threadOf(this, h), c = this.m.cells; if (!p) return this.fail(BAD_HANDLE, 0xffffffff); for (;;) { const was = Atomics.load(c, p + THING.TOP); if (!was) return 0; if (Atomics.compareExchange(c, p + THING.TOP, was, was - 1) === was) { this.common.stir(); return was; } } },
  SuspendThread(h) { const p = threadOf(this, h); if (!p || p === threadOf(this, -2)) return this.fail(BAD_HANDLE, 0xffffffff); return Atomics.add(this.m.cells, p + THING.TOP, 1); },
  OpenThread(access, inherit, id) { return threadOf(this, id) ? this.common.again(id) : this.fail(BAD_ARGUMENT); }, GetThreadId(h) { const p = threadOf(this, h); return p ? this.common.number(p) : 0; },
  InitializeCriticalSection(p) { ready.call(this, p); }, InitializeCriticalSectionAndSpinCount(p) { return ready.call(this, p); }, InitializeCriticalSectionEx(p) { return ready.call(this, p); }, DeleteCriticalSection(p) { ready.call(this, p); },
  EnterCriticalSection(p) { return lock.call(this, p); }, LeaveCriticalSection(p) { return unlock.call(this, p); }, TryEnterCriticalSection(p) { const who = Atomics.load(this.m.cells, (p >>> 2) + 4); if (who && who !== this.me.id) return after(this.threads.yield(), () => 0); return after(lock.call(this, p), () => 1); },
  InitializeSRWLock(p) { this.set64(p, 0); }, AcquireSRWLockExclusive(p) { return alone.call(this, p); }, AcquireSRWLockShared(p) { return shared.call(this, p); }, ReleaseSRWLockExclusive(p) { open_.call(this, p, 0); }, ReleaseSRWLockShared(p) { open_.call(this, p, 2); },
  TryAcquireSRWLockExclusive(p) { return one(this, p) === 0 ? 1 : 0; }, TryAcquireSRWLockShared(p) { return more(this, p) === 0 ? 1 : 0; },
  InitializeConditionVariable(p) { this.set64(p, 0); }, WakeConditionVariable(p) { wake.call(this, p, false); }, WakeAllConditionVariable(p) { wake.call(this, p, true); },
  SleepConditionVariableCS(p, l, ms) { return sleep.call(this, p, ms, () => unlock.call(this, l), () => lock.call(this, l)); },
  SleepConditionVariableSRW(p, l, ms, flags) { return sleep.call(this, p, ms, () => (flags & 1 ? FUNCTIONS.ReleaseSRWLockShared : FUNCTIONS.ReleaseSRWLockExclusive).call(this, l), () => (flags & 1 ? shared : alone).call(this, l)); },
  WaitOnAddress(p, than, n, ms) { const same = () => { for (let k = 0; k < n; k++) if (this.u8(p + k) !== this.u8(than + k)) return false; return true; }; if (!same()) return TRUE; let stays = true; return after(sleep.call(this, p, ms, () => { if (!same()) { stays = false; this.common.wake(p, true); } }, nothing), (v) => (stays ? v : TRUE)); }, WakeByAddressSingle(p) { wake.call(this, p, false); }, WakeByAddressAll(p) { wake.call(this, p, true); },
  ...both('CreateEvent', function (text, attributes, manual, set, name) { return named.call(this, text(name), manual ? KIND.EVENT : KIND.AUTO, set ? 1 : 0); }), ...both('CreateEventEx', function (text, attributes, name, flags) { return named.call(this, text(name), flags & 1 ? KIND.EVENT : KIND.AUTO, flags & 2 ? 1 : 0); }),
  SetEvent(h) { return this.common.set(h) ? TRUE : this.fail(BAD_HANDLE); }, ResetEvent(h) { return this.common.set(h, 0) ? TRUE : this.fail(BAD_HANDLE); },
  ...both('CreateMutex', function (text, attributes, mine, name) { return named.call(this, text(name), KIND.MUTEX, 0, 0, mine ? this.me.id : 0, mine ? 1 : 0); }), ReleaseMutex(h) { const p = this.common.at(h), c = this.m.cells; if (!p || c[p] !== KIND.MUTEX || Atomics.load(c, p + THING.OWNER) !== this.me.id) return this.fail(288); this.common.untake(p); this.common.stir(); return TRUE; },
  ...both('CreateSemaphore', function (text, attributes, count, most, name) { return named.call(this, text(name), KIND.SEMAPHORE, count, most); }),
  ReleaseSemaphore(h, n, was) {
    const p = this.common.at(h), c = this.m.cells; if (!p || c[p] !== KIND.SEMAPHORE) return this.fail(BAD_HANDLE);
    for (;;) { const v = Atomics.load(c, p + THING.VALUE); if (v + n > c[p + THING.TOP]) return this.fail(298); if (Atomics.compareExchange(c, p + THING.VALUE, v, v + n) === v) { if (was) this.set32(was, v); this.common.stir(); return TRUE; } }
  },
  WaitForSingleObject(h, ms) { return wait.call(this, h, ms); }, WaitForSingleObjectEx(h, ms) { return wait.call(this, h, ms); }, WaitForMultipleObjects(n, list, all, ms) { return waitMany.call(this, n, list, all, ms); }, WaitForMultipleObjectsEx(n, list, all, ms) { return waitMany.call(this, n, list, all, ms); },
  Sleep(ms) { return pause.call(this, ms); }, SleepEx(ms) { return pause.call(this, ms); }, SwitchToThread() { return after(this.threads.yield(true), () => (this.threads.all.length > 1 ? 1 : 0)); }, SetThreadPriority: yes,
  InitOnceExecuteOnce(p, call, value, to) { return once.call(this, p, call, value, to); }, InitOnceInitialize(p) { this.set64(p, 0); },
  InitOnceBeginInitialize(p, flags, pending, to) {
    if (flags & 1) { if (this.u64(p) % 4 !== 2) return this.fail(31); this.set32(pending, 0); if (to) this.set64(to, this.u64(p) - 2); return TRUE; }
    return after(this.threads.wait(() => begins(this, p), Infinity, 'waiting for something that is done once'), (v) => { this.set32(pending, v === 1 ? 1 : 0); if (v === 2 && to) this.set64(to, this.u64(p) - 2); return TRUE; });
  },
  InitOnceComplete(p, flags, value) { finish.call(this, p, flags & 4 ? 0 : value + 2); return TRUE; },
  TlsAlloc() { return slot.call(this); }, TlsGetValue(n) { this.fail(0); return this.locals[n] ?? 0; }, TlsSetValue(n) { if (n >= OWNS) return this.fail(87); this.locals[n] = BigInt.asUintN(64, BigInt(this.raw(1))); return TRUE; }, TlsFree(n) { return unslot.call(this, n); },
  FlsAlloc(clean) { const n = slot.call(this); if (n < OWNS) this.set64(CELL.CLEAN * 4 + n * 8, clean); return n; }, FlsGetValue(n) { this.fail(0); return this.locals[n] ?? 0; }, FlsSetValue(n) { if (n >= OWNS) return this.fail(87); this.locals[n] = BigInt.asUintN(64, BigInt(this.raw(1))); return TRUE; }, FlsFree(n) { if (n < OWNS) this.set64(CELL.CLEAN * 4 + n * 8, 0); return unslot.call(this, n); },
  InitializeSListHead(p) { this.zero(p, 16); }, QueryDepthSList(p) { return this.u32(p); },
  InterlockedPushEntrySList(p, e) { this.common.lock(); const old = this.u64(p + 8); this.set64(e, old); this.set64(p + 8, e); this.set32(p, this.u32(p) + 1); this.common.unlock(); return old; },
  InterlockedPopEntrySList(p) { this.common.lock(); const e = this.u64(p + 8); if (e) { this.set64(p + 8, this.u64(e)); this.set32(p, this.u32(p) - 1); } this.common.unlock(); return e; },
  InterlockedFlushSList(p) { this.common.lock(); const e = this.u64(p + 8); this.zero(p, 16); this.common.unlock(); return e; },

  // ---- time
  QueryPerformanceFrequency(p) { this.set64(p, 10000000); return TRUE; }, QueryPerformanceCounter(p) { return after(this.threads.yield(), () => { this.set64(p, Math.round((now() + 1e6) * 10000)); return TRUE; }); },
  GetTickCount() { return (now() + 1e6) >>> 0; }, GetTickCount64() { return Math.floor(now() + 1e6); }, timeGetTime() { return (now() + 1e6) >>> 0; }, timeBeginPeriod: nothing, timeEndPeriod: nothing,
  GetSystemTimeAsFileTime(p) { const high = moment(Date.now()); this.set32(p, low); this.set32(p + 4, high); }, GetSystemTimePreciseAsFileTime(p) { FUNCTIONS.GetSystemTimeAsFileTime.call(this, p); },
  GetSystemTime(p) { const d = new Date(); [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDay(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()].forEach((v, k) => this.set16(p + k * 2, v)); },
  GetLocalTime(p) { const d = new Date(); [d.getFullYear(), d.getMonth() + 1, d.getDay(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()].forEach((v, k) => this.set16(p + k * 2, v)); },

  GetTimeZoneInformation(p) { this.zero(p, 172); this.set32(p, new Date().getTimezoneOffset()); return 0; },
  FileTimeToSystemTime(from, p) { const d = new Date(Number(this.m.view.getBigInt64(from, true) / 10000n - 11644473600000n)); [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDay(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()].forEach((v, k) => this.set16(p + k * 2, v)); return TRUE; },
  SystemTimeToFileTime(p, to) { const n = (k) => this.u16(p + k * 2); this.set64(to, (BigInt(Date.UTC(n(0), n(1) - 1, n(3), n(4), n(5), n(6), n(7))) + 11644473600000n) * 10000n); return TRUE; },

  // ---- files and text on the console
  ...both('CreateFile', function (text, name, access, share) { return open.call(this, text(name), access, this.arg(4)); }),
  CloseHandle(h) { if (this.common.is(h)) return this.common.close(h) ? TRUE : this.fail(BAD_HANDLE); if (CORE) return this.far(); return this.handles.delete(h) ? TRUE : this.fail(BAD_HANDLE); }, GetFileType(h) { return h === OUT || h === ERR || h === IN ? 3 : this.handles.get(h)?.file ? 1 : this.fail(BAD_HANDLE); },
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
  async DestroyWindow(id) { const w = this.windows.get(id); if (!w) return this.fail(1400); if (w.thread !== this.me.id) return this.fail(5); await destroy.call(this, w); return TRUE; },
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
  PostThreadMessageW(to, message) { const at = threadOf(this, to); if (!at || this.m.cells[at + THING.VALUE]) return this.fail(1444); this.m.cells[this.common.life(this.m.cells[at + THING.OWNER]) + LIFE.WINDOWS] = 1; this.queue.push({ to, w: 0, message, a: this.raw(2), b: this.raw(3), time: performance.now() - this.began }); return TRUE; }, PostThreadMessageA(to, message) { return FUNCTIONS.PostThreadMessageW.call(this, to, message); },
  SendMessageW(id, message) { const w = this.windows.get(id); return w ? this.send(w, message, this.raw(2), this.raw(3)) : 0; },
  SetTimer(id, n, every, call) { // each window has numbers of its own for its timers, and one without a window gets a number from us
    if (!id && !this.timers.has('0 ' + n)) n = this.timed = (this.timed ?? 0) + 1; this.timers.set(id + ' ' + n, { n, to: this.windows.get(id)?.thread ?? this.me.id, w: id, every, call, next: performance.now() + every }); return n || 1;
  }, KillTimer(id, n) { return this.timers.delete(id + ' ' + n) ? TRUE : this.fail(BAD_ARGUMENT); },
  GetClientRect(id, p) { const w = this.windows.get(id); if (!w) return this.fail(1400); this.rect(p, 0, 0, w.width, w.height); return TRUE; }, GetWindowRect(id, p) { return FUNCTIONS.GetClientRect.call(this, id, p); },
  AdjustWindowRect(p, style) { const { side, top } = frame(style); this.rect(p, this.i32(p) - side, this.i32(p + 4) - top, this.i32(p + 8) + side, this.i32(p + 12) + side); return TRUE; }, AdjustWindowRectEx(p, style) { return FUNCTIONS.AdjustWindowRect.call(this, p, style); },
  ...both('SetWindowText', function (text, id, p) { const w = this.windows.get(id); if (!w) return this.fail(1400); w.title = text(p); if (w === this.front) this.host.screen?.title(w.title); return TRUE; }), ...both('MessageBox', function (text, id, body, title) { this.host.print(`[${text(title)}] ${text(body)}\n`); return 1; }),
  SetWindowLongPtrW(id, n) { const d = this.windows.get(id)?.data, old = d?.get(n) ?? 0n; d?.set(n, this.raw(2)); return old; }, GetWindowLongPtrW(id, n) { return this.windows.get(id)?.data.get(n) ?? 0; },
  LoadCursorW: () => 0x20, LoadCursorA: () => 0x20, LoadIconW: () => 0x24, LoadIconA: () => 0x24, SetCursor(shape) { const old = this.shape ?? 0x20; this.shape = shape; this.holds(); return old; }, GetCursor() { return this.shape ?? 0x20; }, SetCapture(id) { const old = this.captured ?? 0; this.captured = id; return old; }, GetCapture() { return this.captured ?? 0; }, ReleaseCapture() { this.captured = 0; return TRUE; }, ShowCursor(on) { this.cursor = (this.cursor ?? 0) + (on ? 1 : -1); this.holds(); return this.cursor; }, ClipCursor: yes, SetCursorPos: yes, GetCursorPos(p) { this.set32(p, this.pointer[0]); this.set32(p + 4, this.pointer[1]); return TRUE; }, ScreenToClient: yes, ClientToScreen: yes,
  
  // 78 and 79 are the size of all screens together. Unreal lays its map for finding the button under the mouse over that:
  // with 0 by 0 every click misses.
  GetSystemMetrics: (n) => ({ 0: SCREEN[0], 1: SCREEN[1], 4: 23, 5: 1, 6: 1, 7: 8, 8: 8, 11: 32, 12: 32, 13: 32, 14: 32, 19: 1, 36: 4, 37: 4, 43: 3, 49: 16, 50: 16, 68: 4, 69: 4, 75: 1, 78: SCREEN[0], 79: SCREEN[1], 80: 1, 81: 1 })[n] ?? 0, GetForegroundWindow() { return this.focus?.id ?? 0; }, GetFocus() { return this.focus?.id ?? 0; }, async SetFocus(id) { const old = this.focus?.id ?? 0, w = this.windows.get(id); if (w && w.id !== old) await front.call(this, w); return old; }, GetActiveWindow() { return this.focus?.id ?? 0; }, async SetForegroundWindow(id) { const w = this.windows.get(id); if (!w) return this.fail(1400); if (w !== this.focus) await front.call(this, w); return TRUE; },
  GetKeyState(n) { const k = this.keys[n & 255]; return (k & 0x80 ? 0xff80 : 0) | (k & 1); }, GetAsyncKeyState(n) { for (let e; (e = this.host.screen?.next(0));) this.happened(e); return this.keys[n & 255] & 0x80 ? 0x8000 : 0; },
  RegisterRawInputDevices(p, n) { for (let k = 0; k < n; k++) { const at = p + k * 16, what = this.u16(at + 2); if (this.u32(at + 4) & 1) this.moves.delete(what); else this.moves.set(what, true); } this.holds(); return TRUE; },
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
Object.assign(FUNCTIONS, MORE, NETWORK, DRAWING, OBJECTS, DIRECT3D, SOUND);
FUNCTIONS.WSAWaitForMultipleEvents = function (n, list, all, ms) { this.net?.pull(); return waitMany.call(this, n, list, all, ms); };
for (const name of [...SYSTEM_WAITS, ...NETWORK_WAITS, ...GRAPHICS_WAITS]) WAITS.add(name);
WAITS.add('RaiseException'); if (CORE) for (const name of ASKS) WAITS.add(name);

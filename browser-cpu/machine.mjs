// A 64-bit Windows program's memory and processor, inside a WebAssembly memory. Functions are translated the first
// time they are called, together with the functions they call, and then stay translated.
import { BASE, CELL, COUNT, MANY, STACK, now, Stop } from './core.mjs';
import { Body, F64, I32, I64, module, move, packed } from './wasm.mjs';
import { decode } from './decode.mjs';
import { analyse, frame, UNKNOWN } from './flow.mjs';
import { Rare } from './rare.mjs';
import { Column, Ledger, answer, shared } from './ledger.mjs';
import { free } from './tidy.mjs';
import { JUMPS } from './jumps.mjs';
import { plan, translate, helpers, keepers, odd, unmet, CACHE, FIRST, ODD, REGS, SPARE, XMMS, TYPES, FAULT, RAISE } from './translate.mjs';

const RAX = 0, RCX = 1, RDX = 2, RSP = 4, GIVEN = [RCX, RDX, 8, 9];
const HOST = RAISE; // addresses from here up stand for functions of the host. Their low half is never 0: that means an empty place in the cache
const BEHIND = RAISE + 0x80000; // from here up: functions of the program that somebody else answers for (see turn()). Room for 28,000 of the host's below it
const CELLS = BASE + 0x3000, LOW = BASE + 0x10000; // table slots of functions that do not start at a 16th byte
const GB4 = 4294967296, MERGE = 256, LARGE = 32; // how many functions from small modules make one large module, and when a module is large enough by itself
const PAGE = 65536, STEP = 1024; // memory grows by at least this many pieces of 64 KB: one step takes the browser 2 to 50 milliseconds, however small it is
// Safari's engine can copy all of the memory each time it grows, also what nobody ever wrote to, and needs room for both meanwhile. 1.10 begins
// with 512 MB, and Windows' own page near 2 GB comes a second later: that alone took 800 MB for a moment, and 300 MB for good. So there a
// large program gets a lot at once, if the browser agrees. Memory that is not used yet is only a promise.
const begin = (pieces) => {
  const make = (initial) => new WebAssembly.Memory({ initial, maximum: 65536, shared: MANY });
  if (!JUMPS && !MANY && pieces >= 8192) for (const all of [49152, 40960, 33024]) if (all > pieces) try { return make(all); } catch { /* less, then */ } return make(pieces);
};
export const PAUSES = typeof WebAssembly.Suspending === 'function'; // can a running program be paused? Threads need it
const MEMORY = { module: 'nova', name: 'memory', memory: { min: 1, max: 65536, shared: MANY } }, TABLE = { module: 'nova', name: 'table', table: { min: 1 } };

// pcmpistri and pcmpestri: where in the second text something of the first is found. Gives ecx, then a number with the
// sign flag, zero, carry and overflow.
function search(v, k, counted) {
  const wide = k & 1, n = wide ? 8 : 16, signed = k & 2, from = [SPARE + 16, SPARE + 32];
  const char = (t, j) => (wide ? (signed ? v.getInt16(from[t] + j * 2, true) : v.getUint16(from[t] + j * 2, true)) : signed ? v.getInt8(from[t] + j) : v.getUint8(from[t] + j));
  const size = (t) => { if (counted) { const c = v.getBigInt64(SPARE + 48 + t * 8, true), a = c < 0n ? -c : c; return a > n ? n : Number(a); } for (let j = 0; j < n; j++) if (!char(t, j)) return j; return n; };
  const a = size(0), b = size(1), all = Array.from({ length: n }, (_, j) => j), how = (k >> 2) & 3;
  let hit = all.map((j) => {
    if (how === 0) return j < b && all.some((i) => i < a && char(0, i) === char(1, j));
    if (how === 1) return j < b && all.some((i) => !(i & 1) && i + 1 < a && char(0, i) <= char(1, j) && char(1, j) <= char(0, i + 1));
    if (how === 2) return j < a && j < b ? char(0, j) === char(1, j) : j >= a && j >= b;
    return all.every((i) => i + j >= n || i >= a || (i + j < b && char(0, i) === char(1, i + j)));
  });
  if (k & 16) hit = hit.map((h, j) => (k & 32 && j >= b ? h : !h));
  const at = k & 64 ? hit.lastIndexOf(true) : hit.indexOf(true);
  return [at < 0 ? n : at, a < n ? 0x80000001 : 1, b < n ? 1 : 0, at < 0 ? 0 : 1, hit[0] ? 1 : 0];
}

// The same as WebAssembly for the four kinds that Microsoft's C library uses to find a text or the last place of a letter;
// everything else goes to `ask`. Takes the place of `ask` for translated code.
function seek() {
  const c = new Body(2), A = SPARE + 16, B = SPARE + 32, [a, b, hit, k] = [0, 0, 0, 0].map(() => c.local(I32));
  for (const [kind, wide, any] of [[0x0c, 0, 0], [0x0d, 1, 0], [0x40, 0, 1], [0x41, 1, 1]]) {
    const n = wide ? 8 : 16, t = wide ? 'i16x8.' : 'i8x16.', full = (1 << n) - 1, size = (at, to) => c.i32(0).mem('v128.load', at).i32(0).op(t + 'splat', t + 'eq', t + 'bitmask').i32(1 << n).op('i32.or', 'i32.ctz').set(to);
    c.get(1).i32(3).op('i32.eq').get(0).i64(kind).op('i64.eq', 'i32.and').if();
    size(A, a); size(B, b); c.i32(any ? 0 : full).set(hit).i32(0).set(k);
    c.block(); const out = c.depth; c.loop(); const top = c.depth;
    c.get(k).get(a).op('i32.ge_u').brIf(out);
    if (any) c.get(hit); // equal any: a letter of the first text. Otherwise: the first text as a whole, which may go on after the end
    c.i32(0).mem('v128.load', B).get(k); if (wide) c.i32(1).op('i32.shl'); c.mem(wide ? 'i32.load16_u' : 'i32.load8_u', A).op(t + 'splat', t + 'eq', t + 'bitmask').i32(1).get(b).op('i32.shl').i32(1).op('i32.sub', 'i32.and');
    if (any) c.op('i32.or'); else c.i32(full << n).op('i32.or').get(k).op('i32.shr_u').get(hit).op('i32.and');
    c.set(hit).get(k).i32(1).op('i32.add').set(k).br(top).end().end();
    c.i32(0).get(hit); if (any) { const none = c.local(I32); c.op('i32.clz').set(none).i32(31).get(none).op('i32.sub').i32(n).get(hit).op('select'); } else c.i32(1 << n).op('i32.or', 'i32.ctz');
    c.mem('i32.store', SPARE).i32(0).i32(0x80000001 | 0).i32(1).get(a).i32(n).op('i32.lt_u', 'select').mem('i32.store', SPARE + 4).i32(0).get(b).i32(n).op('i32.lt_u').mem('i32.store', SPARE + 8);
    c.i32(0).get(hit).i32(0).op('i32.ne').mem('i32.store', SPARE + 12).i32(0).get(hit).i32(1).op('i32.and').mem('i32.store', SPARE + 16).op('return').end();
  }
  return c.get(0).get(1).call(0);
}

// A module with translated functions, which go into the table one after another.
export const pack = (bodies, map) => module({
  types: TYPES, functions: [...helpers(map), ...bodies], block: [FIRST, bodies.length],
  imports: [{ module: 'nova', name: 'resolve', func: 1 }, { module: 'nova', name: 'stop', func: 2 }, { module: 'nova', name: 'divide', func: 3 }, { module: 'nova', name: 'ask', func: 2 }, { module: 'nova', name: 'spin', func: 5 }, { module: 'nova', name: 'odd', func: 4 }, { module: 'nova', name: 'first', number: true }, MEMORY, TABLE],
});

// For finding faults: the names of the functions, so that an error says where in the program it happened.
function called(code, names) {
  const number = (n) => { const o = []; do { o.push((n & 127) | (n > 127 ? 128 : 0)); n >>>= 7; } while (n); return o; }, text = (s) => [...number(s.length), ...new TextEncoder().encode(s)];
  const list = [...number(names.length), ...names.flatMap(([n, s]) => [...number(n), ...text(s)])], body = [...text('name'), 1, ...number(list.length), ...list], out = new Uint8Array(code.length + 1 + number(body.length).length + body.length);
  out.set(code); out.set([0, ...number(body.length), ...body], code.length); return out;
}

const LEFT = 6000; // bytes of rubbish that translating one instruction leaves behind (measured in Safari's engine)
export class Machine {
  // megabytes: how much memory to begin with. Never more than 4 GB: an address is its low 32 bits.
  // together: how many functions to translate at once. More makes more calls direct, and the first call slower.
  // memory: what the first of several cores made, for the others.
  constructor({ megabytes = 64, together = 64, memory } = {}) {
    this.memory = memory ?? begin(megabytes * 16);
    this.table = new WebAssembly.Table({ initial: 1024, element: 'anyfunc' });
    this.litter = null; this.fresh = false; this.got = new Map(); this.wants = undefined; // fresh: translate on a call stack of its own. Only for programs that can be paused
    this.used = 5; this.together = together; // slot 0 means "not translated yet", see unmet() in translate.mjs, slot 1 is odd(), and then come the keepers()
    const l = this.ledger = new Ledger(); // by address, for every function (see ledger.mjs):
    this.slots = new Column(l, Int32Array); // table slot
    this.facts = new Column(l, Uint32Array, shared, answer); // what a caller must know about that function
    this.known = new Column(l, Uint8Array, (n) => n + 1, (v) => v - 1); // how many instructions, for functions small enough to put inside their callers
    this.called = new Column(l, Uint8Array); // somebody calls it, so a function begins there
    this.low = new Column(l, Int32Array); this.high = new Column(l, Int32Array); // how far its code reaches down from there, and up
    this.asks = 0; this.places = new Map(); this.hosts = []; this.waits = new Set(); this.leaps = new Set(); this.quick = new Map();
    this.far = new Map(); this.turned = new Map(); this.behind = []; this.farList = ''; // see turn()
    this.loose = []; this.many = 0; this.wary = []; this.images = []; // wary: places whose code changes while the program runs
    this.image = this.map = null; this.stack = STACK;
    this.stats = { modules: 0, functions: 0, bytes: 0, instructions: 0, ms: 0 };
    this.refresh(); if (!memory) { this.cells[CELL.TOP] = 16; this.cells[CELL.SIZE] = this.bytes.length / PAGE; this.cells[CELL.HOSTS] = 3; } // the first megabyte is the layer's own
    this.nova = {
      memory: this.memory, table: this.table,
      resolve: (address) => { // 0: not translated yet, and it has to be done on a call stack of its own (see wanted() in translate.mjs)
        const a = BigInt.asUintN(64, address); if (!this.fresh) return this.resolve(a);
        const s = this.got.get(a), ready = this.ready(Number(a)); if (s !== undefined) { this.got.delete(a); if (!ready) return s; } // could not be translated: the slot of what tells the program so
        if (ready) return this.resolve(a); this.wants = a; return 0;
      },
      stop: (pc, why) => {
        const at = '0x' + BigInt.asUintN(64, pc).toString(16);
        if (why === 1) { // where to go on: there, if it can be read by now. Otherwise the program is told what a real processor would tell it, and may have an answer to that
          if (this.changed(Number(BigInt.asUintN(64, pc)))) { this.view.setBigInt64(SPARE, pc, true); return; }
          const what = `an instruction this layer does not know yet, at ${at}: ${this.why(pc)}`; if (!this.missed) throw new Stop(what);
          this.missed('instruction', what);
          this.view.setBigInt64(FAULT, pc, true); this.view.setBigInt64(FAULT + 8, pc, true); this.view.setBigInt64(FAULT + 16, 0xc000001dn, true); this.view.setBigInt64(SPARE, BigInt(RAISE), true); return;
        }
        throw new Stop(why === 2 ? `a switch went outside its table at ${at}` : `the program stopped itself at ${at}`);
      },
      divide: (by, signed) => this.divide(by, signed),
      ask: (given, what) => this.ask(given, what),
      spin: PAUSES ? new WebAssembly.Suspending(() => { const a = this.wants; if (a === undefined) return this.spin?.(); this.wants = undefined; return Promise.resolve().then(() => { this.got.set(a, this.resolve(a)); }); }) : () => {},
    };
    this.host(() => { if (!this.raise) throw new Error('the program stopped itself at 0x' + this.view.getBigUint64(FAULT, true).toString(16)); return this.raise(); }, true, true, null, 0); // is at RAISE
    this.exit = this.host(() => {}, false, false, null, 1); // where a call from outside comes back to
    { const s = this.slot(), code = module({ types: TYPES, imports: [{ module: 'nova', name: 'ask', func: 2 }, MEMORY, TABLE], functions: [{ type: 2, body: seek() }], elements: [[s, 1]] }); new WebAssembly.Instance(new WebAssembly.Module(code), { nova: this.nova }); this.nova.ask = this.table.get(s); }
    this.nova.odd = () => {}; this.instantiate(pack([{ type: 0, body: unmet() }, { type: 4, body: odd() }, ...keepers()]), 0, []); this.nova.odd = this.table.get(1);
    this.pausable = new Map(); // table slot -> the same function, called in a way that lets it be paused
  }
  refresh() { const b = this.memory.buffer; this.view = new DataView(b); this.bytes = new Uint8Array(b); this.regs = new BigInt64Array(b, REGS, 16); this.words = new Uint32Array(b); this.cells = new Int32Array(b); }
  look() { if (this.bytes.length < this.cells[CELL.SIZE] * PAGE) this.refresh(); } // has another core made the memory larger?
  get top() { return this.cells[CELL.TOP] * PAGE; }
  room(end) { // makes sure the memory reaches to `end`
    this.look(); if (end <= this.bytes.length) return;
    const need = Math.ceil((end - this.bytes.length) / PAGE), left = 65536 - this.bytes.length / PAGE; let was;
    const grow = (n) => { try { was = this.memory.grow(n); return true; } catch { return false; } };
    // A device that is short of memory gives a little where it refuses a lot, and more once we let go of what can be made again.
    if (!grow(Math.min(left, Math.max(need, STEP))) && !grow(need)) { this.short?.(); if (!grow(need)) throw new Stop(`this device has no memory left for the program (it uses ${Math.round(this.bytes.length / 2 ** 20)} MB)`); }
    this.refresh(); const size = this.bytes.length / PAGE; for (let n; (n = Atomics.load(this.cells, CELL.SIZE)) < size;) Atomics.compareExchange(this.cells, CELL.SIZE, n, size);
    if (end > this.bytes.length && was !== undefined) this.room(end);
  }
  apart(size) { this.dlls = { at: this.reserve(size), end: this.top }; }
  place(size) { const d = this.dlls, n = Math.ceil(size / 65536) * 65536; if (!d || d.at + n > d.end) return this.reserve(size); d.at += n; return d.at - n; }
  reserve(size) { // new memory, all zero. Goes around the one page that Windows keeps at a fixed place (see page() in windows.mjs)
    const n = Math.ceil(size / PAGE) * PAGE, f = this.fixed;
    for (;;) {
      const top = this.top, over = f && top < f.to && top + n > f.from, at = over ? f.to : top;
      if (at + n > GB4) throw new Stop('the program needs more than the 4 GB it can have in a tab');
      if (Atomics.compareExchange(this.cells, CELL.TOP, top / PAGE, (at + n) / PAGE) !== top / PAGE) continue; // another core was first
      this.room(at + n); if (over && f.from > top) this.left?.(top, f.from - top); return at;
    }
  }
  why(pc) { try { return plan(this.view, Number(pc), this.link(new Map(), new Map())).first.list[0].why ?? 'no translation'; } catch (e) { return e.message; } }

  // Programs that unpack themselves write code and then run it. Whoever makes code writable, or runs what could not be
  // read before, is about to have or has had it changed: what was translated from there is forgotten.
  isWary(a) { return this.wary.some(([from, to]) => a >= from && a < to); }
  forget(from, to) {
    const { size, addresses } = this.ledger, [slots, facts, known, low, high] = [this.slots, this.facts, this.known, this.low, this.high].map((c) => c.data);
    for (let n = 0; n < size; n++) {
      const a = addresses[n]; if (known[n] && a >= from - 1024 && a < to && !this.far.has(a)) known[n] = 0;
      if (!high[n] || a + high[n] < from || a - low[n] >= to) continue;
      slots[n] = facts[n] = low[n] = high[n] = 0;
      const cell = this.cell(a), at = CACHE + (((a % GB4) >>> 4) & 1023) * 8;
      if (cell) this.view.setUint32(cell, 0, true);
      if (this.view.getUint32(at, true) === a % GB4) this.view.setUint32(at, 0, true);
    }
    this.loosen();
    this.rare?.forget();
  }
  changed(pc) {
    try { decode(this.view, pc); } catch { return false; }
    this.forget(pc, pc + 1); return true;
  }
  // The same for an instruction that reports an error: a program that unpacks itself ends with a jump into what it has just
  // unpacked, and that was read, still packed, together with the unpacking. -> where to go on, or 0 when the error is real.
  outdated(code) {
    const pc = Number(this.view.getBigUint64(FAULT + 24, true)); this.view.setBigInt64(FAULT + 24, 0n, true); if (!pc) return 0;
    try { const i = decode(this.view, pc); if (i.code === code && (i.op === 'raise' || i.op === 'trap')) return 0; } catch { /* goes on there, and what is unknown is dealt with there */ }
    this.forget(pc, pc + 1); return pc;
  }

  link(index, facts, wary = false, entry = 0) {
    const image = this.images.find((i) => entry >= i.low && entry < i.high) ?? this.image;
    this.look(); const look = !!this.spy?.(entry); // spy: for finding faults: remember every instruction. Very slow
    const handled = wary || !this.images.some((i) => entry >= i.low && entry < i.high); // code that was made or unpacked while running: there an error may be on purpose
    if (wary) return { image, look, handled, map: this.map, isFunction: (a) => this.called.has(a), index: () => -1, cell: (a) => this.cell(a), about: () => UNKNOWN };
    return {
      image, look, handled, map: this.map, known: this.known,
      isFunction: (a) => this.called.has(a),
      index: (a) => (this.far.has(a) ? -1 : index.get(a) ?? -1),
      cell: (a) => this.cell(a),
      about: (a) => (this.far.has(a) ? UNKNOWN : facts.get(a) ?? this.facts.get(a) ?? UNKNOWN),
    };
  }
  cell(a) { // where in memory the table slot of the function at `a` is kept, or 0
    const m = this.map, off = m ? a - m.start : -1;
    if (off >= 0 && off < m.count * 16 && off % 16 === 0) return m.at + off / 4;
    let at = this.places.get(a);
    if (at === undefined) { at = CELLS + this.places.size * 4; if (at >= LOW) return 0; this.places.set(a, at); this.view.setUint32(at, this.slots.get(a) ?? 0, true); }
    return at;
  }
  span(a, low, high) { this.low.set(a, a - low); this.high.set(a, high - a); } // the first and the last byte of its code
  aim(a, slot) { const cell = this.cell(a); if (cell) this.view.setUint32(cell, this.far.has(a) ? 0 : slot, true); }

  // ---- redirects. A match server changes what some of the game's functions do: whoever calls one gets the server's instead,
  // and the server may call the one behind it. On a real processor it writes a jump over the function's first bytes, and 1.10
  // closes when it finds its code changed. Here not one byte changes: calls go through a list, and the list says somebody else.
  // For that, calls to such a function must not be translated as direct ones, so which ones may be redirected is known before
  // the program starts: turnable(). The same list everywhere, so the function behind a redirect has the same address on every core.
  turnable(list) {
    for (const a of list) if (!this.far.has(a)) { this.far.set(a, BEHIND + this.behind.length * 16); this.behind.push(a); this.known.set(a, 0); this.called.add(a); }
    this.farList = this.behind.length ? ':' + this.behind.reduce((n, a) => Math.imul(n ^ (a % GB4), 16777619) >>> 0, 0x811c9dc5).toString(36) : '';
  }
  turn(a, to) { // from now on whoever calls `a` gets `to`; 0: the function itself again
    if (!this.far.has(a)) this.turnable([a]); // too late for calls that are already translated as direct ones: whoever asks should know
    if (to) this.turned.set(a, to); else this.turned.delete(a); this.loosen();
  }
  loosen() { for (const a of this.far.keys()) { this.aim(a, 0); const at = CACHE + (((a % GB4) >>> 4) & 1023) * 8; if (this.view.getUint32(at, true) === a % GB4) this.view.setUint32(at, 0, true); } if (this.turned.size) this.bytes.fill(0, CACHE, CACHE + 8192); }

  // For code that nobody has called for a while (see round() in saved.mjs): what callers remember, those of redirected functions too, and what holds on to a module.
  unlink() { this.loosen(); this.bytes.fill(0, CACHE, CACHE + 8192); }
  empty(first, count = 1) { for (let s = first; s < first + count; s++) { this.table.set(s, null); this.pausable.delete(s); } }

  slot() { if (this.used === this.table.length) this.table.grow(this.table.length); return this.used++; }

  meant(a) { return a >= BEHIND && a < BEHIND + this.behind.length * 16 ? this.behind[(a - BEHIND) / 16] : this.turned.size ? this.turned.get(a) ?? a : a; }
  ready(a) { return a < 65536 || this.slots.has(this.meant(a)); }
  // The table slot of the function at `address`, translated now if nobody has called it before.
  resolve(address) {
    const a = Number(address);
    if (a < 65536) { // a function that is not there: a real processor says so, and the program may have an answer
      if (!this.raise) throw new Stop('the program called a function that is not there (an empty address)');
      this.view.setBigInt64(FAULT, BigInt(a), true); this.view.setBigInt64(FAULT + 8, BigInt(a), true); this.view.setBigInt64(FAULT + 16, 0xc0000005n, true); return this.resolve(BigInt(RAISE));
    }
    if (!(++this.asks & 255)) this.saved?.round();
    const to = this.meant(a);
    if (!this.slots.has(to)) { if (to >= HOST) this.wrap(to); else if (!this.saved?.find(to)) { this.compile(to); if (this.lostAt === to) { this.lostAt = 0; return this.resolve(BigInt(RAISE)); } } }
    const s = this.slots.get(to), at = CACHE + (((a % GB4) >>> 4) & 1023) * 8; if (this.saved?.outs) this.saved.wake(s);
    this.view.setUint32(at, a % GB4, true); this.view.setUint32(at + 4, s, true);
    const cell = this.places.get(a) ?? (this.far.has(a) ? this.cell(a) : 0);
    if (cell) this.view.setUint32(cell, s, true);
    return s;
  }

  // Translates the function at `entry`. Should that fail, or the browser refuse the result, it is tried by itself, with what
  // memory can be found, and if that fails as well only this one function is lost: whoever calls it gets the error of an
  // instruction that does not exist, which programs have an answer to, and the rest goes on.
  compile(entry) {
    if (!this.missed) { this.build(entry, this.isWary(entry)); return; }
    try { this.build(entry, this.isWary(entry)); } catch (first) {
      if (first instanceof Stop) throw first;
      this.short?.(); try { this.build(entry, true); return; } catch (e) {
        if (e instanceof Stop) throw e;
        this.missed('instruction', `a function that could not be translated, at ${entry.toString(16)}: ${e.message}`);
        this.view.setBigInt64(FAULT, BigInt(entry), true); this.view.setBigInt64(FAULT + 8, BigInt(entry), true); this.view.setBigInt64(FAULT + 16, 0xc000001dn, true); this.lostAt = entry;
      }
    }
  }
  build(entry, wary) { // wary: one function at a time, and nothing taken for granted about the others
    const t = performance.now(), index = new Map(), facts = new Map(), plans = [], todo = [entry], link = this.link(index, facts, wary, entry);
    this.called.add(entry);
    while (todo.length && plans.length < this.together) {
      const a = todo.shift();
      if (index.has(a) || this.slots.has(a) || a >= HOST || (a !== entry && (this.isWary(a) || this.saved?.knows(a)))) continue; // what is in the file already is taken from there once it is called
      index.set(a, FIRST + plans.length);
      const f = plan(this.view, a, link);
      plans.push(f);
      if (this.lacking) for (const b of f.blocks) for (const i of b.list) if (i.op === 'missing') this.lacking(i);
      for (const c of f.targets) { this.called.add(c); if (!wary) todo.push(c); }
    }
    // What each function reads and changes depends on the functions it calls, and those may call it in turn. Begin with
    // "nothing" and let it grow until it fits everywhere: first what is changed, then, knowing that, what is read.
    const callers = new Map(plans.map((f) => [f.address, []]));
    for (const f of plans) { facts.set(f.address, { reads: 0, writes: 0, open: false }); for (const c of new Set(f.targets)) callers.get(c)?.push(f); }
    const until = (grew) => { const left = new Set([...plans].reverse()); for (const f of left) { left.delete(f); if (grew(f, facts.get(f.address))) for (const g of callers.get(f.address)) left.add(g); } };
    until((f, old) => {
      const k = frame(f, f.about);
      if (k.open === old.open && k.writes === old.writes && !!k.ruled === !!old.ruled) return false;
      facts.set(f.address, k); return true;
    });
    until((f, old) => {
      analyse(f, f.about, old);
      const reads = (old.reads | ((f.first.liveIn | f.through) & ~(1 << RSP))) >>> 0;
      if ((old.open && !old.ruled) || reads === old.reads) return false;
      facts.set(f.address, { ...old, reads }); return true;
    });

    const bodies = plans.map((f) => ({ type: 0, ...packed(translate(f, link)) })), slots = plans.map(() => this.slot()), code = pack(bodies, this.map);
    free(this.last); this.last = code;
    this.instantiate(code, slots[0], plans);
    const kept = this.saved && plans.map((f, n) => this.saved.about(f, facts.get(f.address), bodies[n].moves));
    if (plans.length >= LARGE) this.saved?.keep(kept, code, slots[0]); else { this.loose.push(bodies.map((b, n) => ({ ...b, address: plans[n].address, slot: slots[n], kept: kept?.[n] }))); this.many += plans.length; }
    plans.forEach((f, n) => {
      this.slots.set(f.address, slots[n]); this.facts.set(f.address, facts.get(f.address));
      this.span(f.address, ...f.blocks.reduce(([low, high], b) => [Math.min(low, b.pc), Math.max(high, b.list.at(-1).next)], [Infinity, 0]));
      this.aim(f.address, slots[n]);
      this.stats.instructions += f.blocks.reduce((sum, b) => sum + b.list.length, 0);
    });
    this.stats.modules++; if (this.many >= MERGE) this.gather();
    this.stats.functions += plans.length; this.stats.bytes += code.length; this.stats.ms += performance.now() - t; this.litter?.(plans.reduce((n, f) => n + f.blocks.reduce((sum, b) => sum + b.list.length, 0), 0) * LEFT);
  }

  // A function is translated when it is first called, together with those it calls that are new. That is often only one, and
  // the browser needs 25 KB and more around every module: 1.10 made 70,000 of them. So the functions of small modules are
  // put into a large one from time to time. Nothing leads to the small ones any more then, and the browser clears them away.
  gather() {
    const groups = this.loose; this.loose = []; this.many = 0; if (!groups.length) return;
    if (this.saved) groups.forEach((g, n) => { for (const f of g) f.kept.group = n; });
    const made = this.join(groups); if (!made) return; const { list, code, first } = made; // no room for a large one now: the small ones do the same
    this.stats.modules -= groups.length; this.saved?.keep(list.map((f) => f.kept), code, first); free(code);
  }
  // One module of groups of functions, each { address, slot, bytes, moves }. Those of a group call each other directly, by their
  // places in it. slot: where the function is now, or 0.
  join(groups) {
    const list = groups.flat(); let at = 0; for (const g of groups) { for (const f of g) move(f, at); at += g.length; }
    const code = pack(list, this.map), first = this.slot(); for (let k = 1; k < list.length; k++) this.slot();
    try { this.instantiate(code, first, list); } catch (e) { if (!this.missed) throw e; this.short?.(); return null; } this.stats.modules++;
    list.forEach((f, k) => {
      if ((this.slots.get(f.address) ?? 0) !== f.slot) return; // changed meanwhile: what is there now stays
      this.slots.set(f.address, first + k); if (f.slot) this.empty(f.slot); this.aim(f.address, f.slot = first + k);
    });
    this.unlink(); return { list, code, first };
  }

  instantiate(code, first, list) { new WebAssembly.Instance(new WebAssembly.Module(this.naming ? called(code, list.map((f, n) => [FIRST + n, this.naming(f.address)])) : code), { nova: { ...this.nova, first } }); }

  divide(by, signed) { // 128 bits by 64, for the rare case where rdx is more than a sign
    const v = this.view, d = signed ? by : BigInt.asUintN(64, by), low = v.getBigUint64(SPARE, true);
    if (d === 0n) throw new Stop('division by zero');
    const n = ((signed ? v.getBigInt64(SPARE + 8, true) : v.getBigUint64(SPARE + 8, true)) << 64n) | low, q = n / d;
    if (q !== (signed ? BigInt.asIntN(64, q) : BigInt.asUintN(64, q))) throw new Stop('division result too large');
    v.setBigInt64(SPARE, BigInt.asIntN(64, q), true); v.setBigInt64(SPARE + 8, BigInt.asIntN(64, n % d), true);
  }

  // cpuid, rdtsc and xgetbv. It describes a plain processor: a program that has a faster way for a newer one picks the plain way.
  ask(given, what) {
    const v = this.view, put = (...n) => n.forEach((x, k) => v.setUint32(SPARE + k * 4, x, true));
    if (what === 1) { const t = BigInt(Math.round(now() * 1e6)) * 3n; put(Number(t & 0xffffffffn), 0, 0, Number((t >> 32n) & 0xffffffffn)); return; } // as if 3 GHz
    if (what === 2) { put(3, 0, 0, 0); return; }
    if (what === 5) { const t = BigInt(Math.round(now() * 1e6)) * 3n; put(Number(t & 0xffffffffn), 0, 0, Number((t >> 32n) & 0xffffffffn)); return; } // rdtscp: the same with the number of the core
    if (what === 6 || what === 7) { (this.rare ??= new Rare(this)).run(Number(BigInt.asUintN(64, given)), what === 7); return; }
    if (what === 3) { put(...search(v, Number(given & 0xffn), !!(given & 256n))); return; }
    if (what === 4) { let crc = Number(given & 0xffffffffn); for (let k = 0; k < Number(given >> 32n); k++) { crc ^= v.getUint8(SPARE + k); for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (crc & 1 ? 0x82f63b78 : 0); } put(crc >>> 0); return; }
    const word = (s) => [...s].reduce((n, c, k) => n | (c.charCodeAt(0) << (k * 8)), 0), leaf = Number(given & 0xffffffffn);
    if (leaf === 0) put(1, word('Nova'), word('ayer'), word('64-l'));
    else if (leaf === 1) put(0x600f10, 0x10800, (1 << 23) | (1 << 20) | (1 << 19) | (1 << 13) | (1 << 9) | 1, (1 << 0) | (1 << 4) | (1 << 8) | (1 << 15) | (1 << 24) | (1 << 25) | (1 << 26)); // popcnt, SSE4.2 and 4.1, cmpxchg16b, SSSE3, SSE3 | sse, sse2, cmov
    else if (leaf === 0x80000000) put(0x80000006, 0, 0, 0);
    else if (leaf === 0x80000001) put(0x600f10, 0, 1, 1 << 29); // 64-bit
    else if (leaf >= 0x80000002 && leaf <= 0x80000004) { const name = 'Nova 64-bit layer'.padEnd(48, '\0').slice((leaf - 0x80000002) * 16); put(...[0, 4, 8, 12].map((k) => word(name.slice(k, k + 4)))); }
    else if (leaf === 0x80000006) put(0, 0, (512 << 16) | (6 << 12) | 64, 0); // memory is fetched 64 bytes at a time: programs divide by this
    else put(0, 0, 0, 0);
  }

  // A function of the host that the program can call: gets rcx, rdx, r8 and r9 as numbers and returns rax. A number that
  // needs all its 64 bits is in `regs`, and is given back as a BigInt. Nothing given back leaves rax as it was. One that `waits`
  // may return a promise of it: the program is paused until then.
  // One that `leaps` does not return but says in memory, registers and all, where the program goes on.
  // quick(body): writes the usual case as WebAssembly, which returns; what it lets through goes to `call`.
  // index: its number, when it already has one: the same function has the same one on every core.
  host(call, waits = false, leaps = false, quick = null, index = Atomics.add(this.cells, CELL.HOSTS, 1)) { this.hosts[index] = call; if (waits) this.waits.add(call); if (leaps) this.leaps.add(call); if (quick) this.quick.set(call, quick); return HOST + index * 16; }
  wrap(a) {
    const index = (a - HOST) / 16; if (!this.hosts[index]) this.lacks?.(index); const call = this.hosts[index]; // made on another core?
    if (!call) throw new Stop('call to unknown address 0x' + a.toString(16));
    const leaps = this.leaps.has(call);
    // Nearly every answer is a small whole number, which goes back as it is. NaN says: the answer is in `regs`.
    const give = (value) => { if (typeof value === 'number' && value > -9e15 && value < 9e15) return value; if (value !== undefined && !leaps) this.regs[RAX] = BigInt.asIntN(64, BigInt(value)); return NaN; };
    // In Safari a call during which the program may be paused takes a microsecond even when it is not, and any other a twentieth of
    // that. So every function is called the ordinary way. Infinity says that it gave a promise: the program is paused for that in a
    // call of its own, right after it, and what comes out of the promise is the answer.
    const pauses = PAUSES && this.waits.has(call), run = pauses ? (a, b, c, d) => { const value = call(a, b, c, d); if (!(value instanceof Promise)) return give(value); this.left = value.then(give); return Infinity; } : (a, b, c, d) => give(call(a, b, c, d));
    const wait = pauses ? new WebAssembly.Suspending(() => { const { left } = this; this.left = null; return left; }) : null;
    const c = new Body(5), s = this.slot(), quick = this.quick.get(call); quick?.(c); // a quick one may call function 1, the time in milliseconds
    [RSP, ...GIVEN].forEach((r, k) => c.i32(0).get(k).mem('i64.store', REGS + r * 8));
    const answer = c.local(F64); GIVEN.forEach((r, k) => c.get(k + 1).op('f64.convert_i64_s')); c.call(0).set(answer);
    if (pauses) c.get(answer).f64(Infinity).op('f64.eq').if().call(quick ? 2 : 1).set(answer).end();
    if (leaps) c.i64(-1).i64(0); else c.get(0).op('i32.wrap_i64').mem('i64.load').get(answer).get(answer).op('f64.eq').if(I64).get(answer).op('i64.trunc_sat_f64_s').op('else').i32(0).mem('i64.load', REGS + RAX * 8).end();
    const code = module({ types: [...TYPES, [[F64, F64, F64, F64], [F64]], [[], [F64]]], imports: [{ module: 'nova', name: 'run', func: TYPES.length }, ...(quick ? [{ module: 'nova', name: 'now', func: TYPES.length + 1 }] : []), ...(pauses ? [{ module: 'nova', name: 'wait', func: TYPES.length + 1 }] : []), MEMORY, TABLE], functions: [{ type: 0, body: c }], elements: [[s, 1 + (quick ? 1 : 0) + (pauses ? 1 : 0)]] });
    new WebAssembly.Instance(new WebAssembly.Module(code), { nova: { ...this.nova, run, now, wait } });
    this.slots.set(a, s);
  }

  // Loads a Windows program file and returns its exported functions by name. One that may be moved goes to the next free
  // place, any other to the address it asks for. find(file name, function name or number) -> address: what it imports.
  load(file, find) {
    const v = new DataView(file.buffer, file.byteOffset, file.byteLength), pe = v.getUint32(0x3c, true);
    if (v.getUint32(pe, true) !== 0x4550 || v.getUint16(pe + 4, true) !== 0x8664) throw new Error('not a 64-bit Windows program');
    const head = pe + 24, asked = Number(v.getBigUint64(head + 24, true)), size = v.getUint32(head + 56, true);
    const about = (n) => ({ at: v.getUint32(head + 112 + n * 8, true), size: v.getUint32(head + 116 + n * 8, true) });
    const moves = about(5).size > 0 && (v.getUint16(head + 70, true) & 0x40 || asked % GB4 < this.top), // Windows, too, moves an older one when its place is taken
      base = moves ? this.place(size) : asked, at = base % GB4;
    if (!moves && at < this.top) throw new Error('the program wants to be where the layer keeps its own things');
    this.room(at + size);
    this.bytes.set(file.subarray(0, v.getUint32(head + 60, true)), at);
    const sections = head + v.getUint16(pe + 20, true);
    let low = size, high = 0; // where its code is
    for (let n = 0; n < v.getUint16(pe + 6, true); n++) {
      const s = sections + n * 40, to = v.getUint32(s + 12, true), from = v.getUint32(s + 20, true), used = v.getUint32(s + 8, true);
      this.bytes.set(file.subarray(from, from + Math.min(v.getUint32(s + 16, true), used)), at + to);
      if (v.getUint32(s + 36, true) & 0x20000000) {
        if (high) this.wary.push([base + to, base + to + used]); // a second place with code: that is where programs that unpack themselves do it
        low = Math.min(low, to); high = Math.max(high, to + used);
      }
    }
    if (high > low) this.images.push({ base, low: base + low, high: base + high });
    if (!this.image && high > low) {
      const count = Math.ceil((high - low) / 16);
      this.image = { base, low: base + low, high: base + high };
      this.map = { start: base + low, low: (at + low) | 0, count, at: this.reserve(count * 4 * COUNT) }; // one for each core
    }
    const names = {}, table = v.getUint32(head + 112, true); let m = this.view;
    const text = (p) => { let s = ''; for (let c; (c = this.bytes[p++]);) s += String.fromCharCode(c); return s; };
    if (moves) for (let p = at + about(5).at, end = p + about(5).size; p < end;) { // addresses inside the program, to be moved along
      const page = at + m.getUint32(p, true), next = p + m.getUint32(p + 4, true);
      for (p += 8; p < next; p += 2) {
        const e = m.getUint16(p, true);
        if (e >> 12 === 10) { const w = page + (e & 4095); m.setBigUint64(w, BigInt.asUintN(64, m.getBigUint64(w, true) + BigInt(base) - BigInt(asked)), true); } else if (e >> 12) throw new Error('an address of a kind this layer cannot move: ' + (e >> 12));
      }
    }
    if (find && about(1).at) for (let d = at + about(1).at; m.getUint32(d + 12, true); d += 20) {
      const dll = text(at + m.getUint32(d + 12, true)), to = at + m.getUint32(d + 16, true), from = at + (m.getUint32(d, true) || m.getUint32(d + 16, true));
      for (let k = 0, w; (w = m.getBigUint64(from + k, true)); k += 8) {
        const a = find(dll, w >> 63n ? '#' + (w & 0xffffn) : text(at + Number(w & 0x7fffffffn) + 2));
        m = this.view; m.setBigInt64(to + k, BigInt(a), true); // finding it may have loaded another DLL, and memory that grew is a new view
      }
    }
    if (table) { // what it offers to others: an address, or as text the place where another file has it
      const e = at + table, all = m.getUint32(e + 28, true), first = m.getUint32(e + 16, true), end = table + v.getUint32(head + 116, true);
      const offer = (n) => { const to = m.getUint32(at + all + n * 4, true); return to >= table && to < end ? text(at + to) : base + to; };
      for (let n = 0; n < m.getUint32(e + 20, true); n++) if (m.getUint32(at + all + n * 4, true)) names['#' + (first + n)] = offer(n);
      for (let n = 0; n < m.getUint32(e + 24, true); n++) {
        const ordinal = m.getUint16(at + m.getUint32(e + 36, true) + n * 2, true);
        names[text(at + m.getUint32(at + m.getUint32(e + 32, true) + n * 4, true))] = offer(ordinal);
      }
    }
    const tls = about(9).at && at + about(9).at, place = (n) => Number(m.getBigUint64(tls + n, true));
    return {
      base, size, names, entry: base + v.getUint32(head + 16, true), stack: Number(v.getBigUint64(head + 72, true)),
      tls: tls ? { from: place(0), to: place(8), index: place(16), calls: place(24), zeroes: m.getUint32(tls + 32, true) } : null,
    };
  }

  // A function that ends as usual leaves rubbish in memory for the registers it hands back as they were, see analyse() in flow.mjs.
  // Whoever goes on from there with the registers in memory needs them: all of them now, or back as they were then.
  preserved(all) { if (!all) return this.bytes.slice(REGS, XMMS + 256); const r = new BigInt64Array(all.buffer, 0, 16); for (const n of [3, 5, 6, 7, 12, 13, 14, 15]) this.regs[n] = r[n]; this.bytes.set(all.subarray(XMMS - REGS + 96), XMMS + 96); }

  // Calls a function of the program the way Windows does. Whole numbers only; more than four go on the stack.
  call(address, ...values) {
    // The stack grows down inside the first megabyte. A host function that calls back into the program goes on below it.
    const outer = this.running, kept = outer ? this.bytes.slice(REGS, XMMS + 256) : null;
    let sp = (outer ? Number(this.regs[RSP]) : this.stack) - 32 - Math.max(0, values.length - 4) * 8; sp -= sp % 16;
    values.forEach((x, n) => { const w = BigInt.asIntN(64, BigInt(x)); if (n < 4) this.regs[GIVEN[n]] = w; else this.view.setBigInt64(sp + n * 8, w, true); });
    sp -= 8; this.view.setBigInt64(sp, BigInt(this.exit), true);
    this.regs[RSP] = BigInt(sp);
    this.running = true; let all = null; // all: the registers after a function that ended in an unusual way
    try {
      for (let to = address; to !== this.exit;) {
        const slot = this.resolve(BigInt(to)), at = this.regs[RSP];
        const [back, rax] = this.table.get(slot)(at, ...GIVEN.map((r) => this.regs[r]));
        if (back === -1n) { to = Number(this.view.getBigUint64(ODD, true)); all = this.preserved(); continue; } // it left everything in memory
        if (all) this.preserved(all); this.regs[RAX] = rax; this.regs[RSP] = at + 8n; to = Number(BigInt.asUintN(64, back));
      }
      return this.regs[RAX];
    } finally { this.running = outer; if (kept) this.bytes.set(kept, REGS); }
  }
  // The same for a program with threads: the call may be paused inside, so what it returns is a promise. `stack` is where
  // a new thread's stack begins; without it the call goes on below whatever the running thread is doing.
  async go(address, stack, ...values) {
    const kept = stack ? null : this.bytes.slice(REGS, XMMS + 256);
    let sp = (stack ?? Number(this.regs[RSP])) - 32 - Math.max(0, values.length - 4) * 8; sp -= sp % 16;
    values.forEach((x, n) => { const w = BigInt.asIntN(64, BigInt(x)); if (n < 4) this.regs[GIVEN[n]] = w; else this.view.setBigInt64(sp + n * 8, w, true); });
    sp -= 8; this.view.setBigInt64(sp, BigInt(this.exit), true);
    this.regs[RSP] = BigInt(sp);
    for (let to = address, all = null; to !== this.exit;) {
      const slot = this.resolve(BigInt(to)), at = this.regs[RSP];
      let f = this.pausable.get(slot);
      if (!f) this.pausable.set(slot, f = WebAssembly.promising(this.table.get(slot)));
      const [back, rax] = await f(at, ...GIVEN.map((r) => this.regs[r]));
      if (back === -1n) { to = Number(this.view.getBigUint64(ODD, true)); all = this.preserved(); continue; }
      if (all) this.preserved(all); this.regs[RAX] = rax; this.regs[RSP] = at + 8n; to = Number(BigInt.asUintN(64, back));
    }
    const value = this.regs[RAX];
    if (kept) this.bytes.set(kept, REGS);
    return value;
  }
  xmm(n) { return new DataView(this.memory.buffer, XMMS + n * 16, 16); }
}

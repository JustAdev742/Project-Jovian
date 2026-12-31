// Turns one x86-64 function into one WebAssembly function.
//
// Registers live in WebAssembly locals while a function runs, so the browser's own compiler can put them in real
// registers. A call hands over the stack pointer, rcx, rdx, r8 and r9 directly and gets rax back the same way; any other
// register goes through a fixed place in memory, and only where another function might look. Flags are not computed at
// all unless something reads them; a compare followed by a jump becomes a single WebAssembly compare.
import { JUMPS } from './jumps.mjs';
import { BASE, CELL, MANY } from './core.mjs';
import { RARE } from './rare.mjs';
import { Body, EXACT, I32, I64, F32, F64, V128 } from './wasm.mjs';
import { arrange, discover, prefer, shape, small, C, P, Z, S, O, ALL, ANSWER, GUARDED, RULED, SCRATCH, UNKNOWN, flagsOf } from './flow.mjs';

// Windows never maps the first 64 KB, so the layer keeps its own things there.
export const REGS = BASE + 0x100, ODD = BASE + 0x180, SPARE = BASE + 0x188, XMMS = BASE + 0x200, LOOK = BASE + 0x300, FAULT = BASE + 0x3a0, RAISE = 0x7ff000010000, CACHE = BASE + 0x1000; // LOOK: only for finding faults, the last instruction and what the registers held. // CACHE: 1024 x { low half of an address, its table slot }
// Every module begins with the same functions: six from outside, then helpers() below.
export const IMPORTS = { resolve: 0, stop: 1, divide: 2, ask: 3, spin: 4, odd: 5 }, HELPERS = { find: 6, back: 7, slot: 8 }, FIRST = 9;
// Type 0 is every translated function: (stack pointer, rcx, rdx, r8, r9) -> (address it returns to, rax).
export const TYPES = [[[I64, I64, I64, I64, I64], [I64, I64]], [[I64], [I32]], [[I64, I32], []], [[I64, I32, I32], []], [[I64, I64, I64, I64], []], [[], []], [[I64, I64, I64, I64], [I64, I64]], [new Array(10).fill(V128), []]];
const HANDED = [4, 1, 2, 8, 9], PRESERVED = [3, 5, 6, 7, 12, 13, 14, 15, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31]; // PRESERVED: what a function hands back as it was, xmm6 to xmm15 as 22 to 31

const RAX = 0, RCX = 1, RDX = 2, RBX = 3, RSP = 4, RBP = 5, RSI = 6, RDI = 7;
const low32 = (d) => Number(BigInt.asIntN(32, BigInt(d)));
const GOES = { x: [], t: [], o: { x: 0 } }; // work space of hand() below
const NOTHING = new Uint8Array(16), ONE = { i: 1 };
const FLAG_BITS = [[C, 0], [P, 2], [Z, 6], [S, 7], [O, 11]];
const FORTH = { 1: ['lt_u', 'ge_u'], 2: ['eq', 'ne'], 3: ['le_u', 'gt_u'], 6: ['lt_s', 'ge_s'], 7: ['le_s', 'gt_s'] }, BACK = { 1: ['gt_u', 'le_u'], 2: ['eq', 'ne'], 3: ['ge_u', 'lt_u'], 6: ['gt_s', 'le_s'], 7: ['ge_s', 'lt_s'] }; // by condition / 2, with the two values in this order or the other
const FLAG_NAMES = [[C, 'C'], [P, 'P'], [Z, 'Z'], [S, 'S'], [O, 'O']];

// link: { image, map, isFunction(address), index(address) -> function index in this module or -1, cell(address) -> where
// in memory its table slot is kept (0 there: not translated yet; no such place: 0), about(address) -> { reads, writes, open } }
export function plan(view, entry, link) {
  let room = 600; // instructions to add to this function by putting small ones inside it
  const inside = (a) => { const g = room > 0 && link.known ? small(view, a, link.known) : null; if (g) room -= link.known.get(a); return g; };
  const f = shape(discover(view, entry, link.isFunction, link.image, undefined, inside, link.handled));
  f.address = entry; f.targets = [];
  f.usual = !link.handled; // see `trusts` in flow.mjs
  f.about = (i) => (typeof i.to === 'number' ? link.about(i.to) : f.trusts ? (!i.a?.m || (i.a.b < 0 && i.a.x < 0) ? GUARDED : RULED) : UNKNOWN);
  for (const b of f.blocks) for (const i of b.list) if (i.op === 'call' || (i.leaves && !i.long)) f.targets.push(i.to);
  return f;
}

// After frame() and analyse() have run with everything that is known about the functions it calls.
export function translate(f, link) { return new Function_(prefer(arrange(f)), link).body; }

// Whether there is a translation for this instruction at all (test/missing.mjs asks).
export const knows = (i) => ['jmp', 'jcc', 'ret', 'jmpr', 'switch', 'trap', 'raise'].includes(i.op) || (`${i.op}_` in Function_.prototype && !(/^sh[lr]d$/.test(i.op) && i.s < 4));

// Asks for a function that may not be translated yet. Where the call stack is small (Safari) the answer can be 0, for "not yet": then
// the program pauses, which puts its stack aside, the translating has a whole one to itself, and the second time the answer is there.
function wanted(c, address, slot) {
  address(); c.call(IMPORTS.resolve); if (JUMPS) return;
  c.tee(slot).op('i32.eqz').if(); c.call(IMPORTS.spin); address(); c.call(IMPORTS.resolve).set(slot).end().get(slot);
}

// map: where the program's own functions have their table slots, see slot(address) below.
export function helpers(map) {
  // find(address) -> table slot: a small cache in memory first, then ask.
  // A place that is still empty looks like address 0 with slot 0, and slot 0 is no answer: a program that calls through an empty pointer
  // has to be told so by resolve(), like any other address nobody is at.
  const c = new Body(1), at = c.local(I32);
  c.get(0).op('i32.wrap_i64').i32(4).op('i32.shr_u').i32(1023).op('i32.and').i32(3).op('i32.shl').tee(at).mem('i32.load', CACHE);
  c.get(0).op('i32.wrap_i64', 'i32.eq').if().get(at).mem('i32.load', CACHE + 4).tee(at).if().get(at).op('return').end().end(); wanted(c, () => c.get(0), at);
  // back(came back to, rax, next, below) -> (rax, below): after a call that may have ended in an unusual way. `below`: the stack pointer
  // during the call. Every call needs this, so it is written once; a browser that optimizes puts it into its callers by itself.
  const b = new Body(4);
  b.get(0).get(2).op('i64.ne').if().get(2).get(0).get(1).get(3).i64(8).op('i64.add').call(IMPORTS.odd);
  b.i32(0).mem('i64.load', REGS).set(1).i32(0).mem('i64.load', REGS + RSP * 8).i64(-8).op('i64.add').set(3).end().get(1).get(3);
  // slot(address): the program's own functions have theirs in a list with a place for every 16th byte of code, where compilers
  // start functions; the rotation makes any other address too large.
  const s = new Body(1), k = s.local(I32);
  if (map) {
    s.get(0).op('i32.wrap_i64').i32(map.low).op('i32.sub').i32(4).op('i32.rotr').tee(k).i32(map.count).op('i32.lt_u').if();
    s.get(k).i32(2).op('i32.shl').mem('i32.load', map.at).tee(k).if().get(k).op('return').end().end();
  }
  s.get(0).call(HELPERS.find);
  return [{ type: 1, body: c }, { type: 6, body: b }, { type: 1, body: s }];
}
// odd(next, back, rax, sp): a function came back somewhere else than `next`, or with -1 to say that everything,
// the address to go on at too, is in memory. Runs the program from there until it does arrive at `next`. A function on the way that
// ends as usual has left rubbish in memory for the registers it hands back as they were (see analyse() in flow.mjs): those are put back.
// There is one of it for all modules: it is seldom needed, and most modules hold a single small function.
export function odd() {
  const o = new Body(4), keep = (place, l) => o.i32(0).get(l).mem('i64.store', place), SP = REGS + RSP * 8;
  o.get(1).i64(-1).op('i64.ne').if(); keep(ODD, 1); keep(REGS, 2); keep(SP, 3); o.end();
  o.loop(); const top = o.depth;
  o.i32(0).mem('i64.load', ODD).tee(1).get(0).op('i64.ne').if();
  o.i32(0).mem('i64.load', SP).tee(3); for (const r of HANDED.slice(1)) o.i32(0).mem('i64.load', REGS + r * 8);
  const kept = PRESERVED.map((r) => { const t = r > 15 ? 'v128' : 'i64', at = r > 15 ? XMMS + (r - 16) * 16 : REGS + r * 8, l = o.local(r > 15 ? V128 : I64); o.i32(0).mem(t + '.load', at).set(l); return () => o.i32(0).get(l).mem(t + '.store', at); });
  o.get(1).call(HELPERS.find).callIndirect(0).set(2).set(1);
  o.get(1).i64(-1).op('i64.ne').if(); for (const back of kept) back(); keep(ODD, 1); keep(REGS, 2); o.i32(0).get(3).i64(8).op('i64.add').mem('i64.store', SP).end();
  o.br(top).end().end();
  return o;
}
// Before a call to a function nobody has looked at yet, every register of our own has to be in memory, and most often that is the whole
// set: 160 bytes, again at each such call, so that the largest function of 1.10 became twice as large. Where there are several of those
// calls, these functions store the set instead. There is one of each for all modules, in fixed table slots: [slot, type, registers].
const KEEPERS = [[2, 4, [3, 5, 6, 7]], [3, 4, [12, 13, 14, 15]], [4, 7, PRESERVED.filter((r) => r > 15)]], WHOLE = 0xf0e8, WHOLE_X = 0xffc00000, SEVERAL = 4;
export const keepers = () => KEEPERS.map(([, type, list]) => {
  const c = new Body(list.length); list.forEach((r, k) => { c.i32(0).get(k); if (r > 15) c.mem('v128.store', XMMS + (r - 16) * 16); else c.mem('i64.store', REGS + r * 8); });
  return { type, body: c };
});
// What is in table slot 0, where a call goes whose function has no slot yet: (as every function). Which one it is says the call
// itself, in front of the address to come back to. So a call costs no question whether its function is there already.
export function unmet() {
  const c = new Body(5), to = c.local(I64), slot = c.local(I32), address = () => c.get(to);
  c.get(0).op('i32.wrap_i64').mem('i64.load').tee(to).get(to).op('i32.wrap_i64').i32(-4).op('i32.add').mem('i32.load').op('i64.extend_i32_s', 'i64.add').set(to);
  for (let k = 0; k < 5; k++) c.get(k); wanted(c, address, slot); return c.tailIndirect(0);
}

// Writes the same code with less of it: a value that is put away and wanted again at once stays where it is, and one that nobody
// asks for afterwards is not put away at all. Only for the translator's own places for a moment (see temp() below), from begin() to
// done(). Which ones were in vain is only known later, so those bytes are taken out at the end.
class Code extends Body {
  from = 0; upto = -1; what = 0; // the last `set`: from where to where it was written, and the place
  reads = []; puts = []; vain = [];
  set(i) { const at = this.from = this.n; if (this.reads[i] >= 0) this.puts[i].push(at); super.set(i); this.what = i; this.upto = this.n; return this; }
  tee(i) { if (this.reads[i] >= 0) this.puts[i].push(this.n); return super.tee(i); }
  get(i) { if (this.upto === this.n && this.what === i) { this.b[this.from] = 0x22; this.upto = -1; return this; } if (this.reads[i] >= 0) this.reads[i]++; return super.get(i); }
  mem(n, offset = 0, lane) { const o = NARROW[n]; if (o === undefined) return super.mem(n, offset, lane); this.byte(o); this.byte(0); this.unsigned(offset); return this; }
  begin(i) { this.reads[i] = 0; if (this.puts[i]) this.puts[i].length = 0; else this.puts[i] = []; }
  done(i) { if (!this.reads[i]) for (const at of this.puts[i]) this.vain.push(at); this.reads[i] = -1; }
  finish() {
    const { b: out, n: end, vain, moves } = this; if (!vain.length) return this;
    vain.sort((a, b) => a - b); let to = vain[0], m = 0; while (m < moves.length && moves[m] < to) m++;
    vain.forEach((at, k) => {
      let from = at + 1; while (out[from++] & 128); // past the number of the place
      if (out[at] === 0x21) out[to++] = 0x1a; // a value that was never wanted at all still has to go
      const next = k + 1 < vain.length ? vain[k + 1] : end;
      for (; m < moves.length && moves[m] < next; m++) moves[m] += to - from;
      while (from < next) out[to++] = out[from++];
    });
    this.n = to; return this;
  }
}
// Loads that widen and stores that cut off, in one operation instead of two.
const NARROW = { 'i64.load8_s': 0x30, 'i64.load8_u': 0x31, 'i64.load16_s': 0x32, 'i64.load16_u': 0x33, 'i64.load32_s': 0x34, 'i64.load32_u': 0x35, 'i64.store8': 0x3c, 'i64.store16': 0x3d, 'i64.store32': 0x3e };

// Registers and flags as places of a function (WebAssembly locals), each made when it is first used. A function uses 19 of the 48 it
// could have, and Safari keeps all of them on the call stack for every call that is under way: an iPhone has room for 512 KB of those.
class Places {
  constructor(body, type) { this.body = body; this.type = type; this.at = []; }
  static { for (let n = 0; n < 32; n++) Object.defineProperty(this.prototype, n, { get() { return (this.at[n] ??= this.body.local(this.type)); } }); }
}

// Where the stack pointer is, counted from where it was at the start, is known for nearly every instruction. Then its place holds the
// deepest point the function reaches, once, and nothing has to be worked out for a push, a pop, or something on the stack: that is
// a fixed distance from there. `moved` is what one instruction does to it; where it takes a new value from somewhere else, that place
// may be called anything, because the translation then counts from the real value. When the function ends soon after, it is the start.
function moved(list, n, k) {
  const i = list[n], { a, b } = i;
  switch (i.op) {
    case 'push': case 'pushf': return k - 8;
    case 'pop': return a.r === RSP ? NaN : k + 8;
    case 'popf': case 'popm': return k + 8;
    case 'call': case 'callr': case 'ret': return k;
  }
  if (!(i.fx.d & (1 << RSP))) return k;
  if (i.op === 'leave') return ending(list, n, k);
  if (i.s !== 8 || a.r !== RSP) return NaN;
  if ((i.op === 'add' || i.op === 'sub') && b.i !== undefined) return k + (i.op === 'add' ? 1 : -1) * Number(b.i);
  if (i.op === 'lea' && !b.narrow) return b.b === RSP && b.x < 0 ? k + Number(b.d) : ending(list, n, k);
  return i.op === 'mov' || i.op === 'add' || i.op === 'sub' || i.op === 'and' ? ending(list, n, k) : NaN;
}
function ending(list, n, k) {
  const last = list[list.length - 1]; if (!last.good || (last.op !== 'ret' && last.op !== 'jmpr' && !last.leaves)) return k;
  let sum = 0; for (let j = n + 1; j < list.length; j++) { const i = list[j], d = i.fx.d & (1 << RSP) && i.op !== 'ret'; if (d && !['push', 'pop', 'add', 'sub', 'lea'].includes(i.op)) return k; if (d) sum = moved(list, j, sum); }
  return sum === sum ? -sum : k;
}
// -> the deepest point, 0 or less, with the place at the start of every block in b.sunk; or 1 when it is not known everywhere.
function depth(f) {
  let low = 0; for (const b of f.blocks) b.sunk = undefined; f.first.sunk = 0;
  for (const b of f.blocks) {
    let k = b.sunk; if (k === undefined) return 1;
    for (let n = 0; n < b.list.length; n++) { const { op } = b.list[n]; k = moved(b.list, n, k); if (k !== k || k > 4096) return 1; low = Math.min(low, op === 'call' || op === 'callr' ? k - 8 : k); }
    for (const s of b.succ) if (s.sunk === undefined) s.sunk = k; else if (s.sunk !== k) return 1;
  }
  return low < -0x8000 ? 1 : low;
}

class Function_ {
  get choice() { return (this.chosen ??= this.c.local(I32)); } // which case a switch goes to
  constructor(f, link) {
    this.f = f; this.link = link; this.todo = [];
    const c = this.c = new Code(HANDED.length);
    this.R = new Places(c, I64); HANDED.forEach((r, n) => { this.R.at[r] = n; });
    this.X = new Places(c, V128);
    this.N = { f32: [], f64: [] }; // the lowest number of an xmm register, kept as a plain float from one block to the next
    this.F = new Places(c, I32);
    this.pools = new Map();
    const low = depth(f); this.fixed = low <= 0; this.low_ = this.fixed ? low : 0; this.k = this.then = 0; // k: where the stack pointer is now, then: after this instruction
    let sets = 0; for (const b of f.blocks) for (const i of b.list) if ((i.saves & WHOLE) === WHOLE) sets++; this.several = sets >= SEVERAL;
    if (low < 0) c.get(0).i64(low).op('i64.add').set(0);
    this.load(f.first.loads);
    this.labels = new Map(); this.loops = new Map();
    if (f.tangled) this.dispatch(); else { this.tree(f.first); this.rest(); }
    this.pending = null; this.low = []; this.free();
    c.op('unreachable');
    this.body = c.finish();
  }

  // ---- places to keep a value for a moment; free again after the instruction, unless flags or an xmm register are still in one
  temp(type) {
    let p = this.pools.get(type); if (!p) this.pools.set(type, (p = { free: [], used: [] }));
    const t = p.free.pop() ?? this.c.local(type); p.used.push(t); this.c.begin(t); return t;
  }
  free() {
    const k = this.pending, low = this.low;
    for (const p of this.pools.values()) if (p.used.length) {
      let n = 0;
      for (const t of p.used) {
        let kept = !!k && (k.a === t || k.b === t || k.r === t || k.c === t || k.z === t || k.o === t);
        for (let x = 0; x < low.length && !kept; x++) kept = low[x]?.l === t;
        if (kept) p.used[n++] = t; else { this.c.done(t); p.free.push(t); }
      }
      p.used.length = n;
    }
  }
  keep(type) { const t = this.temp(type); this.c.set(t); return t; }

  // ---- the stack pointer, see depth() above. Where its place is not known (`fixed` is not set) the local holds the pointer itself, and k stays 0.
  above(d = 0) { return this.k - this.low_ + d; }
  sp(d = 0) { const n = this.above(d); this.c.get(this.R[RSP]); if (n) this.c.i64(n).op('i64.add'); } // what is d above it
  at(d = 0) { const n = this.above(d); this.c.get(this.R[RSP]).op('i32.wrap_i64'); if (n >= 0 && n < 65536) return n; this.c.i32(n).op('i32.add'); return 0; } // the same as an address: the rest is for the memory access to add
  sink(k, d = 0) { const n = d - (k - this.low_); if (n) this.c.i64(n).op('i64.add'); this.c.set(this.R[RSP]); } // the value on the stack, and d more, is where it is at k
  move(d) { if (!this.fixed) this.c.get(this.R[RSP]).i64(d).op('i64.add').set(this.R[RSP]); }
  reg(r) { if (r === RSP) this.sp(); else this.c.get(this.R[r]); return this.c; } // any register's value
  into(r) { if (r === RSP) this.sink(this.then); else this.c.set(this.R[r]); }

  // ---- registers to and from memory
  load(mask) {
    const c = this.c;
    for (let r = 0; r < 16; r++) if (mask & (1 << r)) c.i32(0).mem('i64.load', REGS + r * 8).set(this.R[r]);
    for (let x = 0; x < 16; x++) if ((mask >>> 16) & (1 << x)) { c.i32(0).mem('v128.load', XMMS + x * 16).set(this.X[x]); if (this.low) this.low[x] = null; }
  }
  save(mask) {
    const c = this.c;
    if (this.several) for (const [slot, type, list] of KEEPERS) {
      const whole = type === 7 ? WHOLE_X : WHOLE; if ((mask & whole) !== (whole | 0)) continue;
      for (const r of list) if (r > 15) this.wide(r - 16); else c.get(this.R[r]);
      c.i32(slot).callIndirect(type); if (slot !== 2) mask &= ~whole;
    }
    for (let r = 0; r < 16; r++) if (mask & (1 << r)) c.i32(0).get(this.R[r]).mem('i64.store', REGS + r * 8);
    for (let x = 0; x < 16; x++) if ((mask >>> 16) & (1 << x)) { c.i32(0); this.wide(x); c.mem('v128.store', XMMS + x * 16); }
  }

  // ---- the shape of the function
  tree(b) {
    const c = this.c, merges = b.under.filter((y) => y.merges).sort((p, q) => q.n - p.n);
    if (b.loop) { c.loop(); this.loops.set(b, c.depth); this.later(() => c.end()); }
    for (const y of merges) { c.block(); this.labels.set(y, c.depth); this.later(() => { c.end(); this.tree(y); }); }
    this.later(() => this.block(b));
  }
  // What is still to be written after what is being written now, the last one first. A large function has thousands of blocks inside
  // one another, and one call inside another for each of them needs more call stack than a phone has.
  later(what) { this.todo.push(what); }
  rest() { for (let f; (f = this.todo.pop()); ) f(); }
  label(from, to) { return to.n <= from.n ? this.loops.get(to) : this.labels.get(to); }
  go(from, to) {
    if (this.f.tangled) { this.c.i32(to.n).set(this.next).br(this.top); return; }
    if (to.n <= from.n || to.merges) this.c.br(this.label(from, to)); else this.tree(to);
  }
  // Only for loops with more than one way in: every jump goes back to a table.
  dispatch() {
    const c = this.c, bs = this.f.blocks;
    this.next = c.local(I32);
    c.loop(); this.top = c.depth;
    const at = [];
    for (let n = bs.length - 1; n >= 0; n--) { c.block(); at[n] = c.depth; }
    c.get(this.next).brTable(at, at[0]);
    for (const b of bs) { c.end(); this.block(b); this.rest(); }
    c.end();
  }

  block(b) {
    this.pending = null; this.top64 = null; this.low = []; this.free();
    this.k = this.fixed ? b.sunk : 0;
    this.low = b.likes.map((t, x) => (t ? { t, l: this.across(x, t), newer: true, alone: false } : null));
    const c = this.c;
    if (b !== this.f.first) this.load(b.loads);
    for (let n = 0; n < b.list.length; n++, this.k = this.then) {
      const i = b.list[n]; this.then = this.fixed ? moved(b.list, n, this.k) : 0;
      this.i = i; this.free(); if (this.pending && (i.op === 'jcc' || i.flags & ~i.fx.fw)) this.hold(i.fx.d);
      if (this.finish(b, i)) return;
      if (i.skip) { if (i.op === 'push' || i.op === 'pop') this.move(i.op === 'push' ? -8 : 8); continue; } // a saved register nobody misses
      const name = i.op;
      if (this.link.look) { c.i32(0).i64(i.pc).mem('i64.store', LOOK); for (let r = 0; r < 16; r++) { c.i32(0); this.reg(r).mem('i64.store', LOOK + 8 + r * 8); } }
      if (!this[name + '_']) { c.i64(i.pc).i32(1).call(IMPORTS.stop).op('unreachable'); return; }
      // An operation that leaves some flags alone must not lose the ones still waiting to be computed.
      if (i.fx.fw && this.pending) { const kept = i.flags & ~i.fx.fw; if (kept) this.settle(kept); }
      const before = this.pending; this.locked = MANY && i.lock; this[name + '_'](i);
      if (i.fx.fw && this.pending === before) this.pending = null; // it leaves them undefined, or nobody asks
      if (this.topBy !== i && i.fx.d & (this.top64 === 'zero' ? 1 << RDX : (1 << RDX) | (1 << RAX))) this.top64 = null;
    }
    this.settle(b.flagsOut); this.hand(b);
    this.go(b, b.succ[0]);
  }
  finish(b, i) {
    const c = this.c;
    switch (i.op) {
      case 'jcc': {
        this.settle(b.flagsOut); this.hand(b);
        if (b.succ.length === 1) { if (i.cc > 16) { this.cond(i.cc); c.op('drop'); } this.go(b, b.succ[0]); return true; }
        const [yes, no] = b.succ;
        this.cond(i.cc, true);
        if (!this.f.tangled && (yes.n <= b.n || yes.merges)) { c.brIf(this.label(b, yes)); this.go(b, no); return true; }
        c.if(); this.later(() => c.end()); this.later(() => this.go(b, no)); this.later(() => c.op('else')); this.go(b, yes);
        return true;
      }
      case 'jmp':
        if (i.leaves) { this.jump(i); return true; }
        this.settle(b.flagsOut); this.hand(b); this.go(b, b.succ[0]); return true;
      case 'jmpr': {
        this.push(i.a, 8); const t = this.keep(I64);
        this.save(i.saves);
        if (i.good) { this.give(i, this.f.about(i), 0); c.get(t).call(HELPERS.slot).tailIndirect(0); } else this.away(t);
        return true;
      }
      case 'switch': {
        this.settle(b.flagsOut); this.hand(b);
        const to = i.to.map((pc) => b.succ.find((x) => x.pc === pc));
        if (this.f.tangled) for (const x of b.succ) { c.i32(0); to.forEach((y, k) => { if (y === x) c.get(this.choice).i32(k).op('i32.eq', 'i32.or'); }); c.if(); this.go(b, x); c.end(); }
        else { c.block(); c.get(this.choice).brTable(to.map((x) => this.label(b, x)), c.depth).end(); }
        c.i64(i.pc).i32(2).call(IMPORTS.stop).op('unreachable'); return true;
      }
      case 'ret': {
        this.save(i.saves); c.mem('i64.load', this.at()); if (i.good) { if (i.held) c.get(this.R[RAX]); else c.i32(0).mem('i64.load', REGS); c.op('return'); return true; }
        this.away(this.keep(I64), 8 + i.pop); return true;
      }
      case 'trap': this.save(i.saves); c.i64(i.pc).i32(0).call(IMPORTS.stop).op('unreachable'); return true;
      case 'raise': // see raise() in windows.mjs: a handler decides where to go on, and with which registers
        this.save(i.saves); c.i32(0).i64(i.at).mem('i64.store', FAULT).i32(0).i64(i.on).mem('i64.store', FAULT + 8).i32(0).i64(i.code).mem('i64.store', FAULT + 16).i32(0).i64(i.pc).mem('i64.store', FAULT + 24);
        c.i64(RAISE); this.away(this.keep(I64)); return true;
      case 'missing': this.save(i.saves); c.i64(i.pc).i32(1).call(IMPORTS.stop).i32(0).mem('i64.load', SPARE); this.away(this.keep(I64)); return true; // stop() says where to go on: here if the code is different by now, otherwise what a real processor does with an instruction it does not know
    }
    return false;
  }

  // ---- calls: see flow.mjs for what `saves`, `pass` and `good` promise
  give(i, g, d) { // the five values every function is given. d: how far from the stack pointer now its own begins
    const c = this.c;
    this.sp(d);
    for (const r of HANDED.slice(1)) {
      const bit = 1 << r;
      if ((!g.open || g.ruled) && !(g.reads & bit)) c.i64(0); else if (i.pass & bit) c.get(this.R[r]); else c.i32(0).mem('i64.load', REGS + r * 8);
    }
  }
  jump(i) { // to another function, which then returns to our caller
    const c = this.c;
    this.save(i.saves);
    if (!i.good) { c.i64(i.to); this.away(this.keep(I64)); return; }
    this.give(i, this.f.about(i), 0);
    const n = this.link.index(i.to);
    if (n >= 0) c.near(n, true); else { this.slotFor(i.to); c.tailIndirect(0); }
  }
  // Going on at the address in t, with a stack or registers the caller does not expect: it finds them in memory.
  away(t, d = 0) { this.c.i32(0); this.sp(d); this.c.mem('i64.store', REGS + RSP * 8).i32(0).get(t).mem('i64.store', ODD).i64(-1).i64(0).op('return'); }
  slotFor(to) { // the table slot of a function to jump to
    const c = this.c, cell = this.link.cell(to);
    if (!cell) { c.i64(to).call(HELPERS.find); return; }
    const slot = this.temp(I32);
    c.i32(0).mem('i32.load', cell).tee(slot).op('i32.eqz').if(); wanted(c, () => c.i64(to), slot); c.set(slot).end().get(slot);
  }
  call_(i) {
    const c = this.c, n = this.link.index(i.to);
    this.invoke(i, () => { if (n >= 0) { c.near(n); return; } const cell = this.link.cell(i.to); if (cell) c.i32(0).mem('i32.load', cell); else c.i64(i.to).call(HELPERS.find); c.callIndirect(0); }); // slot 0, for "not yet": see unmet()
  }
  callr_(i) { this.push(i.a, 8); const t = this.keep(I64); this.invoke(i, () => { this.c.get(t).call(HELPERS.slot).callIndirect(0); }); }
  invoke(i, how) {
    const c = this.c, g = this.f.about(i), rax = this.R[RAX], next = this.temp(I64), off = this.fixed ? this.at(-8) : 0; let below = null;
    if (!this.fixed) { below = this.temp(I64); this.sp(-8); c.tee(below).op('i32.wrap_i64'); }
    c.i64(i.next).tee(next).mem('i64.store', off); const low = () => { if (below === null) this.sp(-8); else c.get(below); };
    this.save(i.saves); this.give(i, g, -8); how();
    if (g.open) {
      const kept = (g.ruled ? 0 : i.live & ~SCRATCH & ~(1 << RSP) & ~(i.d & ~i.saves)) >>> 0, on = () => { c.get(next); low(); c.call(HELPERS.back); this.sink(this.k, 8); c.set(rax); };
      if (!kept) on(); else { const back = this.temp(I64); c.set(rax).tee(back).get(next).op('i64.ne').if().get(back).get(rax); on(); this.load(kept); c.end(); } // it may have changed these on its way, unless it was not even told what they held
    } else { if (g.writes & i.live & (1 << RAX)) c.set(rax); else c.op('drop'); c.op('drop'); }
    this.pending = null; this.top64 = null;
    for (let x = 0; x < 16; x++) if ((g.writes >>> 16) & (1 << x)) this.low[x] = null;
    this.load((i.live & g.writes & ~(1 << RAX) & (g.ruled ? ANSWER : -1)) >>> 0);
  }

  // ---- memory and operands
  // Puts the low 32 bits of the address on the stack and returns what to add to it. Only small additions may be left to
  // the memory access: it does not wrap around at 4 GB, but nothing is ever mapped in the first or last 64 KB.
  addr(m) {
    const c = this.c;
    if (m.b < 0 && m.x < 0) { c.i32(low32(m.d)); return 0; }
    const d = this.far(m);
    if (m.b >= 0) c.get(this.R[m.b]);
    if (m.x >= 0) { c.get(this.R[m.x]); if (m.s) c.i64(m.s).op('i64.shl'); if (m.b >= 0) c.op('i64.add'); }
    c.op('i32.wrap_i64');
    if (d >= 0 && d < 65536 && m.b >= 0) return d;
    if (d) c.i32(low32(d)).op('i32.add');
    return 0;
  }
  far(m) { return m.b === RSP ? Number(m.d) + this.above() : m.d; } // how far an address is from what its registers' places hold
  // The same address twice, for something that is read and then written back.
  twice(m) {
    const c = this.c, off = this.addr(m);
    if (m.b >= 0 && m.x < 0 && off === this.far(m)) this.addr(m); else { const at = this.temp(I32); c.tee(at).get(at); }
    return off;
  }
  read(s, off) { this.c.mem(s === 8 ? 'i64.load' : s === 4 ? 'i32.load' : s === 2 ? 'i32.load16_u' : 'i32.load8_u', off); }
  // The operand's value: i64 for 8 bytes, otherwise an i32 with zeroes above it.
  push(o, s) {
    const c = this.c;
    if (o.i !== undefined) { if (s === 8) c.i64(o.i); else c.i32(s === 4 ? Number(o.i) : Number(o.i) & (s === 1 ? 255 : 65535)); return; }
    if (o.m) { this.read(s, this.addr(o)); return; }
    if (o.h !== undefined) { c.get(this.R[o.h]).op('i32.wrap_i64').i32(8).op('i32.shr_u').i32(255).op('i32.and'); return; }
    this.reg(o.r); if (s === 8) return;
    c.op('i32.wrap_i64'); if (s < 4) c.i32(s === 1 ? 255 : 65535).op('i32.and');
  }
  // Changes a register to the value on the stack (which may have rubbish above its size, for 1 and 2 bytes, unless it is `clean`).
  setReg(o, s, clean = false) {
    const c = this.c; if (s === 8) { this.into(o.r); return; }
    const r = this.R[o.r ?? o.h];
    if (s === 4) { c.op('i64.extend_i32_u').set(r); return; }
    const high = o.h !== undefined, mask = s === 2 ? 0xffffn : high ? 0xff00n : 0xffn;
    c.op('i64.extend_i32_u'); if (high) c.i64(8).op('i64.shl');
    if (!clean) c.i64(mask).op('i64.and'); c.get(r).i64(~mask).op('i64.and', 'i64.or').set(r);
  }
  store(s, off) { this.c.mem(s === 8 ? 'i64.store' : s === 4 ? 'i32.store' : s === 2 ? 'i32.store16' : 'i32.store8', off); }
  // Reads the destination, lets `make` turn it into a new value held in a local, writes that back.
  change(o, s, make, move, writes = true) { // move: adds to the address on the stack. writes: whether `make` returns anything
    const c = this.c, type = s === 8 ? I64 : I32, alone = this.locked && o.m;
    let at, off;
    if (o.m && writes && !move && !alone) { off = this.twice(o); this.read(s, off); }
    else if (o.m) { off = this.addr(o); move?.(); if (writes) { at = this.temp(I32); c.tee(at); if (!alone) c.get(at); } this.read(s, off); } else this.push(o, s);
    const old = this.keep(type);
    if (alone) { // no other core may change it in between: when one did, work it out again from what is there now
      c.loop(); const again = c.depth, now = make(old), found = this.temp(type);
      if (writes) { this.swap(at, off, s, now, old); c.tee(found).get(old).get(found).set(old).op(this.t(s) + 'ne').brIf(again); }
      c.end(); return;
    }
    const now = make(old);
    if (!writes) return;
    c.get(now); if (o.m) this.store(s, off); else this.setReg(o, s);
  }
  // Puts `now` into memory and leaves what was there on the stack, with no other core in between. With `old`: only when that
  // is what was there. At an address that is no multiple of the size WebAssembly cannot, and no program relies on it.
  swap(at, off, s, now, old) {
    const c = this.c, how = old === undefined ? 'xchg' : 'cmpxchg', type = this.type(s), plain = this.temp(type);
    if (s > 1) {
      c.get(at); if (off % s) c.i32(off).op('i32.add'); c.i32(s - 1).op('i32.and').if(type);
      c.get(at); this.read(s, off); c.set(plain); if (old !== undefined) c.get(plain).get(old).op(this.t(s) + 'eq').if();
      c.get(at).get(now); this.store(s, off); if (old !== undefined) c.end(); c.get(plain).op('else');
    }
    c.get(at); if (old !== undefined) c.get(old); c.get(now);
    c.atomic(s === 8 ? 'i64.atomic.rmw.' + how : s === 4 ? 'i32.atomic.rmw.' + how : `i32.atomic.rmw${s * 8}.${how}_u`, off); if (s > 1) c.end();
  }
  put(o, s, clean = false) { // the value on the stack goes to o
    if (!o.m) { this.setReg(o, s, clean); return; }
    const v = this.keep(s === 8 ? I64 : I32), off = this.addr(o);
    this.c.get(v); this.store(s, off);
  }
  // Something flags are worked out from later: in a place for a moment (its number), or still where the program has it: { r } or { i }.
  val(x, s) { if (typeof x === 'number') this.c.get(x); else this.push(x, s); }
  hold(mask) { // the program is about to change these registers
    const p = this.pending; let kept;
    for (const k of ['a', 'b', 'r']) if (p[k]?.r !== undefined && mask & (1 << p[k].r)) { const { r } = p[k]; if (kept?.r !== r) { this.push(p[k], p.s); kept = { r, t: this.keep(this.type(p.s)) }; } p[k] = kept.t; }
  }
  t(s) { return s === 8 ? 'i64.' : 'i32.'; }
  type(s) { return s === 8 ? I64 : I32; }
  trim(s) { if (s < 4) this.c.i32(s === 1 ? 255 : 65535).op('i32.and'); }
  signed(l, s) { if (l.i !== undefined) { this.constant(s < 4 ? (Number(l.i) << (32 - s * 8)) >> (32 - s * 8) : l.i, s); return; } if (l.r !== undefined && s < 4) this.reg(l.r).op('i32.wrap_i64'); else this.val(l, s); if (s < 4) this.c.op(s === 1 ? 'i32.extend8_s' : 'i32.extend16_s'); }
  constant(n, s) { if (s === 8) this.c.i64(n); else this.c.i32(Number(n)); }

  // ---- flags: remembered as "what was computed", and worked out only when asked for
  flagged(p) { this.pending = p; }
  settle(mask) { // puts these flags into their locals
    if (!this.pending || !mask) return;
    for (const [m] of FLAG_NAMES) if (mask & m & (this.pending.has ?? ALL)) { this.flag(m); this.c.set(this.F[m]); }
  }
  flag(m) {
    const c = this.c, p = this.pending;
    if (!p || !((p.has ?? ALL) & m)) { c.get(this.F[m]); return; }
    const s = p.s, t = s && this.t(s);
    if (p.kind === 'float') {
      const f = p.t;
      if (m === P) { c.get(p.a).get(p.b).op(f + '.eq').get(p.a).get(p.b).op(f + '.ne', 'i32.or'); c.get(p.a).get(p.a).op(f + '.ne').get(p.b).get(p.b).op(f + '.ne', 'i32.or', 'i32.and'); }
      else if (m === Z) c.get(p.a).get(p.b).op(f + '.lt').get(p.a).get(p.b).op(f + '.gt', 'i32.or', 'i32.eqz');
      else if (m === C) c.get(p.a).get(p.b).op(f + '.ge', 'i32.eqz');
      else c.i32(0);
      return;
    }
    const r = () => { if (p.r !== undefined) this.val(p.r, s); else { this.val(p.a, s); this.val(p.b, s); c.op(t + 'sub'); this.trim(s); } }; // a compare does not keep the difference
    if (m === Z) { if (p.z !== undefined) c.get(p.z); else { r(); c.op(t + 'eqz'); } return; }
    if (m === S) { r(); if (s < 4) c.i32(s * 8 - 1).op('i32.shr_u'); else { this.constant(0, s); c.op(t + 'lt_s'); } return; }
    if (m === P) { r(); if (s === 8) c.op('i32.wrap_i64'); c.i32(255).op('i32.and', 'i32.popcnt').i32(1).op('i32.and', 'i32.eqz'); return; }
    if (m === C) {
      if (p.c !== undefined) c.get(p.c); else if (p.kind === 'add') { this.val(p.r, s); this.val(p.b, s); c.op(t + 'lt_u'); } else if (p.kind === 'sub') { this.val(p.a, s); this.val(p.b, s); c.op(t + 'lt_u'); }
      else if (p.kind === 'neg') { r(); c.op(t + 'eqz', 'i32.eqz'); } else c.i32(0);
      return;
    }
    if (p.o !== undefined) { c.get(p.o); return; }
    if (p.edge !== undefined) { r(); this.constant(p.edge, s); c.op(t + 'eq'); return; }
    if (p.kind === 'add') { this.val(p.a, s); r(); c.op(t + 'xor'); this.val(p.b, s); r(); c.op(t + 'xor', t + 'and'); }
    else if (p.kind === 'sub') { this.val(p.a, s); this.val(p.b, s); c.op(t + 'xor'); this.val(p.a, s); r(); c.op(t + 'xor', t + 'and'); }
    else { c.i32(0); return; }
    if (s < 4) c.i32(s * 8 - 1).op('i32.shr_u').i32(1).op('i32.and'); else { this.constant(0, s); c.op(t + 'lt_s'); }
  }
  cond(cc, rough = false) { // 1 or 0 on the stack. rough: anything but 0 will do for 1
    const c = this.c, p = this.pending, not = cc & 1, k = cc >> 1;
    if (cc >= 16) { // jrcxz, and the loops that count rcx down
      const n = this.R[RCX]; if (cc === 16) { c.get(n).op('i64.eqz'); return; }
      c.get(n).i64(1).op('i64.sub').tee(n).op('i64.eqz', 'i32.eqz'); if (cc > 17) { this.flag(Z); if (cc === 18) c.op('i32.eqz'); c.op('i32.and'); } return;
    }
    if (p && ((p.has ?? ALL) & flagsOf(cc)) === flagsOf(cc)) {
      if (p.kind === 'sub') {
        const back = typeof p.b === 'number' && typeof p.a !== 'number', u = (back ? BACK : FORTH)[k]; // back: the second one was put away last, so begin with that
        if (k === 2 && p.r !== undefined) { this.zero(p, not, rough); return; }
        if (k === 2 && p.b.i !== undefined && !Number(p.b.i)) { this.zero({ s: p.s, r: p.a }, not, rough); return; }
        if (u) { const [x, y] = back ? [p.b, p.a] : [p.a, p.b]; if (k > 5) { this.signed(x, p.s); this.signed(y, p.s); } else { this.val(x, p.s); this.val(y, p.s); } c.op(this.t(p.s) + u[not]); return; }
      }
      if (k === 2 && p.r !== undefined && p.z === undefined && p.kind !== 'float') { this.zero(p, not, rough); return; }
      if (p.kind === 'logic' && k >= 6 && p.s >= 4 && p.z === undefined) { this.val(p.r, p.s); this.constant(0, p.s); c.op(this.t(p.s) + (k === 6 ? ['lt_s', 'ge_s'] : ['le_s', 'gt_s'])[not]); return; }
      if (p.kind === 'float') {
        if (k === 1) { c.get(p.a).get(p.b).op(p.t + '.ge'); if (!not) c.op('i32.eqz'); return; }
        if (k === 3) { c.get(p.a).get(p.b).op(p.t + '.gt'); if (!not) c.op('i32.eqz'); return; }
      }
    }
    if (k === 0) this.flag(O); else if (k === 1) this.flag(C); else if (k === 2) this.flag(Z); else if (k === 3) { this.flag(C); this.flag(Z); c.op('i32.or'); }
    else if (k === 4) this.flag(S); else if (k === 5) this.flag(P); else { this.flag(S); this.flag(O); c.op('i32.ne'); if (k === 7) { this.flag(Z); c.op('i32.or'); } }
    if (not) c.op('i32.eqz');
  }

  zero(p, not, rough) { this.val(p.r, p.s); if (not && rough && p.s < 8) return; this.c.op(this.t(p.s) + 'eqz'); if (not) this.c.op('i32.eqz'); } // is it zero, or is it not?

  // ---- whole numbers
  mov_(i) {
    const c = this.c;
    if (i.noted) c.get(this.R[i.b.x]).op('i32.wrap_i64').set(this.choice);
    if (i.a.m) {
      const off = this.addr(i.a);
      if (i.b.r !== undefined) this.reg(i.b.r).mem(i.s === 8 ? 'i64.store' : 'i64.store' + i.s * 8, off); else { this.push(i.b, i.s); this.store(i.s, off); } // a store cuts off what is above
      return;
    }
    if (i.b.m && i.s === 4) { c.mem('i64.load32_u', this.addr(i.b)).set(this.R[i.a.r]); return; }
    if (i.b.i !== undefined && i.s === 4) { c.i64(BigInt.asUintN(32, BigInt(i.b.i))).set(this.R[i.a.r]); return; }
    this.push(i.b, i.s); this.setReg(i.a, i.s, true);
  }
  lea_(i) {
    const c = this.c, m = i.b;
    if (i.s < 8) { const off = this.addr(m); if (off) c.i32(off).op('i32.add'); this.setReg(i.a, i.s); return; }
    if (m.narrow) { const off = this.addr(m); if (off) c.i32(off).op('i32.add'); c.op('i64.extend_i32_u').set(this.R[i.a.r]); return; }
    if (m.b < 0 && m.x < 0) { c.i64(m.d); this.into(i.a.r); return; }
    if (this.fixed && i.a.r === RSP && m.b === RSP && m.x < 0) return;
    const d = this.far(m); if (m.b >= 0) c.get(this.R[m.b]);
    if (m.x >= 0) { c.get(this.R[m.x]); if (m.s) c.i64(m.s).op('i64.shl'); if (m.b >= 0) c.op('i64.add'); }
    if (d) c.i64(d).op('i64.add');
    this.into(i.a.r);
  }
  movzx_(i) {
    const c = this.c, { b, from } = i;
    if (i.s >= 4 && b.h === undefined) { if (b.m) c.mem(`i64.load${from * 8}_u`, this.addr(b)); else this.reg(b.r).i64(from === 1 ? 255 : 65535).op('i64.and'); c.set(this.R[i.a.r]); return; }
    this.push(i.b, i.from); if (i.s === 8) this.c.op('i64.extend_i32_u'); this.setReg(i.a, i.s); }
  movsx_(i) {
    const c = this.c;
    if (i.s === 8 && i.b.h === undefined) { if (i.b.m) c.mem(`i64.load${i.from * 8}_s`, this.addr(i.b)); else this.reg(i.b.r).op(`i64.extend${i.from * 8}_s`); c.set(this.R[i.a.r]); return; }
    this.push(i.b, i.from);
    if (i.from < 4) c.op(i.from === 1 ? 'i32.extend8_s' : 'i32.extend16_s');
    if (i.s === 8) c.op('i64.extend_i32_s');
    this.setReg(i.a, i.s);
  }
  binary(i, kind, op, by = i.b) {
    const c = this.c, s = i.s, t = this.t(s), T = this.type(s), { a: to } = i, flags = i.flags;
    if (this.fixed && to.r === RSP && by.i !== undefined && !flags && op !== 'and') return;
    if (op === 'xor' && by.r !== undefined && to.r === by.r && s >= 4) {
      c.i64(0).set(this.R[to.r]); if (flags) this.flagged({ kind: 'logic', s, r: { i: 0 } });
      if (to.r === RDX) { this.top64 = 'zero'; this.topBy = i; }
      return;
    }
    const p = flags ? { kind, s } : null; if (p && kind === 'step') { p.has = ALL & ~C; p.edge = BigInt.asIntN(s * 8, (1n << BigInt(s * 8 - 1)) - (op === 'add' ? 0n : 1n)); if (s < 4) p.edge &= (1n << BigInt(s * 8)) - 1n; } // edge: the one result that means the sign is wrong
    if (this.locked && to.m) { // another core may change it in between, so all of it is done again then
      this.push(by, s); const b = this.keep(T);
      this.change(to, s, (a) => { c.get(a).get(b).op(t + op); if (kind !== 'logic') this.trim(s); const r = this.keep(T); if (p) this.flagged({ ...p, a, b, r }); return r; }); return;
    }
    // Both values go straight into the operation. One that the flags are worked out from later is kept as well, unless it stays where it is.
    const both = kind === 'sub' ? flags & (C | O) : kind === 'add' ? flags & O : 0, stays = (o) => !o.m && o.h === undefined && (o.r === undefined || o.r !== to.r);
    let off;
    if (to.m) { off = this.twice(to); this.read(s, off); } else this.push(to, s);
    if (both) c.tee(p.a = this.temp(T));
    this.push(by, s);
    if (both || (kind === 'add' && flags & C)) { if (stays(by)) p.b = by; else c.tee(p.b = this.temp(T)); }
    c.op(t + op); if (kind !== 'logic' && flags) this.trim(s);
    if (p) { if (!to.m && to.h === undefined && s >= 4) p.r = to; else c.tee(p.r = this.temp(T)); this.flagged(p); }
    if (to.m) this.store(s, off); else this.setReg(to, s, kind === 'logic' || !!flags);
  }
  // Flags of a - b and nothing else. The difference itself is only worked out if somebody asks for a flag that needs it.
  compare(i) {
    const s = i.s, keep = (o) => { if (!o.m && o.h === undefined) return o; this.push(o, s); return this.keep(this.type(s)); };
    this.flagged({ kind: 'sub', s, a: keep(i.a), b: keep(i.b) });
  }
  add_(i) { this.binary(i, 'add', 'add'); }
  sub_(i) { this.binary(i, 'sub', 'sub'); }
  and_(i) { this.binary(i, 'logic', 'and'); }
  or_(i) { this.binary(i, 'logic', 'or'); }
  xor_(i) { this.binary(i, 'logic', 'xor'); }
  cmp_(i) { if (i.flags) this.compare(i); }
  test_(i) {
    if (!i.flags) return;
    if (i.b.r !== undefined && i.a.r === i.b.r) this.flagged({ kind: 'logic', s: i.s, r: i.a });
    else { this.push(i.a, i.s); this.push(i.b, i.s); this.c.op(this.t(i.s) + 'and'); this.flagged({ kind: 'logic', s: i.s, r: this.keep(this.type(i.s)) }); }
  }
  carrying(i, minus) { // adc and sbb
    const c = this.c, s = i.s, t = this.t(s);
    this.flag(C); const carry = this.keep(I32);
    this.push(i.b, s); const b = this.keep(this.type(s));
    this.change(i.a, s, (a) => {
      c.get(a).get(b).op(t + (minus ? 'sub' : 'add')); this.trim(s); const half = this.keep(this.type(s));
      c.get(half).get(carry); if (s === 8) c.op('i64.extend_i32_u'); c.op(t + (minus ? 'sub' : 'add')); this.trim(s); const r = this.keep(this.type(s));
      if (i.flags) {
        if (minus) { c.get(a).get(b).op(t + 'lt_u').get(half).get(carry); if (s === 8) c.op('i64.extend_i32_u'); c.op(t + 'lt_u', 'i32.or'); }
        else c.get(half).get(a).op(t + 'lt_u').get(r).get(half).op(t + 'lt_u', 'i32.or');
        this.flagged({ kind: minus ? 'sub' : 'add', s, a, b, r, c: this.keep(I32), long: true });
      }
      return r;
    });
    // "below" and "less" cannot be read from a and b alone here
    if (this.pending?.long) this.pending.kind = minus ? 'sbb' : 'adc';
    if (this.pending?.long && i.flags & O) {
      const p = this.pending;
      c.get(p.a).get(minus ? p.b : p.r).op(t + 'xor').get(minus ? p.a : p.b).get(p.r).op(t + 'xor', t + 'and');
      if (s < 4) c.i32(s * 8 - 1).op('i32.shr_u').i32(1).op('i32.and'); else { this.constant(0, s); c.op(t + 'lt_s'); }
      p.o = this.keep(I32);
    }
  }
  adc_(i) { this.carrying(i, false); }
  sbb_(i) { this.carrying(i, true); }
  inc_(i) { this.binary(i, 'step', 'add', ONE); }
  dec_(i) { this.binary(i, 'step', 'sub', ONE); }
  neg_(i) {
    const c = this.c, s = i.s, t = this.t(s);
    this.change(i.a, s, (b) => { this.constant(0, s); c.get(b).op(t + 'sub'); this.trim(s); const r = this.keep(this.type(s)); if (i.flags) this.flagged({ kind: 'neg', s, r, edge: s === 8 ? -(1n << 63n) : 2 ** (s * 8 - 1) }); return r; });
  }
  not_(i) { this.change(i.a, i.s, (a) => { this.c.get(a); this.constant(-1, i.s); this.c.op(this.t(i.s) + 'xor'); this.trim(i.s); return this.keep(this.type(i.s)); }); }

  shift(i, kind) {
    const c = this.c, s = i.s, bits = s * 8, t = this.t(s), wide = s === 8 ? 63 : 31;
    const known = i.b.i !== undefined ? i.b.i & wide : -1;
    if (known === 0) return;
    // A shift by zero leaves the flags as they were, so with an unknown count they are settled first.
    if (known < 0 && i.flags) this.settle(i.flags);
    let n;
    if (known < 0) { this.push(i.b, 1); c.i32(wide).op('i32.and'); n = this.keep(I32); }
    const count = (less = 0) => { if (known >= 0) this.constant(known - less, s); else { c.get(n); if (less) c.i32(less).op('i32.sub'); if (s === 8) c.op('i64.extend_i32_u'); } };
    this.change(i.a, s, (a) => {
      // Below 4 bytes the count may be larger than the value, which 32-bit WebAssembly shifts handle as x86 does.
      if (kind === 'sar') this.signed(a, s); else c.get(a);
      count(); c.op(t + { shl: 'shl', shr: 'shr_u', sar: 'shr_s' }[kind]); this.trim(s);
      const r = this.keep(this.type(s));
      if (i.flags) {
        const p = { kind: 'shift', s, r };
        if (i.flags & C) {
          if (kind === 'shl' && s < 4) { c.get(a); count(); c.op('i32.shl').i32(bits).op('i32.shr_u'); } // the bit just above the value
          else if (kind === 'shl') { c.get(a); this.constant(bits, s); count(); c.op(t + 'sub', t + 'shr_u'); }
          else { if (kind === 'sar') this.signed(a, s); else c.get(a); count(1); c.op(t + (kind === 'sar' ? 'shr_s' : 'shr_u')); }
          if (s === 8) c.op('i32.wrap_i64');
          c.i32(1).op('i32.and'); p.c = this.keep(I32);
        }
        if (i.flags & O) { // only defined for a shift by one
          if (kind === 'sar') c.i32(0); else { c.get(a); if (kind === 'shl') c.get(r).op(t + 'xor'); this.constant(bits - 1, s); c.op(t + 'shr_u'); if (s === 8) c.op('i32.wrap_i64'); c.i32(1).op('i32.and'); }
          p.o = this.keep(I32);
        }
        if (known >= 0) this.flagged(p);
        else { this.pending = p; c.get(n).if(); this.settle(i.flags); c.end(); this.pending = null; }
      }
      return r;
    });
  }
  shl_(i) { this.shift(i, 'shl'); }
  shr_(i) { this.shift(i, 'shr'); }
  sar_(i) { this.shift(i, 'sar'); }
  rotate(i, left) {
    const c = this.c, s = i.s, bits = s * 8, t = this.t(s);
    const known = i.b.i !== undefined ? i.b.i & (s === 8 ? 63 : 31) : -1;
    if (known === 0) return;
    if (known < 0 && i.flags & (C | O)) this.settle(i.flags); // all of them: below, nothing may be left waiting
    this.push(i.b, 1); c.i32(s === 8 ? 63 : 31).op('i32.and'); const n = this.keep(I32);
    this.change(i.a, s, (a) => {
      if (s >= 4) { c.get(a).get(n); if (s === 8) c.op('i64.extend_i32_u'); c.op(t + (left ? 'rotl' : 'rotr')); } else {
        // Two or more copies side by side make a 32-bit rotation do the work of a smaller one.
        c.get(a).i32(s === 1 ? 0x01010101 : 0x00010001).op('i32.mul').get(n).op(left ? 'i32.rotl' : 'i32.rotr'); this.trim(s);
      }
      const r = this.keep(this.type(s));
      if (i.flags & (C | O)) {
        const p = { kind: 'rotate', has: C | O, s };
        const bit = (k) => { c.get(r); this.constant(k, s); c.op(t + 'shr_u'); if (s === 8) c.op('i32.wrap_i64'); c.i32(1).op('i32.and'); };
        bit(left ? 0 : bits - 1); p.c = this.keep(I32);
        bit(bits - 1); if (left) c.get(p.c); else bit(bits - 2); c.op('i32.xor'); p.o = this.keep(I32);
        if (known >= 0) this.flagged(p); else { this.pending = p; c.get(n).if(); this.settle(i.flags & (C | O)); c.end(); this.pending = null; }
      }
      return r;
    });
  }
  rol_(i) { this.rotate(i, true); }
  ror_(i) { this.rotate(i, false); }
  through(i, left) { // rcl and rcr: the carry flag is one more bit of what goes round
    const c = this.c, s = i.s, bits = s * 8, most = s === 8 ? 63 : 31, want = i.flags & (C | O);
    const known = i.b.i !== undefined ? i.b.i & most : -1;
    if (known === 0) return;
    this.flag(C); const was = this.keep(I32);
    if (known < 0 && want) this.settle(i.flags); // as in rotate()
    this.push(i.b, 1); c.i32(most).op('i32.and'); if (s < 4) c.i32(bits + 1).op('i32.rem_u'); const n = this.keep(I32);
    this.change(i.a, s, (a) => {
      const by = (all, minus) => { if (minus) c.i64(all); c.get(n).op('i64.extend_i32_u'); if (minus) c.op('i64.sub'); };
      let r, carry;
      if (s < 8) { // all of it fits in 64 bits
        c.get(was).op('i64.extend_i32_u').i64(bits).op('i64.shl').get(a).op('i64.extend_i32_u', 'i64.or'); const v = this.keep(I64);
        c.get(v); by(bits + 1, !left); c.op('i64.shl').get(v); by(bits + 1, left); c.op('i64.shr_u', 'i64.or'); const round = this.keep(I64);
        c.get(round).op('i32.wrap_i64'); this.trim(s); r = this.keep(I32);
        if (want) { c.get(round).i64(bits).op('i64.shr_u', 'i32.wrap_i64').i32(1).op('i32.and'); carry = this.keep(I32); }
      } else { // 65 bits: what moves along, the carry, and what comes round on the other side, one step further than a shift can go
        const [on, back] = left ? ['i64.shl', 'i64.shr_u'] : ['i64.shr_u', 'i64.shl'];
        c.get(a); by(); c.op(on).get(was).op('i64.extend_i32_u'); if (left) { by(); c.i64(1).op('i64.sub'); } else by(64, true); c.op('i64.shl', 'i64.or');
        c.get(a).i64(1).op(back); by(64, true); c.op(back, 'i64.or'); if (known < 0) c.get(a).get(n).op('select'); r = this.keep(I64);
        if (want) { c.get(a); if (left) by(64, true); else { by(); c.i64(1).op('i64.sub'); } c.op('i64.shr_u', 'i32.wrap_i64').i32(1).op('i32.and'); carry = this.keep(I32); }
      }
      if (want) {
        const p = { kind: 'rotate', has: C | O, s, c: carry }, bit = (k) => { c.get(r); this.constant(k, s); c.op(this.t(s) + 'shr_u'); if (s === 8) c.op('i32.wrap_i64'); c.i32(1).op('i32.and'); };
        bit(bits - 1); if (left) c.get(carry); else bit(bits - 2); c.op('i32.xor'); p.o = this.keep(I32);
        if (known >= 0) this.flagged(p); else { this.pending = p; c.get(n).if(); this.settle(want); c.end(); this.pending = null; }
      }
      return r;
    });
  }
  rcl_(i) { this.through(i, true); }
  rcr_(i) { this.through(i, false); }
  double(i, left) { // shld and shrd, by a constant or by cl
    const c = this.c, s = i.s, t = this.t(s), bits = s * 8, most = s === 8 ? 63 : 31;
    const known = i.k !== undefined ? i.k & most : -1;
    if (known === 0) return;
    if (s < 4) { c.i64(i.pc).i32(1).call(IMPORTS.stop); return; }
    if (known < 0 && i.flags) this.settle(i.flags); // as in shift()
    let n;
    if (known < 0) { this.push({ r: RCX }, 1); c.i32(most).op('i32.and'); n = this.keep(I32); }
    const by = (add, minus) => { // add + n, or add - n
      if (known >= 0) { this.constant(minus ? add - known : add + known, s); return; }
      c.i32(add).get(n).op(minus ? 'i32.sub' : 'i32.add'); if (s === 8) c.op('i64.extend_i32_u');
    };
    this.push(i.b, s); const b = this.keep(this.type(s));
    this.change(i.a, s, (a) => {
      c.get(a); by(0); c.op(t + (left ? 'shl' : 'shr_u')).get(b); by(bits, true); c.op(t + (left ? 'shr_u' : 'shl'), t + 'or');
      if (known < 0) c.get(a).get(n).op('select');
      const r = this.keep(this.type(s));
      if (i.flags) {
        const p = { kind: 'shift', s, r };
        c.get(a); if (left) by(bits, true); else by(-1); c.op(t + 'shr_u'); if (s === 8) c.op('i32.wrap_i64'); c.i32(1).op('i32.and'); p.c = this.keep(I32);
        c.get(a).get(r).op(t + 'xor'); this.constant(bits - 1, s); c.op(t + 'shr_u'); if (s === 8) c.op('i32.wrap_i64'); p.o = this.keep(I32);
        if (known >= 0) this.flagged(p); else { this.pending = p; c.get(n).if(); this.settle(i.flags); c.end(); this.pending = null; }
      }
      return r;
    });
  }
  shld_(i) { this.double(i, true); }
  shrd_(i) { this.double(i, false); }

  // The high half of a 64 x 64 bit product, which WebAssembly has no instruction for.
  high(a, b, signed) {
    const c = this.c, L = 0xffffffffn, sh = signed ? 'i64.shr_s' : 'i64.shr_u';
    const part = (v, hi) => { c.get(v); if (hi) c.i64(32).op(sh); else c.i64(L).op('i64.and'); return this.keep(I64); };
    const a0 = part(a, 0), a1 = part(a, 1), b0 = part(b, 0), b1 = part(b, 1);
    c.get(a1).get(b0).op('i64.mul').get(a0).get(b0).op('i64.mul').i64(32).op('i64.shr_u', 'i64.add'); const t = this.keep(I64);
    c.get(a0).get(b1).op('i64.mul').get(t).i64(L).op('i64.and', 'i64.add'); const u = this.keep(I64);
    c.get(a1).get(b1).op('i64.mul').get(t).i64(32).op(sh, 'i64.add').get(u).i64(32).op(sh, 'i64.add');
  }
  imul_(i) {
    const c = this.c, s = i.s, t = this.t(s);
    this.push(i.b, s); if (s < 4) c.op('i32.extend16_s'); const a = this.keep(this.type(s));
    this.push(i.c, s); if (s < 4) c.op('i32.extend16_s'); const b = this.keep(this.type(s));
    c.get(a).get(b).op(t + 'mul'); const r = this.keep(this.type(s));
    if (i.flags) {
      if (s === 8) { this.high(a, b, true); c.get(r).i64(63).op('i64.shr_s', 'i64.ne'); } else if (s === 4) c.get(a).op('i64.extend_i32_s').get(b).op('i64.extend_i32_s', 'i64.mul').get(r).op('i64.extend_i32_s', 'i64.ne'); else c.get(r).get(r).op('i32.extend16_s', 'i32.ne');
      const over = this.keep(I32); let low = r; if (s < 4) { c.get(r); this.trim(s); low = this.keep(I32); }
      this.flagged({ kind: 'product', s, r: low, c: over, o: over });
    }
    c.get(r); this.setReg(i.a, s);
  }
  product(i, signed) { // rdx:rax = rax * a
    const c = this.c, s = i.s, ext = signed ? 'i64.extend_i32_s' : 'i64.extend_i32_u';
    this.push(i.a, s); if (s < 4 && signed) c.op(s === 1 ? 'i32.extend8_s' : 'i32.extend16_s'); const b = this.keep(this.type(s));
    this.push({ r: RAX }, s); if (s < 4 && signed) c.op(s === 1 ? 'i32.extend8_s' : 'i32.extend16_s'); const a = this.keep(this.type(s));
    let over;
    if (s === 8) {
      c.get(a).get(b).op('i64.mul').set(this.R[RAX]);
      if (i.live & (1 << RDX) || i.flags) {
        this.high(a, b, signed); c.set(this.R[RDX]);
        if (i.flags) { c.get(this.R[RDX]); if (signed) c.get(this.R[RAX]).i64(63).op('i64.shr_s'); else c.i64(0); c.op('i64.ne'); over = this.keep(I32); }
      } else c.i64(0).set(this.R[RDX]);
    } else {
      c.get(a).op(ext).get(b).op(ext, 'i64.mul'); const r = this.keep(I64), bits = s * 8;
      if (s === 1) { c.get(r).op('i32.wrap_i64'); this.setReg({ r: RAX }, 2); } else {
        c.get(r).op('i32.wrap_i64'); this.setReg({ r: RAX }, s);
        c.get(r).i64(bits).op('i64.shr_u', 'i32.wrap_i64'); this.setReg({ r: RDX }, s);
      }
      if (i.flags) { c.get(r); if (signed) c.get(r).op(`i64.extend${bits}_s`); else c.get(r).i64((1n << BigInt(bits)) - 1n).op('i64.and'); c.op('i64.ne'); over = this.keep(I32); }
    }
    if (i.flags) { this.push({ r: RAX }, s); this.flagged({ kind: 'product', s, r: this.keep(this.type(s)), c: over, o: over }); }
  }
  mul_(i) { this.product(i, false); }
  imul1_(i) { this.product(i, true); }
  cdq_(i) {
    const c = this.c;
    if (i.s === 8) { c.get(this.R[RAX]).i64(63).op('i64.shr_s').set(this.R[RDX]); } else { this.push({ r: RAX }, i.s); if (i.s === 2) c.op('i32.extend16_s'); c.i32(31).op('i32.shr_s'); this.setReg({ r: RDX }, i.s); }
    this.top64 = i.s === 2 ? null : 'sign' + i.s; this.topBy = i;
  }
  quotient(i, signed) {
    const c = this.c, s = i.s, n = signed ? '_s' : '_u';
    this.push(i.a, s); const b = this.keep(this.type(s));
    const easy = signed ? this.top64 === 'sign' + s : this.top64 === 'zero';
    if (s >= 4 && easy) {
      const t = this.t(s);
      this.push({ r: RAX }, s); const a = this.keep(this.type(s));
      c.get(a).get(b).op(t + 'div' + n); const q = this.keep(this.type(s));
      c.get(a).get(q).get(b).op(t + 'mul', t + 'sub'); this.setReg({ r: RDX }, s); // what is left over, without dividing again
      c.get(q); this.setReg({ r: RAX }, s);
      return;
    }
    if (s === 8) { // 128 bits by 64: rare, and done outside
      c.i32(0).get(this.R[RAX]).mem('i64.store', SPARE).i32(0).get(this.R[RDX]).mem('i64.store', SPARE + 8);
      c.get(b).i32(signed ? 1 : 0).i32(0).call(IMPORTS.divide);
      c.i32(0).mem('i64.load', SPARE).set(this.R[RAX]).i32(0).mem('i64.load', SPARE + 8).set(this.R[RDX]); return;
    }
    const bits = BigInt(s * 8);
    if (s === 1) { this.push({ r: RAX }, 2); c.op(signed ? 'i32.extend16_s' : 'i32.extend16_s'); if (!signed) c.i32(65535).op('i32.and'); c.op(signed ? 'i64.extend_i32_s' : 'i64.extend_i32_u'); } else {
      this.push({ r: RDX }, s); c.op('i64.extend_i32_u').i64(bits).op('i64.shl'); this.push({ r: RAX }, s); c.op('i64.extend_i32_u', 'i64.or'); if (signed && s === 2) c.op('i64.extend32_s');
    }
    const a = this.keep(I64);
    c.get(b); if (signed && s < 4) c.op(s === 1 ? 'i32.extend8_s' : 'i32.extend16_s'); c.op(signed ? 'i64.extend_i32_s' : 'i64.extend_i32_u'); const d = this.keep(I64);
    c.get(a).get(d).op('i64.div' + n); const q = this.keep(I64);
    c.get(q); if (signed) c.get(q).op(`i64.extend${bits}_s`); else c.get(q).i64((1n << bits) - 1n).op('i64.and'); c.op('i64.ne').if().op('unreachable').end(); // too large: a fault
    c.get(a).get(q).get(d).op('i64.mul', 'i64.sub', 'i32.wrap_i64'); const rest = this.keep(I32);
    c.get(q).op('i32.wrap_i64'); this.setReg({ r: RAX }, s);
    c.get(rest); this.setReg(s === 1 ? { h: RAX } : { r: RDX }, s);
  }
  div_(i) { this.quotient(i, false); }
  idiv_(i) { this.quotient(i, true); }

  push_(i) {
    const c = this.c;
    const late = !i.a.m && i.a.r !== RSP; let v; if (!late) { this.push(i.a, 8); v = this.keep(I64); }
    const off = this.under(); if (late) this.push(i.a, 8); else c.get(v); c.mem('i64.store', off);
  }
  under() { if (this.fixed) return this.at(-8); this.sp(-8); this.c.tee(this.R[RSP]).op('i32.wrap_i64'); return 0; } // 8 bytes further down: the address, as with at()
  // The flags as one number. The two this layer does not keep, "half carry" and "direction", are always 0.
  pushf_() {
    const c = this.c;
    c.i32(0x202); for (const [m, at] of FLAG_BITS) { this.flag(m); c.i32(at).op('i32.shl', 'i32.or'); }
    c.op('i64.extend_i32_u'); const v = this.keep(I64);
    const off = this.under(); c.get(v).mem('i64.store', off);
  }
  popf_() {
    const c = this.c;
    c.mem('i32.load', this.at()); const v = this.keep(I32);
    this.move(8); this.pending = null;
    for (const [m, at] of FLAG_BITS) c.get(v).i32(at).op('i32.shr_u').i32(1).op('i32.and').set(this.F[m]);
  }
  pop_(i) {
    const c = this.c;
    c.mem('i64.load', this.at()).set(this.R[i.a.r]); if (i.a.r !== RSP) this.move(8);
  }
  leave_() { const c = this.c; c.get(this.R[RBP]); this.sink(this.then, 8); c.get(this.R[RBP]).op('i32.wrap_i64').mem('i64.load').set(this.R[RBP]); }
  xchg_(i) {
    if (MANY && i.a.m) { const T = this.type(i.s); this.push(i.b, i.s); const b = this.keep(T), off = this.addr(i.a), at = this.keep(I32); this.swap(at, off, i.s, b); this.setReg(i.b, i.s); return; } // always for one core at a time, also without saying so
    this.push(i.b, i.s); const b = this.keep(this.type(i.s)); this.change(i.a, i.s, (a) => { this.was = a; return b; }); this.c.get(this.was); this.setReg(i.b, i.s);
  }
  xadd_(i) {
    const c = this.c, s = i.s;
    this.push(i.b, s); const b = this.keep(this.type(s));
    let was, sum;
    if (i.a.m) this.change(i.a, s, (a) => { was = a; c.get(a).get(b).op(this.t(s) + 'add'); this.trim(s); return (sum = this.keep(this.type(s))); });
    else { this.push(i.a, s); was = this.keep(this.type(s)); c.get(was).get(b).op(this.t(s) + 'add'); this.trim(s); sum = this.keep(this.type(s)); }
    c.get(was); this.setReg(i.b, s); if (!i.a.m) { c.get(sum); this.setReg(i.a, s); }
    if (i.flags) this.flagged({ kind: 'add', s, a: was, b, r: sum });
  }
  cmpxchg_(i) {
    const c = this.c, s = i.s, type = this.type(s);
    this.push({ r: RAX }, s); const want = this.keep(type);
    this.push(i.b, s); const b = this.keep(type);
    let found;
    if (i.a.m && this.locked) { const off = this.addr(i.a), at = this.keep(I32); this.swap(at, off, s, b, want); found = this.keep(type); }
    else if (i.a.m) this.change(i.a, s, (a) => { found = a; c.get(b).get(a).get(a).get(want).op(this.t(s) + 'eq', 'select'); return this.keep(type); });
    else { this.push(i.a, s); found = this.keep(type); c.get(found).get(want).op(this.t(s) + 'eq').if().get(b); this.setReg(i.a, s); c.end(); } // otherwise not even its upper half changes
    const r = this.R[RAX]; // unchanged when equal
    c.get(found).get(want).op(this.t(s) + 'ne').if().get(found); this.setReg({ r: RAX }, s); c.end();
    if (i.flags) { c.get(want).get(found).op(this.t(s) + 'sub'); this.trim(s); this.flagged({ kind: 'sub', s, a: want, b: found, r: this.keep(type) }); }
  }
  cmpxchg16_(i) { // twice the size of i.s: rdx and rax against memory, rcx and rbx to put there
    const c = this.c, s = i.s, T = this.type(s), t = this.t(s), off = this.addr(i.a), at = this.keep(I32);
    if (MANY) { c.loop(); const again = c.depth; c.i32(0).i32(0).i32(1).atomic('i32.atomic.rmw.cmpxchg', CELL.WIDE * 4).brIf(again).end(); } // there is no such change of 16 bytes here, so one core at a time does it
    c.get(at); this.read(s, off); const lo = this.keep(T); c.get(at); this.read(s, off + s); const hi = this.keep(T);
    c.get(lo); this.push({ r: RAX }, s); c.op(t + 'eq').get(hi); this.push({ r: RDX }, s); c.op(t + 'eq', 'i32.and'); const same = this.keep(I32);
    c.get(same).if();
    c.get(at); this.push({ r: RBX }, s); this.store(s, off); c.get(at); this.push({ r: RCX }, s); this.store(s, off + s);
    c.op('else').get(lo); this.setReg({ r: RAX }, s); c.get(hi); this.setReg({ r: RDX }, s); c.end();
    if (MANY) c.i32(0).i32(0).atomic('i32.atomic.store', CELL.WIDE * 4);
    if (i.flags) { c.get(same).op('i32.eqz'); this.flagged({ kind: 'bits', has: Z, s: 4, r: this.keep(I32), z: same }); }
  }
  ask_(i) { // what processor this is, or what time: the answer comes back in memory
    const c = this.c;
    c.get(this.R[RAX]).i64(0xffffffffn).op('i64.and').get(this.R[RCX]).i64(32).op('i64.shl', 'i64.or').i32(i.what).call(IMPORTS.ask);
    [RAX, RBX, RCX, RDX].forEach((r, k) => { if (i.fx.d & (1 << r)) c.i32(0).mem('i32.load', SPARE + k * 4).op('i64.extend_i32_u').set(this.R[r]); });
  }
  movs_(i) {
    const c = this.c, [src, dst] = [this.R[RSI], this.R[RDI]];
    c.get(dst).op('i32.wrap_i64').get(src).op('i32.wrap_i64'); this.read(i.s, 0); this.store(i.s, 0);
    for (const r of [src, dst]) c.get(r).i64(i.s).op('i64.add').set(r);
  }
  lods_(i) { const c = this.c, src = this.R[RSI]; c.get(src).op('i32.wrap_i64'); this.read(i.s, 0); this.setReg({ r: RAX }, i.s); c.get(src).i64(i.s).op('i64.add').set(src); }
  scan_(i) { // compares memory with rax or with other memory; repeated while equal (F3) or until equal (F2)
    const c = this.c, s = i.s, type = this.type(s), [src, dst, n] = [RSI, RDI, RCX].map((r) => this.R[r]), a = this.temp(type), b = this.temp(type);
    if (i.rep && i.flags) this.settle(i.flags); // with nothing to look at the flags stay as they were
    if (!i.two) { this.push({ r: RAX }, s); c.set(a); }
    const one = () => {
      if (i.two) { c.get(src).op('i32.wrap_i64'); this.read(s, 0); c.set(a); }
      c.get(dst).op('i32.wrap_i64'); this.read(s, 0); c.set(b);
      for (const r of i.two ? [src, dst] : [dst]) c.get(r).i64(s).op('i64.add').set(r);
    };
    const told = () => { c.get(a).get(b).op(this.t(s) + 'sub'); this.trim(s); this.flagged({ kind: 'sub', s, a, b, r: this.keep(type) }); };
    if (!i.rep) { one(); if (i.flags) told(); return; }
    c.get(n).op('i64.eqz', 'i32.eqz').if();
    c.loop(); const top = c.depth; one();
    c.get(n).i64(1).op('i64.sub').tee(n).op('i64.eqz', 'i32.eqz').get(a).get(b).op(this.t(s) + (i.rep === 0xF3 ? 'eq' : 'ne'), 'i32.and').brIf(top).end();
    if (i.flags) { told(); this.settle(i.flags); this.pending = null; }
    c.end();
  }
  stos_(i) { const c = this.c, dst = this.R[RDI]; c.get(dst).op('i32.wrap_i64'); this.push({ r: RAX }, i.s); this.store(i.s, 0); c.get(dst).i64(i.s).op('i64.add').set(dst); }
  bswap_(i) {
    const c = this.c, swap = (get) => { get(); c.i32(8).op('i32.rotl').i32(0x00ff00ff).op('i32.and'); get(); c.i32(8).op('i32.rotr').i32(0xff00ff00).op('i32.and', 'i32.or'); };
    if (i.s === 4) { this.push(i.a, 4); const v = this.keep(I32); swap(() => c.get(v)); this.setReg(i.a, 4); return; }
    c.get(this.R[i.a.r]); const v = this.keep(I64);
    c.get(v).op('i32.wrap_i64'); const lo = this.keep(I32); c.get(v).i64(32).op('i64.shr_u', 'i32.wrap_i64'); const hi = this.keep(I32);
    swap(() => c.get(lo)); c.op('i64.extend_i32_u').i64(32).op('i64.shl'); swap(() => c.get(hi)); c.op('i64.extend_i32_u', 'i64.or').set(this.R[i.a.r]);
  }
  bits(i, op) {
    const c = this.c, s = i.s, t = this.t(s);
    this.push(i.b, s); const v = this.keep(this.type(s));
    if (op === 'popcnt') { c.get(v).op(t + 'popcnt'); this.setReg(i.a, s); if (i.flags) { c.get(v).op(t + 'eqz'); const z = this.keep(I32); c.i32(1); this.flagged({ kind: 'logic', s: 4, r: this.keep(I32), z }); } return; }
    if (op === 'bsf') c.get(v).op(t + 'ctz'); else { this.constant(s === 8 ? 63 : 31, s); c.get(v).op(t + 'clz', t + 'sub'); }
    this.push(i.a, s); c.get(v).op(t + 'eqz', 'i32.eqz', 'select'); // with nothing to find, the register keeps its value
    if (s === 4) { c.op('i64.extend_i32_u'); c.get(this.R[i.a.r]).get(v).op('i32.eqz', 'i32.eqz', 'select').set(this.R[i.a.r]); } else this.setReg(i.a, s);
    if (i.flags) { c.get(v).op(t + 'eqz'); this.flagged({ kind: 'bits', has: Z, s, r: v, z: this.keep(I32) }); }
  }
  bsf_(i) { this.bits(i, 'bsf'); }
  bsr_(i) { this.bits(i, 'bsr'); }
  popcnt_(i) { this.bits(i, 'popcnt'); }
  bit(i, op) {
    const c = this.c, s = i.s, t = this.t(s);
    this.push(i.b, s); const far = i.a.m && i.b.r !== undefined ? this.temp(this.type(s)) : -1;
    if (far >= 0) c.tee(far);
    this.constant(s * 8 - 1, s); c.op(t + 'and'); const n = this.keep(this.type(s));
    // In memory, a number in a register may reach past the operand, to either side.
    const move = far < 0 ? undefined : () => { this.signed(far, s); this.constant(Math.log2(s * 8), s); c.op(t + 'shr_s'); if (s === 8) c.op('i32.wrap_i64'); c.i32(Math.log2(s)).op('i32.shl', 'i32.add'); };
    this.change(i.a, s, (a) => {
      if (i.flags & C) { c.get(a).get(n).op(t + 'shr_u'); if (s === 8) c.op('i32.wrap_i64'); c.i32(1).op('i32.and'); this.flagged({ kind: 'bit', has: C, s, c: this.keep(I32) }); }
      if (!op) return undefined;
      c.get(a); this.constant(1, s); c.get(n).op(t + 'shl'); if (op === 'and') { this.constant(-1, s); c.op(t + 'xor'); } c.op(t + op); this.trim(s);
      return this.keep(this.type(s));
    }, move, !!op);
  }
  bt_(i) { this.bit(i); }
  bts_(i) { this.bit(i, 'or'); }
  btr_(i) { this.bit(i, 'and'); }
  btc_(i) { this.bit(i, 'xor'); }
  set_(i) { this.cond(i.cc); this.put(i.a, 1, true); }
  cmov_(i) {
    const c = this.c, s = i.s;
    this.push(i.b, s); const b = this.keep(this.type(s));
    c.get(b); this.push(i.a, s); this.cond(i.cc, true); c.op('select'); this.setReg(i.a, s);
  }
  nop_() {}
  lahf_() { // the flags of old, in ah
    const c = this.c; c.i32(2); for (const [m, at] of FLAG_BITS) if (m !== O) { this.flag(m); c.i32(at).op('i32.shl', 'i32.or'); } this.setReg({ h: RAX }, 1);
  }
  sahf_() { this.push({ h: RAX }, 1); const v = this.keep(I32); this.pending = null; for (const [m, at] of FLAG_BITS) if (m !== O) this.c.get(v).i32(at).op('i32.shr_u').i32(1).op('i32.and').set(this.F[m]); }
  carry(make) { make(); this.flagged({ kind: 'bit', has: C, s: 4, c: this.keep(I32) }); }
  cmc_() { this.carry(() => { this.flag(C); this.c.op('i32.eqz'); }); }
  clc_() { this.carry(() => this.c.i32(0)); }
  stc_() { this.carry(() => this.c.i32(1)); }
  popm_(i) { // to memory: an address that goes by the stack pointer means the one after it
    const c = this.c; c.mem('i64.load', this.at()); const v = this.keep(I64);
    this.move(8); this.k = this.then; const off = this.addr(i.a); c.get(v).mem('i64.store', off);
  }
  rare_(i) { // done by the host, see rare.mjs: what it looks at goes to memory, what it changed comes back
    const c = this.c, { r, d, fr, fw } = i.fx, X = RARE + 0x100;
    for (let n = 0; n < 16; n++) { if (r & (1 << n)) { c.i32(0); this.reg(n).mem('i64.store', RARE + n * 8); } if ((r >>> 16) & (1 << n)) { c.i32(0); this.wide(n); c.mem('v128.store', X + n * 16); } }
    if (fr) { c.i32(0).i32(0); for (const [m, at] of FLAG_BITS) if (fr & m) { this.flag(m); c.i32(at).op('i32.shl', 'i32.or'); } c.mem('i32.store', RARE + 128); }
    c.i64(i.pc).i32(i.down ? 7 : 6).call(IMPORTS.ask);
    for (let n = 0; n < 16; n++) { if (d & (1 << n)) c.i32(0).mem('i64.load', RARE + n * 8).set(this.R[n]); if ((d >>> 16) & (1 << n)) { c.i32(0).mem('v128.load', X + n * 16); this.setWide(n); } }
    if (!(fw & i.flags)) return;
    c.i32(0).mem('i32.load', RARE + 128); const v = this.keep(I32); this.pending = null; for (const [m, at] of FLAG_BITS) if (fw & m) c.get(v).i32(at).op('i32.shr_u').i32(1).op('i32.and').set(this.F[m]);
  }
  fence_() { if (MANY) this.c.fence(); }
  pause_() { this.c.call(IMPORTS.spin); } // it waits for another thread, so let that one go on
  repmovs_(i) {
    const c = this.c, s = i.s, step = Math.log2(s), [src, dst, n] = [RSI, RDI, RCX].map((r) => this.R[r]);
    c.get(n).op('i32.wrap_i64').i32(step).op('i32.shl'); const size = this.keep(I32);
    c.get(dst).get(src).op('i64.sub', 'i32.wrap_i64').get(size).op('i32.ge_u').if();
    c.get(dst).op('i32.wrap_i64').get(src).op('i32.wrap_i64').get(size).copy();
    c.op('else'); // overlapping: copies its own output, one piece at a time
    c.i32(0); const k = this.keep(I32);
    c.loop(); const top = c.depth;
    c.get(dst).op('i32.wrap_i64').get(k).op('i32.add').get(src).op('i32.wrap_i64').get(k).op('i32.add'); this.read(s, 0); this.store(s, 0);
    c.get(k).i32(s).op('i32.add').tee(k).get(size).op('i32.lt_u').brIf(top).end().end();
    for (const r of [src, dst]) c.get(r).get(n).i64(step).op('i64.shl', 'i64.add').set(r);
    c.i64(0).set(n);
  }
  repstos_(i) {
    const c = this.c, s = i.s, step = Math.log2(s), dst = this.R[RDI], n = this.R[RCX];
    if (s === 1) c.get(dst).op('i32.wrap_i64').get(this.R[RAX]).op('i32.wrap_i64').get(n).op('i32.wrap_i64').fill();
    else {
      c.get(dst).op('i32.wrap_i64'); const at = this.keep(I32);
      c.get(at).get(n).op('i32.wrap_i64').i32(step).op('i32.shl', 'i32.add'); const end = this.keep(I32);
      this.push({ r: RAX }, s); const v = this.keep(this.type(s));
      c.get(at).get(end).op('i32.ne').if().loop(); const top = c.depth;
      c.get(at).get(v); this.store(s, 0);
      c.get(at).i32(s).op('i32.add').tee(at).get(end).op('i32.ne').brIf(top).end().end();
    }
    c.get(dst).get(n).i64(step).op('i64.shl', 'i64.add').set(dst).i64(0).set(n);
  }

  // ---- xmm registers. A register's lowest number is kept apart as a plain float for as long as it is used like one, and
  // put back only when somebody wants the whole register. low[x]: { t, l: local, newer: not in the register yet, alone:
  // the rest is zero, whatever the register says }. zero: all of it is. A t of i32 is a whole number just put there.
  wide(x) {
    const c = this.c, k = this.low[x];
    if (k?.zero) { c.v128(NOTHING).tee(this.X[x]); k.newer = false; } else if (k?.newer) {
      if (k.alone) c.v128(NOTHING); else c.get(this.X[x]);
      c.get(k.l).lane({ i32: 'i32x4', f32: 'f32x4', f64: 'f64x2' }[k.t] + '.replace_lane', 0).tee(this.X[x]); k.newer = k.alone = false;
    } else c.get(this.X[x]);
  }
  across(x, t) { return (this.N[t][x] ??= this.c.local(t === 'f32' ? F32 : F64)); }
  // The end of a block: leaves every register the way the blocks after it like to find it.
  hand(b) { // for every block and every live register, so it makes no objects: they were a fifth of what translating leaves behind
    const c = this.c; let many = 0;
    for (let x = 0, live = b.liveOut >>> 16; live; x++, live >>>= 1) {
      if (!(live & 1)) continue;
      const bit = 1 << (x + 16), k = this.low[x]; let whole = false, one = null, two = null; // as what the blocks after it want it
      for (const s of b.succ) if (s.liveIn & bit && !(s.loads & bit)) { const t = s.likes[x]; if (!t) whole = true; else if (!one) one = t; else if (t !== one) two = t; }
      if (whole || two || (k?.t === 'f64' && one !== 'f64')) { if (k?.newer) { this.wide(x); c.op('drop'); } } else if (k?.newer && k.alone && one) c.v128(NOTHING).set(this.X[x]);
      for (let t = one; t; t = t === one ? two : null) if (!(this.low[x]?.t === t && this.low[x].l === this.N[t][x])) { GOES.x[many] = x; GOES.t[many++] = t; }
    }
    // All of them are read before any is written: one may be on its way to where another still is.
    for (let n = 0; n < many; n++) { GOES.o.x = GOES.x[n]; this.number(GOES.o, GOES.t[n]); }
    while (many--) c.set(this.across(GOES.x[many], GOES.t[many]));
  }
  setWide(x) { this.c.set(this.X[x]); this.low[x] = null; }
  setZero(x) { this.low[x] = { zero: true, newer: true, alone: true }; }
  pushX(o, w = 16) { // a whole register, or w bytes of memory with zeroes above
    if (!o.m) { this.wide(o.x); return; }
    const off = this.addr(o);
    if (w === 2) this.c.mem('i32.load16_u', off).op('i32x4.splat'); else this.c.mem(w === 16 ? 'v128.load' : w === 8 ? 'v128.load64_zero' : 'v128.load32_zero', off);
  }
  number(o, t) { // its lowest float
    const c = this.c;
    if (o.m) { const off = this.addr(o); c.mem(t + '.load', off); return; }
    const k = this.low[o.x];
    if (k?.zero) { c[t](0); return; }
    if (k?.t === t) { c.get(k.l); return; }
    if (t === 'f32' && k?.t === 'i32') { c.get(k.l).op('f32.reinterpret_i32'); return; }
    const newer = k?.newer;
    this.wide(o.x); c.lane((t === 'f32' ? 'f32x4' : 'f64x2') + '.extract_lane', 0);
    const l = this.temp(t === 'f32' ? F32 : F64); c.tee(l); if (!newer) this.low[o.x] = { t, l, newer: false, alone: false };
  }
  setNumber(x, t, alone = false) {
    const k = this.low[x], type = { i32: I32, f32: F32, f64: F64 }[t];
    // A float leaves the upper half of a waiting double as it is, so that has to go back first. The other way round nothing is left of it.
    if (!alone && k?.newer && !k.zero && k.t === 'f64' && t !== 'f64') { const v = this.keep(type); this.wide(x); this.c.op('drop').get(v); }
    const rest = alone || !!k?.zero || (this.low[x]?.newer && this.low[x].alone) || false;
    this.low[x] = { t, l: this.keep(type), newer: true, alone: rest };
  }
  vmov_(i) {
    const c = this.c, w = i.w;
    if (w === 16) {
      if (i.a.m) { const off = this.addr(i.a); this.wide(i.b.x); c.mem('v128.store', off); return; }
      if (i.b.m) { this.pushX(i.b); this.setWide(i.a.x); return; }
      if (i.a.x === i.b.x) return;
      const k = this.low[i.b.x];
      if (!k?.zero && !(k?.newer && k.alone)) c.get(this.X[i.b.x]).set(this.X[i.a.x]);
      this.low[i.a.x] = k ? { ...k, newer: k.newer || !!k.zero } : null; return;
    }
    const t = w === 4 ? 'f32' : 'f64';
    if (i.a.m) { const off = this.addr(i.a); this.number(i.b, t); c.mem(t + '.store', off); return; }
    this.number(i.b, t); this.setNumber(i.a.x, t, !!i.b.m);
  }
  movq_(i) {
    if (i.a.m) { const off = this.addr(i.a); this.number(i.b, 'f64'); this.c.mem('f64.store', off); return; }
    this.number(i.b, 'f64'); this.setNumber(i.a.x, 'f64', true);
  }
  movd_(i) {
    const c = this.c, s = i.s, t = s === 8 ? 'f64' : 'f32';
    if (i.a.x !== undefined && !i.a.m) {
      if (i.b.m) { this.number(i.b, t); this.setNumber(i.a.x, t, true); return; }
      this.push(i.b, s); if (s === 8) c.op('f64.reinterpret_i64'); this.setNumber(i.a.x, s === 8 ? 'f64' : 'i32', true); return;
    }
    if (i.a.m) { const off = this.addr(i.a); this.number(i.b, t); c.mem(t + '.store', off); return; }
    const k = this.low[i.b.x];
    if (k?.t === t) c.get(k.l).op(s === 8 ? 'i64.reinterpret_f64' : 'i32.reinterpret_f32'); else if (s === 4 && k?.t === 'i32') c.get(k.l);
    else { this.wide(i.b.x); c.lane(s === 8 ? 'i64x2.extract_lane' : 'i32x4.extract_lane', 0); }
    this.setReg(i.a, s);
  }
  loadhalf_(i) { // movlps, movhps, and between registers movhlps, movlhps
    const c = this.c, x = i.a.x;
    if (i.b.m) { const off = this.addr(i.b); this.wide(x); c.mem('v128.load64_lane', off, i.hi ? 1 : 0); } else {
      this.wide(x); this.wide(i.b.x);
      c.shuffle(i.hi ? [0, 1, 2, 3, 4, 5, 6, 7, 16, 17, 18, 19, 20, 21, 22, 23] : [24, 25, 26, 27, 28, 29, 30, 31, 8, 9, 10, 11, 12, 13, 14, 15]);
    }
    this.setWide(x);
  }
  storehalf_(i) { const off = this.addr(i.a); this.wide(i.b.x); this.c.mem('v128.store64_lane', off, i.hi ? 1 : 0); }

  arithmetic(i, op) {
    const c = this.c, x = i.a.x;
    if (i.t.startsWith('p')) { const n = i.t === 'ps' ? 'f32x4.' : 'f64x2.'; this.wide(x); this.pushX(i.b); c.op(n + op); this.setWide(x); return; }
    const t = i.t === 'ss' ? 'f32' : 'f64';
    this.number(i.a, t); this.number(i.b, t); c.op(t + '.' + op); this.setNumber(x, t);
  }
  fadd_(i) { this.arithmetic(i, 'add'); }
  fsub_(i) { this.arithmetic(i, 'sub'); }
  fmul_(i) { this.arithmetic(i, 'mul'); }
  fdiv_(i) { this.arithmetic(i, 'div'); }
  // x86 takes the second value when either is not a number or both are zero, which is WebAssembly's pmin the other way round.
  extreme(i, op) {
    const c = this.c, x = i.a.x;
    if (i.t.startsWith('p')) { const n = i.t === 'ps' ? 'f32x4.' : 'f64x2.'; this.pushX(i.b); this.wide(x); c.op(n + op); this.setWide(x); return; }
    const t = i.t === 'ss' ? 'f32' : 'f64', n = t === 'f32' ? 'f32x4.' : 'f64x2.';
    this.number(i.b, t); c.op(n + 'splat'); this.number(i.a, t); c.op(n + 'splat', n + op).lane(n + 'extract_lane', 0); this.setNumber(x, t); // no jump to guess wrong
  }
  fmin_(i) { this.extreme(i, 'pmin'); }
  fmax_(i) { this.extreme(i, 'pmax'); }
  fround_(i) { const how = i.k & 4 ? 'nearest' : ['nearest', 'floor', 'ceil', 'trunc'][i.k & 3]; this.alone(i, (t) => this.c.op(t + '.' + how), (n) => this.c.op(n + how)); }
  alone(i, scalar, vector) {
    const x = i.a.x;
    if (i.t.startsWith('p')) { this.pushX(i.b); vector(i.t === 'ps' ? 'f32x4.' : 'f64x2.'); this.setWide(x); return; }
    const t = i.t === 'ss' ? 'f32' : 'f64';
    this.number(i.b, t); scalar(t); this.setNumber(x, t);
  }
  fsqrt_(i) { this.alone(i, (t) => this.c.op(t + '.sqrt'), (n) => this.c.op(n + 'sqrt')); }
  // Real processors only give about 12 correct bits here, and not all the same ones; this gives the exact answer.
  over(i, root) {
    const c = this.c, one = (l, n) => { if (root) c.op(n + 'sqrt'); c.set(l); };
    this.alone(i, () => { const v = this.temp(F32); one(v, 'f32.'); c.f32(1).get(v).op('f32.div'); }, () => { const v = this.temp(V128); one(v, 'f32x4.'); c.f32(1).op('f32x4.splat').get(v).op('f32x4.div'); });
  }
  frcp_(i) { this.over(i, false); }
  frsqrt_(i) { this.over(i, true); }
  fcmp_(i) {
    if (!i.flags) return;
    const t = i.t === 'ss' ? 'f32' : 'f64', T = t === 'f32' ? F32 : F64;
    this.number(i.a, t); const a = this.keep(T); this.number(i.b, t); const b = this.keep(T);
    this.flagged({ kind: 'float', t, a, b });
  }
  fcmpv_(i) {
    const c = this.c, one = !i.t.startsWith('p'), n = i.t === 'ps' || i.t === 'ss' ? 'f32x4.' : 'f64x2.', x = i.a.x;
    this.pushX(i.b, i.w); const b = this.keep(V128); this.wide(x); const a = this.keep(V128);
    const k = i.k & 3;
    if (k === 3) c.get(a).get(a).op(n + 'ne').get(b).get(b).op(n + 'ne', 'v128.or'); else c.get(a).get(b).op(n + ['eq', 'lt', 'le'][k]);
    if (i.k & 4) c.op('v128.not');
    if (one) { const r = this.keep(V128); c.get(a).get(r).shuffle(Array.from({ length: 16 }, (_, j) => (j < i.w ? j + 16 : j))); }
    this.setWide(x);
  }
  cvtsi_(i) { const t = i.t === 'ss' ? 'f32' : 'f64'; this.push(i.b, i.s); this.c.op(`${t}.convert_i${i.s * 8}_s`); this.setNumber(i.a.x, t); }
  cvt2si_(i) {
    const c = this.c, t = i.t === 'ss' ? 'f32' : 'f64', s = i.s;
    this.number(i.b, t); if (!i.cut) c.op(t + '.nearest');
    if (EXACT && s === 4) { c.op(...(t === 'f32' ? ['f32x4.splat', 'i32x4.relaxed_trunc_f32x4_s'] : ['f64x2.splat', 'i32x4.relaxed_trunc_f64x2_s_zero'])).lane('i32x4.extract_lane', 0); this.setReg(i.a, 4); return; }
    const v = this.keep(t === 'f32' ? F32 : F64);
    // Too large or not a number gives the smallest whole number on x86.
    c.get(v).op(`i${s * 8}.trunc_sat_${t}_s`); this.constant(s === 8 ? -(1n << 63n) : -2147483648, s);
    c.get(v); c[t](s === 8 ? 2 ** 63 : 2 ** 31); c.op(t + '.lt', 'select'); this.setReg(i.a, s);
  }
  cvtff_(i) {
    const c = this.c, x = i.a.x;
    if (i.t === 'ss') { this.number(i.b, 'f32'); c.op('f64.promote_f32'); this.setNumber(x, 'f64'); } else if (i.t === 'sd') { this.number(i.b, 'f64'); c.op('f32.demote_f64'); this.setNumber(x, 'f32'); } else { this.pushX(i.b, i.t === 'ps' ? 8 : 16); c.op(i.t === 'ps' ? 'f64x2.promote_low_f32x4' : 'f32x4.demote_f64x2_zero'); this.setWide(x); }
  }
  whole(i, t) { // a whole number just put in a register, with nothing beside it: MSVC's way to make a float
    const k = i.b.m ? null : this.low[i.b.x];
    if (k?.t !== 'i32' || !k.alone) return false;
    this.c.get(k.l).op(t + '.convert_i32_s'); this.setNumber(i.a.x, t, true); return true;
  }
  cvtdq2ps_(i) { if (this.whole(i, 'f32')) return; this.pushX(i.b); this.c.op('f32x4.convert_i32x4_s'); this.setWide(i.a.x); }
  cvtdq2pd_(i) { if (this.whole(i, 'f64')) return; this.pushX(i.b, 8); this.c.op('f64x2.convert_low_i32x4_s'); this.setWide(i.a.x); }
  cvtps2dq_(i) {
    const c = this.c;
    this.pushX(i.b); if (!i.cut) c.op('f32x4.nearest');
    if (EXACT) { c.op('i32x4.relaxed_trunc_f32x4_s'); this.setWide(i.a.x); return; }
    const v = this.keep(V128);
    c.get(v).op('i32x4.trunc_sat_f32x4_s').i32(-2147483648).op('i32x4.splat').get(v).f32(2 ** 31).op('f32x4.splat', 'f32x4.lt', 'v128.bitselect'); this.setWide(i.a.x);
  }

  same(i) { return !i.b.m && i.b.x === i.a.x; }
  logical(i, op) {
    const c = this.c, x = i.a.x;
    if (op === 'xor' && this.same(i)) { this.setZero(x); return; }
    if (op === 'andnot') { this.pushX(i.b); this.wide(x); } else { this.wide(x); this.pushX(i.b); }
    c.op('v128.' + op); this.setWide(x);
  }
  vand_(i) { this.logical(i, 'and'); }
  vandn_(i) { this.logical(i, 'andnot'); }
  vor_(i) { this.logical(i, 'or'); }
  vxor_(i) { this.logical(i, 'xor'); }
  lanes(i) { return { 8: 'i8x16.', 16: 'i16x8.', 32: 'i32x4.', 64: 'i64x2.' }[i.lane]; }
  packed(i, name) { this.wide(i.a.x); this.pushX(i.b); this.c.op(name); this.setWide(i.a.x); }
  padd_(i) { this.packed(i, this.lanes(i) + 'add'); }
  psub_(i) { this.packed(i, this.lanes(i) + 'sub'); }
  pmull_(i) { this.packed(i, this.lanes(i) + 'mul'); }
  pminu_(i) { this.packed(i, this.lanes(i) + 'min_u'); }
  pmaxu_(i) { this.packed(i, this.lanes(i) + 'max_u'); }
  pmins_(i) { this.packed(i, this.lanes(i) + 'min_s'); }
  pmaxs_(i) { this.packed(i, this.lanes(i) + 'max_s'); }
  pmaddwd_(i) { this.packed(i, 'i32x4.dot_i16x8_s'); }
  packs_(i) { this.packed(i, i.lane === 16 ? 'i8x16.narrow_i16x8_s' : 'i16x8.narrow_i32x4_s'); }
  packus_(i) { this.packed(i, i.lane === 16 ? 'i8x16.narrow_i16x8_u' : 'i16x8.narrow_i32x4_u'); }
  peq_(i) { if (this.same(i)) { this.c.v128(new Uint8Array(16).fill(255)); this.setWide(i.a.x); } else this.packed(i, this.lanes(i) + 'eq'); }
  pgt_(i) { this.packed(i, this.lanes(i) + 'gt_s'); }
  pmuludq_(i) { this.evenly(i, 'u'); }
  pmuldq_(i) { this.evenly(i, 's'); }
  evenly(i, sign) { // the 32-bit numbers at even places, multiplied to 64 bits
    const c = this.c, evens = [0, 1, 2, 3, 8, 9, 10, 11, 0, 1, 2, 3, 8, 9, 10, 11];
    this.wide(i.a.x); let v = this.temp(V128); c.tee(v).get(v).shuffle(evens); this.pushX(i.b); v = this.temp(V128); c.tee(v).get(v).shuffle(evens).op('i64x2.extmul_low_i32x4_' + sign); this.setWide(i.a.x);
  }
  interleave(i, high) {
    const n = i.lane / 8, from = high ? 8 : 0, lanes = [];
    for (let k = from; k < from + 8; k += n) for (const side of [0, 16]) for (let j = 0; j < n; j++) lanes.push(side + k + j);
    this.wide(i.a.x); this.pushX(i.b); this.c.shuffle(lanes); this.setWide(i.a.x);
  }
  unpckl_(i) { this.interleave(i, false); }
  unpckh_(i) { this.interleave(i, true); }
  pshufd_(i) { const v = this.temp(V128), l = []; for (let k = 0; k < 4; k++) for (let j = 0; j < 4; j++) l.push(((i.k >> (k * 2)) & 3) * 4 + j); this.pushX(i.b); this.c.tee(v).get(v).shuffle(l); this.setWide(i.a.x); }
  pshufw_(i) { // moves the four 16-bit lanes of one half, the other half stays
    const v = this.temp(V128), l = [];
    for (let k = 0; k < 8; k++) { const here = k > 3 === i.hi, from = here ? ((i.k >> ((k & 3) * 2)) & 3) + (i.hi ? 4 : 0) : k; l.push(from * 2, from * 2 + 1); }
    this.pushX(i.b); this.c.tee(v).get(v).shuffle(l); this.setWide(i.a.x);
  }
  movddup_(i) { const v = this.temp(V128); this.pushX(i.b, 8); this.c.tee(v).get(v).shuffle([0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7]); this.setWide(i.a.x); }
  pinsrw_(i) { this.wide(i.a.x); this.push(i.b, i.b.m ? 2 : 4); this.c.lane('i16x8.replace_lane', i.k); this.setWide(i.a.x); }
  pextrw_(i) { this.wide(i.b.x); this.c.lane('i16x8.extract_lane_u', i.k); this.setReg(i.a, 4); }
  cvtpd2dq_(i) { // too large or not a number gives the smallest whole number
    const c = this.c;
    this.pushX(i.b); if (!i.cut) c.op('f64x2.nearest'); const v = this.keep(V128);
    c.get(v).op('i32x4.trunc_sat_f64x2_s_zero').get(v).f64(2 ** 31).op('f64x2.splat', 'f64x2.lt'); const ok = this.keep(V128), r = this.keep(V128);
    // One answer for each 64-bit lane, for 32-bit ones: the low halves of both.
    c.get(r).i32(-2147483648).op('i32x4.splat').get(ok).get(ok).shuffle([0, 1, 2, 3, 8, 9, 10, 11, 0, 1, 2, 3, 8, 9, 10, 11]).op('v128.bitselect');
    c.v128(NOTHING).shuffle([0, 1, 2, 3, 4, 5, 6, 7, 16, 17, 18, 19, 20, 21, 22, 23]); this.setWide(i.a.x);
  }
  pavg_(i) { this.packed(i, this.lanes(i) + 'avgr_u'); }
  paddus_(i) { this.packed(i, this.lanes(i) + 'add_sat_u'); }
  psubus_(i) { this.packed(i, this.lanes(i) + 'sub_sat_u'); }
  paddss_(i) { this.packed(i, this.lanes(i) + 'add_sat_s'); }
  psubss_(i) { this.packed(i, this.lanes(i) + 'sub_sat_s'); }
  high16(i, sign) { // the upper halves of eight products
    const c = this.c; this.wide(i.a.x); const a = this.keep(V128); this.pushX(i.b); const b = this.keep(V128);
    c.get(a).get(b).op('i32x4.extmul_low_i16x8_' + sign).get(a).get(b).op('i32x4.extmul_high_i16x8_' + sign).shuffle([2, 3, 6, 7, 10, 11, 14, 15, 18, 19, 22, 23, 26, 27, 30, 31]); this.setWide(i.a.x);
  }
  pmulhu_(i) { this.high16(i, 'u'); }
  pmulhs_(i) { this.high16(i, 's'); }
  shufp_(i) {
    const l = [], n = i.lane / 8;
    for (let k = 0; k < 16 / n; k++) { const pick = n === 4 ? (i.k >> (k * 2)) & 3 : (i.k >> k) & 1; for (let j = 0; j < n; j++) l.push(pick * n + j + (k >= 8 / n ? 16 : 0)); }
    this.wide(i.a.x); this.pushX(i.b); this.c.shuffle(l); this.setWide(i.a.x);
  }
  // ---- SSE3 to SSE4.2
  fill(byte) { this.c.v128(new Uint8Array(16).fill(byte)); }
  pair(i, act) { // both operands in locals
    this.wide(i.a.x); const a = this.keep(V128); this.pushX(i.b); const b = this.keep(V128); act(a, b); this.setWide(i.a.x);
  }
  pshufb_(i) { this.wide(i.a.x); this.pushX(i.b); this.fill(0x8f); this.c.op('v128.and', 'i8x16.swizzle'); this.setWide(i.a.x); }
  pabs_(i) { this.pushX(i.b); this.c.op(this.lanes(i) + 'abs'); this.setWide(i.a.x); }
  psign_(i) {
    const c = this.c, n = this.lanes(i);
    this.pair(i, (a, b) => { c.get(b).i32(i.lane - 1).op(n + 'shr_s'); const m = this.temp(V128); c.tee(m).get(a).op('v128.xor').get(m).op(n + 'sub').get(b).v128(NOTHING).op(n + 'eq', 'v128.andnot'); });
  }
  pmulhrs_(i) { // the lowest number times itself is the one case where WebAssembly stops at the largest number
    const c = this.c, lowest = () => c.i32(0x80008000 | 0).op('i32x4.splat', 'i16x8.eq');
    this.pair(i, (a, b) => { c.get(a).get(b).op('i16x8.q15mulr_sat_s').get(a); lowest(); c.get(b); lowest(); c.op('v128.and', 'v128.xor'); });
  }
  pmaddub_(i) {
    const c = this.c;
    this.pair(i, (a, b) => {
      c.get(a).i32(0x00ff00ff).op('i32x4.splat', 'v128.and').get(b).i32(8).op('i16x8.shl').i32(8).op('i16x8.shr_s', 'i16x8.mul');
      c.get(a).i32(8).op('i16x8.shr_u').get(b).i32(8).op('i16x8.shr_s', 'i16x8.mul', 'i16x8.add_sat_s');
    });
  }
  beside(a, b, bytes) { // two registers: the numbers at even places of both, then those at odd places
    for (const odd of [0, 1]) this.c.get(a).get(b).shuffle(Array.from({ length: 16 }, (_, j) => (Math.floor(j / bytes) * 2 + odd) * bytes + (j % bytes)));
  }
  phadd_(i) { this.pair(i, (a, b) => { this.beside(a, b, i.lane / 8); this.c.op(this.lanes(i) + 'add'); }); }
  phsub_(i) { this.pair(i, (a, b) => { this.beside(a, b, i.lane / 8); this.c.op(this.lanes(i) + 'sub'); }); }
  fhadd_(i) { this.pair(i, (a, b) => { this.beside(a, b, i.t === 'ps' ? 4 : 8); this.c.op((i.t === 'ps' ? 'f32x4.' : 'f64x2.') + (i.minus ? 'sub' : 'add')); }); }
  addsub_(i) { // minus at even places, plus at odd ones
    const c = this.c, ps = i.t === 'ps', n = ps ? 'f32x4.' : 'f64x2.';
    this.pair(i, (a, b) => { c.get(a).get(b).op(n + 'sub').get(a).get(b).op(n + 'add').shuffle(Array.from({ length: 16 }, (_, j) => (Math.floor(j / (ps ? 4 : 8)) & 1 ? j + 16 : j))); });
  }
  psad_(i) {
    const c = this.c;
    this.pair(i, (a, b) => {
      c.get(a).get(b).op('i8x16.max_u').get(a).get(b).op('i8x16.min_u', 'i8x16.sub', 'i16x8.extadd_pairwise_i8x16_u', 'i32x4.extadd_pairwise_i16x8_u'); const v = this.temp(V128);
      c.tee(v).i64(0xffffffffn).op('i64x2.splat', 'v128.and').get(v).i32(32).op('i64x2.shr_u', 'i64x2.add');
    });
  }
  pmovx_(i) {
    this.pushX(i.b, i.w);
    for (let n = i.from; n < i.lane; n *= 2) this.c.op(`i${n * 2}x${64 / n}.extend_low_i${n}x${128 / n}_${i.signed ? 's' : 'u'}`);
    this.setWide(i.a.x);
  }
  blendv_(i) { this.pushX(i.b); this.wide(i.a.x); this.wide(0); this.c.i32(i.lane - 1).op(this.lanes(i) + 'shr_s', 'v128.bitselect'); this.setWide(i.a.x); }
  blend_(i) { const n = i.lane / 8; this.wide(i.a.x); this.pushX(i.b); this.c.shuffle(Array.from({ length: 16 }, (_, j) => (i.k & (1 << Math.floor(j / n)) ? j + 16 : j))); this.setWide(i.a.x); }
  palignr_(i) {
    const c = this.c, k = i.k;
    if (k >= 32) { this.setZero(i.a.x); return; }
    if (k < 16) { this.pushX(i.b); this.wide(i.a.x); } else { this.wide(i.a.x); c.v128(NOTHING); }
    c.shuffle(Array.from({ length: 16 }, (_, j) => j + (k & 15))); this.setWide(i.a.x);
  }
  pextr_(i) {
    const c = this.c, n = this.lanes(i), k = i.k & (128 / i.lane - 1), off = i.a.m ? this.addr(i.a) : 0;
    this.wide(i.b.x); c.lane(n + (i.lane < 32 ? 'extract_lane_u' : 'extract_lane'), k);
    if (i.a.m) this.store(i.s, off); else this.setReg(i.a, i.s);
  }
  pinsr_(i) { this.wide(i.a.x); this.push(i.b, i.b.m || i.lane === 64 ? i.lane / 8 : 4); this.c.lane(this.lanes(i) + 'replace_lane', i.k & (128 / i.lane - 1)); this.setWide(i.a.x); }
  insertps_(i) {
    const c = this.c, from = i.b.m ? 0 : i.k >> 6, to = (i.k >> 4) & 3;
    this.wide(i.a.x); this.pushX(i.b, 4); c.shuffle(Array.from({ length: 16 }, (_, j) => (j >> 2 === to ? 16 + from * 4 + (j & 3) : j)));
    if (i.k & 15) c.v128(Uint8Array.from({ length: 16 }, (_, j) => (i.k & (1 << (j >> 2)) ? 0 : 255))).op('v128.and');
    this.setWide(i.a.x);
  }
  dot_(i) {
    const c = this.c, ps = i.t === 'ps', n = ps ? 'f32x4.' : 'f64x2.', size = ps ? 4 : 8, count = 16 / size, only = (bits) => c.v128(Uint8Array.from({ length: 16 }, (_, j) => (bits & (1 << Math.floor(j / size)) ? 255 : 0))).op('v128.and');
    const plus = (swap) => { const v = this.temp(V128); c.tee(v).get(v).get(v).shuffle(Array.from({ length: 16 }, (_, j) => (Math.floor(j / size) ^ swap) * size + (j % size))).op(n + 'add'); };
    this.wide(i.a.x); this.pushX(i.b); c.op(n + 'mul'); only((i.k >> 4) & (2 ** count - 1)); plus(1); if (ps) plus(2);
    only(i.k & (2 ** count - 1)); this.setWide(i.a.x);
  }
  ptest_(i) {
    if (!i.flags) return;
    const c = this.c;
    this.wide(i.a.x); const a = this.keep(V128); this.pushX(i.b); const b = this.keep(V128);
    c.get(a).get(b).op('v128.and', 'v128.any_true', 'i32.eqz'); const z = this.keep(I32);
    c.get(b).get(a).op('v128.andnot', 'v128.any_true', 'i32.eqz'); const cf = this.keep(I32);
    c.i32(1); this.flagged({ kind: 'logic', s: 4, r: this.keep(I32), z, c: cf });
  }
  // Text search in one instruction. Rare, so the host works it out: see ask() in machine.mjs.
  pcmpstr_(i) {
    const c = this.c;
    c.i32(0); this.wide(i.a.x); c.mem('v128.store', SPARE + 16); this.pushX(i.b); const b = this.keep(V128); c.i32(0).get(b).mem('v128.store', SPARE + 32);
    if (i.counted) [RAX, RDX].forEach((r, k) => { c.i32(0).get(this.R[r]); if (i.s < 8) c.op('i64.extend32_s'); c.mem('i64.store', SPARE + 48 + k * 8); });
    c.i64(i.k | (i.counted ? 256 : 0)).i32(3).call(IMPORTS.ask).i32(0).mem('i32.load', SPARE).op('i64.extend_i32_u').set(this.R[RCX]);
    if (!i.flags) return;
    const [r, z, cf, o] = [4, 8, 12, 16].map((at) => { c.i32(0).mem('i32.load', SPARE + at); return this.keep(I32); });
    this.flagged({ kind: 'logic', s: 4, r, z, c: cf, o });
  }
  crc32_(i) {
    const c = this.c;
    c.i32(0); this.push(i.b, i.from); this.store(i.from === 8 ? 8 : 4, SPARE);
    c.get(this.R[i.a.r]).i64(0xffffffffn).op('i64.and').i64(BigInt(i.from) << 32n).op('i64.or').i32(4).call(IMPORTS.ask);
    c.i32(0).mem('i32.load', SPARE); this.setReg(i.a, 4);
  }

  movmsk_(i) { this.wide(i.b.x); this.c.op(this.lanes(i) + 'bitmask'); this.setReg(i.a, 4); }
  shiftLanes(i, op) {
    const c = this.c, x = i.a.x, n = this.lanes(i);
    if (i.k >= i.lane && op !== 'shr_s') { c.v128(NOTHING); this.setWide(x); return; }
    this.wide(x); c.i32(Math.min(i.k, i.lane - 1)).op(n + op); this.setWide(x);
  }
  psrl_(i) { this.shiftLanes(i, 'shr_u'); }
  psra_(i) { this.shiftLanes(i, 'shr_s'); }
  psll_(i) { this.shiftLanes(i, 'shl'); }
  shiftBy(i, op) { // the count is the low 64 bits of another register
    const c = this.c, x = i.a.x, n = this.lanes(i);
    this.pushX(i.b); c.lane('i64x2.extract_lane', 0); const k = this.keep(I64);
    this.wide(x); const v = this.keep(V128);
    if (op === 'shr_s') c.get(v).get(k).i64(i.lane - 1).get(k).i64(i.lane).op('i64.lt_u', 'select', 'i32.wrap_i64').op(n + op);
    else c.get(v).get(k).op('i32.wrap_i64').op(n + op).v128(new Uint8Array(16)).get(k).i64(i.lane).op('i64.lt_u', 'select');
    this.setWide(x);
  }
  psrlv_(i) { this.shiftBy(i, 'shr_u'); }
  psrav_(i) { this.shiftBy(i, 'shr_s'); }
  psllv_(i) { this.shiftBy(i, 'shl'); }
  bytes(i, by) {
    const x = i.a.x;
    this.wide(x); this.c.v128(NOTHING).shuffle(Array.from({ length: 16 }, (_, j) => (j + by >= 0 && j + by < 16 ? j + by : 16))); this.setWide(x);
  }
  psrldq_(i) { this.bytes(i, Math.min(i.k, 16)); }
  pslldq_(i) { this.bytes(i, -Math.min(i.k, 16)); }
}

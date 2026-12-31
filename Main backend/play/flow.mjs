// Finds the code of one function, and works out what each instruction needs and changes, so the translator can leave
// out everything nobody looks at: most flags, most saves to memory, and all jumps through a table.
import { constant, decode, memory, register, Step, Unsupported } from './decode.mjs';

export const C = 1, P = 2, Z = 4, S = 8, O = 16, ALL = 31;
const NEEDS = [O, C, Z, C | Z, S, P, S | O, S | O | Z, 0, Z]; // by condition code / 2; from 16 on they count with rcx
export const flagsOf = (cc) => NEEDS[cc >> 1];
export const EVERY = 0xffffffff; // 16 whole-number registers in the low half, 16 xmm registers in the high half
export const GIVEN = 0x306; // rcx, rdx, r8, r9: a called function gets these directly, not through memory
export const SCRATCH = 0x003f0f07; // what a Windows function may change without putting it back: rax rcx rdx r8-r11 xmm0-5
// What is known about a function nobody has looked at, or that is reached through a pointer.
export const UNKNOWN = { reads: EVERY, writes: SCRATCH, open: true };
// What Windows' rules say about a function reached through a pointer. The program's own code keeps to them (a compiler can
// only make other arrangements with functions it knows): it is given rcx, rdx, r8, r9 and xmm0-3, answers in rax or xmm0,
// leaves rubbish in the other registers of SCRATCH, and hands the rest back as it was. With a fixed place in memory, rax can
// say where to go: Microsoft's guard for such calls works like that. `open`: where it comes back to is still checked.
export const RULED = { reads: 0x000f0306, writes: SCRATCH, open: true, ruled: true, far: true }, GUARDED = { ...RULED, reads: 0x000f0307 };
export const ANSWER = 0x00010001; // rax and xmm0
// Whether a jump goes to another function, as `return object->act(x)` does: through a place in a table of functions. A jump to an
// address in a register is part of a switch that cases() did not recognize, and there every register can matter (memcpy has one).
// A function that is nothing but such a jump is Microsoft's guard, which does hand over.
export const handed = (i, f) => (i.a?.m ? i.a.x < 0 : f.blocks.length === 1 && f.first.list.length === 1);
const X = (n) => 1 << (n + 16), RSP = 1 << 4, RAX = 1, RCX = 2, RDX = 4, RBX = 8, RSI = 64, RDI = 128;

// All of this runs for every instruction of every function, often several times. It makes as few objects as it can (see decode.mjs), and keeps
// sets of registers as whole numbers with a sign: one above 2 ** 31 would be a number of its own on the heap in Chrome.

const same = (a, b) => b !== undefined && ((a.r !== undefined && a.r === b.r) || (a.x !== undefined && !a.m && a.x === b.x && !b.m));
const address = (o) => (o.b >= 0 ? 1 << o.b : 0) | (o.x >= 0 ? 1 << o.x : 0);
const whole = (o) => (o.m ? 0 : o.r !== undefined ? 1 << o.r : o.h !== undefined ? 1 << o.h : o.x !== undefined ? X(o.x) : 0);

const READS_BOTH = new Set(['add', 'or', 'adc', 'sbb', 'and', 'sub', 'xor', 'rol', 'ror', 'rcl', 'rcr', 'shl', 'shr', 'sar', 'inc', 'dec', 'neg', 'not', 'bts', 'btr', 'btc', 'shld', 'shrd', 'xadd', 'cmpxchg', 'bswap', 'xchg', 'cmov', 'bsf', 'bsr', 'crc32']);
const READS_ONLY = new Set(['cmp', 'test', 'bt', 'push', 'fcmp', 'callr', 'jmpr', 'ptest', 'pcmpstr']); // a switch reads nothing: its number was noted earlier
const VECTOR_WRITE = new Set(['pshufd', 'cvtps2dq', 'cvtdq2ps', 'cvtdq2pd', 'movd', 'movq', 'movmsk', 'cvt2si', 'movddup', 'cvtpd2dq', 'pshufw', 'pextrw', 'pabs', 'pmovx']);
const FLAGS = { add: ALL, or: ALL, adc: ALL, sbb: ALL, and: ALL, sub: ALL, xor: ALL, cmp: ALL, test: ALL, neg: ALL, inc: ALL & ~C, dec: ALL & ~C, shl: ALL, shr: ALL, sar: ALL, shld: ALL, shrd: ALL, rol: C | O, ror: C | O, rcl: C | O, rcr: C | O, imul: ALL, imul1: ALL, mul: ALL, div: ALL, idiv: ALL, bt: ALL & ~Z, bts: ALL & ~Z, btr: ALL & ~Z, btc: ALL & ~Z, xadd: ALL, cmpxchg: ALL, cmpxchg16: Z, bsf: ALL, bsr: ALL, sahf: C | P | Z | S, cmc: C, clc: C, stc: C, popcnt: ALL, fcmp: ALL, ptest: ALL, pcmpstr: ALL };
// Packed operations whose result also depends on what the destination held.
const FOLLOWS = new Set(['fadd', 'fsub', 'fmul', 'fdiv', 'fmin', 'fmax', 'fcmpv', 'fhadd']);
// A shift by nothing leaves the flags alone, and with the count in cl nobody knows beforehand.
const SHIFTS = new Set(['rol', 'ror', 'rcl', 'rcr', 'shl', 'shr', 'sar', 'shld', 'shrd']);
const maybe = (i) => { const n = i.op === 'shld' || i.op === 'shrd' ? i.k : i.b.i; return n === undefined || !(n & (i.s === 8 ? 63 : 31)); };
const ENDS = new Set(['jmp', 'jcc', 'ret', 'jmpr', 'switch', 'trap', 'missing', 'raise']), CALL = new Set(['call', 'callr']), LAST = new Set(['ret', 'jmpr', 'trap', 'missing', 'raise']);
const TWO = new Set(['fadd', 'fsub', 'fmul', 'fdiv', 'fmin', 'fmax', 'fcmp']);
// The operations that touch more than their operands: see the list in effects().
const MORE = new Set(['jcc', 'cmov', 'set', 'lahf', 'sahf', 'cmc', 'popm', 'adc', 'sbb', 'rcl', 'rcr', 'shld', 'shrd', 'pushf', 'popf', 'push', 'pop', 'ret', 'leave', 'xchg', 'xadd', 'cmpxchg', 'cmpxchg16', 'ask', 'blendv', 'pcmpstr', 'cdq', 'mul', 'imul1', 'div', 'idiv', 'movs', 'lods', 'scan', 'stos', 'repmovs', 'repstos']);

// What kind of operation a name stands for, as one number, so that it is looked up once for each instruction: the flags it changes, and the lists above.
const BOTH = 32, ONLY = 64, FRESH = 128, FLOAT = 256, FOLLOW = 512, SHIFT = 1024, END = 2048, CALLS = 4096, OUT = 8192, PAIR = 16384, EXTRA = 32768, KNOWN = 65536, ROLES = new Map();
const role = (op) => {
  let k = ROLES.get(op); if (k !== undefined) return k;
  k = KNOWN | (FLAGS[op] ?? 0) | (op.startsWith('f') || op === 'cvtff' ? FLOAT : 0);
  for (const [list, bit] of [[READS_BOTH, BOTH], [READS_ONLY, ONLY], [VECTOR_WRITE, FRESH], [FOLLOWS, FOLLOW], [SHIFTS, SHIFT], [ENDS, END], [CALL, CALLS], [LAST, OUT], [TWO, PAIR], [MORE, EXTRA]]) if (list.has(op)) k |= bit;
  ROLES.set(op, k); return k;
};

// r: registers read, w: registers replaced completely, d: registers changed at all, fr and fw: flags read and changed. Most instructions
// have the same as some other had shortly before, and share it: nobody may change one.
class Effects { constructor(r, w, d, fr, fw) { this.r = r; this.w = w; this.d = d; this.fr = fr; this.fw = fw; } }
const LATELY = new Array(1024).fill(new Effects(0, 0, 0, 0, 0));
function effect(r, w, d, fr, fw) {
  const k = (Math.imul(r ^ (w << 7) ^ (d << 13) ^ (w >>> 17), 0x9e3779b1) ^ Math.imul(fr | (fw << 5), 0x6b43a9b5)) >>> 22, e = LATELY[k];
  return e.r === r && e.w === w && e.d === d && e.fr === fr && e.fw === fw ? e : (LATELY[k] = new Effects(r, w, d, fr, fw));
}
export function effects(i) {
  const { op, a, b, c } = i;
  let r = 0, w = 0, d = 0, fr = 0;
  if (op === 'rare') { i.role = KNOWN; if (a?.m) r |= address(a); if (b?.m) r |= address(b); return effect(r | i.reads, i.writes | 0, i.writes | 0, i.fr, i.fw); }
  const k = (i.role = role(op)), fw = k & SHIFT && maybe(i) ? 0 : op === 'popf' ? ALL : op === 'scan' ? (i.rep ? 0 : ALL) : k & ALL;
  if (b) r |= b.m ? address(b) : whole(b);
  if (c) r |= c.m ? address(c) : whole(c);
  if (a) {
    if (a.m) r |= address(a); else {
      const own = whole(a);
      if (k & ONLY) r |= own;
      else if (a.x !== undefined) {
        const packed = i.t === 'ps' || i.t === 'pd';
        const partly = op === 'vmov' ? i.w < 16 && !b.m : k & FLOAT ? i.w < 16 && !(op === 'cvtff' && packed) : !(k & FRESH);
        if ((op === 'vxor' || op === 'peq') && same(a, b)) r &= ~own; else if (partly || (packed && k & FOLLOW)) r |= own;
        w |= own; d |= own;
      } else {
        if (k & BOTH || i.s < 4) r |= own;
        if (op === 'xor' && i.s >= 4 && same(a, b)) r &= ~own;
        w |= own; d |= own;
      }
    }
  }
  if (k & EXTRA) switch (op) {
    case 'jcc': case 'cmov': case 'set': fr = flagsOf(i.cc); if (i.cc >= 16) r |= RCX; if (i.cc > 16) d = w = RCX; break;
    case 'lahf': fr = C | P | Z | S; r |= RAX; d = w = RAX; break;
    case 'sahf': r |= RAX; break;
    case 'cmc': fr = C; break;
    case 'popm': r |= RSP; d = w = RSP; break;
    case 'adc': case 'sbb': case 'rcl': case 'rcr': fr = C; break;
    case 'shld': case 'shrd': if (i.k === undefined) r |= RCX; break;
    case 'pushf': fr = ALL; r = d = w = RSP; break;
    case 'popf': r = d = w = RSP; break;
    case 'push': r |= RSP; d |= RSP; w |= RSP; break;
    case 'pop': case 'ret': r |= RSP; d |= RSP; w |= RSP; break;
    case 'leave': r |= 32; d |= RSP | 32; w |= RSP | 32; break;
    case 'xchg': case 'xadd': d |= whole(b); w |= whole(b); break;
    case 'cmpxchg': r |= RAX; d |= RAX; w |= RAX; break;
    case 'cmpxchg16': r |= RAX | RDX | RBX | RCX; d |= RAX | RDX; w |= RAX | RDX; break;
    case 'ask': r |= RAX | RCX; d = w = RAX | RDX | (i.what === 5 ? RCX : i.what ? 0 : RBX | RCX); break;
    case 'blendv': r |= X(0); break;
    case 'pcmpstr': if (i.counted) r |= RAX | RDX; d = w = RCX; break;
    case 'cdq': r |= RAX; if (i.s < 4) r |= RDX; d |= RDX; w |= RDX; break;
    case 'mul': case 'imul1': r |= RAX | whole(a); if (i.s < 4) r |= RDX; d = w = RAX | (i.s > 1 ? RDX : 0); break;
    case 'div': case 'idiv': r |= RAX | RDX | whole(a); d = w = RAX | (i.s > 1 ? RDX : 0); break;
    case 'movs': r |= RSI | RDI; d |= RSI | RDI; w |= RSI | RDI; break;
    case 'lods': r |= RSI | (i.s < 4 ? RAX : 0); d = w = RSI | RAX; break;
    case 'scan': d = w = RDI | (i.two ? RSI : 0) | (i.rep ? RCX : 0); r |= d | (i.two ? 0 : RAX); break;
    case 'stos': r |= RAX | RDI; d |= RDI; w |= RDI; break;
    case 'repmovs': r |= RSI | RDI | RCX; d |= RSI | RDI | RCX; w |= RSI | RDI | RCX; break;
    case 'repstos': r |= RAX | RDI | RCX; d |= RDI | RCX; w |= RDI | RCX; break;
  }
  return effect(r, w, d, fr, fw);
}

// A `jmp register` at the end of a switch. Microsoft's compiler reads how far the case is from the start of the
// program out of a table: cmp n, last / ja other / [movzx n, byte [base + n + ...]] / mov r, [base + n*4 + table] / add r, base / jmp r.
// `last`: the instruction before it, from which i.back leads further back; the pattern is not longer than TRAIL. Without the whole pattern the jump stays an ordinary one, which is slower but right.
const TRAIL = 24;
function cases(view, last, jump, image) { // makes a switch of the jump, if it is one
  const r = jump.a.r;
  if (!image || r === undefined) return;
  let i = last, left = TRAIL, load = null;
  for (; i && left && !load; i = i.back, left--) {
    if (i.op === 'mov' && i.s === 4 && i.a.r === r && i.b.m && i.b.x >= 0 && i.b.s === 2 && i.b.b >= 0) load = i;
    else if (!(i.op === 'add' && i.s === 8 && i.a.r === r && i.b.r !== undefined) && i.fx.d & (1 << r)) return;
  }
  if (!load) return;
  let n = 0, bytes = null;
  for (; i && i.back && left > 1 && !n; i = i.back, left--) {
    const before = i.back;
    if (i.op === 'movzx' && i.from === 1 && i.a.r === load.b.x && i.b.m && i.b.x >= 0 && i.b.s === 0 && !bytes) bytes = i.b;
    else if (i.op === 'jcc' && before.op === 'cmp' && before.b.i !== undefined && (i.cc === 7 || i.cc === 3)) n = Number(before.b.i) + (i.cc === 7 ? 1 : 0);
  }
  if (n < 1 || n > 1024) return;
  if (bytes) { let most = 0; for (let j = 0; j < n; j++) most = Math.max(most, view.getUint8((image.base + bytes.d + j) >>> 0)); n = most + 1; }
  const to = [];
  for (let j = 0; j < n; j++) {
    const at = image.base + view.getInt32((image.base + load.b.d + j * 4) >>> 0, true);
    if (at < image.low || at >= image.high || Math.abs(at - jump.pc) > 1 << 20) return;
    to.push(at);
  }
  jump.op = 'switch'; jump.was = jump.a; jump.a = undefined; jump.to = to; jump.load = load;
}

// A piece of code with one way in and one way out. What is known about it is written down by the functions below, each in its own fields.
class Block {
  constructor(pc) {
    this.pc = pc; this.list = NOTHING; this.succ = NOTHING; this.pred = NOTHING; this.deep = 0; // deep: how many functions put inside one another it is in
    this.n = 0; this.under = NOTHING; this.loop = false; this.above = null; this.merges = false; this.seen = false; this.turn = 0; this.from = null; // shape
    this.enter = null; this.stale = false; this.looks = 0; // frame
    this.dirty = 0; this.spoilt = 0; this.early = 0; this.fresh = 0; this.liveIn = 0; this.liveOut = 0; this.flagsIn = 0; this.flagsOut = 0; this.touch = 0; // analyse
    this.loads = 0; this.looped = false; this.inside = null; this.within = 0; this.likes = NONE; // arrange, prefer
  }
}
const NONE = new Array(16).fill(null), NOTHING = []; // for all blocks without any: nobody may change these
const add = (list, x) => { const n = list.length; if (n === 0) return [x]; if (n === 1) return [list[0], x]; if (n === 2) return [list[0], list[1], x]; list.push(x); return list; }; // most lists have one or two, and one made by push() has room for 17

// What discover() has met: for an address its instruction and the block that begins there. Used again for one function after another.
class Met {
  constructor() { this.size = 256; this.table = new Int32Array(256); this.pcs = new Float64Array(128); this.steps = []; this.blocks = []; this.n = 0; this.todo = []; this.after = []; this.down = []; this.left = 0; this.run = []; }
  find(pc) { // -> its number
    const { table, pcs } = this, mask = this.size - 1; let h = Math.imul(pc | 0, 0x9e3779b1) >>> 12 & mask;
    for (let e; (e = table[h]) !== 0; h = (h + 1) & mask) if (pcs[e - 1] === pc) return e - 1;
    const n = this.n++; pcs[n] = pc; this.steps[n] = null; this.blocks[n] = null; table[h] = n + 1;
    if (this.n * 2 > mask) this.grow();
    return n;
  }
  grow() {
    this.size *= 2; if (this.table.length < this.size) { this.table = new Int32Array(this.size); const pcs = new Float64Array(this.size / 2); pcs.set(this.pcs); this.pcs = pcs; } else this.table.fill(0, 0, this.size);
    const mask = this.size - 1; for (let n = 0; n < this.n; n++) { let h = Math.imul(this.pcs[n] | 0, 0x9e3779b1) >>> 12 & mask; while (this.table[h] !== 0) h = (h + 1) & mask; this.table[h] = n + 1; }
  }
  push(e, after, down) { const k = this.left++; this.todo[k] = e; this.after[k] = after; this.down[k] = down; }
  over() { // forgets everything, so that nothing of the last function stays in memory
    this.table.fill(0, 0, this.size); this.size = 256; for (let n = 0; n < this.n; n++) this.steps[n] = this.blocks[n] = null; this.n = 0; this.after.fill(null); this.run.fill(null);
    if (this.steps.length > 4096) { this.steps = []; this.blocks = []; this.after = []; this.run = []; this.table = new Int32Array(256); this.pcs = new Float64Array(128); }
    MET.push(this);
  }
}
const MET = [];
const never = () => false;

// The blocks of the function that starts at `entry`. `isFunction(address)`: a jump there leaves this function.
// `inside(address)`: the blocks of a small function to put in place of a call to it, or null.
// A function too long to translate as one is cut into stretches of addresses: a jump out of the stretch around `entry`
// goes to another function, which has a stretch of its own. (Few jumps are that long, so the pieces hardly overlap.)
const BEFORE = 0x2000, AFTER = 0x6000;
const away = (pc) => { const i = new Step(pc, pc, 'jmp'); i.to = pc; i.leaves = true; i.long = true; return i; }; // the rest becomes a function of its own
export function discover(view, entry, isFunction = never, image = null, limit = 20000, inside = null, handled = false, stretch = false) {
  const met = MET.pop() ?? new Met(), blocks = []; let many = 0;
  const leader = (pc) => { const e = met.find(pc); if (met.blocks[e] === null) blocks.push(met.blocks[e] = new Block(pc)); return e; };
  met.left = 0; met.push(leader(entry), null, false);
  while (met.left) {
    const k = --met.left; let e = met.todo[k], last = met.after[k], down = met.down[k], pc = met.pcs[e]; // down: strings run backwards from here on
    for (;;) {
      if (met.steps[e] !== null) { if (met.blocks[e] === null) blocks.push(met.blocks[e] = new Block(pc)); break; } // two ways to read the same bytes come together here: what follows must not be in both
      let i;
      try { i = decode(view, pc, down); if (i.way) down = i.way === 'down'; } catch (x) {
        if (!(x instanceof Unsupported) && !(x instanceof RangeError)) throw x;
        i = new Step(pc, pc, 'missing'); i.why = x.message;
      }
      if (handled && i.op === 'trap' && i.code) i.op = 'raise'; // an error the program may want to handle itself
      if (many > limit) { if (!stretch && limit === 20000) { met.over(); return discover(view, entry, isFunction, image, limit, inside, handled, true); } i = away(pc); }
      if (stretch && pc !== entry && (pc < entry - BEFORE || pc >= entry + AFTER)) i = away(pc);
      if (i.op === 'jmpr') cases(view, last, i, image);
      i.fx = effects(i); i.back = last; met.steps[e] = i; many++; last = i;
      if (i.role & END) {
        if (i.op === 'jmp' && !i.leaves) { if (i.to !== entry && isFunction(i.to)) i.leaves = true; else met.push(leader(i.to), null, down); }
        else if (i.op === 'jcc') { met.push(leader(i.to), null, down); met.push(leader(i.next), i, down); }
        else if (i.op === 'switch') for (let j = 0; j < i.to.length; j++) met.push(leader(i.to[j]), null, down);
        break;
      }
      pc = i.next; e = met.find(pc);
    }
  }
  const at = (pc) => met.blocks[met.find(pc)], first = blocks[0];
  for (let n = 0; n < blocks.length; n++) {
    const b = blocks[n], { run } = met; let many = 0;
    for (let e = met.find(b.pc); ;) {
      let i = met.steps[e]; i.back = null;
      if (i.op === 'switch') { // the number must have been read in this very block, or another way in could skip that
        if (many && run.lastIndexOf(i.load, many - 1) >= 0) { i.load.noted = true; b.succ = [...new Set(i.to)].map(at); } else { i.op = 'jmpr'; i.a = i.was; i.to = undefined; i.fx = effects(i); }
      }
      run[many++] = i;
      if (i.role & END) {
        if (i.op === 'jmp' && !i.leaves) b.succ = [at(i.to)];
        else if (i.op === 'jcc') b.succ = i.to === i.next ? [at(i.next)] : [at(i.to), at(i.next)];
        break;
      }
      e = met.find(i.next); const next = met.blocks[e];
      if (next !== null) { b.succ = [next]; break; }
    }
    b.list = run.slice(0, many);
  }
  met.over();
  if (inside) for (let n = 0; n < blocks.length; n++) { // also goes over the blocks added on the way
    const b = blocks[n]; let g = null, k = 0;
    if (b.deep < 3) for (; k < b.list.length; k++) if (b.list[k].op === 'call' && (g = inside(b.list[k].to))) break;
    if (!g) continue;
    const i = b.list[k];
    // The call becomes: put the address to come back to on the stack, the function's own code, and take it off again.
    const step = (op, x, y) => { const j = new Step(i.pc, i.next, op, 8, x, y); j.fx = effects(j); return j; };
    let after = b.succ[0], rest = null; if (k + 1 < b.list.length) { rest = after = new Block(i.next); after.list = b.list.slice(k + 1); after.succ = b.succ; after.deep = b.deep; }
    b.list.length = k; b.list.push(step('push', constant(BigInt(i.next)))); b.succ = [g.first];
    for (const x of g.blocks) {
      x.deep = b.deep + 1;
      if (x.list.at(-1).op === 'ret') { x.list[x.list.length - 1] = step('lea', register(4), memory(4, -1, 0, 8)); x.succ = [after]; }
      blocks.push(x);
    }
    if (rest) blocks.push(rest);
  }
  return { entry, first, blocks };
}

// Which functions are worth putting inside their callers: small ones that come back in the ordinary way. What was found
// out about each is kept in `known`: 0 for "no", otherwise how many instructions it has.
export function small(view, entry, known) {
  const size = known.get(entry);
  if (size === 0) return null;
  const f = discover(view, entry, never, null, SMALL);
  if (size) return f;
  let many = 0, calls = false, back = false, good = true; const { blocks } = f;
  for (const b of blocks) for (const i of b.list) {
    many++; if (i.role & CALLS) calls = true; if (i.op === 'ret') back = true;
    if (i.leaves || i.op === 'jmpr' || i.op === 'switch' || i.op === 'missing' || i.op === 'raise' || i.op === 'ask') good = false;
  }
  good &&= back && many <= (calls ? SMALL / 2 : SMALL) && !frame(shape(f), unknown).open;
  known.set(entry, good ? many : 0); f.blocks = blocks; // as it was before shape()
  return good ? f : null;
}
const SMALL = 48, unknown = () => UNKNOWN;

// Puts the blocks in order and finds loops, so that jumps can become WebAssembly blocks. Compilers only make loops with
// one way in; `tangled` says when a function has another kind.
export function shape(f) {
  const { first } = f, order = []; for (const b of f.blocks) b.seen = false;
  first.seen = true; first.from = null; first.turn = 0;
  for (let b = first; b;) { // a block comes after all it leads to; no stack, because a block knows where it was reached from
    const next = b.succ[b.turn++];
    if (next === undefined) { order.push(b); b = b.from; } else if (!next.seen) { next.seen = true; next.from = b; next.turn = 0; b = next; }
  }
  order.reverse();
  f.blocks = order;
  for (let n = 0; n < order.length; n++) { const b = order[n]; b.n = n; b.from = null; b.pred = NOTHING; b.under = NOTHING; b.loop = false; b.above = null; }
  for (let n = 0; n < order.length; n++) { const b = order[n], { succ } = b; for (let k = 0; k < succ.length; k++) succ[k].pred = add(succ[k].pred, b); }
  first.above = first;
  for (let changed = true; changed;) {
    changed = false;
    for (let n = 1; n < order.length; n++) {
      const b = order[n], { pred } = b; let up = null;
      for (let k = 0; k < pred.length; k++) {
        let p = pred[k];
        if (!p.above) continue;
        if (!up) { up = p; continue; }
        while (p !== up) { while (p.n > up.n) p = p.above; while (up.n > p.n) up = up.above; }
      }
      if (up !== b.above) { b.above = up; changed = true; }
    }
  }
  f.tangled = false;
  for (let n = 0; n < order.length; n++) {
    const b = order[n], { pred } = b; let ways = 0, table = false;
    if (b !== first) b.above.under = add(b.above.under, b);
    for (let k = 0; k < pred.length; k++) {
      const p = pred[k]; if (p.n < b.n) ways++; else { b.loop = true; let a = p; while (a.n > b.n) a = a.above; if (a !== b) f.tangled = true; }
      if (p.list[p.list.length - 1].op === 'switch') table = true;
    }
    b.merges = ways > 1 || table; // a switch needs a place to jump to
  }
  return f;
}

const RAXBIT = 1, SAVED = ~SCRATCH & ~RSP; // SAVED: what a Windows function must hand back unchanged
const START = 2 ** 30, RETURN = 40, LOST = -1; // values below: 0-31 what that register held at the start, START + k the stack pointer at the start plus k
const stack = (v) => v > START / 2, shift = (v, n) => { const x = v + n; return x > START / 2 && x < 2 ** 31 - 256 ? x : LOST; }; // no stack is half a gigabyte large: beyond that nothing is known
const wide = (v) => v >= 16 && v < 32;

// What is known at one place in a function: the value of each of the 32 registers, which of them hold what they held at the start (own), and what
// lies on the stack: n places, each with its address and its value. There are few, so they are simply looked through. The states of finished functions are used again.
const STATES = [];
class State {
  constructor() { this.v = new Int32Array(32); this.own = 0; this.n = 0; this.at = new Int32Array(12); this.is = new Int32Array(12); }
  like(s) {
    const { v } = this, from = s.v; for (let r = 0; r < 32; r++) v[r] = from[r];
    this.own = s.own; const n = (this.n = s.n); if (n > this.at.length) { this.at = new Int32Array(s.at.length); this.is = new Int32Array(s.at.length); }
    const { at, is } = this, a = s.at, b = s.is; for (let k = 0; k < n; k++) { at[k] = a[k]; is[k] = b[k]; }
    return this;
  }
  set(r, v) { this.v[r] = v; if (v === r) this.own |= 1 << r; else this.own &= ~(1 << r); }
  get(k) { const { at, n } = this; for (let j = 0; j < n; j++) if (at[j] === k) return this.is[j]; return LOST; } // what lies at k
  drop(j) { const n = --this.n; this.at[j] = this.at[n]; this.is[j] = this.is[n]; }
  kill(k, n) { const { at, is } = this; for (let j = 0; j < this.n;) if (at[j] < k + n && k < at[j] + (wide(is[j]) ? 16 : 8)) this.drop(j); else j++; } // n bytes at k change
  write(k, n, v) {
    this.kill(k, n); if (v === LOST) return;
    if (this.n === this.at.length) { const at = new Int32Array(this.n * 2), is = new Int32Array(this.n * 2); at.set(this.at); is.set(this.is); this.at = at; this.is = is; }
    this.at[this.n] = k; this.is[this.n++] = v;
  }
  place(o) { return o.m && o.b >= 0 && o.x < 0 && stack(this.v[o.b]) ? shift(this.v[o.b], o.d) : LOST; } // where on the stack an operand is
  value(o, xmm) {
    if (o.i !== undefined || o.h !== undefined) return LOST;
    if (!o.m) return this.v[xmm ? 16 + o.x : o.r];
    const k = this.place(o); if (k === LOST) return LOST;
    const v = this.get(k); return wide(v) === xmm ? v : LOST;
  }
  whole(k) { const v = stack(k) ? this.get(k) : LOST; return wide(v) ? LOST : v; } // the 8 bytes at k, as a whole number
}
const state = () => STATES.pop() ?? new State(), done = (s) => { if (STATES.length < 512) STATES.push(s); };

function follow(i, s, about) {
  const { a, b } = i;
  switch (i.op) {
    case 'popf': if (stack(s.v[4])) s.set(4, shift(s.v[4], 8)); return;
    case 'push': case 'pushf': {
      const v = i.op === 'pushf' ? LOST : s.value(a, false), sp = s.v[4];
      if (stack(sp)) { const to = shift(sp, -8); s.set(4, to); if (to !== LOST) s.write(to, 8, v); }
      return;
    }
    case 'pop': { const sp = s.v[4], v = s.whole(sp); if (stack(sp)) s.set(4, shift(sp, 8)); s.set(a.r, v); return; }
    case 'popm': { const sp = s.v[4]; if (stack(sp)) s.set(4, shift(sp, 8)); const k = s.place(a); if (k !== LOST) s.kill(k, 8); return; }
    case 'leave': { const v = s.v[5]; s.set(4, stack(v) ? shift(v, 8) : LOST); s.set(5, s.whole(v)); return; }
    case 'mov': if (i.s === 8) { const v = s.value(b, false); if (!a.m) s.set(a.r, v); else { const k = s.place(a); if (k !== LOST) s.write(k, 8, v); } return; } break;
    case 'vmov': if (i.w === 16) { const v = s.value(b, true); if (!a.m) s.set(16 + a.x, v); else { const k = s.place(a); if (k !== LOST) s.write(k, 16, v); } return; } break;
    case 'lea': if (i.s === 8) { s.set(a.r, s.place(b)); return; } break;
    case 'add': case 'sub': if (i.s === 8 && !a.m && b.i !== undefined && stack(s.v[a.r])) { s.set(a.r, shift(s.v[a.r], i.op === 'add' ? Number(b.i) : -Number(b.i))); return; } break;
    case 'call': case 'callr': {
      for (let w = about(i).writes | 0, r = 0; w; w >>>= 1, r++) if (w & 1) s.set(r, LOST);
      const sp = s.v[4]; if (stack(sp)) for (let j = 0; j < s.n;) if (s.at[j] < sp) s.drop(j); else j++;
      return;
    }
  }
  for (let d = i.fx.d, r = 0; d; d >>>= 1, r++) if (d & 1) s.set(r, LOST);
  if (a !== undefined && a.m && i.op !== 'cmp' && i.op !== 'test') { const k = s.place(a); if (k !== LOST) s.kill(k, Math.max(i.w ?? 0, i.s ?? 0) || 16); }
}

const only = (v) => (v >= 0 && v < 32 ? 1 << v : 0), number = (o) => (o.r !== undefined ? o.r : o.x !== undefined && !o.m ? 16 + o.x : -1);
function near(o, s) { // the registers whose stored copy the memory operand touches
  const k = o !== undefined && o.m ? s.place(o) : LOST; if (k === LOST) return 0;
  let looks = 0; for (let j = 0; j < s.n; j++) if (s.at[j] < k + 16 && k < s.at[j] + (wide(s.is[j]) ? 16 : 8)) looks |= only(s.is[j]);
  return looks;
}
function aside(i, s) { // -> the registers whose stored copy this instruction really looks at
  const { op, a, b } = i, sp = s.v[4]; i.aside = i.again = -1;
  if (op === 'leave') return 32;
  if (op === 'pop') { const v = stack(sp) ? s.get(sp) : LOST; if (v === a.r) { i.again = v; return 0; } return only(v); }
  if (op === 'push' && a.r !== undefined && s.v[a.r] === a.r && stack(sp)) { i.aside = a.r; return 0; }
  if (!i.noted && ((op === 'mov' && i.s === 8) || (op === 'vmov' && i.w === 16))) {
    if (a.m) { const r = number(b); if (r >= 0 && s.v[r] === r && s.place(a) !== LOST) i.aside = r; return 0; }
    if (b.m) { const k = s.place(b), v = k === LOST ? LOST : s.get(k); if (v !== LOST && v === number(a)) { i.again = v; return 0; } }
  }
  if (op === 'lea') return 0;
  return (op === 'mov' || op === 'vmov' ? 0 : near(a, s)) | near(b, s) | near(i.c, s);
}

// Follows the stack pointer and the registers a function puts aside, to prove that it hands them back. It believes
// that a program does not overwrite its own saved registers through some other pointer; one that does is broken anyway.
// i.own and i.after: registers that hold what they held at the start, before and after the instruction. i.good, where
// the function ends: the stack and every saved register are as the caller left them.
export function frame(f, about) {
  const { blocks, first } = f, s = state();
  for (let n = 0; n < blocks.length; n++) { const b = blocks[n]; b.enter = null; b.stale = false; b.looks = 0; }
  const start = (first.enter = state()); for (let r = 0; r < 32; r++) start.v[r] = r;
  start.v[4] = START; start.own = ~RSP; start.n = 1; start.at[0] = START; start.is[0] = RETURN; first.stale = true;
  for (let again = true; again;) {
    again = false;
    for (let n = 0; n < blocks.length; n++) {
      const b = blocks[n], { list, succ } = b;
      if (!b.stale) continue;
      b.stale = false; b.looks = 0; s.like(b.enter);
      for (let k = 0; k < list.length; k++) {
        const i = list[k]; i.own = s.own;
        if (i.role & END) i.good = s.v[4] === START && !i.pop && !(~s.own & SAVED) && s.get(START) === RETURN;
        b.looks |= aside(i, s); follow(i, s, about); i.after = s.own;
      }
      for (let k = 0; k < succ.length; k++) {
        const t = succ[k], e = t.enter;
        if (!e) { t.enter = state().like(s); t.stale = again = true; continue; }
        let less = false;
        for (let r = 0; r < 32; r++) if (e.v[r] !== s.v[r] && e.v[r] !== LOST) { e.set(r, LOST); less = true; }
        for (let j = 0; j < e.n;) if (s.get(e.at[j]) !== e.is[j]) { e.drop(j); less = true; } else j++;
        if (less) t.stale = again = true;
      }
    }
  }
  done(s);
  // Registers put aside: which instructions only store what the caller had in a register, or only bring that back (i.aside,
  // i.again), and f.keeps: the registers for which nothing else ever looks at the stored copy (b.looks: which it does look at).
  let real = 0, writes = 0, open = false, neat = true; // neat: it always ends the usual way, though perhaps in a function reached through a pointer
  // What a caller finds changed afterwards. An `open` function may come back in an unusual way, or end in one that does.
  for (let n = 0; n < blocks.length; n++) {
    const b = blocks[n], i = b.list[b.list.length - 1]; real |= b.looks;
    if (i.op === 'jmpr' || i.op === 'missing' || i.op === 'raise') { open = true; if (i.op !== 'jmpr' || !i.good || !handed(i, f)) neat = false; }
    else if (i.op === 'ret' || i.leaves) {
      const g = i.leaves ? about(i) : null;
      if (!i.good || g?.open) { open = true; if (!i.good || !g.ruled) neat = false; } else writes |= ~i.own | (g?.writes ?? 0);
    }
    if (b.enter) { done(b.enter); b.enter = null; }
  }
  f.keeps = SAVED & ~real;
  f.trusts = !!f.usual && neat;
  return open ? (f.trusts ? TRUSTED : UNKNOWN) : { reads: 0, writes: (writes & SCRATCH) >>> 0, open: false };
}
const TRUSTED = { reads: 0, writes: SCRATCH, open: true, ruled: true };

// For every instruction: what must be stored to memory before it (saves), which of the four given registers come
// straight from here (pass), and which registers and flags somebody still looks at after it (live, flags).
// `mine`: what frame() said about this function. Run frame() first. Every caller of an open function stores
// everything before it calls; a caller of any other function stores only what that function reads or changes.
export function analyse(f, about, mine) {
  const { blocks, first } = f, given = GIVEN, back = ~(GIVEN & ~mine.writes); // back: not a given register that ends as it began
  for (let n = 0; n < blocks.length; n++) { const b = blocks[n]; b.dirty = b.spoilt = b.early = b.fresh = 0; b.liveIn = 0; b.flagsIn = 0; }
  // dirty: the copy in memory may be out of date. spoilt: this function stored something else over the caller's value.
  // early: a given register the caller may not have stored. fresh: may still be what the caller had. When a function called
  // from here reads such a register, it reads it from our caller: f.through.
  // A function hands the registers of SAVED back as they were, but after any call their copies in memory are rubbish: hardly anybody
  // reads those, and putting them right again was 6 % of all code. A function nobody has looked at yet is not told what such
  // a register held for our caller; one that ends in an unusual way (which `held` is not) must leave all of memory right.
  // A jump through a pointer may lead to such a function too, and what comes back then is that everything is in memory: `hands` says which
  // registers of our caller have to be put right there before the jump, because a call from here made rubbish of the copy.
  const held = f.trusts ? SAVED : 0; let hands = 0;
  f.through = 0;
  for (let again = true; again;) {
    again = false;
    for (let n = 0; n < blocks.length; n++) {
      const b = blocks[n], { list, pred } = b;
      let d = 0, m = 0, e = 0, o = 0;
      if (b === first) { d = e = given; o = -1; }
      for (let k = 0; k < pred.length; k++) { const p = pred[k]; d |= p.dirty; m |= p.spoilt; e |= p.early; o |= p.fresh; }
      for (let k = 0; k < list.length; k++) {
        const i = list[k], role = i.role;
        i.d = d;
        if (role & CALLS) {
          const g = about(i), saves = g.ruled ? d & g.reads & ~GIVEN : g.open ? d & ~(i.own & held) : d & (g.reads | g.writes) & ~GIVEN;
          i.saves = saves >>> 0; if (!g.open || g.ruled) f.through |= g.reads & o & ~d & ~GIVEN; else f.through |= g.reads & o & ~d & ~GIVEN & ~SAVED; o &= ~g.writes;
          m = ((m | saves) & ~(saves & i.own)) | (g.writes & ~i.after) | SAVED; e &= ~saves;
          d = (d & ~saves & ~g.writes) | (g.writes & RAXBIT) | SAVED;
        } else if (role & OUT || i.leaves) {
          const g = i.leaves || i.op === 'jmpr' ? about(i) : UNKNOWN; i.hands = 0;
          if (i.op === 'ret' && i.good) i.saves = (d & ~SAVED & ~RAXBIT & (back | m)) >>> 0;
          else if (i.good && g.ruled) { i.saves = ((d & g.reads & ~GIVEN) | (d & ~SAVED & ~g.writes & (back | m))) >>> 0; i.hands = (d & SAVED & ~i.saves) >>> 0; hands |= i.hands; }
          else if (i.good && !g.open) i.saves = ((d & (g.reads | g.writes) & ~GIVEN) | (d & ~SAVED & ~g.writes & (back | m))) >>> 0;
          else i.saves = (d & ~(i.own & held)) >>> 0;
          if (i.good && (!g.open || g.ruled) && i.op !== 'ret') f.through |= g.reads & o & ~d & ~GIVEN;
          i.held = !(i.own & RAXBIT) || !!(m & RAXBIT); // rax is here; otherwise its copy in memory is still the right one
        } else {
          const w = i.fx.d & ~RSP;
          d = (d | w) & ~(w & i.after & ~(m | e)); o = (o & ~w) | (w & i.after); // one that was put aside and brought back is the caller's again
        }
      }
      if (d !== b.dirty || m !== b.spoilt || e !== b.early || o !== b.fresh) { b.dirty = d; b.spoilt = m; b.early = e; b.fresh = o; again = true; }
    }
  }
  // What this function asks of its caller (f.asks) leaves out what is only handed on: a caller that calls it the usual way has those
  // registers itself, and does not look at the copies. So with something to hand on, all of this is worked out a second time.
  for (let pass = 0; pass < (hands ? 2 : 1); pass++) {
  if (pass) for (let n = 0; n < blocks.length; n++) { const b = blocks[n], i = b.list[b.list.length - 1]; b.liveIn = b.flagsIn = 0; if (i.hands) i.saves = (i.saves | i.hands) >>> 0; }
  let keeps = f.trusts ? f.keeps : 0; // registers that are neither stored nor brought back: nobody misses them
  for (let again = true; again;) {
    again = false;
    for (let n = blocks.length - 1; n >= 0; n--) {
      const b = blocks[n], { list, succ } = b;
      let live = 0, flags = 0, touch = 0;
      for (let k = 0; k < succ.length; k++) { live |= succ[k].liveIn; flags |= succ[k].flagsIn; }
      b.liveOut = live; b.flagsOut = flags;
      for (let k = list.length - 1; k >= 0; k--) {
        const i = list[k], fx = i.fx, role = i.role; let r = fx.r;
        i.live = live; i.flags = flags; i.skip = false;
        if (i.again >= 0 && keeps & (1 << i.again)) { if (live & (1 << i.again)) { keeps &= ~(1 << i.again); again = true; } else i.skip = true; }
        if (i.aside >= 0 && keeps & (1 << i.aside)) { r &= ~(1 << i.aside); i.skip = true; }
        if (role & (CALLS | OUT) || i.leaves) {
          const call = role & CALLS, g = call || i.leaves || i.op === 'jmpr' ? about(i) : UNKNOWN, ret = i.op === 'ret';
          i.pass = ret ? 0 : g.far ? (call || i.good ? GIVEN : i.saves & GIVEN) : g.open && !g.ruled ? i.saves & GIVEN : i.d & g.reads & GIVEN;
          live = (call ? live & ~g.writes : 0) | i.saves | i.pass | r | RSP | (ret && i.good && i.held ? RAXBIT : 0); flags = 0;
          touch |= live | (call ? g.writes : 0);
        } else { live = (live & ~fx.w) | r; flags = (flags & ~fx.fw) | fx.fr; touch |= r | fx.d; }
      }
      b.touch = touch;
      if (live !== b.liveIn || flags !== b.flagsIn) { b.liveIn = live; b.flagsIn = flags; again = true; }
    }
  }
  if (!pass) f.asks = first.liveIn;
  }
  return f;
}

// Decides where each register that did not come with the call is read from memory: as late as possible, so the quick
// way out of a function does not pay for the slow one, but never inside a loop. b.within: how many loops a block is in.
export function arrange(f) {
  const { blocks, first } = f, mask = first.liveIn & ~GIVEN & ~RSP, todo = [];
  if (f.tangled) { first.loads = mask; return f; }
  for (let n = 0; n < blocks.length; n++) {
    const b = blocks[n]; if (!b.loop) continue;
    b.looped = true; b.within++; b.inside = b;
    for (let k = 0; k < b.pred.length; k++) if (b.pred[k].n >= b.n) todo.push(b.pred[k]);
    while (todo.length) { const x = todo.pop(); if (x.inside === b) continue; x.inside = b; x.looped = true; x.within++; for (let k = 0; k < x.pred.length; k++) if (x.pred[k].inside !== b) todo.push(x.pred[k]); }
  }
  for (let r = 0; r < 32; r++) {
    const bit = 1 << r; if (!(mask & bit)) continue;
    let at = null;
    for (let n = 0; n < blocks.length; n++) {
      const b = blocks[n]; if (!(b.touch & bit)) continue;
      if (!at) { at = b; continue; }
      let p = b;
      while (p !== at) { while (p.n > at.n) p = p.above; while (at.n > p.n) at = at.above; }
    }
    while (at !== first && at.looped) at = at.above;
    at.loads |= bit;
  }
  return f;
}

// How an instruction uses its xmm operands: F32 or F64 when only their lowest number matters.
const F32 = 1, F64 = 2, WIDE = 3, LIKED = [null, 'f32', 'f64'];
const plain = (i) => {
  if (i.t !== undefined) return i.t === 'ss' ? F32 : i.t === 'sd' ? F64 : 0;
  if (i.op === 'vmov') return i.w === 4 ? F32 : i.w === 8 ? F64 : 0;
  if (i.op === 'movd') return i.s === 8 ? F64 : F32;
  return i.op === 'movq' ? F64 : 0;
};
let wants = new Uint8Array(4096); // for every block and xmm register what is wanted there; used again for the next function
const next = new Uint8Array(16), depth = new Int32Array(16), starts = new Array(16).fill(null);

// For every block and xmm register: as what it is wanted next, so that a float can stay a float from block to block.
// Only a matter of speed: a wrong guess costs a conversion, never a wrong answer. b.likes[x]: 'f32', 'f64' or null.
export function prefer(f) {
  const { blocks, first } = f; if (f.tangled) return f;
  let any = false; for (let n = 0; n < blocks.length && !any; n++) { const { list } = blocks[n]; for (let k = 0; k < list.length; k++) if (plain(list[k])) { any = true; break; } }
  if (!any) return f; // most functions have nothing to do with such numbers
  if (wants.length < blocks.length * 16) wants = new Uint8Array(blocks.length * 32); else wants.fill(0, 0, blocks.length * 16);
  for (let pass = 0, again = true; again && pass < 6; pass++) {
    again = false;
    for (let n = blocks.length - 1; n >= 0; n--) {
      const { list, succ } = blocks[n], base = n * 16; next.fill(0); depth.fill(-1);
      for (let j = 0; j < succ.length; j++) { const s = succ[j], from = s.n * 16; for (let x = 0; x < 16; x++) if (wants[from + x] && s.within > depth[x]) { next[x] = wants[from + x]; depth[x] = s.within; } } // what the innermost loop wants counts most
      for (let j = list.length - 1; j >= 0; j--) {
        const i = list[j], { fx, a, b } = i, changed = fx.d >>> 16, reads = (fx.r | i.saves) >>> 16; if (!(changed | reads)) continue;
        const ax = a && !a.m ? a.x : undefined, bx = b && !b.m ? b.x : undefined;
        if (i.op === 'vmov' && i.w === 16 && ax !== undefined && bx !== undefined) { if (ax !== bx) { if (next[ax]) next[bx] = next[ax]; next[ax] = 0; } continue; }
        for (let x = 0, k = changed; k; x++, k >>>= 1) if (k & 1) next[x] = 0;
        const t = plain(i);
        for (let x = 0, k = reads; k; x++, k >>>= 1) if (k & 1) { if (!t) next[x] = WIDE; else if (x === bx || (x === ax && i.role & PAIR)) next[x] = t; }
      }
      for (let x = 0; x < 16; x++) if (!wants[base + x] && next[x]) { wants[base + x] = next[x]; again = true; }
    }
  }
  for (let n = 0; n < blocks.length; n++) { const b = blocks[n]; for (let x = 0; x < 16; x++) if (b.loads & X(x)) starts[x] = b; } // before that block the register has not been read yet
  for (let n = 0; n < blocks.length; n++) {
    const b = blocks[n]; if (b === first) continue;
    for (let x = 0; x < 16; x++) {
      const t = wants[n * 16 + x], bit = X(x), from = starts[x];
      if ((t === F32 || t === F64) && b.liveIn & bit && !(b.loads & bit) && (!from || under(b, from, first))) { if (b.likes === NONE) b.likes = new Array(16).fill(null); b.likes[x] = LIKED[t]; }
    }
  }
  starts.fill(null); return f;
}
const under = (b, top, first) => { for (let p = b; ; p = p.above) { if (p === top) return true; if (p === first) return false; } };

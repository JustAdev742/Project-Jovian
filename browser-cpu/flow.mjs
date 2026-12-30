// Finds the code of one function, and works out what each instruction needs and changes, so the translator can leave
// out everything nobody looks at: most flags, most saves to memory, and all jumps through a table.
import { decode, Unsupported } from './decode.mjs';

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
const X = (n) => (1 << (n + 16)) >>> 0, RSP = 1 << 4, RAX = 1, RCX = 2, RDX = 4, RBX = 8, RSI = 64, RDI = 128;

const same = (i) => i.b && ((i.a.r !== undefined && i.a.r === i.b.r) || (i.a.x !== undefined && !i.a.m && i.a.x === i.b.x && !i.b.m));
const address = (o) => (o.b >= 0 ? 1 << o.b : 0) | (o.x >= 0 ? 1 << o.x : 0);
const whole = (o) => (o.m ? 0 : o.r !== undefined ? 1 << o.r : o.h !== undefined ? 1 << o.h : o.x !== undefined ? X(o.x) : 0);

const READS_BOTH = new Set(['add', 'or', 'adc', 'sbb', 'and', 'sub', 'xor', 'rol', 'ror', 'rcl', 'rcr', 'shl', 'shr', 'sar', 'inc', 'dec', 'neg', 'not', 'bts', 'btr', 'btc', 'shld', 'shrd', 'xadd', 'cmpxchg', 'bswap', 'xchg', 'cmov', 'bsf', 'bsr', 'crc32']);
const READS_ONLY = new Set(['cmp', 'test', 'bt', 'push', 'fcmp', 'callr', 'jmpr', 'ptest', 'pcmpstr']); // a switch reads nothing: its number was noted earlier
const VECTOR_WRITE = new Set(['pshufd', 'cvtps2dq', 'cvtdq2ps', 'cvtdq2pd', 'movd', 'movq', 'movmsk', 'cvt2si', 'movddup', 'cvtpd2dq', 'pshufw', 'pextrw', 'pabs', 'pmovx']);
const FLAGS = { add: ALL, or: ALL, adc: ALL, sbb: ALL, and: ALL, sub: ALL, xor: ALL, cmp: ALL, test: ALL, neg: ALL, inc: ALL & ~C, dec: ALL & ~C, shl: ALL, shr: ALL, sar: ALL, shld: ALL, shrd: ALL, rol: C | O, ror: C | O, rcl: C | O, rcr: C | O, imul: ALL, imul1: ALL, mul: ALL, div: ALL, idiv: ALL, bt: ALL & ~Z, bts: ALL & ~Z, btr: ALL & ~Z, btc: ALL & ~Z, xadd: ALL, cmpxchg: ALL, cmpxchg16: Z, bsf: ALL, bsr: ALL, sahf: C | P | Z | S, cmc: C, clc: C, stc: C, popcnt: ALL, fcmp: ALL, ptest: ALL, pcmpstr: ALL };

// A shift by nothing leaves the flags alone, and with the count in cl nobody knows beforehand.
const SHIFTS = new Set(['rol', 'ror', 'rcl', 'rcr', 'shl', 'shr', 'sar', 'shld', 'shrd']);
const maybe = (i) => { const n = i.op === 'shld' || i.op === 'shrd' ? i.k : i.b.i; return n === undefined || !(n & (i.s === 8 ? 63 : 31)); };

// r: registers read, w: registers replaced completely, d: registers changed at all, fr and fw: flags read and changed.
export function effects(i) {
  let r = 0, w = 0, d = 0, fr = 0;
  if (i.op === 'rare') { for (const o of [i.a, i.b]) if (o?.m) r |= address(o); return { r: (r | i.reads) >>> 0, w: i.writes >>> 0, d: i.writes >>> 0, fr: i.fr, fw: i.fw }; }
  const fw = i.op === 'popf' ? ALL : i.op === 'scan' ? (i.rep ? 0 : ALL) : SHIFTS.has(i.op) && maybe(i) ? 0 : FLAGS[i.op] ?? 0;
  for (const o of [i.a, i.b, i.c]) if (o?.m) r |= address(o);
  if (i.b && !i.b.m) r |= whole(i.b);
  if (i.c && !i.c.m) r |= whole(i.c);
  if (i.a && !i.a.m) {
    const a = whole(i.a), vector = i.a.x !== undefined;
    if (READS_ONLY.has(i.op)) r |= a;
    else if (vector) {
      const zeroed = i.op === 'vxor' || (i.op === 'peq' && same(i));
      const partly = i.op === 'vmov' ? i.w < 16 && !i.b.m : i.op.startsWith('f') || i.op === 'cvtff' ? i.w < 16 && !(i.op === 'cvtff' && i.t.startsWith('p')) : !VECTOR_WRITE.has(i.op);
      if (zeroed && same(i)) r &= ~a; else if (partly || (i.t?.startsWith('p') && FOLLOWS.has(i.op))) r |= a;
      w |= a; d |= a;
    } else {
      if (READS_BOTH.has(i.op) || i.s < 4) r |= a;
      if (i.op === 'xor' && same(i) && i.s >= 4) r &= ~a;
      w |= a; d |= a;
    }
  }
  switch (i.op) {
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
    case 'xchg': case 'xadd': d |= whole(i.b); w |= whole(i.b); break;
    case 'cmpxchg': r |= RAX; d |= RAX; w |= RAX; break;
    case 'cmpxchg16': r |= RAX | RDX | RBX | RCX; d |= RAX | RDX; w |= RAX | RDX; break;
    case 'ask': r |= RAX | RCX; d = w = RAX | RDX | (i.what === 5 ? RCX : i.what ? 0 : RBX | RCX); break;
    case 'blendv': r |= X(0); break;
    case 'pcmpstr': if (i.counted) r |= RAX | RDX; d = w = RCX; break;
    case 'cdq': r |= RAX; if (i.s < 4) r |= RDX; d |= RDX; w |= RDX; break;
    case 'mul': case 'imul1': r |= RAX | whole(i.a); if (i.s < 4) r |= RDX; d = w = RAX | (i.s > 1 ? RDX : 0); break;
    case 'div': case 'idiv': r |= RAX | RDX | whole(i.a); d = w = RAX | (i.s > 1 ? RDX : 0); break;
    case 'movs': r |= RSI | RDI; d |= RSI | RDI; w |= RSI | RDI; break;
    case 'lods': r |= RSI | (i.s < 4 ? RAX : 0); d = w = RSI | RAX; break;
    case 'scan': d = w = RDI | (i.two ? RSI : 0) | (i.rep ? RCX : 0); r |= d | (i.two ? 0 : RAX); break;
    case 'stos': r |= RAX | RDI; d |= RDI; w |= RDI; break;
    case 'repmovs': r |= RSI | RDI | RCX; d |= RSI | RDI | RCX; w |= RSI | RDI | RCX; break;
    case 'repstos': r |= RAX | RDI | RCX; d |= RDI | RCX; w |= RDI | RCX; break;
  }
  return { r: r >>> 0, w: w >>> 0, d: d >>> 0, fr, fw };
}
// Packed operations whose result also depends on what the destination held.
const FOLLOWS = new Set(['fadd', 'fsub', 'fmul', 'fdiv', 'fmin', 'fmax', 'fcmpv', 'fhadd']);

const ENDS = new Set(['jmp', 'jcc', 'ret', 'jmpr', 'switch', 'trap', 'missing', 'raise']);

// A `jmp register` at the end of a switch. Microsoft's compiler reads how far the case is from the start of the
// program out of a table: cmp n, last / ja other / [movzx n, byte [base + n + ...]] / mov r, [base + n*4 + table] / add r, base / jmp r.
// `trail`: the instructions that led here. Without the whole pattern the jump stays an ordinary one, which is slower but right.
function cases(view, trail, jump, image) {
  const r = jump.a.r;
  if (!image || r === undefined) return null;
  let k = trail.length - 1, load = null;
  for (; k >= 0 && !load; k--) {
    const i = trail[k];
    if (i.op === 'mov' && i.s === 4 && i.a.r === r && i.b.m && i.b.x >= 0 && i.b.s === 2 && i.b.b >= 0) load = i;
    else if (!(i.op === 'add' && i.s === 8 && i.a.r === r && i.b.r !== undefined) && effects(i).d & (1 << r)) return null;
  }
  if (!load) return null;
  let n = 0, bytes = null;
  for (; k > 0 && !n; k--) {
    const i = trail[k], before = trail[k - 1];
    if (i.op === 'movzx' && i.from === 1 && i.a.r === load.b.x && i.b.m && i.b.x >= 0 && i.b.s === 0 && !bytes) bytes = i.b;
    else if (i.op === 'jcc' && before.op === 'cmp' && before.b.i !== undefined && (i.cc === 7 || i.cc === 3)) n = Number(before.b.i) + (i.cc === 7 ? 1 : 0);
  }
  if (n < 1 || n > 1024) return null;
  if (bytes) { let most = 0; for (let j = 0; j < n; j++) most = Math.max(most, view.getUint8((image.base + bytes.d + j) >>> 0)); n = most + 1; }
  const to = [];
  for (let j = 0; j < n; j++) {
    const at = image.base + view.getInt32((image.base + load.b.d + j * 4) >>> 0, true);
    if (at < image.low || at >= image.high || Math.abs(at - jump.pc) > 1 << 20) return null;
    to.push(at);
  }
  return { ...jump, op: 'switch', a: undefined, was: jump.a, to, load };
}

// The blocks of the function that starts at `entry`. `isFunction(address)`: a jump there leaves this function.
// `inside(address)`: the blocks of a small function to put in place of a call to it, or null.
// A function too long to translate as one is cut into stretches of addresses: a jump out of the stretch around `entry`
// goes to another function, which has a stretch of its own. (Few jumps are that long, so the pieces hardly overlap.)
const BEFORE = 0x2000, AFTER = 0x6000;
export function discover(view, entry, isFunction = () => false, image = null, limit = 20000, inside = null, handled = false, stretch = false) {
  const at = new Map(), leaders = new Set([entry]), todo = [[entry, [], false]], calls = new Set();
  while (todo.length) {
    let [pc, trail, down] = todo.pop(); // down: strings run backwards from here on
    while (!at.has(pc)) {
      let i;
      try { i = decode(view, pc, down); if (i.way) down = i.way === 'down'; } catch (e) {
        if (!(e instanceof Unsupported) && !(e instanceof RangeError)) throw e;
        i = { pc, next: pc, op: 'missing', why: e.message };
      }
      if (handled && i.op === 'trap' && i.code) i = { ...i, op: 'raise' }; // an error the program may want to handle itself
      if (at.size > limit) { if (!stretch && limit === 20000) return discover(view, entry, isFunction, image, limit, inside, handled, true); i = { pc, next: pc, op: 'jmp', to: pc, leaves: true, long: true }; }
      if (stretch && pc !== entry && (pc < entry - BEFORE || pc >= entry + AFTER)) i = { pc, next: pc, op: 'jmp', to: pc, leaves: true, long: true }; // the rest becomes a function of its own
      if (i.op === 'jmpr') i = cases(view, trail, i, image) ?? i;
      at.set(pc, i); trail.push(i); if (trail.length > 24) trail.shift();
      if (i.op === 'call') calls.add(i.to);
      if (i.op === 'jmp' && !i.leaves) { if (i.to !== entry && isFunction(i.to)) i.leaves = true; else { leaders.add(i.to); todo.push([i.to, [], down]); } }
      if (i.op === 'jcc') { leaders.add(i.to).add(i.next); todo.push([i.to, [], down], [i.next, [...trail], down]); }
      if (i.op === 'switch') for (const to of i.to) { leaders.add(to); todo.push([to, [], down]); }
      if (ENDS.has(i.op)) break;
      pc = i.next;
    }
  }
  const blocks = [], byPc = new Map();
  for (const pc of leaders) { const b = { pc, list: [], succ: [], pred: [] }; byPc.set(pc, b); blocks.push(b); }
  for (const b of blocks) {
    for (let pc = b.pc; ;) {
      let i = at.get(pc);
      if (i.op === 'switch') { // the number must have been read in this very block, or another way in could skip that
        if (b.list.includes(i.load)) { i.load.noted = true; b.succ = [...new Set(i.to)].map((to) => byPc.get(to)); } else i = { ...i, op: 'jmpr', a: i.was, to: undefined };
      }
      b.list.push(i); i.fx = effects(i);
      if (i.op === 'jmp' && !i.leaves) b.succ = [byPc.get(i.to)];
      if (i.op === 'jcc') b.succ = i.to === i.next ? [byPc.get(i.next)] : [byPc.get(i.to), byPc.get(i.next)];
      if (ENDS.has(i.op)) break;
      pc = i.next;
      if (byPc.has(pc)) { b.succ = [byPc.get(pc)]; break; }
    }
  }
  if (inside) for (const b of blocks) { // also goes over the blocks added on the way
    let g = null;
    const k = b.list.findIndex((i) => i.op === 'call' && (b.deep ?? 0) < 3 && (g = inside(i.to)));
    if (k < 0) continue;
    const i = b.list[k];
    // The call becomes: put the address to come back to on the stack, the function's own code, and take it off again.
    const step = (op, more) => { const j = { pc: i.pc, next: i.next, op, s: 8, ...more }; j.fx = effects(j); return j; };
    const rest = b.list.slice(k + 1), after = rest.length ? { pc: i.next, list: rest, succ: b.succ, pred: [], deep: b.deep } : b.succ[0];
    b.list.length = k; b.list.push(step('push', { a: { i: BigInt(i.next) } })); b.succ = [g.first];
    for (const x of g.blocks) {
      x.deep = (b.deep ?? 0) + 1;
      if (x.list.at(-1).op === 'ret') { x.list[x.list.length - 1] = step('lea', { a: { r: 4 }, b: { m: 1, b: 4, x: -1, s: 0, d: 8 } }); x.succ = [after]; }
      blocks.push(x);
    }
    if (rest.length) blocks.push(after);
  }
  return { entry, first: byPc.get(entry), blocks, calls };
}

// Which functions are worth putting inside their callers: small ones that come back in the ordinary way. What was found
// out about each is kept in `known`: 0 for "no", otherwise how many instructions it has.
export function small(view, entry, known) {
  const size = known.get(entry);
  if (size === 0) return null;
  const f = discover(view, entry, () => false, null, SMALL);
  if (size) return f;
  const list = f.blocks.flatMap((b) => b.list), calls = list.some((i) => i.op === 'call' || i.op === 'callr');
  let good = list.length <= (calls ? SMALL / 2 : SMALL) && !list.some((i) => i.leaves || i.op === 'jmpr' || i.op === 'switch' || i.op === 'missing' || i.op === 'raise' || i.op === 'ask');
  if (good) good = !frame(shape(f), () => UNKNOWN).open && list.some((i) => i.op === 'ret');
  known.set(entry, good ? list.length : 0);
  return good ? discover(view, entry, () => false, null, SMALL) : null;
}
const SMALL = 48;

// Puts the blocks in order and finds loops, so that jumps can become WebAssembly blocks. Compilers only make loops with
// one way in; `tangled` says when a function has another kind.
export function shape(f) {
  const seen = new Set([f.first]), order = [], stack = [[f.first, 0]];
  while (stack.length) {
    const top = stack.at(-1), next = top[0].succ[top[1]++];
    if (!next) { order.push(top[0]); stack.pop(); } else if (!seen.has(next)) { seen.add(next); stack.push([next, 0]); }
  }
  order.reverse();
  f.blocks = order;
  order.forEach((b, n) => { b.n = n; b.pred = []; b.under = []; b.loop = false; b.above = null; });
  for (const b of order) for (const s of b.succ) s.pred.push(b);
  f.first.above = f.first;
  for (let changed = true; changed;) {
    changed = false;
    for (const b of order.slice(1)) {
      let up = null;
      for (let p of b.pred) {
        if (!p.above) continue;
        if (!up) { up = p; continue; }
        while (p !== up) { while (p.n > up.n) p = p.above; while (up.n > p.n) up = up.above; }
      }
      if (up !== b.above) { b.above = up; changed = true; }
    }
  }
  f.tangled = false;
  for (const b of order) {
    if (b !== f.first) b.above.under.push(b);
    for (const p of b.pred) if (p.n >= b.n) { b.loop = true; let a = p; while (a.n > b.n) a = a.above; if (a !== b) f.tangled = true; }
    b.merges = b.pred.filter((p) => p.n < b.n).length > 1 || b.pred.some((p) => p.list.at(-1).op === 'switch'); // a switch needs a place to jump to
  }
  return f;
}

const RAXBIT = 1, SAVED = (~SCRATCH & ~RSP) >>> 0; // SAVED: what a Windows function must hand back unchanged
const START = 2 ** 40, RETURN = 40, LOST = -1; // values below: 0-31 what that register held at the start, START + k the stack pointer at the start plus k
const stack = (v) => v > START / 2;
const set = (s, r, v) => { s.v[r] = v; s.own = (v === r ? s.own | (1 << r) : s.own & ~(1 << r)) >>> 0; };
const wide = (v) => v >= 16 && v < 32;
const place = (o, s) => (o.m && o.b >= 0 && o.x < 0 && stack(s.v[o.b]) ? s.v[o.b] + o.d : undefined);
const kill = (s, k, n) => { for (const [at, v] of s.slots) if (at < k + n && k < at + (wide(v) ? 16 : 8)) s.slots.delete(at); };
const write = (s, k, n, v) => { kill(s, k, n); if (v !== LOST) s.slots.set(k, v); };

function follow(i, s, about) {
  const { a, b } = i;
  const value = (o, xmm) => {
    if (o.i !== undefined || o.h !== undefined) return LOST;
    if (!o.m) return s.v[xmm ? 16 + o.x : o.r];
    const v = s.slots.get(place(o, s)) ?? LOST;
    return wide(v) === xmm ? v : LOST;
  };
  switch (i.op) {
    case 'popf': if (stack(s.v[4])) set(s, 4, s.v[4] + 8); return;
    case 'push': case 'pushf': {
      const v = i.op === 'pushf' ? LOST : value(a, false), sp = s.v[4];
      if (stack(sp)) { set(s, 4, sp - 8); write(s, sp - 8, 8, v); }
      return;
    }
    case 'pop': {
      const sp = s.v[4], v = stack(sp) ? s.slots.get(sp) ?? LOST : LOST;
      if (stack(sp)) set(s, 4, sp + 8);
      set(s, a.r, wide(v) ? LOST : v); return;
    }
    case 'popm': { const sp = s.v[4]; if (stack(sp)) set(s, 4, sp + 8); if (place(a, s) !== undefined) kill(s, place(a, s), 8); return; }
    case 'leave': { const v = s.v[5]; set(s, 4, stack(v) ? v + 8 : LOST); const old = stack(v) ? s.slots.get(v) ?? LOST : LOST; set(s, 5, wide(old) ? LOST : old); return; }
    case 'mov': if (i.s === 8) { const v = value(b, false); if (!a.m) set(s, a.r, v); else if (place(a, s) !== undefined) write(s, place(a, s), 8, v); return; } break;
    case 'vmov': if (i.w === 16) { const v = value(b, true); if (!a.m) set(s, 16 + a.x, v); else if (place(a, s) !== undefined) write(s, place(a, s), 16, v); return; } break;
    case 'lea': if (i.s === 8) { set(s, a.r, place(b, s) ?? LOST); return; } break;
    case 'add': case 'sub': if (i.s === 8 && !a.m && b.i !== undefined && stack(s.v[a.r])) { set(s, a.r, s.v[a.r] + (i.op === 'add' ? 1 : -1) * Number(b.i)); return; } break;
    case 'call': case 'callr': {
      const w = about(i).writes;
      for (let r = 0; r < 32; r++) if (w & (1 << r)) set(s, r, LOST);
      if (stack(s.v[4])) for (const at of s.slots.keys()) if (at < s.v[4]) s.slots.delete(at);
      return;
    }
  }
  for (let d = i.fx.d, r = 0; d; d >>>= 1, r++) if (d & 1) set(s, r, LOST);
  if (a?.m && i.op !== 'cmp' && i.op !== 'test' && place(a, s) !== undefined) kill(s, place(a, s), Math.max(i.w ?? 0, i.s ?? 0) || 16);
}

function aside(i, s) { // -> the registers whose stored copy this instruction really looks at
  const { a, b } = i, has = (k) => s.slots.get(k), bit = (v) => (v >= 0 && v < 32 ? (1 << v) >>> 0 : 0); i.aside = i.again = -1;
  if (i.op === 'leave') return 32;
  if (i.op === 'pop') { const v = stack(s.v[4]) ? has(s.v[4]) ?? LOST : LOST; if (v === a.r) { i.again = v; return 0; } return bit(v); }
  if (i.op === 'push' && a.r !== undefined && s.v[a.r] === a.r && stack(s.v[4])) { i.aside = a.r; return 0; }
  if (!i.noted && ((i.op === 'mov' && i.s === 8) || (i.op === 'vmov' && i.w === 16))) {
    const reg = (o) => (o.r !== undefined ? o.r : o.x !== undefined && !o.m ? 16 + o.x : -1);
    if (a.m) { const r = reg(b); if (r >= 0 && s.v[r] === r && place(a, s) !== undefined) i.aside = r; return 0; }
    if (b.m && place(b, s) !== undefined) { const v = has(place(b, s)); if (v !== undefined && v === reg(a)) { i.again = v; return 0; } }
  }
  let looks = 0; if (i.op !== 'lea') for (const o of [a, b, i.c]) {
    const k = o?.m ? place(o, s) : undefined; if (k === undefined || (o === a && (i.op === 'mov' || i.op === 'vmov'))) continue;
    for (const [at, v] of s.slots) if (at < k + 16 && k < at + (wide(v) ? 16 : 8)) looks |= bit(v);
  }
  return looks >>> 0;
}

// Follows the stack pointer and the registers a function puts aside, to prove that it hands them back. It believes
// that a program does not overwrite its own saved registers through some other pointer; one that does is broken anyway.
// i.own and i.after: registers that hold what they held at the start, before and after the instruction. i.good, where
// the function ends: the stack and every saved register are as the caller left them.
export function frame(f, about) {
  for (const b of f.blocks) { b.enter = null; b.stale = false; }
  f.first.enter = { v: Array.from({ length: 32 }, (_, r) => (r === 4 ? START : r)), own: ~RSP >>> 0, slots: new Map([[START, RETURN]]) };
  f.first.stale = true;
  for (let again = true; again;) {
    again = false;
    for (const b of f.blocks) {
      if (!b.stale) continue;
      b.stale = false;
      const s = { v: [...b.enter.v], own: b.enter.own, slots: new Map(b.enter.slots) };
      for (const i of b.list) {
        i.own = s.own;
        i.good = s.v[4] === START && s.slots.get(START) === RETURN && !i.pop && !(~s.own & SAVED);
        follow(i, s, about); i.after = s.own;
      }
      for (const t of b.succ) {
        if (!t.enter) { t.enter = { v: [...s.v], own: s.own, slots: new Map(s.slots) }; t.stale = again = true; continue; }
        const e = t.enter;
        let less = false;
        for (let r = 0; r < 32; r++) if (e.v[r] !== s.v[r] && e.v[r] !== LOST) { set(e, r, LOST); less = true; }
        for (const [at, v] of e.slots) if (s.slots.get(at) !== v) { e.slots.delete(at); less = true; }
        if (less) t.stale = again = true;
      }
    }
  }
  // Registers put aside: which instructions only store what the caller had in a register, or only bring that back (i.aside,
  // i.again), and f.keeps: the registers for which nothing else ever looks at the stored copy.
  let real = 0; for (const b of f.blocks) if (b.enter) {
    const s = { v: [...b.enter.v], own: b.enter.own, slots: new Map(b.enter.slots) };
    for (const i of b.list) { real |= aside(i, s); follow(i, s, about); }
  }
  f.keeps = (SAVED & ~real) >>> 0;
  // What a caller finds changed afterwards. An `open` function may come back in an unusual way, or end in one that does.
  let writes = 0, open = false, neat = true; // neat: it always ends the usual way, though perhaps in a function reached through a pointer
  for (const b of f.blocks) {
    const i = b.list.at(-1);
    if (i.op === 'jmpr' || i.op === 'missing' || i.op === 'raise') { open = true; if (i.op !== 'jmpr' || !i.good || !handed(i, f)) neat = false; }
    else if (i.op === 'ret' || i.leaves) {
      const g = i.leaves ? about(i) : null;
      if (!i.good || g?.open) { open = true; if (!i.good || !g.ruled) neat = false; } else writes |= ~i.own | (g?.writes ?? 0);
    }
    b.enter = null;
  }
  f.trusts = !!f.usual && neat;
  return open ? (f.trusts ? { reads: 0, writes: SCRATCH, open: true, ruled: true } : UNKNOWN) : { reads: 0, writes: (writes & SCRATCH) >>> 0, open: false };
}

const CALL = new Set(['call', 'callr']), LAST = new Set(['ret', 'jmpr', 'trap', 'missing', 'raise']);

// For every instruction: what must be stored to memory before it (saves), which of the four given registers come
// straight from here (pass), and which registers and flags somebody still looks at after it (live, flags).
// `mine`: what frame() said about this function. Run frame() first. Every caller of an open function stores
// everything before it calls; a caller of any other function stores only what that function reads or changes.
export function analyse(f, about, mine) {
  const given = GIVEN, back = ~(GIVEN & ~mine.writes); // back: not a given register that ends as it began
  for (const b of f.blocks) { b.dirty = b.spoilt = b.early = b.fresh = 0; b.liveIn = 0; b.flagsIn = 0; }
  // dirty: the copy in memory may be out of date. spoilt: this function stored something else over the caller's value.
  // early: a given register the caller may not have stored. fresh: may still be what the caller had. When a function called
  // from here reads such a register, it reads it from our caller: f.through.
  // A function hands the registers of SAVED back as they were, but after any call their copies in memory are rubbish: hardly anybody
  // reads those, and putting them right again was a tenth of all code. A function nobody has looked at yet is not told what such
  // a register held for our caller; one that ends in an unusual way (which `held` is not) must leave all of memory right.
  const held = f.trusts ? SAVED : 0;
  f.through = 0;
  for (let again = true; again;) {
    again = false;
    for (const b of f.blocks) {
      let d = 0, m = 0, e = 0, o = 0;
      if (b === f.first) { d = e = given; o = EVERY; }
      for (const p of b.pred) { d |= p.dirty; m |= p.spoilt; e |= p.early; o |= p.fresh; }
      for (const i of b.list) {
        i.d = d;
        if (CALL.has(i.op)) {
          const g = about(i), saves = g.ruled ? d & g.reads & ~GIVEN : g.open ? d & ~(i.own & held) : d & (g.reads | g.writes) & ~GIVEN;
          i.saves = saves >>> 0; if (!g.open || g.ruled) f.through |= g.reads & o & ~d & ~GIVEN; else f.through |= g.reads & o & ~d & ~GIVEN & ~SAVED; o &= ~g.writes;
          m = ((m | saves) & ~(saves & i.own)) | (g.writes & ~i.after) | SAVED; e &= ~saves;
          d = (d & ~saves & ~g.writes) | (g.writes & RAXBIT) | SAVED;
        } else if (LAST.has(i.op) || i.leaves) {
          const g = i.leaves || i.op === 'jmpr' ? about(i) : UNKNOWN;
          if (i.op === 'ret' && i.good) i.saves = (d & ~SAVED & ~RAXBIT & (back | m)) >>> 0;
          else if (i.good && g.ruled) i.saves = ((d & g.reads & ~GIVEN) | (d & ~SAVED & ~g.writes & (back | m))) >>> 0;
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
  let keeps = f.trusts ? f.keeps : 0; // registers that are neither stored nor brought back: nobody misses them
  for (let again = true; again;) {
    again = false;
    for (let n = f.blocks.length - 1; n >= 0; n--) {
      const b = f.blocks[n];
      let live = 0, flags = 0;
      for (const s of b.succ) { live |= s.liveIn; flags |= s.flagsIn; }
      b.liveOut = live >>> 0; b.flagsOut = flags; b.touch = 0;
      for (let k = b.list.length - 1; k >= 0; k--) {
        const i = b.list[k], { w, d, fr, fw } = i.fx; let { r } = i.fx;
        i.live = live >>> 0; i.flags = flags; i.skip = false;
        if (i.again >= 0 && keeps & (1 << i.again)) { if (live & (1 << i.again)) { keeps &= ~(1 << i.again); again = true; } else i.skip = true; }
        if (i.aside >= 0 && keeps & (1 << i.aside)) { r &= ~(1 << i.aside); i.skip = true; }
        const call = CALL.has(i.op);
        if (call || LAST.has(i.op) || i.leaves) {
          const g = call || i.leaves || i.op === 'jmpr' ? about(i) : UNKNOWN, ret = i.op === 'ret';
          i.pass = (ret ? 0 : g.far ? (call || i.good ? GIVEN : i.saves & GIVEN) : g.open && !g.ruled ? i.saves & GIVEN : i.d & g.reads & GIVEN) >>> 0;
          live = (call ? live & ~g.writes : 0) | i.saves | i.pass | r | RSP | (ret && i.good && i.held ? RAXBIT : 0); flags = 0;
          b.touch |= live | (call ? g.writes : 0);
        } else { live = (live & ~w) | r; flags = (flags & ~fw) | fr; b.touch |= r | d; }
      }
      live >>>= 0;
      if (live !== b.liveIn || flags !== b.flagsIn) { b.liveIn = live; b.flagsIn = flags; again = true; }
    }
  }
  return f;
}

// Decides where each register that did not come with the call is read from memory: as late as possible, so the quick
// way out of a function does not pay for the slow one, but never inside a loop.
export function arrange(f) {
  const mask = f.first.liveIn & ~GIVEN & ~RSP;
  for (const b of f.blocks) { b.loads = 0; b.looped = false; }
  if (f.tangled) { f.first.loads = mask >>> 0; return f; }
  for (const b of f.blocks) for (const p of b.pred) {
    if (p.n < b.n) continue;
    b.looped = true;
    for (const todo = [p]; todo.length;) { const x = todo.pop(); if (x === b || x.inside === b) continue; x.inside = b; x.looped = true; todo.push(...x.pred); }
  }
  for (let r = 0; r < 32; r++) {
    if (!(mask & (1 << r))) continue;
    let at = null;
    for (const b of f.blocks) {
      if (!(b.touch & (1 << r))) continue;
      if (!at) { at = b; continue; }
      let p = b;
      while (p !== at) { while (p.n > at.n) p = p.above; while (at.n > p.n) at = at.above; }
    }
    while (at !== f.first && at.looped) at = at.above;
    at.loads = (at.loads | (1 << r)) >>> 0;
  }
  return f;
}

// How an instruction uses its xmm operands: 'f32' or 'f64' when only their lowest number matters.
const plain = (i) => {
  if (i.op === 'movq') return 'f64';
  if (i.op === 'movd') return i.s === 8 ? 'f64' : 'f32';
  if (i.op === 'vmov') return i.w === 4 ? 'f32' : i.w === 8 ? 'f64' : null;
  return i.t === 'ss' ? 'f32' : i.t === 'sd' ? 'f64' : null;
};
const TWO = new Set(['fadd', 'fsub', 'fmul', 'fdiv', 'fmin', 'fmax', 'fcmp']);

// For every block and xmm register: as what it is wanted next, so that a float can stay a float from block to block.
// Only a matter of speed: a wrong guess costs a conversion, never a wrong answer. b.likes[x]: 'f32', 'f64' or null.
export function prefer(f) {
  const start = new Array(32).fill(null);
  for (const b of f.blocks) { b.likes = new Array(16).fill(null); b.within = 0; }
  if (f.tangled) return f;
  for (const b of f.blocks) for (let r = 16; r < 32; r++) if (b.loads & (1 << r)) start[r] = b; // before that block the register has not been read yet
  for (const b of f.blocks) if (b.loop) { const all = new Set([b]), todo = b.pred.filter((p) => p.n >= b.n); while (todo.length) { const x = todo.pop(); if (!all.has(x)) { all.add(x); todo.push(...x.pred); } } for (const x of all) x.within++; }
  const wants = new Map(f.blocks.map((b) => [b, new Array(16).fill(null)]));
  for (let pass = 0, again = true; again && pass < 6; pass++) {
    again = false;
    for (let n = f.blocks.length - 1; n >= 0; n--) {
      const b = f.blocks[n], next = [...b.succ].sort((p, q) => q.within - p.within), k = Array.from({ length: 16 }, (_, x) => next.map((s) => wants.get(s)[x]).find((t) => t) ?? null);
      for (let j = b.list.length - 1; j >= 0; j--) {
        const i = b.list[j], t = plain(i), { a, b: o } = i, ax = a && !a.m ? a.x : undefined, ox = o && !o.m ? o.x : undefined;
        if (i.op === 'vmov' && i.w === 16 && ax !== undefined && ox !== undefined) { if (ax !== ox) { k[ox] = k[ax] ?? k[ox]; k[ax] = null; } continue; }
        for (let x = 0; x < 16; x++) if ((i.fx.d >>> 16) & (1 << x)) k[x] = null;
        const reads = ((i.fx.r | (i.saves ?? 0)) >>> 16) & 0xffff;
        for (let x = 0; x < 16; x++) if (reads & (1 << x)) {
          if (!t) k[x] = 'wide'; else if (x === ox || (x === ax && TWO.has(i.op))) k[x] = t;
        }
      }
      const old = wants.get(b);
      for (let x = 0; x < 16; x++) if (!old[x] && k[x]) { old[x] = k[x]; again = true; }
    }
  }
  const under = (b, top) => { for (let p = b; ; p = p.above) { if (p === top) return true; if (p === f.first) return false; } };
  for (const b of f.blocks) {
    if (b === f.first) continue;
    for (let x = 0; x < 16; x++) {
      const t = wants.get(b)[x], bit = (1 << (x + 16)) >>> 0, from = start[x + 16];
      if ((t === 'f32' || t === 'f64') && b.liveIn & bit && !(b.loads & bit) && (!from || under(b, from))) b.likes[x] = t;
    }
  }
  return f;
}

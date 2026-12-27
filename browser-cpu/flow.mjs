// Finds the code of one function, and works out what each instruction needs and changes, so the translator can leave
// out everything nobody looks at: most flags, most saves to memory, and all jumps through a table.
import { decode, Unsupported } from './decode.mjs';

export const C = 1, P = 2, Z = 4, S = 8, O = 16, ALL = 31;
const NEEDS = [O, C, Z, C | Z, S, P, S | O, S | O | Z]; // by condition code / 2
export const flagsOf = (cc) => NEEDS[cc >> 1];
export const EVERY = 0xffffffff; // 16 whole-number registers in the low half, 16 xmm registers in the high half
export const GIVEN = 0x306; // rcx, rdx, r8, r9: a called function gets these directly, not through memory
export const SCRATCH = 0x003f0f07; // what a Windows function may change without putting it back: rax rcx rdx r8-r11 xmm0-5
// What is known about a function nobody has looked at, or that is reached through a pointer.
export const UNKNOWN = { reads: EVERY, writes: SCRATCH, open: true };
const X = (n) => (1 << (n + 16)) >>> 0, RSP = 1 << 4, RAX = 1, RCX = 2, RDX = 4, RSI = 64, RDI = 128;

const same = (i) => i.b && ((i.a.r !== undefined && i.a.r === i.b.r) || (i.a.x !== undefined && !i.a.m && i.a.x === i.b.x && !i.b.m));
const address = (o) => (o.b >= 0 ? 1 << o.b : 0) | (o.x >= 0 ? 1 << o.x : 0);
const whole = (o) => (o.m ? 0 : o.r !== undefined ? 1 << o.r : o.h !== undefined ? 1 << o.h : o.x !== undefined ? X(o.x) : 0);

const READS_BOTH = new Set(['add', 'or', 'adc', 'sbb', 'and', 'sub', 'xor', 'rol', 'ror', 'rcl', 'rcr', 'shl', 'shr', 'sar', 'inc', 'dec', 'neg', 'not', 'bts', 'btr', 'btc', 'shld', 'shrd', 'xadd', 'cmpxchg', 'bswap', 'xchg', 'cmov', 'bsf', 'bsr']);
const READS_ONLY = new Set(['cmp', 'test', 'bt', 'push', 'fcmp', 'callr', 'jmpr']); // a switch reads nothing: its number was noted earlier
const VECTOR_WRITE = new Set(['pshufd', 'cvtps2dq', 'cvtdq2ps', 'cvtdq2pd', 'movd', 'movq', 'movmsk', 'cvt2si']);
const FLAGS = { add: ALL, or: ALL, adc: ALL, sbb: ALL, and: ALL, sub: ALL, xor: ALL, cmp: ALL, test: ALL, neg: ALL, inc: ALL & ~C, dec: ALL & ~C, shl: ALL, shr: ALL, sar: ALL, shld: ALL, shrd: ALL, rol: C | O, ror: C | O, imul: ALL, imul1: ALL, mul: ALL, div: ALL, idiv: ALL, bt: ALL & ~Z, bts: ALL & ~Z, btr: ALL & ~Z, btc: ALL & ~Z, xadd: ALL, cmpxchg: ALL, bsf: ALL, bsr: ALL, popcnt: ALL, fcmp: ALL };

// A shift by nothing leaves the flags alone, and with the count in cl nobody knows beforehand.
const SHIFTS = new Set(['rol', 'ror', 'rcl', 'rcr', 'shl', 'shr', 'sar', 'shld', 'shrd']);
const maybe = (i) => { const n = i.op === 'shld' || i.op === 'shrd' ? i.k : i.b.i; return n === undefined || !(n & (i.s === 8 ? 63 : 31)); };

// r: registers read, w: registers replaced completely, d: registers changed at all, fr and fw: flags read and changed.
export function effects(i) {
  let r = 0, w = 0, d = 0, fr = 0;
  const fw = SHIFTS.has(i.op) && maybe(i) ? 0 : FLAGS[i.op] ?? 0;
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
    case 'jcc': case 'cmov': case 'set': fr = flagsOf(i.cc); break;
    case 'adc': case 'sbb': case 'rcl': case 'rcr': fr = C; break;
    case 'shld': case 'shrd': if (i.k === undefined) r |= RCX; break;
    case 'push': r |= RSP; d |= RSP; w |= RSP; break;
    case 'pop': case 'ret': r |= RSP; d |= RSP; w |= RSP; break;
    case 'leave': r |= 32; d |= RSP | 32; w |= RSP | 32; break;
    case 'xchg': case 'xadd': d |= whole(i.b); w |= whole(i.b); break;
    case 'cmpxchg': r |= RAX; d |= RAX; w |= RAX; break;
    case 'cdq': r |= RAX; if (i.s < 4) r |= RDX; d |= RDX; w |= RDX; break;
    case 'mul': case 'imul1': r |= RAX | whole(i.a); if (i.s < 4) r |= RDX; d = w = RAX | (i.s > 1 ? RDX : 0); break;
    case 'div': case 'idiv': r |= RAX | RDX | whole(i.a); d = w = RAX | (i.s > 1 ? RDX : 0); break;
    case 'repmovs': r |= RSI | RDI | RCX; d |= RSI | RDI | RCX; w |= RSI | RDI | RCX; break;
    case 'repstos': r |= RAX | RDI | RCX; d |= RDI | RCX; w |= RDI | RCX; break;
  }
  return { r: r >>> 0, w: w >>> 0, d: d >>> 0, fr, fw };
}
// Packed operations whose result also depends on what the destination held.
const FOLLOWS = new Set(['fadd', 'fsub', 'fmul', 'fdiv', 'fmin', 'fmax', 'fcmpv']);

const ENDS = new Set(['jmp', 'jcc', 'ret', 'jmpr', 'switch', 'trap', 'missing']);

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
export function discover(view, entry, isFunction = () => false, image = null, limit = 20000) {
  const at = new Map(), leaders = new Set([entry]), todo = [[entry, []]], calls = new Set();
  while (todo.length) {
    let [pc, trail] = todo.pop();
    while (!at.has(pc)) {
      let i;
      try { i = decode(view, pc); } catch (e) {
        if (!(e instanceof Unsupported) && !(e instanceof RangeError)) throw e;
        i = { pc, next: pc, op: 'missing', why: e.message };
      }
      if (at.size > limit) i = { pc, next: pc, op: 'jmp', to: pc, leaves: true }; // the rest becomes a function of its own
      if (i.op === 'jmpr') i = cases(view, trail, i, image) ?? i;
      at.set(pc, i); trail.push(i); if (trail.length > 24) trail.shift();
      if (i.op === 'call') calls.add(i.to);
      if (i.op === 'jmp' && !i.leaves) { if (i.to !== entry && isFunction(i.to)) i.leaves = true; else { leaders.add(i.to); todo.push([i.to, []]); } }
      if (i.op === 'jcc') { leaders.add(i.to).add(i.next); todo.push([i.to, []], [i.next, [...trail]]); }
      if (i.op === 'switch') for (const to of i.to) { leaders.add(to); todo.push([to, []]); }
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
  return { entry, first: byPc.get(entry), blocks, calls };
}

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
    case 'push': {
      const v = value(a, false), sp = s.v[4];
      if (stack(sp)) { set(s, 4, sp - 8); write(s, sp - 8, 8, v); }
      return;
    }
    case 'pop': {
      const sp = s.v[4], v = stack(sp) ? s.slots.get(sp) ?? LOST : LOST;
      if (stack(sp)) set(s, 4, sp + 8);
      set(s, a.r, wide(v) ? LOST : v); return;
    }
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
  // What a caller finds changed afterwards. An `open` function may come back in an unusual way, or end in one that does.
  let writes = 0, open = false;
  for (const b of f.blocks) {
    const i = b.list.at(-1);
    if (i.op === 'jmpr') open = true;
    else if (i.op === 'ret' || i.leaves) {
      const g = i.leaves ? about(i) : null;
      if (!i.good || g?.open) open = true; else writes |= ~i.own | (g?.writes ?? 0);
    }
    b.enter = null;
  }
  return open ? UNKNOWN : { reads: 0, writes: (writes & SCRATCH) >>> 0, open: false };
}

const CALL = new Set(['call', 'callr']), LAST = new Set(['ret', 'jmpr', 'trap', 'missing']);

// For every instruction: what must be stored to memory before it (saves), which of the four given registers come
// straight from here (pass), and which registers and flags somebody still looks at after it (live, flags).
// `mine`: what frame() said about this function. Run frame() first. Every caller of an open function stores
// everything before it calls; a caller of any other function stores only what that function reads or changes.
export function analyse(f, about, mine) {
  const given = mine.open ? 0 : GIVEN, back = ~(GIVEN & ~mine.writes); // back: not a given register that ends as it began
  for (const b of f.blocks) { b.dirty = b.spoilt = b.early = 0; b.liveIn = 0; b.flagsIn = 0; }
  // dirty: the copy in memory may be out of date. spoilt: this function stored something else over the caller's value.
  // early: a given register the caller may not have stored.
  for (let again = true; again;) {
    again = false;
    for (const b of f.blocks) {
      let d = 0, m = 0, e = 0;
      if (b === f.first) d = e = given;
      for (const p of b.pred) { d |= p.dirty; m |= p.spoilt; e |= p.early; }
      for (const i of b.list) {
        i.d = d;
        if (CALL.has(i.op)) {
          const g = about(i), saves = g.open ? d : d & (g.reads | g.writes) & ~GIVEN;
          i.saves = saves >>> 0;
          m = ((m | saves) & ~(saves & i.own)) | (g.writes & ~i.after); e &= ~saves;
          d = (d & ~saves & ~g.writes) | (g.writes & RAXBIT);
        } else if (LAST.has(i.op) || i.leaves) {
          const g = i.leaves ? about(i) : UNKNOWN;
          if (i.op === 'ret' && i.good) i.saves = (d & ~RAXBIT & (back | m)) >>> 0;
          else if (i.good && !g.open) i.saves = ((d & (g.reads | g.writes) & ~GIVEN) | (d & ~g.writes & (back | m))) >>> 0;
          else i.saves = d >>> 0;
          i.held = !(i.own & RAXBIT) || !!(m & RAXBIT); // rax is here; otherwise its copy in memory is still the right one
        } else {
          const w = i.fx.d & ~RSP;
          d = (d | w) & ~(w & i.after & ~(m | e));
        }
      }
      if (d !== b.dirty || m !== b.spoilt || e !== b.early) { b.dirty = d; b.spoilt = m; b.early = e; again = true; }
    }
  }
  for (let again = true; again;) {
    again = false;
    for (let n = f.blocks.length - 1; n >= 0; n--) {
      const b = f.blocks[n];
      let live = 0, flags = 0;
      for (const s of b.succ) { live |= s.liveIn; flags |= s.flagsIn; }
      b.liveOut = live >>> 0; b.flagsOut = flags; b.touch = 0;
      for (let k = b.list.length - 1; k >= 0; k--) {
        const i = b.list[k], { r, w, d, fr, fw } = i.fx;
        i.live = live >>> 0; i.flags = flags;
        const call = CALL.has(i.op);
        if (call || LAST.has(i.op) || i.leaves) {
          const g = call || i.leaves ? about(i) : UNKNOWN, ret = i.op === 'ret';
          i.pass = (ret ? 0 : g.open ? i.saves & GIVEN : i.d & g.reads & GIVEN) >>> 0;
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

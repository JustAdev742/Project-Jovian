// Reads one x86-64 instruction from memory. Written from the instruction set reference, for the parts that
// 64-bit Windows programs built by Microsoft's compiler use, and for what older or hand-written code still has: that becomes
// a `rare` one, see rare.mjs. Anything else throws Unsupported, never a guess.
//
// Operands: {r} register, {h} old high byte (ah ch dh bh), {x} xmm register, {i} constant,
//           {m, b, x, s, d} memory at b + (x << s) + d, with b or x -1 when absent.
// Guest addresses are plain numbers: Windows keeps them under 2^47.

import { BASE } from './core.mjs';
export const THREAD = BASE + 0x11000; // where the running thread's own block is: what gs points at
export const OWN = BASE + 0x13000, OWNS = 256; // and what it keeps for itself by number (TlsAlloc)

export class Unsupported extends Error {}
const no = (what) => { throw new Unsupported(what); };

const ALU = ['add', 'or', 'adc', 'sbb', 'and', 'sub', 'xor', 'cmp'];
const SHIFT = ['rol', 'ror', 'rcl', 'rcr', 'shl', 'shr', 'shl', 'sar'];
const FLOAT = { 0x51: 'sqrt', 0x54: 'and', 0x55: 'andn', 0x56: 'or', 0x57: 'xor', 0x58: 'add', 0x59: 'mul', 0x5C: 'sub', 0x5D: 'min', 0x5E: 'div', 0x5F: 'max' };
// 66 0F xx, packed whole numbers: [operation, lane bits]
const PACKED = {
  0x60: ['unpckl', 8], 0x61: ['unpckl', 16], 0x62: ['unpckl', 32], 0x6C: ['unpckl', 64], 0x68: ['unpckh', 8], 0x69: ['unpckh', 16], 0x6A: ['unpckh', 32], 0x6D: ['unpckh', 64],
  0x63: ['packs', 16], 0x67: ['packus', 16], 0x6B: ['packs', 32], 0x64: ['pgt', 8], 0x65: ['pgt', 16], 0x66: ['pgt', 32], 0x74: ['peq', 8], 0x75: ['peq', 16], 0x76: ['peq', 32],
  0xD4: ['padd', 64], 0xFC: ['padd', 8], 0xFD: ['padd', 16], 0xFE: ['padd', 32], 0xF8: ['psub', 8], 0xF9: ['psub', 16], 0xFA: ['psub', 32], 0xFB: ['psub', 64],
  0xD5: ['pmull', 16], 0xDA: ['pminu', 8], 0xDE: ['pmaxu', 8], 0xEA: ['pmins', 16], 0xEE: ['pmaxs', 16], 0xF4: ['pmuludq', 64], 0xF5: ['pmaddwd', 16],
  0xE0: ['pavg', 8], 0xE3: ['pavg', 16], 0xD8: ['psubus', 8], 0xD9: ['psubus', 16], 0xDC: ['paddus', 8], 0xDD: ['paddus', 16], 0xE8: ['psubss', 8], 0xE9: ['psubss', 16], 0xEC: ['paddss', 8], 0xED: ['paddss', 16],
  0xE4: ['pmulhu', 16], 0xE5: ['pmulhs', 16],
  0xDB: ['and', 0], 0xDF: ['andn', 0], 0xEB: ['or', 0], 0xEF: ['xor', 0],
  0xD1: ['psrlv', 16], 0xD2: ['psrlv', 32], 0xD3: ['psrlv', 64], 0xE1: ['psrav', 16], 0xE2: ['psrav', 32], 0xF1: ['psllv', 16], 0xF2: ['psllv', 32], 0xF3: ['psllv', 64],
};

// 66 0F 38 xx: [operation, lane bits, bytes of memory it reads]
const MORE = {
  0x00: ['pshufb', 8], 0x01: ['phadd', 16], 0x02: ['phadd', 32], 0x04: ['pmaddub', 16], 0x05: ['phsub', 16], 0x06: ['phsub', 32], 0x08: ['psign', 8], 0x09: ['psign', 16], 0x0A: ['psign', 32], 0x0B: ['pmulhrs', 16],
  0x10: ['blendv', 8], 0x14: ['blendv', 32], 0x15: ['blendv', 64], 0x17: ['ptest', 64], 0x1C: ['pabs', 8], 0x1D: ['pabs', 16], 0x1E: ['pabs', 32], 0x28: ['pmuldq', 64], 0x29: ['peq', 64], 0x2B: ['packus', 32], 0x37: ['pgt', 64],
  0x38: ['pmins', 8], 0x39: ['pmins', 32], 0x3A: ['pminu', 16], 0x3B: ['pminu', 32], 0x3C: ['pmaxs', 8], 0x3D: ['pmaxs', 32], 0x3E: ['pmaxu', 16], 0x3F: ['pmaxu', 32], 0x40: ['pmull', 32],
};
// The same operations on the old 8-byte registers (MMX): those without 66 in front.
const OLD = new Set([...Object.keys(PACKED).map(Number).filter((b) => b !== 0x6C && b !== 0x6D), 0x6E, 0x6F, 0x70, 0x71, 0x72, 0x73, 0x77, 0x7E, 0x7F, 0xC4, 0xC5, 0xD7, 0xE7, 0xF6, 0xF7]);
const SATURATE = { 0x03: ['phaddss', 16], 0x07: ['phsubss', 16] };
const SEGMENTS = [0x2b, 0x33, 0x2b, 0x2b, 0x53, 0x2b]; // es cs ss ds fs gs, always the same in a 64-bit program
const RAX = 1, RCX = 2, RBX = 8, RSP = 16, RBP = 32, RSI = 64, RDI = 128, XMMS = 0xffff0000, bit = (o) => (o.r !== undefined ? 1 << o.r : o.x !== undefined && !o.m ? (1 << (o.x + 16)) >>> 0 : 0);
const FLAGS = 31, COMPARED = 7; // all flags; carry, parity and zero
const FORBIDDEN = 0xc0000096, ILLEGAL = 0xc000001d; // what Windows tells a program that tries what only Windows may do, or what does not exist
const WIDEN = [[8, 16, 8], [8, 32, 4], [8, 64, 2], [16, 32, 8], [16, 64, 4], [32, 64, 8]]; // from, to, bytes read

// This runs for every instruction of every function a program calls, millions of them while a game starts, and a phone hardly gets round to
// clearing away what is left lying about. So nothing is made here but the answer: what is known about the instruction being read lies
// in the variables below, and operands that look the same are the same object. Nobody may change one.
//
// Every operand has the same fields, and so has every instruction, in the same order, used or not: code that always meets the same kind of object is several times
// faster than code that has to look first. What isn't there is `undefined`.
export class Operand {
  constructor(r, h, x, i) { this.r = r; this.h = h; this.x = x; this.i = i; this.m = undefined; this.b = undefined; this.s = undefined; this.d = undefined; }
}
export class Step {
  constructor(pc, next, op, s, a, b) {
    this.pc = pc; this.next = next; this.op = op; this.s = s; this.a = a; this.b = b;
    this.c = undefined; this.k = undefined; this.w = undefined; this.lane = undefined; this.t = undefined; this.cc = undefined; this.to = undefined; this.from = undefined; this.lock = undefined; this.pop = undefined;
    // what flow.mjs finds out about it
    this.fx = undefined; this.role = 0; this.back = null; this.leaves = undefined; this.noted = undefined; this.own = 0; this.after = 0; this.good = undefined; this.aside = -1; this.again = -1;
    this.d = 0; this.saves = undefined; this.pass = undefined; this.held = undefined; this.live = undefined; this.flags = undefined; this.skip = undefined;
  }
}
const REGS = Array.from({ length: 16 }, (_, n) => new Operand(n)), HIGHS = Array.from({ length: 4 }, (_, n) => new Operand(undefined, n)), VECTORS = Array.from({ length: 16 }, (_, n) => new Operand(undefined, undefined, n));
const SMALL = Array.from({ length: 256 }, (_, n) => new Operand(undefined, undefined, undefined, n - 128));
export const register = (n) => REGS[n], constant = (n) => (n >= -128 && n < 128 && typeof n === 'number' ? SMALL[n + 128] : new Operand(undefined, undefined, undefined, n));
export function memory(b, x, s, d) { const m = new Operand(undefined, undefined, x); m.m = 1; m.b = b; m.s = s; m.d = d; return m; }

const LOW = ['ps', 'pd', 'ss', 'sd'], BITS = ['bt', 'bts', 'btr', 'btc'], LOOPS = [18, 19, 17, 16], ONE = ['', '', 'not', 'neg', 'mul', 'imul1', 'div', 'idiv'];
const BY = [undefined, undefined, 'psrl', 'psrldq', 'psra', undefined, 'psll', 'pslldq'], OLD_BY = [undefined, undefined, 'psrlv', undefined, 'psrav', undefined, 'psllv', undefined];
const table = (o, value) => { const l = new Array(256).fill(undefined); for (const k in o) l[k] = value(o[k], +k); return l; }, word = (s) => Object.keys({ [s]: 0 })[0]; // word: a name put together here becomes the very same text as one that is written out, which makes comparing them quick
const FLOATS = table(FLOAT, (n, b) => word((b >= 0x54 && b < 0x58 ? 'v' : 'f') + n)), LANES = table(PACKED, (l) => l[1]), PACKS = table(PACKED, (l) => word((l[1] ? '' : 'v') + l[0])), MORES = table(MORE, (l) => l[0]), MORE_LANES = table(MORE, (l) => l[1]);
const OLDS = new Uint8Array(256); for (const b of OLD) OLDS[b] = 1;

let V = null, pc = 0, low = 0, q = 0; // where the instruction begins (its low half once more, as a small number), and how many of its bytes have been read
let rex = 0, o16 = false, rep = 0, lock = false, seg = 0, narrow = false, modrm = -1, W = 0, size = 4, down = false, rip = null;

const u8 = () => V.getUint8((low + q++) >>> 0), s8 = () => V.getInt8((low + q++) >>> 0);
const u16 = () => { q += 2; return V.getUint16((low + q - 2) >>> 0, true); }, s32 = () => { q += 4; return V.getInt32((low + q - 4) >>> 0, true); };
const reg8 = (n) => (rex || n < 4 || n > 7 ? REGS[n] : HIGHS[n - 4]), reg = (n, s) => (s === 1 ? reg8(n) : REGS[n]);
const B = (b) => REGS[(b & 7) | (rex & 1 ? 8 : 0)]; // the register that the last three bits of the operation itself name
const G = () => ((modrm >> 3) & 7) | (rex & 4 ? 8 : 0), R = () => REGS[G()], X = () => VECTORS[G()];
const imm = (s) => constant(s === 1 ? s8() : s === 2 ? (u16() << 16) >> 16 : s32());
function M() { // the operand in memory
  if (seg === 0x64) no('fs, which 64-bit Windows does not use');
  const mod = modrm >> 6, rm = modrm & 7; let b = -1, x = -1, s = 0, d = 0, here = false;
  if (rm === 4) {
    const sib = u8(); x = ((sib >> 3) & 7) | (rex & 2 ? 8 : 0); if (x === 4) x = -1; s = sib >> 6;
    if ((sib & 7) === 5 && mod === 0) d = s32(); else b = (sib & 7) | (rex & 1 ? 8 : 0);
  } else if (rm === 5 && mod === 0) { d = s32(); here = true; } else b = rm | (rex & 1 ? 8 : 0);
  if (mod === 1) d = s8(); else if (mod === 2) d = s32();
  const m = memory(b, x, s, seg ? d + THREAD : d);
  if (here) rip = m; if (narrow) m.narrow = 1;
  return m;
}
// The register-or-memory operand: for whole numbers of `s` bytes, and for an xmm register.
const E = (s) => (modrm >= 0xC0 ? reg((modrm & 7) | (rex & 1 ? 8 : 0), s) : M()), EX = () => (modrm >= 0xC0 ? VECTORS[(modrm & 7) | (rex & 1 ? 8 : 0)] : M());

// The answer, once every byte has been read.
function done(op, s, a, b) {
  const next = pc + q; if (rip !== null) { rip.d += next; rip = null; } // counted from the end of the instruction
  const i = new Step(pc, next, op, s, a, b); if (lock) i.lock = true; return i;
}
const withK = (op, s, a, b, k) => { const i = done(op, s, a, b); i.k = k; return i; }, jump = (op, by, cc) => { const i = done(op); i.to = i.next + by; i.cc = cc; return i; };
const vector = (op, a, b, w, lane, k, t) => { const i = done(op, undefined, a, b); i.w = w; i.lane = lane; i.k = k; i.t = t; return i; };
const more = (i, f) => { for (const n in f) i[n] = f[n]; return i; }; // what only few instructions have
const raise = (op, code, at, on) => more(done(op), { code, at, on }), forbidden = () => raise('raise', FORBIDDEN, pc, pc);

// Instructions that rare.mjs does. reads, writes: registers as in flow.mjs; fr, fw: flags.
const rare = (what, { op: how, ...f }) => more(done('rare'), { what, how, reads: 0, writes: 0, fr: 0, fw: 0, ...f });
const mm = () => (modrm >> 6 === 3 ? { mm: modrm & 7 } : M()), own = () => ({ mm: (modrm >> 3) & 7 }), old = (op, lane, f) => rare('mmx', { op, lane, ...f });
const text = (kind, s) => {
  const all = (kind === 'movs' || kind === 'cmps' ? RSI | RDI : kind === 'lods' ? RSI : RDI) | (rep ? RCX : 0), looks = kind === 'cmps' || kind === 'scas';
  return rare('string', { kind, s, rep, down, reads: all | (kind === 'movs' || kind === 'cmps' ? 0 : RAX), writes: all | (kind === 'lods' ? RAX : 0), fr: looks && rep ? FLAGS : 0, fw: looks ? FLAGS : 0 });
};

// back: whether strings run backwards here (std).
export function decode(view, at, back = false) {
  V = view; pc = at; low = at | 0; q = 0; down = back;
  rex = 0; o16 = false; rep = 0; lock = false; seg = 0; narrow = false; modrm = -1; rip = null;
  let b;
  for (;;) {
    b = u8();
    if (b === 0x66) o16 = true;
    else if (b === 0xF2 || b === 0xF3) rep = b;
    else if (b === 0xF0) lock = true;
    else if (b === 0x67) narrow = true; // addresses of 32 bits
    else if (b === 0x64 || b === 0x65) seg = b;
    else if (b === 0x2E || b === 0x3E || b === 0x26 || b === 0x36) { /* no meaning in 64-bit code */ }
    else break;
  }
  if ((b & 0xF0) === 0x40) { rex = b; b = u8(); }
  if (narrow && ((b >= 0xA0 && b <= 0xAF && b !== 0xA8 && b !== 0xA9) || (b >= 0xE0 && b <= 0xE3))) no(`opcode 67 ${b.toString(16)}`);
  W = rex & 8; size = W ? 8 : o16 ? 2 : 4;
  return b === 0x0F ? second() : first(b);
}

function first(b) {
  if (b < 0x40 && (b & 7) < 6) {
    const op = ALU[b >> 3], s = b & 1 ? size : 1;
    if ((b & 7) > 3) return done(op, s, REGS[0], imm(s));
    modrm = u8();
    const e = E(s), g = reg(G(), s);
    return b & 2 ? done(op, s, g, e) : done(op, s, e, g);
  }
  if (b >= 0x50 && b < 0x58) return done('push', 8, B(b));
  if (b >= 0x58 && b < 0x60) return done('pop', 8, B(b));
  if (b >= 0x70 && b < 0x80) return jump('jcc', s8(), b & 15);
  if (b >= 0xB0 && b < 0xB8) return done('mov', 1, reg8((b & 7) | (rex & 1 ? 8 : 0)), constant(s8()));
  if (b >= 0xB8 && b < 0xC0) {
    if (W) { q += 8; return done('mov', 8, B(b), constant(V.getBigInt64((low + q - 8) >>> 0, true))); }
    return done('mov', size, B(b), imm(size));
  }
  if (b > 0x90 && b < 0x98) return done('xchg', size, REGS[0], B(b));
  const s = b & 1 ? size : 1; // for the many that come in two sizes
  switch (b) {
    case 0x63: { modrm = u8(); const i = done('movsx', size, R(), E(4)); i.from = 4; return i; }
    case 0x68: return done('push', 8, imm(4));
    case 0x6A: return done('push', 8, imm(1));
    case 0x69: case 0x6B: { modrm = u8(); const e = E(size), c = imm(b === 0x6B ? 1 : size), i = done('imul', size, R(), e); i.c = c; return i; }
    case 0x80: case 0x81: case 0x83: { modrm = u8(); const e = E(s); return done(ALU[(modrm >> 3) & 7], s, e, imm(b === 0x81 ? size : 1)); }
    case 0x84: case 0x85: { modrm = u8(); const e = E(s); return done('test', s, e, reg(G(), s)); }
    case 0x86: case 0x87: { modrm = u8(); const e = E(s); return done('xchg', s, e, reg(G(), s)); }
    case 0x88: case 0x89: { modrm = u8(); const e = E(s); return done('mov', s, e, reg(G(), s)); }
    case 0x8A: case 0x8B: { modrm = u8(); const e = E(s); return done('mov', s, reg(G(), s), e); }
    case 0x8D: { modrm = u8(); const e = E(size); if (!e.m) no('lea of a register'); return done('lea', size, R(), e); }
    case 0x8C: { modrm = u8(); const e = E(2); return done('mov', e.m ? 2 : size, e, constant(SEGMENTS[(modrm >> 3) & 7] ?? no('segment register'))); }
    case 0x8E: modrm = u8(); E(2); rip = null; return done('nop');
    case 0x8F: { modrm = u8(); const e = E(8); return done(e.m ? 'popm' : 'pop', 8, e); }
    case 0x90: return done(rep === 0xF3 ? 'pause' : 'nop');
    case 0x98: { const i = done('movsx', size, REGS[0], REGS[0]); i.from = size / 2; return i; }
    case 0x99: return done('cdq', size);
    case 0x9C: return done('pushf', 8);
    case 0x9D: return done('popf', 8);
    case 0x9B: return done('nop'); // fwait
    case 0x9E: return done('sahf'); case 0x9F: return done('lahf');
    case 0xF5: return done('cmc'); case 0xF8: return done('clc'); case 0xF9: return done('stc');
    case 0xA0: case 0xA1: case 0xA2: case 0xA3: { // the whole address is part of the instruction
      const m = memory(-1, -1, 0, V.getUint32((low + q + 4) >>> 0, true) * 4294967296 + V.getUint32((low + q) >>> 0, true) + (seg ? THREAD : 0)); q += 8;
      return b < 0xA2 ? done('mov', s, REGS[0], m) : done('mov', s, m, REGS[0]);
    }
    case 0xA4: case 0xA5: if (down) return text('movs', s); return done(rep ? 'repmovs' : 'movs', s);
    case 0xAA: case 0xAB: if (down) return text('stos', s); return done(rep ? 'repstos' : 'stos', s);
    case 0xA6: case 0xA7: case 0xAE: case 0xAF: if (down) return text(b < 0xA8 ? 'cmps' : 'scas', s); return more(done('scan', s), { two: b < 0xA8, rep }); // cmps, scas
    case 0xAC: case 0xAD: if (rep || down) return text('lods', s); return done('lods', s);
    case 0xCD: { // the program gives up
      const n = u8(); if (n === 0x2d || n === 3) return raise('raise', 0x80000003, n === 3 ? pc + q - 1 : pc + q + 1, n === 3 ? pc + q - 1 : pc + q);
      return n !== 0x29 && n !== 0x2c ? raise('raise', 0xc0000005, pc, pc) : done('trap');
    }
    case 0xFC: return more(done('nop'), { way: 'up' }); case 0xFD: return more(done('nop'), { way: 'down' }); // cld and std: discover() in flow.mjs keeps track
    case 0xF1: return raise('raise', 0x80000004, pc + q, pc + q);
    case 0xF4: case 0xFA: case 0xFB: case 0xE4: case 0xE5: case 0xE6: case 0xE7: case 0xEC: case 0xED: case 0xEE: case 0xEF: case 0x6C: case 0x6D: case 0x6E: case 0x6F: return forbidden(); // stopping the processor, talking to devices
    case 0xE0: case 0xE1: case 0xE2: case 0xE3: return jump('jcc', s8(), LOOPS[b & 3]); // loopne, loope, loop and jrcxz: see cond() in translate.mjs
    case 0xC8: { const n = u16(); if (u8() & 31) no('enter with more than one level'); return rare('enter', { n, reads: RSP | RBP, writes: RSP | RBP }); }
    case 0xD7: return rare('translate_', { reads: RAX | RBX, writes: RAX });
    case 0xA8: return done('test', 1, REGS[0], imm(1));
    case 0xA9: return done('test', size, REGS[0], imm(size));
    case 0xC0: case 0xC1: { modrm = u8(); const e = E(s); return done(SHIFT[(modrm >> 3) & 7], s, e, constant(u8())); }
    case 0xD0: case 0xD1: modrm = u8(); return done(SHIFT[(modrm >> 3) & 7], s, E(s), constant(1));
    case 0xD2: case 0xD3: modrm = u8(); return done(SHIFT[(modrm >> 3) & 7], s, E(s), REGS[1]);
    case 0xC2: { const n = u16(), i = done('ret'); i.pop = n; return i; }
    case 0xC3: { const i = done('ret'); i.pop = 0; return i; }
    case 0xC6: case 0xC7: { modrm = u8(); const e = E(s); return done('mov', s, e, imm(s)); }
    case 0xC9: return done('leave');
    case 0xCC: return raise('trap', 0x80000003, pc, pc);
    case 0xE8: return jump('call', s32());
    case 0xE9: return jump('jmp', s32());
    case 0xEB: return jump('jmp', s8());
    case 0xF6: case 0xF7: { modrm = u8(); const k = (modrm >> 3) & 7, e = E(s); return k < 2 ? done('test', s, e, imm(s)) : done(ONE[k], s, e); }
    case 0xD8: case 0xD9: case 0xDA: case 0xDB: case 0xDC: case 0xDD: case 0xDE: case 0xDF: { // the old floating-point unit
      modrm = u8(); const k = (modrm >> 3) & 7, group = b - 0xD8, rm = modrm & 7;
      if (modrm < 0xC0) return rare('x87', { a: M(), k, group, w: k !== 6 ? 16 : group === 5 ? 108 : 28 });
      const status = group === 7 && k === 4, moves = (group === 2 || group === 3) && k < 4, flags = (group === 3 || group === 7) && (k === 5 || k === 6);
      return rare('x87', { k, group, rm, reads: status ? RAX : 0, writes: status ? RAX : 0, fr: moves ? COMPARED : 0, fw: flags ? FLAGS : 0 });
    }
    case 0xFE: case 0xFF: {
      modrm = u8(); const k = (modrm >> 3) & 7;
      if (k < 2) return done(k ? 'dec' : 'inc', s, E(s));
      if (b === 0xFE) no('FE group');
      if (k === 2) return done('callr', undefined, E(8));
      if (k === 4) return done('jmpr', undefined, E(8));
      if (k === 6) return done('push', 8, E(8));
      no('far call or jump');
    }
  }
  no('opcode ' + b.toString(16));
}

function second() { // the operations that begin with 0F
  let b = u8();
  const n = rep === 0xF3 ? 2 : rep === 0xF2 ? 3 : o16 ? 1 : 0, t = LOW[n], width = n === 2 ? 4 : n === 3 ? 8 : 16;
  if (OLDS[b] && !o16 && !rep) return mmx(b);
  if (b >= 0x40 && b < 0x50) { modrm = u8(); const i = done('cmov', size, R(), E(size)); i.cc = b & 15; return i; }
  if (b >= 0x80 && b < 0x90) return jump('jcc', s32(), b & 15);
  if (b >= 0x90 && b < 0xA0) { modrm = u8(); const i = done('set', 1, E(1)); i.cc = b & 15; return i; }
  if (b >= 0xC8 && b < 0xD0) return done('bswap', size, B(b));
  if (FLOATS[b]) { modrm = u8(); return vector(FLOATS[b], X(), EX(), width, undefined, undefined, t); }
  if (PACKS[b]) { if (!o16) no('mmx'); modrm = u8(); return vector(PACKS[b], X(), EX(), 16, LANES[b]); }
  if (b === 0x38) {
    b = u8();
    if (rep === 0xF2 && b >> 1 === 0x78) { const from = b & 1 ? size : 1; modrm = u8(); const i = done('crc32', W ? 8 : 4, R(), E(from)); i.from = from; return i; }
    if (!o16 && !rep && (SATURATE[b] || (MORES[b] && (b < 0x0C || (b >= 0x1C && b < 0x1F))))) { modrm = u8(); const [op, lane] = SATURATE[b] ?? MORE[b]; return old(op, lane, { b: mm(), a: own() }); }
    if (!o16 || rep) no('opcode 0f 38 ' + b.toString(16));
    if (SATURATE[b] || b === 0x41) { modrm = u8(); const e = EX(), a = X(); return rare(b === 0x41 ? 'least' : 'packed', { op: SATURATE[b]?.[0], lane: 16, a, b: e, reads: (bit(a) | bit(e)) >>> 0, writes: bit(a) }); }
    if (b === 0x2A) { modrm = u8(); return vector('vmov', X(), EX(), 16); }
    if ((b & 0xEF) >= 0x20 && (b & 0xEF) < 0x26) { const [from, lane, w] = WIDEN[b & 7]; modrm = u8(); const i = vector('pmovx', X(), EX(), w, lane); i.from = from; i.signed = b < 0x30; return i; }
    if (!MORES[b]) no('opcode 66 0f 38 ' + b.toString(16));
    modrm = u8(); return vector(MORES[b], X(), EX(), 16, MORE_LANES[b]);
  }
  if (b === 0x3A) {
    b = u8(); if (!o16 && !rep && b === 0x0F) { modrm = u8(); const e = mm(); return old('palignr', 8, { a: own(), b: e, k: u8() }); }
    if (!o16) no('opcode 0f 3a ' + b.toString(16));
    modrm = u8();
    if (b === 0x42) { const e = EX(), a = X(); return rare('apart', { a, b: e, k: u8(), reads: (bit(a) | bit(e)) >>> 0, writes: bit(a) }); }
    if (b === 0x60 || b === 0x62) { const e = EX(), a = X(); return rare('find', { a, b: e, k: u8(), s: W ? 8 : 4, counted: b === 0x60, reads: (bit(a) | bit(e) | (b === 0x60 ? 5 : 0)) >>> 0, writes: bit(VECTORS[0]), fw: FLAGS }); }
    if (b >= 0x08 && b < 0x0C) return vector('fround', X(), EX(), b === 0x0A ? 4 : b === 0x0B ? 8 : 16, undefined, u8(), LOW[b & 3]);
    if (b >= 0x0C && b < 0x0F) return vector('blend', X(), EX(), 16, b === 0x0C ? 32 : b === 0x0D ? 64 : 16, u8());
    if (b === 0x0F) return vector('palignr', X(), EX(), 16, undefined, u8());
    if (b >= 0x14 && b < 0x18) { const lane = b === 0x14 ? 8 : b === 0x15 ? 16 : b === 0x16 && W ? 64 : 32, e = E(4), i = withK('pextr', e.m ? lane / 8 : lane === 64 ? 8 : 4, e, X(), u8()); i.lane = lane; return i; }
    if (b === 0x20 || b === 0x22) return vector('pinsr', X(), E(4), 16, b === 0x20 ? 8 : W ? 64 : 32, u8());
    if (b === 0x21) return vector('insertps', X(), EX(), 4, undefined, u8());
    if (b === 0x40 || b === 0x41) return vector('dot', X(), EX(), 16, undefined, u8(), LOW[b & 1]);
    if (b === 0x61 || b === 0x63) { const e = EX(), i = withK('pcmpstr', W ? 8 : 4, X(), e, u8()); i.w = 16; i.counted = b === 0x61; return i; }
    no('opcode 66 0f 3a ' + b.toString(16));
  }
  const s = b & 1 ? size : 1;
  switch (b) {
    case 0x0B: return raise('trap', ILLEGAL, pc, pc);
    case 0x01: modrm = u8(); if (modrm === 0xD0) return more(done('ask'), { what: 2 }); if (modrm === 0xF9) return more(done('ask'), { what: 5 }); return forbidden(); // xgetbv, rdtscp
    case 0x31: return more(done('ask'), { what: 1 }); // rdtsc
    case 0xA2: return more(done('ask'), { what: 0 }); // cpuid
    case 0xC3: modrm = u8(); return done('mov', size, E(size), R()); // movnti
    case 0xC4: { if (!o16) no('mmx'); modrm = u8(); const e = E(2), i = withK('pinsrw', 2, X(), e, u8() & 7); i.w = 16; return i; }
    case 0xC5: { if (!o16) no('mmx'); modrm = u8(); const e = EX(); return withK('pextrw', 4, R(), e, u8() & 7); }
    case 0xC7: { modrm = u8(); const e = E(W ? 16 : 8); if (((modrm >> 3) & 7) !== 1 || !e.m) no('0f c7'); return done('cmpxchg16', W ? 8 : 4, e); }
    case 0x06: case 0x08: case 0x09: case 0x20: case 0x21: case 0x22: case 0x23: case 0x30: case 0x32: case 0x33: return forbidden();
    case 0xA0: case 0xA8: return done('push', 8, constant(b === 0xA0 ? 0x53 : 0x2b)); case 0xA1: case 0xA9: return done('lea', 8, REGS[4], memory(4, -1, 0, 8)); // push and pop of fs and gs
    case 0xB9: case 0xFF: return raise('trap', ILLEGAL, pc, pc);
    case 0xF7: { modrm = u8(); const a = X(), e = EX(); return rare('store', { a, b: e, reads: (bit(a) | bit(e) | RDI) >>> 0 }); }
    case 0x0D: case 0x18: case 0x19: case 0x1A: case 0x1B: case 0x1C: case 0x1D: case 0x1E: case 0x1F: modrm = u8(); E(size); rip = null; return done('nop'); // hints
    case 0x10: case 0x11: case 0x28: case 0x29: { modrm = u8(); const e = EX(), w = b > 0x20 ? 16 : width; return b & 1 ? vector('vmov', e, X(), w) : vector('vmov', X(), e, w); }
    case 0x6F: case 0x7F: { if (!o16 && rep !== 0xF3) no('mmx'); modrm = u8(); const e = EX(); return b === 0x7F ? vector('vmov', e, X(), 16) : vector('vmov', X(), e, 16); }
    case 0x2B: case 0xE7: modrm = u8(); return vector('vmov', EX(), X(), 16);
    case 0x12: case 0x13: case 0x16: case 0x17: {
      if (rep === 0xF2 && b === 0x12) { modrm = u8(); return vector('movddup', X(), EX(), 8); }
      if (rep === 0xF3 && !(b & 1)) { modrm = u8(); return vector('pshufd', X(), EX(), 16, undefined, b === 0x12 ? 0xA0 : 0xF5); } // movsldup, movshdup
      if (rep) no('0f ' + b.toString(16)); modrm = u8(); const e = EX(), i = b & 1 ? done('storehalf', undefined, e, X()) : done('loadhalf', undefined, X(), e); i.hi = b > 0x15; return i;
    }
    case 0x14: case 0x15: modrm = u8(); return vector(b & 1 ? 'unpckh' : 'unpckl', X(), EX(), 16, o16 ? 64 : 32);
    case 0x2A: { modrm = u8(); if (!rep) { const a = X(); return old('fromInts', o16 ? 64 : 32, { b: mm(), a, reads: o16 ? 0 : bit(a), writes: bit(a) }); } const n = W ? 8 : 4, i = done('cvtsi', n, X(), E(n)); i.t = t; return i; }
    case 0x2C: case 0x2D: { modrm = u8(); const e = EX(); if (!rep) return old('toInts', o16 ? 64 : 32, { a: own(), b: e, k: b === 0x2C ? 1 : 0, reads: bit(e) }); const i = vector('cvt2si', R(), e, width, undefined, undefined, t); i.s = W ? 8 : 4; i.cut = b === 0x2C; return i; }
    case 0x2E: case 0x2F: modrm = u8(); return vector('fcmp', X(), EX(), o16 ? 8 : 4, undefined, undefined, o16 ? 'sd' : 'ss');
    case 0x50: modrm = u8(); return vector('movmsk', R(), EX(), undefined, o16 ? 64 : 32);
    case 0xD7: modrm = u8(); return vector('movmsk', R(), EX(), undefined, 8);
    case 0x52: case 0x53: modrm = u8(); return vector(b & 1 ? 'frcp' : 'frsqrt', X(), EX(), width, undefined, undefined, t);
    case 0x5A: modrm = u8(); return vector('cvtff', X(), EX(), n === 0 ? 8 : width, undefined, undefined, t);
    case 0x5B: { modrm = u8(); const i = vector(o16 || rep ? 'cvtps2dq' : 'cvtdq2ps', X(), EX(), 16); i.cut = rep === 0xF3; return i; }
    case 0xE6: { modrm = u8(); if (rep === 0xF3) return vector('cvtdq2pd', X(), EX(), 8); const i = vector('cvtpd2dq', X(), EX(), 16); i.cut = !rep; return i; }
    case 0x6E: { if (!o16) no('mmx'); modrm = u8(); const n = W ? 8 : 4; return done('movd', n, X(), E(n)); }
    case 0x7E: { modrm = u8(); if (rep === 0xF3) return done('movq', undefined, X(), EX()); if (!o16) no('mmx'); const n = W ? 8 : 4; return done('movd', n, E(n), X()); }
    case 0xD6: modrm = u8(); if (rep === 0xF3) { const a = X(); return old('toX', 0, { a, b: mm(), writes: bit(a) }); } if (rep === 0xF2) { const e = EX(); return old('load', 0, { a: own(), b: e, reads: bit(e) }); } return done('movq', undefined, EX(), X());
    case 0x70: { if (rep) { modrm = u8(); const i = vector('pshufw', X(), EX(), 16, undefined, u8()); i.hi = rep === 0xF3; return i; } if (!o16) no('mmx'); modrm = u8(); return vector('pshufd', X(), EX(), 16, undefined, u8()); }
    case 0x71: case 0x72: case 0x73: { if (!o16) no('mmx'); modrm = u8(); const e = EX(); return vector(BY[(modrm >> 3) & 7] ?? no('vector shift'), e, undefined, undefined, b === 0x71 ? 16 : b === 0x72 ? 32 : 64, u8()); }
    case 0xC2: modrm = u8(); return vector('fcmpv', X(), EX(), width, undefined, u8(), t);
    case 0xC6: modrm = u8(); return vector('shufp', X(), EX(), 16, o16 ? 64 : 32, u8());
    case 0x7C: case 0x7D: case 0xD0: { if (!o16 && rep !== 0xF2) no('opcode 0f ' + b.toString(16)); modrm = u8(); const i = vector(b === 0xD0 ? 'addsub' : 'fhadd', X(), EX(), 16, undefined, undefined, o16 ? 'pd' : 'ps'); i.minus = b === 0x7D; return i; }
    case 0xF0: if (rep !== 0xF2) no('opcode 0f f0'); modrm = u8(); return vector('vmov', X(), EX(), 16);
    case 0xF6: if (!o16) no('mmx'); modrm = u8(); return vector('psad', X(), EX(), 16);
    case 0xA3: case 0xAB: case 0xB3: case 0xBB: { modrm = u8(); const e = E(size); return done(BITS[(b >> 3) & 3], size, e, R()); }
    case 0xBA: { modrm = u8(); const e = E(size); return done(BITS[(modrm >> 3) & 3], size, e, constant(u8())); }
    case 0xA5: case 0xAD: { modrm = u8(); const e = E(size); if (size < 4) return rare('double', { a: e, b: R(), left: b === 0xA5, reads: bit(e) | (1 << G()) | RCX, writes: bit(e), fr: FLAGS, fw: FLAGS }); return done(b === 0xA5 ? 'shld' : 'shrd', size, e, R()); } // by cl
    case 0xA4: case 0xAC: { modrm = u8(); const e = E(size); if (size < 4) return rare('double', { a: e, b: R(), k: u8(), left: b === 0xA4, reads: bit(e) | (1 << G()), writes: bit(e), fr: FLAGS, fw: FLAGS }); return withK(b === 0xA4 ? 'shld' : 'shrd', size, e, R(), u8()); }
    case 0xAE: { // of the fences only the one for everything means something, and only with several cores; how to round is always "to nearest" here
      modrm = u8(); if (modrm >> 6 === 3) return done((modrm >> 3 & 7) === 6 ? 'fence' : 'nop');
      const k = (modrm >> 3) & 7, e = E(4);
      if (k === 3) return done('mov', 4, e, constant(0x1f80));
      if (k === 2) { rip = null; return done('nop'); }
      if (k === 0) return rare('keepAll', { a: e, w: 512, reads: XMMS }); if (k === 1) return rare('bringAll', { a: e, writes: XMMS });
      if (k === 7 || (k === 6 && o16)) { rip = null; return done('nop'); } // clflush, clwb
      no('cache or float control');
    }
    case 0xAF: { modrm = u8(); const e = E(size), i = done('imul', size, R(), R()); i.c = e; return i; }
    case 0xB0: case 0xB1: { modrm = u8(); const e = E(s); return done('cmpxchg', s, e, reg(G(), s)); }
    case 0xC0: case 0xC1: { modrm = u8(); const e = E(s); return done('xadd', s, e, reg(G(), s)); }
    case 0xB6: case 0xB7: case 0xBE: case 0xBF: { const from = b & 1 ? 2 : 1; modrm = u8(); const i = done(b & 8 ? 'movsx' : 'movzx', size, R(), E(from)); i.from = from; return i; }
    case 0xB8: if (rep !== 0xF3) no('0F B8'); modrm = u8(); return done('popcnt', size, R(), E(size));
    case 0xBC: case 0xBD: modrm = u8(); return done(b & 1 ? 'bsr' : 'bsf', size, R(), E(size));
  }
  no('opcode 0f ' + b.toString(16));
}

function mmx(b) { // the packed operations on the old 8-byte registers
  if (b === 0x77) return old('emms');
  modrm = u8(); const s = W ? 8 : 4;
  switch (b) {
    case 0x6E: { const e = E(s); return old('in', 0, { a: own(), b: e, s, reads: bit(e) }); }
    case 0x7E: { const e = E(s); return old('out', 0, { a: e, b: own(), s, w: 8, writes: bit(e) }); }
    case 0x6F: return old('load', 0, { b: mm(), a: own() });
    case 0x7F: case 0xE7: { const e = mm(); return old(e.m ? 'store' : 'load', 0, { a: e, b: own(), w: 8 }); }
    case 0xF7: return old('some', 0, { a: own(), b: mm(), reads: RDI });
    case 0xD7: { const a = R(); return old('mask', 0, { a, b: mm(), writes: bit(a) }); }
    case 0xC5: { const a = R(), e = mm(); return old('pick', 0, { a, b: e, k: u8(), writes: bit(a) }); }
    case 0xC4: { const e = E(2); return old('plant', 0, { a: own(), b: e, k: u8(), reads: bit(e) }); }
    case 0x70: { const e = mm(); return old('pshufw', 16, { a: own(), b: e, k: u8() }); }
    case 0x71: case 0x72: case 0x73: return old(OLD_BY[(modrm >> 3) & 7] ?? no('vector shift'), 16 << (b - 0x71), { a: { mm: modrm & 7 }, k: u8() });
    case 0xF6: return old('psad', 64, { b: mm(), a: own() });
    default: return old(PACKED[b][0], PACKED[b][1], { b: mm(), a: own() });
  }
}

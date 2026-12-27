// Reads one x86-64 instruction from memory. Written from the instruction set reference, for the parts that
// 64-bit Windows programs built by Microsoft's compiler use. Anything else throws Unsupported, never a guess.
//
// Operands: {r} register, {h} old high byte (ah ch dh bh), {x} xmm register, {i} constant,
//           {m, b, x, s, d} memory at b + (x << s) + d, with b or x -1 when absent.
// Guest addresses are plain numbers: Windows keeps them under 2^47.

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
  0xDB: ['and', 0], 0xDF: ['andn', 0], 0xEB: ['or', 0], 0xEF: ['xor', 0],
  0xD1: ['psrlv', 16], 0xD2: ['psrlv', 32], 0xD3: ['psrlv', 64], 0xE1: ['psrav', 16], 0xE2: ['psrav', 32], 0xF1: ['psllv', 16], 0xF2: ['psllv', 32], 0xF3: ['psllv', 64],
};

export function decode(view, pc) {
  let p = pc;
  const u8 = () => view.getUint8(p++ >>> 0), s8 = () => view.getInt8(p++ >>> 0);
  const s32 = () => { p += 4; return view.getInt32((p - 4) >>> 0, true); };
  const u16 = () => { p += 2; return view.getUint16((p - 2) >>> 0, true); };
  let rex = 0, o16 = false, rep = 0, lock = false, seg = 0, b;
  for (;;) {
    b = u8();
    if (b === 0x66) o16 = true;
    else if (b === 0xF2 || b === 0xF3) rep = b;
    else if (b === 0xF0) lock = true;
    else if (b === 0x64 || b === 0x65) seg = b;
    else if (b === 0x2E || b === 0x3E || b === 0x26 || b === 0x36) { /* no meaning in 64-bit code */ }
    else break;
  }
  if ((b & 0xF0) === 0x40) { rex = b; b = u8(); }
  const W = rex & 8, size = W ? 8 : o16 ? 2 : 4;
  let modrm = -1, tail = 0;
  const reg8 = (n) => (rex || n < 4 || n > 7 ? { r: n } : { h: n - 4 });
  const reg = (n, s) => (s === 1 ? reg8(n) : { r: n });
  const G = () => ((modrm >> 3) & 7) | (rex & 4 ? 8 : 0);
  let rip = null;
  // The register-or-memory operand. `s`: its size, or 'x' for an xmm register. `after`: constant bytes still to come.
  const E = (s, after = 0) => {
    const mod = modrm >> 6, rm = modrm & 7;
    if (mod === 3) { const n = rm | (rex & 1 ? 8 : 0); return s === 'x' ? { x: n } : reg(n, s); }
    if (seg) no('thread block access');
    const m = { m: 1, b: -1, x: -1, s: 0, d: 0 };
    if (rm === 4) {
      const sib = u8(), x = ((sib >> 3) & 7) | (rex & 2 ? 8 : 0);
      m.s = sib >> 6;
      if (x !== 4) m.x = x;
      if ((sib & 7) === 5 && mod === 0) m.d = s32(); else m.b = (sib & 7) | (rex & 1 ? 8 : 0);
    } else if (rm === 5 && mod === 0) { m.d = s32(); rip = m; tail = after; } else m.b = rm | (rex & 1 ? 8 : 0);
    if (mod === 1) m.d = s8(); else if (mod === 2) m.d = s32();
    return m;
  };
  const imm = (s) => ({ i: s === 1 ? s8() : s === 2 ? (u16() << 16) >> 16 : s32() });
  const done = (op, f = {}) => {
    if (rip) rip.d += p; // counted from the end of the instruction
    if (lock) f.lock = true;
    return { pc, next: p, op, ...f };
  };

  if (b < 0x40 && (b & 7) < 6) {
    const op = ALU[b >> 3], s = b & 1 ? size : 1;
    if ((b & 7) > 3) return done(op, { s, a: { r: 0 }, b: imm(s) });
    modrm = u8();
    const e = E(s), g = reg(G(), s);
    return done(op, b & 2 ? { s, a: g, b: e } : { s, a: e, b: g });
  }
  if (b >= 0x50 && b < 0x58) return done('push', { s: 8, a: { r: (b & 7) | (rex & 1 ? 8 : 0) } });
  if (b >= 0x58 && b < 0x60) return done('pop', { s: 8, a: { r: (b & 7) | (rex & 1 ? 8 : 0) } });
  if (b >= 0x70 && b < 0x80) { const d = s8(); return done('jcc', { cc: b & 15, to: p + d }); }
  if (b >= 0xB0 && b < 0xB8) { const a = reg8((b & 7) | (rex & 1 ? 8 : 0)); return done('mov', { s: 1, a, b: { i: s8() } }); }
  if (b >= 0xB8 && b < 0xC0) {
    const a = { r: (b & 7) | (rex & 1 ? 8 : 0) };
    if (W) { p += 8; return done('mov', { s: 8, a, b: { i: view.getBigInt64((p - 8) >>> 0, true) } }); }
    return done('mov', { s: size, a, b: imm(size) });
  }
  if (b > 0x90 && b < 0x98) return done('xchg', { s: size, a: { r: 0 }, b: { r: (b & 7) | (rex & 1 ? 8 : 0) } });
  switch (b) {
    case 0x63: { modrm = u8(); const e = E(4); return done('movsx', { s: size, a: { r: G() }, b: e, from: 4 }); }
    case 0x68: return done('push', { s: 8, a: imm(4) });
    case 0x6A: return done('push', { s: 8, a: imm(1) });
    case 0x69: case 0x6B: { const n = b === 0x6B ? 1 : size; modrm = u8(); const e = E(size, n); return done('imul', { s: size, a: { r: G() }, b: e, c: imm(n) }); }
    case 0x80: case 0x81: case 0x83: {
      const s = b === 0x80 ? 1 : size, n = b === 0x81 ? size : 1;
      modrm = u8(); const e = E(s, n);
      return done(ALU[(modrm >> 3) & 7], { s, a: e, b: imm(n) });
    }
    case 0x84: case 0x85: { const s = b & 1 ? size : 1; modrm = u8(); const e = E(s); return done('test', { s, a: e, b: reg(G(), s) }); }
    case 0x86: case 0x87: { const s = b & 1 ? size : 1; modrm = u8(); const e = E(s); return done('xchg', { s, a: e, b: reg(G(), s) }); }
    case 0x88: case 0x89: { const s = b & 1 ? size : 1; modrm = u8(); const e = E(s); return done('mov', { s, a: e, b: reg(G(), s) }); }
    case 0x8A: case 0x8B: { const s = b & 1 ? size : 1; modrm = u8(); const e = E(s); return done('mov', { s, a: reg(G(), s), b: e }); }
    case 0x8D: { modrm = u8(); const e = E(size); if (!e.m) no('lea of a register'); return done('lea', { s: size, a: { r: G() }, b: e }); }
    case 0x90: return done(rep === 0xF3 ? 'pause' : 'nop');
    case 0x98: return done('movsx', { s: size, a: { r: 0 }, b: { r: 0 }, from: size / 2 });
    case 0x99: return done('cdq', { s: size });
    case 0xA4: case 0xA5: if (!rep) no('single string move'); return done('repmovs', { s: b & 1 ? size : 1 });
    case 0xAA: case 0xAB: if (!rep) no('single string store'); return done('repstos', { s: b & 1 ? size : 1 });
    case 0xA8: return done('test', { s: 1, a: { r: 0 }, b: imm(1) });
    case 0xA9: return done('test', { s: size, a: { r: 0 }, b: imm(size) });
    case 0xC0: case 0xC1: { const s = b & 1 ? size : 1; modrm = u8(); const e = E(s, 1); return done(SHIFT[(modrm >> 3) & 7], { s, a: e, b: { i: u8() } }); }
    case 0xD0: case 0xD1: { const s = b & 1 ? size : 1; modrm = u8(); return done(SHIFT[(modrm >> 3) & 7], { s, a: E(s), b: { i: 1 } }); }
    case 0xD2: case 0xD3: { const s = b & 1 ? size : 1; modrm = u8(); return done(SHIFT[(modrm >> 3) & 7], { s, a: E(s), b: { r: 1 } }); }
    case 0xC2: return done('ret', { pop: u16() });
    case 0xC3: return done('ret', { pop: 0 });
    case 0xC6: case 0xC7: { const s = b & 1 ? size : 1; modrm = u8(); const e = E(s, Math.min(s, 4)); return done('mov', { s, a: e, b: imm(s) }); }
    case 0xC9: return done('leave');
    case 0xCC: return done('trap');
    case 0xE8: { const d = s32(); return done('call', { to: p + d }); }
    case 0xE9: { const d = s32(); return done('jmp', { to: p + d }); }
    case 0xEB: { const d = s8(); return done('jmp', { to: p + d }); }
    case 0xF6: case 0xF7: {
      const s = b & 1 ? size : 1; modrm = u8();
      const k = (modrm >> 3) & 7, e = E(s, k < 2 ? Math.min(s, 4) : 0);
      return k < 2 ? done('test', { s, a: e, b: imm(s) }) : done(['', '', 'not', 'neg', 'mul', 'imul1', 'div', 'idiv'][k], { s, a: e });
    }
    case 0xFE: case 0xFF: {
      const s = b & 1 ? size : 1; modrm = u8();
      const k = (modrm >> 3) & 7;
      if (k < 2) return done(k ? 'dec' : 'inc', { s, a: E(s) });
      if (b === 0xFE) no('FE group');
      if (k === 2) return done('callr', { a: E(8) });
      if (k === 4) return done('jmpr', { a: E(8) });
      if (k === 6) return done('push', { s: 8, a: E(8) });
      no('far call or jump');
    }
  }
  if (b !== 0x0F) no('opcode ' + b.toString(16));

  b = u8();
  const t = rep === 0xF3 ? 'ss' : rep === 0xF2 ? 'sd' : o16 ? 'pd' : 'ps', width = t === 'ss' ? 4 : t === 'sd' ? 8 : 16;
  if (b >= 0x40 && b < 0x50) { modrm = u8(); const e = E(size); return done('cmov', { s: size, cc: b & 15, a: { r: G() }, b: e }); }
  if (b >= 0x80 && b < 0x90) { const d = s32(); return done('jcc', { cc: b & 15, to: p + d }); }
  if (b >= 0x90 && b < 0xA0) { modrm = u8(); return done('set', { s: 1, cc: b & 15, a: E(1) }); }
  if (b >= 0xC8 && b < 0xD0) return done('bswap', { s: size, a: { r: (b & 7) | (rex & 1 ? 8 : 0) } });
  if (FLOAT[b]) { modrm = u8(); const e = E('x'); return done(b >= 0x54 && b < 0x58 ? 'v' + FLOAT[b] : 'f' + FLOAT[b], { t, w: width, a: { x: G() }, b: e }); }
  if (PACKED[b]) {
    if (!o16) no('mmx');
    modrm = u8(); const e = E('x');
    const [op, lane] = PACKED[b];
    return done(lane ? op : 'v' + op, { lane, w: 16, a: { x: G() }, b: e });
  }
  const X = () => ({ x: G() });
  switch (b) {
    case 0x0B: return done('trap');
    case 0x0D: case 0x18: case 0x1F: modrm = u8(); E(size); rip = null; return done('nop'); // hints
    case 0x10: case 0x11: case 0x28: case 0x29: {
      modrm = u8(); const e = E('x'), g = X();
      return done('vmov', { w: b > 0x20 ? 16 : width, ...(b & 1 ? { a: e, b: g } : { a: g, b: e }) });
    }
    case 0x6F: case 0x7F: { if (!o16 && rep !== 0xF3) no('mmx'); modrm = u8(); const e = E('x'), g = X(); return done('vmov', { w: 16, ...(b === 0x7F ? { a: e, b: g } : { a: g, b: e }) }); }
    case 0x2B: case 0xE7: modrm = u8(); return done('vmov', { w: 16, a: E('x'), b: X() });
    case 0x12: case 0x13: case 0x16: case 0x17: {
      if (rep) no('movddup'); modrm = u8(); const e = E('x'), g = X();
      return b & 1 ? done('storehalf', { hi: b > 0x15, a: e, b: g }) : done('loadhalf', { hi: b > 0x15, a: g, b: e });
    }
    case 0x14: case 0x15: { modrm = u8(); const e = E('x'); return done(b & 1 ? 'unpckh' : 'unpckl', { lane: o16 ? 64 : 32, w: 16, a: X(), b: e }); }
    case 0x2A: { if (!rep) no('mmx'); modrm = u8(); const s = W ? 8 : 4, e = E(s); return done('cvtsi', { t, s, a: X(), b: e }); }
    case 0x2C: case 0x2D: { if (!rep) no('mmx'); modrm = u8(); const e = E('x'); return done('cvt2si', { t, s: W ? 8 : 4, cut: b === 0x2C, w: width, a: { r: G() }, b: e }); }
    case 0x2E: case 0x2F: { modrm = u8(); const e = E('x'); return done('fcmp', { t: o16 ? 'sd' : 'ss', w: o16 ? 8 : 4, a: X(), b: e }); }
    case 0x50: modrm = u8(); return done('movmsk', { lane: o16 ? 64 : 32, a: { r: G() }, b: E('x') });
    case 0xD7: modrm = u8(); return done('movmsk', { lane: 8, a: { r: G() }, b: E('x') });
    case 0x52: case 0x53: { modrm = u8(); const e = E('x'); return done(b & 1 ? 'frcp' : 'frsqrt', { t, w: width, a: X(), b: e }); }
    case 0x5A: { modrm = u8(); const e = E('x'); return done('cvtff', { t, w: t === 'ps' ? 8 : width, a: X(), b: e }); }
    case 0x5B: { modrm = u8(); const e = E('x'); return done(o16 || rep ? 'cvtps2dq' : 'cvtdq2ps', { cut: rep === 0xF3, w: 16, a: X(), b: e }); }
    case 0xE6: { if (rep !== 0xF3) no('cvtpd2dq'); modrm = u8(); const e = E('x'); return done('cvtdq2pd', { w: 8, a: X(), b: e }); }
    case 0x6E: { if (!o16) no('mmx'); modrm = u8(); const s = W ? 8 : 4, e = E(s); return done('movd', { s, a: X(), b: e }); }
    case 0x7E: {
      modrm = u8();
      if (rep === 0xF3) { const e = E('x'); return done('movq', { a: X(), b: e }); }
      if (!o16) no('mmx');
      const s = W ? 8 : 4; return done('movd', { s, a: E(s), b: X() });
    }
    case 0xD6: if (!o16) no('mmx'); modrm = u8(); return done('movq', { a: E('x'), b: X() });
    case 0x70: { if (!o16) no(rep ? 'pshufhw or pshuflw' : 'mmx'); modrm = u8(); const e = E('x', 1); return done('pshufd', { w: 16, a: X(), b: e, k: u8() }); }
    case 0x71: case 0x72: case 0x73: {
      if (!o16) no('mmx'); modrm = u8(); const e = E('x', 1), k = (modrm >> 3) & 7, lane = b === 0x71 ? 16 : b === 0x72 ? 32 : 64;
      const op = { 2: 'psrl', 4: 'psra', 6: 'psll', 3: 'psrldq', 7: 'pslldq' }[k];
      return done(op ?? no('vector shift'), { lane, a: e, k: u8() });
    }
    case 0xC2: { modrm = u8(); const e = E('x', 1); return done('fcmpv', { t, w: width, a: X(), b: e, k: u8() }); }
    case 0xC6: { modrm = u8(); const e = E('x', 1); return done('shufp', { lane: o16 ? 64 : 32, w: 16, a: X(), b: e, k: u8() }); }
    case 0xA2: no('cpuid');
    case 0xA3: case 0xAB: case 0xB3: case 0xBB: { modrm = u8(); const e = E(size); return done(['bt', 'bts', 'btr', 'btc'][(b >> 3) & 3], { s: size, a: e, b: { r: G() } }); }
    case 0xBA: { modrm = u8(); const e = E(size, 1); return done(['bt', 'bts', 'btr', 'btc'][(modrm >> 3) & 3], { s: size, a: e, b: { i: u8() } }); }
    case 0xA5: case 0xAD: { modrm = u8(); const e = E(size); return done(b === 0xA5 ? 'shld' : 'shrd', { s: size, a: e, b: { r: G() } }); } // by cl
    case 0xA4: case 0xAC: { modrm = u8(); const e = E(size, 1); return done(b === 0xA4 ? 'shld' : 'shrd', { s: size, a: e, b: { r: G() }, k: u8() }); }
    case 0xAE: modrm = u8(); if (modrm >> 6 === 3) return done('nop'); no('cache or float control'); // fences: one thread at a time here
    case 0xAF: { modrm = u8(); const e = E(size); return done('imul', { s: size, a: { r: G() }, b: { r: G() }, c: e }); }
    case 0xB0: case 0xB1: { const s = b & 1 ? size : 1; modrm = u8(); const e = E(s); return done('cmpxchg', { s, a: e, b: reg(G(), s) }); }
    case 0xC0: case 0xC1: { const s = b & 1 ? size : 1; modrm = u8(); const e = E(s); return done('xadd', { s, a: e, b: reg(G(), s) }); }
    case 0xB6: case 0xB7: case 0xBE: case 0xBF: { const from = b & 1 ? 2 : 1; modrm = u8(); const e = E(from); return done(b & 8 ? 'movsx' : 'movzx', { s: size, from, a: { r: G() }, b: e }); }
    case 0xB8: if (rep !== 0xF3) no('0F B8'); { modrm = u8(); const e = E(size); return done('popcnt', { s: size, a: { r: G() }, b: e }); }
    case 0xBC: case 0xBD: { modrm = u8(); const e = E(size); return done((b & 1 ? 'bsr' : 'bsf'), { s: size, a: { r: G() }, b: e }); }
  }
  no('opcode 0f ' + b.toString(16));
}

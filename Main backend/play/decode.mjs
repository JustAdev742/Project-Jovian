// Reads one x86-64 instruction from memory. Written from the instruction set reference, for the parts that
// 64-bit Windows programs built by Microsoft's compiler use. Anything else throws Unsupported, never a guess.
//
// Operands: {r} register, {h} old high byte (ah ch dh bh), {x} xmm register, {i} constant,
//           {m, b, x, s, d} memory at b + (x << s) + d, with b or x -1 when absent.
// Guest addresses are plain numbers: Windows keeps them under 2^47.

export const THREAD = 0x11000; // where the running thread's own block is: what gs points at
export const OWN = 0x13000, OWNS = 256; // and what it keeps for itself by number (TlsAlloc)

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
const WIDEN = [[8, 16, 8], [8, 32, 4], [8, 64, 2], [16, 32, 8], [16, 64, 4], [32, 64, 8]]; // from, to, bytes read

export function decode(view, pc) {
  let p = pc;
  const u8 = () => view.getUint8(p++ >>> 0), s8 = () => view.getInt8(p++ >>> 0);
  const s32 = () => { p += 4; return view.getInt32((p - 4) >>> 0, true); };
  const u16 = () => { p += 2; return view.getUint16((p - 2) >>> 0, true); };
  let rex = 0, o16 = false, rep = 0, lock = false, seg = 0, narrow = false, b;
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
    if (seg === 0x64) no('fs, which 64-bit Windows does not use');
    const m = { m: 1, b: -1, x: -1, s: 0, d: 0 };
    if (rm === 4) {
      const sib = u8(), x = ((sib >> 3) & 7) | (rex & 2 ? 8 : 0);
      m.s = sib >> 6;
      if (x !== 4) m.x = x;
      if ((sib & 7) === 5 && mod === 0) m.d = s32(); else m.b = (sib & 7) | (rex & 1 ? 8 : 0);
    } else if (rm === 5 && mod === 0) { m.d = s32(); rip = m; tail = after; } else m.b = rm | (rex & 1 ? 8 : 0);
    if (mod === 1) m.d = s8(); else if (mod === 2) m.d = s32();
    if (seg) m.d += THREAD;
    if (narrow) m.narrow = 1;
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
    case 0x9C: return done('pushf', { s: 8 });
    case 0x9D: return done('popf', { s: 8 });
    case 0xA4: case 0xA5: return done(rep ? 'repmovs' : 'movs', { s: b & 1 ? size : 1 });
    case 0xAA: case 0xAB: return done(rep ? 'repstos' : 'stos', { s: b & 1 ? size : 1 });
    case 0xA6: case 0xA7: case 0xAE: case 0xAF: return done('scan', { s: b & 1 ? size : 1, two: b < 0xA8, rep }); // cmps, scas
    case 0xAC: case 0xAD: if (rep) no('repeated lods'); return done('lods', { s: b & 1 ? size : 1 });
    case 0xCD: { const n = u8(); if (n === 0x2d || n === 3) return done('raise', { code: 0x80000003, at: n === 3 ? p - 1 : p + 1, on: n === 3 ? p - 1 : p }); if (n !== 0x29 && n !== 0x2c) no('interrupt ' + n); return done('trap'); } // the program gives up
    case 0xFC: return done('nop'); // cld: strings always go up here
    case 0xA8: return done('test', { s: 1, a: { r: 0 }, b: imm(1) });
    case 0xA9: return done('test', { s: size, a: { r: 0 }, b: imm(size) });
    case 0xC0: case 0xC1: { const s = b & 1 ? size : 1; modrm = u8(); const e = E(s, 1); return done(SHIFT[(modrm >> 3) & 7], { s, a: e, b: { i: u8() } }); }
    case 0xD0: case 0xD1: { const s = b & 1 ? size : 1; modrm = u8(); return done(SHIFT[(modrm >> 3) & 7], { s, a: E(s), b: { i: 1 } }); }
    case 0xD2: case 0xD3: { const s = b & 1 ? size : 1; modrm = u8(); return done(SHIFT[(modrm >> 3) & 7], { s, a: E(s), b: { r: 1 } }); }
    case 0xC2: return done('ret', { pop: u16() });
    case 0xC3: return done('ret', { pop: 0 });
    case 0xC6: case 0xC7: { const s = b & 1 ? size : 1; modrm = u8(); const e = E(s, Math.min(s, 4)); return done('mov', { s, a: e, b: imm(s) }); }
    case 0xC9: return done('leave');
    case 0xCC: return done('trap', { code: 0x80000003, at: pc, on: pc });
    case 0xE8: { const d = s32(); return done('call', { to: p + d }); }
    case 0xE9: { const d = s32(); return done('jmp', { to: p + d }); }
    case 0xEB: { const d = s8(); return done('jmp', { to: p + d }); }
    case 0xF6: case 0xF7: {
      const s = b & 1 ? size : 1; modrm = u8();
      const k = (modrm >> 3) & 7, e = E(s, k < 2 ? Math.min(s, 4) : 0);
      return k < 2 ? done('test', { s, a: e, b: imm(s) }) : done(['', '', 'not', 'neg', 'mul', 'imul1', 'div', 'idiv'][k], { s, a: e });
    }
    case 0xD9: { // the old floating-point unit: programs only keep and restore its settings (setjmp does), which never change here
      modrm = u8(); const k = (modrm >> 3) & 7; if (modrm >= 0xC0 || (k !== 7 && k !== 5)) no(`opcode d9 ${modrm.toString(16)}`);
      const e = E(2); return k === 7 ? done('mov', { s: 2, a: e, b: { i: 0x27f } }) : done('nop');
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
  if (b === 0x38) {
    b = u8();
    if (rep === 0xF2 && b >> 1 === 0x78) { const from = b & 1 ? size : 1; modrm = u8(); const e = E(from); return done('crc32', { s: W ? 8 : 4, from, a: { r: G() }, b: e }); }
    if (!o16 || rep) no('opcode 0f 38 ' + b.toString(16));
    if (b === 0x2A) { modrm = u8(); return done('vmov', { w: 16, a: X(), b: E('x') }); }
    if ((b & 0xEF) >= 0x20 && (b & 0xEF) < 0x26) { const [from, lane, w] = WIDEN[b & 7]; modrm = u8(); const e = E('x'); return done('pmovx', { from, lane, w, signed: b < 0x30, a: X(), b: e }); }
    if (!MORE[b]) no('opcode 66 0f 38 ' + b.toString(16));
    modrm = u8(); const e = E('x'), [op, lane] = MORE[b]; return done(op, { lane, w: 16, a: X(), b: e });
  }
  if (b === 0x3A) {
    b = u8(); if (!o16) no('opcode 0f 3a ' + b.toString(16));
    modrm = u8();
    if (b >= 0x08 && b < 0x0C) { const e = E('x', 1), t = ['ps', 'pd', 'ss', 'sd'][b & 3]; return done('fround', { t, w: t === 'ss' ? 4 : t === 'sd' ? 8 : 16, a: X(), b: e, k: u8() }); }
    if (b >= 0x0C && b < 0x0F) { const e = E('x', 1); return done('blend', { lane: [32, 64, 16][b & 3], w: 16, a: X(), b: e, k: u8() }); }
    if (b === 0x0F) { const e = E('x', 1); return done('palignr', { w: 16, a: X(), b: e, k: u8() }); }
    if (b >= 0x14 && b < 0x18) { const lane = b === 0x14 ? 8 : b === 0x15 ? 16 : b === 0x16 && W ? 64 : 32, e = E(4, 1); return done('pextr', { lane, s: e.m ? lane / 8 : lane === 64 ? 8 : 4, a: e, b: X(), k: u8() }); }
    if (b === 0x20 || b === 0x22) { const lane = b === 0x20 ? 8 : W ? 64 : 32, e = E(4, 1); return done('pinsr', { lane, w: 16, a: X(), b: e, k: u8() }); }
    if (b === 0x21) { const e = E('x', 1); return done('insertps', { w: 4, a: X(), b: e, k: u8() }); }
    if (b === 0x40 || b === 0x41) { const e = E('x', 1); return done('dot', { t: b & 1 ? 'pd' : 'ps', w: 16, a: X(), b: e, k: u8() }); }
    if (b === 0x61 || b === 0x63) { const e = E('x', 1); return done('pcmpstr', { counted: b === 0x61, s: W ? 8 : 4, w: 16, a: X(), b: e, k: u8() }); }
    no('opcode 66 0f 3a ' + b.toString(16));
  }
  switch (b) {
    case 0x0B: return done('trap', { code: 0xc000001d, at: pc, on: pc });
    case 0x01: modrm = u8(); if (modrm === 0xD0) return done('ask', { what: 2 }); no('0f 01'); // xgetbv
    case 0x31: return done('ask', { what: 1 }); // rdtsc
    case 0xA2: return done('ask', { what: 0 }); // cpuid
    case 0xC3: { modrm = u8(); const e = E(size); return done('mov', { s: size, a: e, b: { r: G() } }); } // movnti
    case 0xC4: { if (!o16) no('mmx'); modrm = u8(); const e = E(2, 1); return done('pinsrw', { s: 2, w: 16, a: X(), b: e, k: u8() & 7 }); }
    case 0xC5: { if (!o16) no('mmx'); modrm = u8(); const e = E('x', 1); return done('pextrw', { a: { r: G() }, b: e, s: 4, k: u8() & 7 }); }
    case 0xC7: { modrm = u8(); const e = E(W ? 16 : 8); if (((modrm >> 3) & 7) !== 1 || !e.m) no('0f c7'); return done('cmpxchg16', { s: W ? 8 : 4, a: e }); }
    case 0x0D: case 0x18: case 0x1F: modrm = u8(); E(size); rip = null; return done('nop'); // hints
    case 0x10: case 0x11: case 0x28: case 0x29: {
      modrm = u8(); const e = E('x'), g = X();
      return done('vmov', { w: b > 0x20 ? 16 : width, ...(b & 1 ? { a: e, b: g } : { a: g, b: e }) });
    }
    case 0x6F: case 0x7F: { if (!o16 && rep !== 0xF3) no('mmx'); modrm = u8(); const e = E('x'), g = X(); return done('vmov', { w: 16, ...(b === 0x7F ? { a: e, b: g } : { a: g, b: e }) }); }
    case 0x2B: case 0xE7: modrm = u8(); return done('vmov', { w: 16, a: E('x'), b: X() });
    case 0x12: case 0x13: case 0x16: case 0x17: {
      if (rep === 0xF2 && b === 0x12) { modrm = u8(); const e = E('x'); return done('movddup', { w: 8, a: X(), b: e }); }
      if (rep === 0xF3 && !(b & 1)) { modrm = u8(); const e = E('x'); return done('pshufd', { w: 16, a: X(), b: e, k: b === 0x12 ? 0xA0 : 0xF5 }); } // movsldup, movshdup
      if (rep) no('0f ' + b.toString(16)); modrm = u8(); const e = E('x'), g = X();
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
    case 0xE6: { if (rep !== 0xF3) { modrm = u8(); const e = E('x'); return done('cvtpd2dq', { cut: !rep, w: 16, a: X(), b: e }); } modrm = u8(); const e = E('x'); return done('cvtdq2pd', { w: 8, a: X(), b: e }); }
    case 0x6E: { if (!o16) no('mmx'); modrm = u8(); const s = W ? 8 : 4, e = E(s); return done('movd', { s, a: X(), b: e }); }
    case 0x7E: {
      modrm = u8();
      if (rep === 0xF3) { const e = E('x'); return done('movq', { a: X(), b: e }); }
      if (!o16) no('mmx');
      const s = W ? 8 : 4; return done('movd', { s, a: E(s), b: X() });
    }
    case 0xD6: if (!o16) no('mmx'); modrm = u8(); return done('movq', { a: E('x'), b: X() });
    case 0x70: { if (rep) { modrm = u8(); const e = E('x', 1); return done('pshufw', { hi: rep === 0xF3, w: 16, a: X(), b: e, k: u8() }); } if (!o16) no('mmx'); modrm = u8(); const e = E('x', 1); return done('pshufd', { w: 16, a: X(), b: e, k: u8() }); }
    case 0x71: case 0x72: case 0x73: {
      if (!o16) no('mmx'); modrm = u8(); const e = E('x', 1), k = (modrm >> 3) & 7, lane = b === 0x71 ? 16 : b === 0x72 ? 32 : 64;
      const op = { 2: 'psrl', 4: 'psra', 6: 'psll', 3: 'psrldq', 7: 'pslldq' }[k];
      return done(op ?? no('vector shift'), { lane, a: e, k: u8() });
    }
    case 0xC2: { modrm = u8(); const e = E('x', 1); return done('fcmpv', { t, w: width, a: X(), b: e, k: u8() }); }
    case 0xC6: { modrm = u8(); const e = E('x', 1); return done('shufp', { lane: o16 ? 64 : 32, w: 16, a: X(), b: e, k: u8() }); }
    case 0x7C: case 0x7D: case 0xD0: { if (!o16 && rep !== 0xF2) no('opcode 0f ' + b.toString(16)); modrm = u8(); const e = E('x'); return done(b === 0xD0 ? 'addsub' : 'fhadd', { minus: b === 0x7D, t: o16 ? 'pd' : 'ps', w: 16, a: X(), b: e }); }
    case 0xF0: if (rep !== 0xF2) no('opcode 0f f0'); modrm = u8(); return done('vmov', { w: 16, a: X(), b: E('x') });
    case 0xF6: { if (!o16) no('mmx'); modrm = u8(); const e = E('x'); return done('psad', { w: 16, a: X(), b: e }); }
    case 0xA3: case 0xAB: case 0xB3: case 0xBB: { modrm = u8(); const e = E(size); return done(['bt', 'bts', 'btr', 'btc'][(b >> 3) & 3], { s: size, a: e, b: { r: G() } }); }
    case 0xBA: { modrm = u8(); const e = E(size, 1); return done(['bt', 'bts', 'btr', 'btc'][(modrm >> 3) & 3], { s: size, a: e, b: { i: u8() } }); }
    case 0xA5: case 0xAD: { modrm = u8(); const e = E(size); return done(b === 0xA5 ? 'shld' : 'shrd', { s: size, a: e, b: { r: G() } }); } // by cl
    case 0xA4: case 0xAC: { modrm = u8(); const e = E(size, 1); return done(b === 0xA4 ? 'shld' : 'shrd', { s: size, a: e, b: { r: G() }, k: u8() }); }
    case 0xAE: { // fences mean nothing with one thread; how to round is always "to nearest" here
      modrm = u8(); if (modrm >> 6 === 3) return done('nop');
      const k = (modrm >> 3) & 7, e = E(4);
      if (k === 3) return done('mov', { s: 4, a: e, b: { i: 0x1f80 } });
      if (k === 2) { rip = null; return done('nop'); }
      no('cache or float control');
    }
    case 0xAF: { modrm = u8(); const e = E(size); return done('imul', { s: size, a: { r: G() }, b: { r: G() }, c: e }); }
    case 0xB0: case 0xB1: { const s = b & 1 ? size : 1; modrm = u8(); const e = E(s); return done('cmpxchg', { s, a: e, b: reg(G(), s) }); }
    case 0xC0: case 0xC1: { const s = b & 1 ? size : 1; modrm = u8(); const e = E(s); return done('xadd', { s, a: e, b: reg(G(), s) }); }
    case 0xB6: case 0xB7: case 0xBE: case 0xBF: { const from = b & 1 ? 2 : 1; modrm = u8(); const e = E(from); return done(b & 8 ? 'movsx' : 'movzx', { s: size, from, a: { r: G() }, b: e }); }
    case 0xB8: if (rep !== 0xF3) no('0F B8'); { modrm = u8(); const e = E(size); return done('popcnt', { s: size, a: { r: G() }, b: e }); }
    case 0xBC: case 0xBD: { modrm = u8(); const e = E(size); return done((b & 1 ? 'bsr' : 'bsf'), { s: size, a: { r: G() }, b: e }); }
  }
  no('opcode 0f ' + b.toString(16));
}

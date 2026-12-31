// node test/prove.mjs [how many] [seed]
// Makes random but valid machine code, runs the same bytes on the real processor (bench/out/prove.exe) and through the
// layer, and compares every register, every flag that is defined, and the memory they worked on.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Machine } from '../machine.mjs';
import { flagsOf, C, P, Z, S, O, ALL } from '../flow.mjs';

const BASE = 0x04000000, SIZE = 0x01000000, CODE = 0x400000, STATE = 0x1000, EACH = 0x300, ROOM = 1536, GROUP = 48;
const here = (p) => fileURLToPath(new URL(p, import.meta.url));
let seed = Number(process.argv[3] ?? 1);
const next = () => { seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9) | 0; let t = seed; t = Math.imul(t ^ (t >>> 12), 0x297a2d39); return (t ^ (t >>> 15)) >>> 0; };
const upTo = (n) => next() % n, pick = (list) => list[upTo(list.length)];

// ---- a small assembler. rm: a register number, or { b, x, s, d } for memory
const le = (n, bytes) => Array.from({ length: bytes }, (_, k) => Number((BigInt(n) >> BigInt(8 * k)) & 255n));
function enc(op, reg, rm, { p, s = 4, imm = [], byte = false, old = false } = {}) {
  const m = typeof rm === 'object', out = [];
  if (s === 2) out.push(0x66);
  if (p) out.push(p);
  let rex = (s === 8 ? 8 : 0) | (reg > 7 ? 4 : 0) | (m ? (rm.x > 7 ? 2 : 0) | (rm.b > 7 ? 1 : 0) : rm > 7 ? 1 : 0);
  if (byte && !old && (reg > 3 || (!m && rm > 3))) rex |= 0x40; // spl..dil instead of ah..bh
  if (rex) out.push(0x40 | rex);
  out.push(...op);
  if (!m) return [...out, 0xc0 | ((reg & 7) << 3) | (rm & 7), ...imm];
  const near = rm.d >= -128 && rm.d < 128, sib = rm.x >= 0 || (rm.b & 7) === 4;
  out.push((near ? 0x40 : 0x80) | ((reg & 7) << 3) | (sib ? 4 : rm.b & 7));
  if (sib) out.push((rm.s << 6) | ((rm.x >= 0 ? rm.x & 7 : 4) << 3) | (rm.b & 7));
  return [...out, ...le(rm.d, near ? 1 : 4), ...imm];
}
const at = (b, d) => ({ b, x: -1, s: 0, d });
const known = (n) => enc([0xc7], 0, n, { s: 4, imm: le(next() | 0, 4) });

// ---- random instructions. r15 points at 256 bytes of memory, r14 is a small number, rsp is the stack: only pile() moves it.
let FREE = [0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13];
let USE = FREE, WIDE = Array.from({ length: 16 }, (_, x) => x); // which of them the next instructions may touch
const reg = () => pick(USE), xmm = () => pick(WIDE), size = () => pick([1, 2, 4, 4, 4, 8, 8, 8]);
const mem = (align = 1) => (upTo(3) ? at(15, upTo(Math.floor(200 / align)) * align) : { b: 15, x: 14, s: upTo(3), d: upTo(64) });
const place = () => (upTo(3) ? reg() : mem());
const sized = (op, s) => (s === 1 ? op : op + 1);
const imms = (s) => { const v = pick([0, 1, -1, 127, -128, next() | 0]); return s === 1 ? le(v & 255, 1) : s === 2 ? le(v & 65535, 2) : le(v, 4); };
const opts = (s, more) => ({ s, byte: s === 1, ...more });

// Each returns { bytes, does: flags it defines, spoils: flags it leaves undefined }. `bad`: flags undefined just now.
const KINDS = {
  alu() { const s = size(), k = upTo(8), carry = k === 2 || k === 3, way = upTo(3); return { needs: carry ? C : 0, does: ALL, bytes: way === 0 ? enc([sized(k * 8, s)], reg(), place(), opts(s)) : way === 1 ? enc([sized(k * 8 + 2, s)], reg(), place(), opts(s)) : enc([sized(0x80, s)], k, place(), opts(s, { imm: imms(s) })) }; },
  short() { const s = pick([2, 4, 8]), k = upTo(8); return { needs: k === 2 || k === 3 ? C : 0, does: ALL, bytes: enc([0x83], k, place(), opts(s, { imm: [upTo(256)] })) }; },
  high() { const k = upTo(8); return { needs: k === 2 || k === 3 ? C : 0, does: ALL, bytes: enc([k * 8], 4 + upTo(4), upTo(8), { byte: true, old: true }) }; },
  test() { const s = size(); return { does: ALL, bytes: upTo(2) ? enc([sized(0x84, s)], reg(), place(), opts(s)) : enc([sized(0xf6, s)], 0, place(), opts(s, { imm: imms(s) })) }; },
  mov() { const s = size(); return { bytes: pick([() => enc([sized(0x88, s)], reg(), place(), opts(s)), () => enc([sized(0x8a, s)], reg(), place(), opts(s)), () => enc([sized(0xc6, s)], 0, place(), opts(s, { imm: imms(s) }))])() }; },
  extend() { const s = pick([2, 4, 8]), op = pick([0xb6, 0xb7, 0xbe, 0xbf]); return { bytes: s === 8 && !upTo(3) ? enc([0x63], reg(), place(), { s }) : enc([0x0f, op], reg(), place(), opts(s, { byte: !(op & 1) })) }; },
  lea() { const s = pick([4, 8]); return { bytes: [...(upTo(4) ? [] : [0x67]), ...enc([0x8d], reg(), { b: reg(), x: reg(), s: upTo(4), d: (next() | 0) >> upTo(32) }, { s })] }; },
  narrow() { return { bytes: [0x67, ...enc([0x8b], reg(), mem(), { s: pick([4, 8]) })] }; }, // addresses of 32 bits
  one() { const s = size(), k = upTo(2); return { does: ALL & ~C, bytes: enc([sized(0xfe, s)], k, place(), opts(s)) }; },
  flip() { const s = size(), k = 2 + upTo(2); return { does: k === 3 ? ALL : 0, bytes: enc([sized(0xf6, s)], k, place(), opts(s)) }; },
  shift() {
    const s = size(), bits = s * 8, k = pick([0, 1, 4, 5, 7]), by = 1 + upTo(s === 8 ? 63 : 31), turn = k < 2, late = by > bits || (by === bits && s < 4);
    const where = place();
    if (!upTo(3)) return { bytes: enc([sized(0xd2, s)], k, where, opts(s)), spoils: turn ? C | O : s < 4 ? C | O : O }; // by cl: with zero nothing changes
    return { bytes: enc([sized(0xc0, s)], k, where, opts(s, { imm: [by] })), does: turn ? C | (by === 1 ? O : 0) : P | Z | S | C | (by === 1 ? O : 0), spoils: (by === 1 ? 0 : O) | (late && !turn && k !== 7 ? C : 0) };
  },
  through() { // rotates that take the carry flag along
    const s = size(), k = 2 + upTo(2), where = place(), way = upTo(3), by = 1 + upTo(s === 8 ? 63 : 31);
    if (way === 0) return { needs: C, bytes: enc([sized(0xd2, s)], k, where, opts(s)), spoils: O }; // by cl
    return way === 1 ? { needs: C, does: C | O, bytes: enc([sized(0xd0, s)], k, where, opts(s)) } : { needs: C, does: C | (by === 1 ? O : 0), spoils: by === 1 ? 0 : O, bytes: enc([sized(0xc0, s)], k, where, opts(s, { imm: [by] })) };
  },
  double() { const s = pick([4, 8]), by = 1 + upTo(s * 8 - 1); if (!upTo(3)) return { bytes: enc([0x0f, pick([0xa5, 0xad])], reg(), place(), { s }), spoils: O }; return { bytes: enc([0x0f, pick([0xa4, 0xac])], reg(), place(), { s, imm: [by] }), does: P | Z | S | C | (by === 1 ? O : 0), spoils: by === 1 ? 0 : O }; },
  times() { const s = pick([2, 4, 8]), way = upTo(3); return { does: C | O, spoils: P | Z | S, bytes: way === 0 ? enc([0x0f, 0xaf], reg(), place(), { s }) : way === 1 ? enc([0x6b], reg(), place(), { s, imm: [upTo(256)] }) : enc([0x69], reg(), place(), { s, imm: imms(s) }) }; },
  product() { const s = size(); return { does: C | O, spoils: P | Z | S, bytes: enc([sized(0xf6, s)], 4 + upTo(2), place(), opts(s)) }; },
  divide() { // set up so that it can never fail
    const s = pick([4, 8]), by = pick([3, 5, 6, 7, 8, 9]), one = enc([0x83], 1, by, { s, imm: [1] });
    return { spoils: ALL, bytes: pick([
      () => [...enc([0x33], 2, 2), ...one, ...enc([0xf7], 6, by, { s })],
      () => [...enc([0xd1], 5, 0, { s }), ...(s === 8 ? [0x48, 0x99] : [0x99]), ...one, ...enc([0xf7], 7, by, { s })],
      () => [0xba, 5, 0, 0, 0, ...enc([0x0f, 0xba], 5, by, { s, imm: [s * 8 - 1] }), ...enc([0xf7], 6, by, { s })],
    ])() };
  },
  sign() { return { bytes: pick([[0x99], [0x48, 0x99], [0x66, 0x99], [0x98], [0x48, 0x98], [0x66, 0x98]]) }; },
  find() { const s = pick([2, 4, 8]); return upTo(3) ? { bytes: enc([0x0f, pick([0xbc, 0xbd])], reg(), place(), { s }), does: Z, spoils: C | P | S | O } : { bytes: enc([0x0f, 0xb8], reg(), place(), { s, p: 0xf3 }), does: ALL }; },
  bit() { const s = pick([4, 8]), k = upTo(4); return { does: C, spoils: P | S | O, bytes: upTo(2) ? enc([0x0f, 0xba], 4 + k, place(), { s, imm: [upTo(s * 8)] }) : enc([0x0f, 0xa3 + k * 8], reg(), reg(), { s }) }; },
  swap() { const s = size(), r = reg(); return pick([() => ({ bytes: enc([sized(0x86, s)], r, place(), opts(s)) }), () => ({ bytes: enc([0x0f, sized(0xc0, s)], r, place(), opts(s)), does: ALL }), () => ({ bytes: enc([0x0f, sized(0xb0, s)], r, place(), opts(s)), does: ALL }), () => ({ bytes: [upTo(2) ? 0x48 | (r > 7 ? 1 : 0) : 0x40 | (r > 7 ? 1 : 0), 0x0f, 0xc8 | (r & 7)] })])(); },
  when(bad) { const cc = upTo(16); return { needs: flagsOf(cc), bytes: upTo(2) ? enc([0x0f, 0x90 + cc], 0, place(), { byte: true }) : enc([0x0f, 0x40 + cc], reg(), place(), { s: pick([2, 4, 8]) }) }; },
  both() { const s = pick([4, 8]); return { does: Z, bytes: enc([0x0f, 0xc7], 1, at(15, upTo(15) * 16), { s }) }; }, // cmpxchg8b and 16b, which leave the other flags alone
  stack() { const a = reg(), b = reg(); return { bytes: [...(a > 7 ? [0x41] : []), 0x50 | (a & 7), ...(b > 7 ? [0x41] : []), 0x58 | (b & 7)] }; },
  // xmm registers. Memory for whole registers is lined up, as the processor asks.
  float() { const p = pick([0xf3, 0xf2, 0x66, 0]), op = pick([0x51, 0x58, 0x59, 0x5c, 0x5d, 0x5e, 0x5f]); return { bytes: vec(op, p) }; },
  logic() { return { bytes: vec(pick([0x54, 0x55, 0x56, 0x57]), pick([0, 0x66])) }; },
  carry() { const p = pick([0xf3, 0xf2, 0x66, 0]); return { bytes: pick([() => vec(0x10, p), () => vec(0x11, p), () => vec(0x28, pick([0, 0x66])), () => vec(0x6f, 0x66), () => vec(0x7e, 0xf3), () => vec(0xd6, 0x66)])() }; },
  between() { const s = pick([4, 8]); return { bytes: pick([() => enc([0x0f, 0x6e], xmm(), place(), { s, p: 0x66 }), () => enc([0x0f, 0x7e], xmm(), place(), { s, p: 0x66 }), () => enc([0x0f, 0x2a], xmm(), place(), { s, p: pick([0xf2, 0xf3]) }), () => enc([0x0f, pick([0x2c, 0x2d])], reg(), xmm(), { s, p: pick([0xf2, 0xf3]) }), () => enc([0x0f, 0x50], reg(), xmm(), { p: pick([0, 0x66]) }), () => enc([0x0f, 0xd7], reg(), xmm(), { p: 0x66 })])() }; },
  compare() { return upTo(2) ? { bytes: enc([0x0f, pick([0x2e, 0x2f])], xmm(), xmm(), { p: pick([0, 0x66]) }), does: ALL } : { bytes: [...vec(0xc2, pick([0xf3, 0xf2, 0x66, 0]), false), upTo(8)] }; },
  convert() { return { bytes: vec(...pick([[0x5a, 0xf3], [0x5a, 0xf2], [0x5a, 0x66], [0x5a, 0], [0x5b, 0], [0x5b, 0x66], [0x5b, 0xf3], [0xe6, 0xf3], [0xe6, 0x66], [0xe6, 0xf2]]), false) }; },
  packed() { return { bytes: vec(pick([0x60, 0x61, 0x62, 0x6c, 0x68, 0x69, 0x6a, 0x6d, 0x63, 0x67, 0x6b, 0x64, 0x65, 0x66, 0x74, 0x75, 0x76, 0xd4, 0xfc, 0xfd, 0xfe, 0xf8, 0xf9, 0xfa, 0xfb, 0xd5, 0xda, 0xde, 0xea, 0xee, 0xf4, 0xf5, 0xdb, 0xdf, 0xeb, 0xef, 0xd1, 0xd2, 0xd3, 0xe1, 0xe2, 0xf1, 0xf2, 0xf3,
    0xe0, 0xe3, 0xd8, 0xd9, 0xdc, 0xdd, 0xe8, 0xe9, 0xec, 0xed, 0xe4, 0xe5]), 0x66) }; },
  shuffle() { return { bytes: pick([() => [...vec(0x70, 0x66, false), upTo(256)], () => [...vec(0x70, pick([0xf2, 0xf3]), false), upTo(256)], () => vec(0x12, 0xf2, false), () => enc([0x0f, 0xc4], xmm(), upTo(3) ? reg() : at(15, upTo(100) * 2), { p: 0x66, imm: [upTo(8)] }), () => enc([0x0f, 0xc5], reg(), xmm(), { p: 0x66, imm: [upTo(8)] }), () => [...vec(0xc6, 0, false), upTo(256)], () => [...vec(0xc6, 0x66, false), upTo(4)], () => vec(0x14, pick([0, 0x66])), () => vec(0x15, pick([0, 0x66])), () => vec(0x12, 0, false), () => vec(0x16, 0, false), () => half()])() }; },
  more() { // SSE3 to SSE4.2
    const v = (op, tail = [], memory = !upTo(3)) => enc([0x0f, ...op], xmm(), memory ? at(15, upTo(13) * 16) : xmm(), { p: 0x66, imm: tail });
    return pick([
      () => ({ bytes: v([0x38, pick([0x00, 0x01, 0x02, 0x04, 0x05, 0x06, 0x08, 0x09, 0x0a, 0x0b, 0x10, 0x14, 0x15, 0x1c, 0x1d, 0x1e, 0x28, 0x29, 0x2b, 0x37, 0x38, 0x39, 0x3a, 0x3b, 0x3c, 0x3d, 0x3e, 0x3f, 0x40])]) }),
      () => ({ bytes: v([0x38, pick([0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x30, 0x31, 0x32, 0x33, 0x34, 0x35])]) }),
      () => ({ bytes: v([0x38, 0x17]), does: ALL }),
      () => ({ bytes: v([0x3a, pick([0x08, 0x09, 0x0a, 0x0b])], [upTo(8)]) }),
      () => ({ bytes: v([0x3a, pick([0x0c, 0x0d, 0x0e, 0x40, 0x41])], [upTo(256)]) }),
      () => ({ bytes: v([0x3a, 0x0f], [upTo(36)]) }),
      () => ({ bytes: v([0x3a, 0x21], [upTo(256)]) }),
      () => ({ bytes: enc([0x0f, 0x3a, pick([0x14, 0x15, 0x16, 0x17])], xmm(), upTo(2) ? reg() : at(15, upTo(200)), { p: 0x66, s: pick([4, 8]), imm: [upTo(16)] }) }),
      () => ({ bytes: enc([0x0f, 0x3a, pick([0x20, 0x22])], xmm(), upTo(2) ? reg() : at(15, upTo(200)), { p: 0x66, s: pick([4, 8]), imm: [upTo(16)] }) }),
      () => ({ bytes: v([0x3a, pick([0x61, 0x63])], [upTo(128)]), does: ALL }),
      () => ({ bytes: v([0xf6]) }),
      () => ({ bytes: vec(pick([0x7c, 0x7d, 0xd0]), pick([0x66, 0xf2])) }),
      () => ({ bytes: vec(pick([0x12, 0x16]), 0xf3) }),
      () => ({ bytes: enc([0x0f, 0x38, 0xf0], reg(), place(), { p: 0xf2, s: pick([4, 8]), byte: true }) }),
      () => ({ bytes: enc([0x0f, 0x38, 0xf1], reg(), place(), { p: 0xf2, s: pick([4, 8]) }) }),
    ])();
  },
  strings() { // cmps, scas, lods; afterwards the addresses go, because they differ between the two
    const s = size(), way = upTo(4), n = upTo(7), from = upTo(12) * 8, op = way === 3 ? 0xac : way ? 0xa6 : 0xae, rep = way === 3 ? 0 : pick([0, 0xf2, 0xf3]);
    const clean = (r) => (upTo(2) ? enc([0x8d], r, at(15, upTo(99)), { s: 8 }) && enc([0xc7], 0, r, { s: 4, imm: [upTo(256), 0, 0, 0] }) : enc([0x2b], r, 15, { s: 8 })), after = [clean(7), clean(6)];
    return { does: ALL * (after.some((x) => x[1] === 0x2b) || (way !== 3 && (!rep || n > 0)) ? 1 : 0), bytes: [
      ...enc([0x8d], 7, at(15, from), { s: 8 }), ...enc([0x8d], 6, at(15, upTo(2) ? from : upTo(12) * 8), { s: 8 }), ...enc([0xc7], 0, 1, { s: 4, imm: [n, 0, 0, 0] }),
      ...(rep ? [rep] : []), ...(s === 2 ? [0x66] : s === 8 ? [0x48] : []), op + (s > 1 ? 1 : 0), ...after.flat()] };
  },
  // The stack pointer goes up and down in every way there is and comes back. L: how far it is from where it was; has: the places with something
  // in them; h: a register that remembers an earlier place. An address may not stay anywhere, because the two sides have different stacks.
  pile() {
    const out = [], has = new Set(), odd = !upTo(3); let L = 0, h = -1, H = 0, f = 0; // f: the flags are 0: as before, 1: known, 2: different on the two sides
    const add = (...parts) => { for (const b of parts) out.push(...b); }, other = (...not) => { let r; do r = reg(); while (r === h || not.includes(r)); return r; }, spot = () => at(4, pick([...has]) - L);
    const small = (k) => (upTo(2) ? [0x6a, k & 255] : [0x68, ...le(k, 4)]), level = (n) => { L = n; for (const a of has) if (a < n) has.delete(a); };
    const go = (n) => { const d = n - L; if (upTo(3)) { add(d < 128 && d >= -128 && upTo(2) ? enc([0x83], 0, 4, { s: 8, imm: [d & 255] }) : upTo(2) ? enc([0x81], 0, 4, { s: 8, imm: le(d, 4) }) : enc([0x81], 5, 4, { s: 8, imm: le(-d, 4) })); f = 2; } else add(enc([0x8d], 4, at(4, d), { s: 8 })); level(n); };
    const back = () => { const d = upTo(2) * 8; add(upTo(3) ? enc([0x8b], 4, h, { s: 8 }) : enc([0x8d], 4, at(h, 0), { s: 8 }), known(h)); level(H); h = -1; if (d && L < 0) go(L + d); };
    for (let n = 2 + upTo(7); n; n--) {
      const way = odd && !upTo(3) ? (h < 0 ? 10 : 11) : upTo(14), r = other(), q = other(r);
      if (way < 3) { add(pick([() => push(r), () => small(pick([-1, 5, 77])), () => enc([0xff], 6, at(15, upTo(26) * 8)), () => (has.size ? enc([0xff], 6, spot()) : push(q))])()); L -= 8; has.add(L); }
      else if (way < 5) {
        if (L >= 0 || !has.has(L)) continue; has.delete(L); L += 8; const to = 8 * upTo(4);
        add(pick([() => pop(r), () => pop(r), () => enc([0x8f], 0, at(15, upTo(26) * 8)), () => { has.add(to); return enc([0x8f], 0, at(4, to - L)); }])());
      } else if (way === 5) go(Math.min(0, L + 8 * (upTo(9) - 5)));
      else if (way === 6) { const a = L + 8 * upTo(Math.floor((0x20 - L) / 8)); if (a + 8 < 0x20 && upTo(2)) { add(enc([0x0f, 0x11], xmm(), at(4, a - L))); has.add(a + 8); } else if (upTo(3)) add(put(at(4, a - L), r)); else { const k = upTo(8); add(enc([0xc7], 0, q, { s: 4, imm: [k, 0, 0, 0] }), put({ b: 4, x: q, s: 3, d: a - L - k * 8 }, r)); } has.add(a); }
      else if (way === 7 && has.size) { const s = size(), k = pick([0, 1, 4, 5, 6, 7]); add(enc([sized(k * 8 + (upTo(2) ? 2 : 0), s)], r, spot(), opts(s))); f = 1; }
      else if (way === 8) { const s = size(), a = enc([sized(0x8a, s)], q, 4, opts(s)); if (upTo(2)) add(s === 8 && upTo(2) ? [0x54, ...pop(q)] : a); else { if (s < 8) continue; add(enc([0x8d], q, { b: 4, x: upTo(2) ? 14 : -1, s: upTo(4), d: upTo(300) - 99 }, { s })); } add(enc([sized(pick([0x2a, 0x3a]), s)], q, 4, opts(s))); f = 1; if (out.at(-2) >> 1 === 0x1d) add(known(q)); }
      else if (way === 9) { const a = 8 * upTo(4); add(enc([0x8d], q, at(4, a - L + 40), { s: 8 }), put(at(q, -40), r), upTo(2) ? mov(r, at(4, a - L)) : [], known(q)); has.add(a); }
      else if (way === 10 && h < 0) { h = q; H = L; add(enc([0x8b], h, 4, { s: 8 })); }
      else if (way === 11 && h >= 0 && odd) { pick([ // where the layer cannot know any more where the pointer is
        () => { add(enc([0x83], 4, 4, { s: 8, imm: [0xf0] })); L = Math.floor(L / 16) * 16; f = 2; },
        () => { const k = 8 * upTo(9); add(enc([0xc7], 0, r, { s: 4, imm: le(k, 4) }), enc([0x2b], 4, r, { s: 8 })); L -= k; f = 2; },
        () => { const k = upTo(6); add(enc([0xc7], 0, r, { s: 4, imm: [k, 0, 0, 0] }), enc([0x8d], 4, { b: 4, x: r, s: 3, d: -48 }, { s: 8 })); L += 8 * k - 48; if (L > 0) back(); else level(L); },
        () => { const d = 8 * upTo(5) - 16; add(enc([0x8d], r, at(4, d), { s: 8 }), push(r), [0x5c], known(r)); L += d; if (L > 0) back(); else level(L); }, // pop rsp
        () => { add(enc([0x87], h, 4, { s: 8 })); const l = L; level(H); H = l; if (L > 0) back(); },
        () => { if (f !== 1) return; const one = push(r); add([0x70 | upTo(16), one.length], one); back(); },
      ])(); if (has.size) { const to = other(); add(mov(to, spot())); } }
      else if (way === 12 && h >= 0) back();
      else if (way === 13 && f === 1) { // two ways that come to the same place
        const one = push(r), two = upTo(2) ? small(9) : [...enc([0x8d], 4, at(4, -8), { s: 8 }), ...put(at(4, 0), q)]; add([0x70 | upTo(16), one.length + 2], one, [0xeb, two.length], two); L -= 8; has.add(L);
      }
    }
    if (h >= 0) { if (upTo(2)) back(); else add(known(h)); } while (L < 0 && has.has(L) && upTo(4)) { add(pop(reg())); L += 8; } if (L) go(0);
    return { does: f === 1 ? ALL : 0, spoils: f === 2 ? ALL : 0, bytes: out.length ? out : [0x90] };
  },
  flags() { // taken off the stack, changed and put back; what this layer does not keep is masked out
    const r = pick([0, 1, 2, 3, 6, 7]), mask = [0xc5, 0x08, 0, 0];
    return { needs: ALL, does: ALL, bytes: [0x9c, 0x58 + r, ...enc([0x81], 4, r, { s: 4, imm: mask }), ...enc([0x81], 6, r, { s: 4, imm: [upTo(256) & 0xc5, upTo(2) * 8, 0, 0] }), 0x50 + r, 0x9d] };
  },
  hop() { // a jump over a few instructions, so that floats have to get from one block to the next
    const inside = Array.from({ length: 1 + upTo(3) }, () => KINDS[pick(['float', 'carry', 'logic', 'more', 'between', 'convert'])]()).filter((k) => !k.does && !k.spoils).flatMap((k) => k.bytes), cc = upTo(16);
    return { needs: flagsOf(cc), bytes: inside.length < 120 ? [0x70 + cc, inside.length, ...inside] : [0x90] };
  },
  slide() { const [op, k] = pick([[0x71, 2], [0x71, 4], [0x71, 6], [0x72, 2], [0x72, 4], [0x72, 6], [0x73, 2], [0x73, 6], [0x73, 3], [0x73, 7]]); return { bytes: enc([0x0f, op], k, xmm(), { p: 0x66, imm: [upTo(70)] }) }; },
};
const vec = (op, p, memory = true) => enc([0x0f, op], xmm(), memory && !upTo(3) ? at(15, upTo(13) * 16) : xmm(), { p });
const half = () => enc([0x0f, pick([0x12, 0x13, 0x16, 0x17])], xmm(), at(15, upTo(26) * 8), { p: pick([0, 0x66]) });

function body(length) {
  const list = [];
  let bad = ALL; // nothing has set the flags yet
  while (list.length < length) {
    const name = pick(Object.keys(KINDS)), k = KINDS[name](bad);
    if ((k.needs ?? 0) & bad) continue;
    bad = ((bad & ~(k.does ?? 0)) | (k.spoils ?? 0)) & ALL;
    list.push({ name, bytes: k.bytes, bad });
  }
  return list;
}

// ---- one test as a proper Windows function: void f(State*). State: 16 registers, 16 xmm registers, 5 flags, 256 bytes.
const SAVED = [3, 5, 6, 7, 12, 13, 14, 15], FRAME = 0x108, XMM = 0x80, FLAGS = 0x180, MEMORY = 0x200;
const push = (r) => [...(r > 7 ? [0x41] : []), 0x50 | (r & 7)], pop = (r) => [...(r > 7 ? [0x41] : []), 0x58 | (r & 7)];
const mov = (r, m) => enc([0x8b], r, m, { s: 8 }), put = (m, r) => enc([0x89], r, m, { s: 8 });
function wrap(list, before = false) {
  const out = [];
  for (const r of SAVED) out.push(...push(r));
  out.push(...enc([0x81], 5, 4, { s: 8, imm: le(FRAME, 4) }), ...put(at(4, 0x20), 1));
  for (let x = 6; x < 16; x++) out.push(...enc([0x0f, 0x29], x, at(4, 0x40 + (x - 6) * 16)));
  for (let x = 0; x < 16; x++) out.push(...enc([0x0f, 0x10], x, at(1, XMM + x * 16)));
  for (let r = 0; r < 16; r++) if (r !== 4 && r !== 1) out.push(...mov(r, at(1, r * 8)));
  out.push(...mov(1, at(1, 8)));
  if (before) return out.length;
  for (const i of list) out.push(...i.bytes);
  [0x90, 0x92, 0x94, 0x98, 0x9a].forEach((op, k) => out.push(...enc([0x0f, op], 0, at(4, 0x28 + k)))); // o c z s p
  out.push(...put(at(4, 0x30), 0), ...mov(0, at(4, 0x20)));
  for (let r = 1; r < 16; r++) if (r !== 4) out.push(...put(at(0, r * 8), r));
  out.push(...mov(1, at(4, 0x30)), ...put(at(0, 0), 1), ...mov(1, at(4, 0x28)), ...put(at(0, FLAGS), 1));
  for (let x = 0; x < 16; x++) out.push(...enc([0x0f, 0x11], x, at(0, XMM + x * 16)));
  for (let x = 6; x < 16; x++) out.push(...enc([0x0f, 0x28], x, at(4, 0x40 + (x - 6) * 16)));
  out.push(...enc([0x81], 0, 4, { s: 8, imm: le(FRAME, 4) }));
  for (const r of [...SAVED].reverse()) out.push(...pop(r));
  return [...out, 0xc3];
}
const TAIL = wrap([]).length - wrap([], true); // how much of it comes after the test's own code

const WHOLE = [0n, 1n, -1n, 2n, 0x7fn, 0x80n, 0xffn, 0x7fffn, 0x8000n, 0x7fffffffn, 0x80000000n, 0xffffffffn, 0x7fffffffffffffffn, -0x8000000000000000n];
const number = () => (upTo(3) ? BigInt.asIntN(64, (BigInt(next()) << 32n) | BigInt(next())) >> BigInt(upTo(64)) : pick(WHOLE));
const real = () => pick([0, -0, 1, -1, 0.5, 1.5, 2.5, -2.5, 1e-40, 3e9, -3e9, (next() / 4294967296 - 0.5) * 2 ** upTo(40)]);
function start(view, state) {
  for (let r = 0; r < 16; r++) view.setBigInt64(state + r * 8, number(), true);
  view.setBigInt64(state + 14 * 8, BigInt(upTo(16)), true);
  view.setBigInt64(state + 15 * 8, BigInt(BASE + state + MEMORY), true);
  for (const from of [...Array.from({ length: 16 }, (_, x) => state + XMM + x * 16), ...Array.from({ length: 16 }, (_, k) => state + MEMORY + k * 16)]) {
    const kind = upTo(3);
    if (kind === 0) for (let k = 0; k < 4; k++) view.setFloat32(from + k * 4, real(), true); else for (let k = 0; k < 2; k++) if (kind === 1) view.setFloat64(from + k * 8, real(), true); else view.setBigInt64(from + k * 8, number(), true);
  }
}

function run(tests, states) {
  const image = new Uint8Array(SIZE), view = new DataView(image.buffer), drivers = [];
  let at_ = CODE;
  tests.forEach((list, n) => {
    const code = wrap(list), a = CODE + n * ROOM;
    if (code.length > ROOM) throw new Error('test too long');
    image.set(code, a); image.set(states[n], STATE + n * EACH); at_ = a + ROOM;
  });
  for (let n = 0; n < tests.length; n += GROUP) { // calls a group of tests, so that calls are tested too
    const code = [0x48, 0x83, 0xec, 0x28];
    drivers.push(BASE + at_);
    for (let k = n; k < Math.min(n + GROUP, tests.length); k++) { code.push(0xb9, ...le(BASE + STATE + k * EACH, 4)); code.push(0xe8, ...le(CODE + k * ROOM - (at_ + code.length + 5), 4)); }
    image.set([...code, 0x48, 0x83, 0xc4, 0x28, 0xc3], at_); at_ += ROOM;
  }
  view.setUint32(0, drivers.length, true); drivers.forEach((d, k) => view.setUint32(4 + k * 4, d, true));
  return both(image, drivers, GROUP + 1, !!upTo(2));
}
// The memory afterwards: [real processor, layer]. usual: the layer is told that this is a program's own code, which keeps to Windows' rules.
function both(image, drivers, together, usual) {
  const [input, output] = ['in', 'out'].map((x) => here(`../bench/out/prove-${x}-${process.pid}.bin`)); // several runs may go on at once
  fs.writeFileSync(input, image); execFileSync(here('../bench/out/prove.exe'), [input, output]);
  const real_ = new Uint8Array(fs.readFileSync(output)); fs.rmSync(input); fs.rmSync(output);
  const m = new Machine({ megabytes: 96, together });
  m.bytes.set(image, BASE); if (usual) m.images.push(m.image = { base: BASE, low: BASE + CODE, high: BASE + SIZE });
  for (const d of drivers) m.call(d);
  return [real_, m.bytes.slice(BASE, BASE + SIZE)];
}
const NAMES = ['rax', 'rcx', 'rdx', 'rbx', 'rsp', 'rbp', 'rsi', 'rdi', 'r8', 'r9', 'r10', 'r11', 'r12', 'r13', 'r14', 'r15'];
function differences(real_, layer, n, bad) {
  const a = new DataView(real_.buffer, real_.byteOffset + STATE + n * EACH, EACH), b = new DataView(layer.buffer, layer.byteOffset + STATE + n * EACH, EACH), out = [];
  const hex = (v, p) => '0x' + v.getBigUint64(p, true).toString(16);
  for (let r = 0; r < 16; r++) if (hex(a, r * 8) !== hex(b, r * 8)) out.push(`${NAMES[r]}: real ${hex(a, r * 8)}, layer ${hex(b, r * 8)}`);
  for (let p = XMM; p < EACH; p += 8) if ((p < FLAGS || p >= MEMORY) && hex(a, p) !== hex(b, p)) {
    if (isNaN(a.getFloat64(p, true)) && isNaN(b.getFloat64(p, true))) continue; // which "not a number" it is, is not promised
    if ([0, 4].every((k) => a.getUint32(p + k, true) === b.getUint32(p + k, true) || (isNaN(a.getFloat32(p + k, true)) && isNaN(b.getFloat32(p + k, true))))) continue;
    out.push(`${p < FLAGS ? `xmm${(p - XMM) >> 4} ${p & 8 ? 'high' : 'low'}` : `memory +${p - MEMORY}`}: real ${hex(a, p)}, layer ${hex(b, p)}`);
  }
  [[O, 'overflow'], [C, 'carry'], [Z, 'zero'], [S, 'sign'], [P, 'parity']].forEach(([f, name], k) => { if (!(bad & f) && a.getUint8(FLAGS + k) !== b.getUint8(FLAGS + k)) out.push(`${name} flag: real ${a.getUint8(FLAGS + k)}, layer ${b.getUint8(FLAGS + k)}`); });
  return out;
}

const count = Number(process.argv[2] ?? 3000), many = Math.min(3000, Math.floor((CODE - STATE) / EACH)), wrong = new Map();
let done = 0, failed = 0;
while (done < count) {
  const n = Math.min(many, count - done), tests = Array.from({ length: n }, () => body(1 + upTo(12)));
  const states = tests.map(() => { const s = new Uint8Array(EACH); start(new DataView(s.buffer), 0); return s; });
  // r15 must point at the test's own memory, wherever the test ends up
  const aim = (list) => list.forEach((s, k) => new DataView(s.buffer).setBigInt64(15 * 8, BigInt(BASE + STATE + k * EACH + MEMORY), true));
  aim(states);
  const [real_, layer] = run(tests, states);
  for (let k = 0; k < n; k++) {
    if (!differences(real_, layer, k, tests[k].at(-1).bad).length) continue;
    failed++;
    if (wrong.size >= 12) continue;
    // Which instruction is to blame: the same test again, cut off after 1, 2, 3... instructions.
    const cuts = tests[k].map((_, j) => tests[k].slice(0, j + 1)), same = cuts.map(() => states[k].slice()); aim(same);
    const [r2, l2] = run(cuts, same), j = cuts.findIndex((c, q) => differences(r2, l2, q, c.at(-1).bad).length), i = tests[k][Math.max(j, 0)];
    if (!wrong.has(i.name)) wrong.set(i.name, `${i.name}: ${tests[k].slice(0, j < 0 ? undefined : j + 1).map((q) => `${q.name} ${q.bytes.map((b) => b.toString(16).padStart(2, '0')).join('')}`).join(' | ')}\n    ${(j < 0 ? ['only together with what follows'] : differences(r2, l2, j, i.bad)).slice(0, 4).join('\n    ')}`);
  }
  done += n;
  console.log(`${done} tests, ${failed} different`);
}
for (const text of wrong.values()) console.log(text);

// ---- Several functions that call one another. What the layer leaves out around a call depends on what both sides do, so here they do
// everything code does: keep to Windows' rules or not, hand registers on, end in a jump, come back through a register, call through
// pointers. A `neat` one keeps to the rules and can be reached through a pointer; a `near` one hands back what it must but looks at
// any register its caller happens to have; a `wild` one changes whatever it likes, as code written by hand does. A `winding` one keeps to the
// rules as a whole, but gets from piece to piece by putting an address on the stack and returning to it, as 1.10's scrambled code does.
const PART = 0x500, WHOLE_ROOM = 0x3000, PLAIN = ['alu', 'short', 'test', 'mov', 'extend', 'lea', 'one', 'flip', 'times', 'find', 'when', 'float', 'logic', 'carry', 'compare', 'convert', 'packed', 'shuffle', 'slide', 'between'];
const some = (list, n) => { const from = [...list], out = []; while (out.length < n && from.length) out.push(...from.splice(upTo(from.length), 1)); return out; };
class Part {
  constructor(a) { this.a = a; this.out = []; }
  get pc() { return this.a + this.out.length; }
  add(...bytes) { for (const b of bytes) this.out.push(...b); return this; }
  far(op, to) { this.out.push(...op, ...le(to - (this.pc + op.length + 4), 4)); return this; } // an address counted from the next instruction
}
// What one function may expect of another when it looks at more than it was given. The layer passes on a preserved register (rbx and so on)
// that its caller has set itself, also to a function it has not seen yet; one that comes from further up only to a function it has
// seen and that ends as usual. A `wild` one ends in an unusual way, and then everything is exact.
const may = (self, f, family) => f.kind === 'neat' || self.every || self.kind === 'wild' || (family.known && f.kind === 'near' && !f.odd && self.kind === 'near');
// Code in the middle of a function. has: the registers whose content is the same on both sides, xmm registers from 16 on. slots: free places on the stack.
function middle(p, has, slots, family, self, length, deep = 0) {
  let bad = ALL; const all = () => [...FREE.filter((r) => r !== self.frame), ...self.wide.map((x) => x + 16)], full = () => all().every((r) => has.has(r));
  const fill = () => { for (const r of all()) if (!has.has(r)) { p.add(r > 15 ? enc([0x0f, 0x10], r - 16, at(15, upTo(26) * 8)) : upTo(2) ? known(r) : mov(r, at(15, upTo(26) * 8))); has.add(r); } };
  for (let n = 0; n < length; n++) {
    USE = FREE.filter((r) => r !== self.frame && has.has(r)); WIDE = self.wide.filter((x) => has.has(x + 16)); if (!WIDE.length || USE.length < 3) fill();
    const way = upTo(12);
    if (way < 6) {
      const names = full() && self.frame === undefined && self.wide.length === 16 ? Object.keys(KINDS) : PLAIN, k = KINDS[pick(names)](bad); if ((k.needs ?? 0) & bad) continue;
      bad = ((bad & ~(k.does ?? 0)) | (k.spoils ?? 0)) & ALL; p.add(k.bytes);
    } else if (way === 6) { // a place on the stack, directly or through a pointer
      const s = pick(slots), r = pick(USE), q = pick(USE);
      if (upTo(2)) p.add(put(at(4, s), r), upTo(2) ? mov(q, at(4, s)) : enc([0x03], q, at(4, s), { s: 8 })), bad = ALL;
      else if (r !== q) p.add(enc([0x8d], q, at(4, s), { s: 8 }), put(at(q, 0), r), mov(r, at(4, s)), known(q));
    } else if (way === 7 && deep < 2) { // around a jump, or again and again
      const s = pick(slots), rest = slots.filter((x) => x !== s), again = rest.length && upTo(2), q = new Part(p.a), cc = upTo(16); fill();
      if (!again) { if (flagsOf(cc) & bad) continue; }
      const from = again ? enc([0xc7], 0, at(4, s), { s: 4, imm: le(2 + upTo(3), 4) }) : [0x0f, 0x80 + cc, 0, 0, 0, 0];
      q.a = p.pc + from.length; const inner = new Set(has); middle(q, inner, again ? rest : slots, family, self, 1 + upTo(3), deep + 1);
      for (const r of all()) if (!inner.has(r)) q.add(r > 15 ? enc([0x0f, 0x57], r - 16, r - 16) : known(r));
      if (again) { q.add(enc([0xff], 1, at(4, s), { s: 4 })); q.far([0x0f, 0x85], q.a); } else from.splice(2, 4, ...le(q.out.length, 4));
      p.add(from, q.out); bad = ALL;
    } else if (way === 8) { const r = pick(USE), q = pick(USE); p.add(push(r), push(pick(USE)), pop(q)); if (upTo(2)) p.add(enc([0x83], 0, 4, { s: 8, imm: [8] })), bad = ALL; else p.add(pop(pick(USE))); } // up and down again
    else { // a call
      const to = pick(family.filter((f) => f.n > self.n && may(self, f, family))); if (!to) continue;
      fill(); bad = ALL;
      if (to.kind === 'neat' && upTo(3) === 0) { // through a pointer: afterwards only the answer counts
        const r = pick([0, 0, 10, 11]);
        if (upTo(2)) { p.add(enc([0xc7], 0, r, { s: 4, imm: le(to.a, 4) }), r > 7 ? [0x41, 0xff, 0xd0 | (r & 7)] : [0xff, 0xd0 | r]); } else if (upTo(2)) p.far([0xff, 0x15], to.pointer); else p.add(enc([0xc7], 0, r, { s: 4, imm: le(to.pointer - 8, 4) }), enc([0xff], 2, at(r, 8), {}));
      } else { p.far([0xe8], to.a); if (!to.vague) continue; }
      for (const r of [1, 2, 8, 9, 10, 11, 17, 18, 19, 20, 21]) has.delete(r);
    }
  }
  fill(); return bad;
}
const hop = (p, self) => { if (self.winding && upTo(2)) p.add([0x4c, 0x8d, 0x1d, 3, 0, 0, 0], [0x41, 0x53], [0xc3]); }; // lea r11, [behind this]; push r11; ret
function member(self, family) {
  const p = new Part(self.a), neat = self.kind === 'neat', has = new Set(), home = []; self.winding = neat && !upTo(3); self.odd = self.winding; hop(p, self);
  self.rules = self.kind !== 'wild'; self.wide = [0, 1, 2, 3, 4, 5, 6, 7]; self.every = self.rules && !upTo(3); // every: it puts all of them aside and sets them itself
  if (self.kind !== 'neat') for (const r of [...FREE, ...self.wide.map((x) => x + 16)]) has.add(r); else for (const r of [1, 2, 8, 9, 16, 17, 18, 19]) has.add(r);
  if (self.rules && !upTo(3)) for (const [k, r] of some([3, 6, 7], 1 + upTo(2)).entries()) { home.push([r, 8 + k * 8]); p.add(put(at(4, 8 + k * 8), r)); }
  const free = [3, 5, 6, 7, 12, 13].filter((r) => !home.some(([h]) => h === r)), pushed = !self.rules ? some(free, upTo(2)) : some([...free, 14, 15], self.every ? 8 : 1 + upTo(8));
  if (neat) for (const r of [14, 15]) if (!pushed.includes(r)) pushed.push(r);
  for (const r of pushed) p.add(push(r)); hop(p, self);
  const framed = self.rules && pushed.at(-1) === 5 && family.every((f) => f.n <= self.n || f.kind === 'neat'); // the others would see an address on the stack, which is not the same on both sides
  self.frame = framed ? 5 : undefined; if (framed) p.add(enc([0x8b], 5, 4, { s: 8 }));
  const places = 1 + upTo(4), saves = self.rules, room = 0x28 + places * 8 + (saves ? 40 : 0), size = room + ((8 + pushed.length * 8 + room) % 16), x6 = (0x28 + places * 8 + 15) & ~15;
  p.add(size < 128 && upTo(2) ? enc([0x83], 5, 4, { s: 8, imm: [size] }) : upTo(4) ? enc([0x81], 5, 4, { s: 8, imm: le(size, 4) }) : enc([0x8d], 4, at(4, -size), { s: 8 }));
  if (saves) for (const x of [6, 7]) p.add(enc([0x0f, 0x29], x, at(4, x6 + (x - 6) * 16)));
  const slots = Array.from({ length: places }, (_, k) => 0x28 + k * 8); p.add(enc([0xc7], 0, at(4, 0x20), { s: 8, imm: imms(4) }));
  if (neat) { p.add(enc([0xc7], 0, 15, { s: 4, imm: le(family.data, 4) }), enc([0xc7], 0, 14, { s: 4, imm: [upTo(16), 0, 0, 0] })); }
  if (self.every && !neat) p.add(enc([0xc7], 0, 15, { s: 4, imm: le(family.data, 4) }), enc([0xc7], 0, 14, { s: 4, imm: [upTo(16), 0, 0, 0] }));
  if (self.every) { for (const r of [3, 5, 6, 7, 12, 13]) if (r !== self.frame) { p.add(known(r)); has.add(r); } for (const x of [6, 7]) { p.add(enc([0x0f, 0x10], x, at(15, upTo(26) * 8))); has.add(x + 16); } }
  if (!self.rules) p.add(known(pick([3, 5, 6, 7, 12, 13].filter((r) => !pushed.includes(r))))); // so it never hands back all of them
  const mine = new Set([...pushed, ...home.map(([r]) => r)]), usable = FREE; if (self.rules) FREE = FREE.filter((r) => mine.has(r) || ![3, 5, 6, 7, 12, 13].includes(r));
  if (upTo(2)) { p.add(mov(pick([0, 10, 11]), at(4, size + pushed.length * 8 + 0x28))); if (neat) for (const r of [0, 10, 11]) p.add(known(r)); } // the fifth thing it was given
  hop(p, self); middle(p, has, slots, family, self, 2 + upTo(9)); FREE = usable; hop(p, self);
  // The end. `back`: a register that was free anyway
  const last = family.filter((f) => f.n > self.n && (f.kind === 'neat' || !neat)), way = upTo(8), to = last.length ? pick(last) : null;
  if (saves) for (const x of [6, 7]) p.add(enc([0x0f, 0x28], x, at(4, x6 + (x - 6) * 16)));
  const off = size + pushed.length * 8;
  if (framed && upTo(2)) p.add(upTo(2) && pushed.length === 1 ? [0xc9] : [...enc([0x8b], 4, 5, { s: 8 }), ...pop(5)]), pushed.pop();
  else if (upTo(4)) p.add(enc([0x81], 0, 4, { s: 8, imm: le(size, 4) }));
  else p.add(enc([0x8d], 11, at(4, size), { s: 8 }), enc([0x8b], 4, 11, { s: 8 }), known(11));
  for (const r of pushed.reverse()) p.add(pop(r));
  for (const [r, d] of home) p.add(mov(r, at(4, d))); hop(p, self);
  if (way === 0 && to) p.far([0xe9], to.a), self.vague = to.vague, self.odd ||= to.odd || to.kind === 'wild';
  else if (way === 1 && to?.kind === 'neat') p.far([0xff, 0x25], to.pointer), self.vague = true;
  else if (way === 2 && to?.kind === 'neat' && family.known) p.add(enc([0xc7], 0, 11, { s: 4, imm: le(to.a, 4) }), [0x41, 0xff, 0xe3]), self.vague = to.vague, self.odd = true;
  else if (way === 5 && self.winding && to) p.add(enc([0xc7], 0, 11, { s: 4, imm: le(to.a, 4) }), [0x41, 0x53], [0xc3]), self.vague = to.vague; // on to another one, in an unusual way
  else if (way === 3 && !neat) p.add([0x41, 0x5b], [0x41, 0xff, 0xe3]), self.odd = true; // takes the address off the stack and jumps there
  else if (way === 4 && !neat) p.add([0x41, 0x5a], [0x41, 0x52], [0xc3]);
  else p.add([0xc3]);
  if (off < 0 || p.out.length > PART) throw new Error('part too long: ' + p.out.length); return p.out;
}
// One test: a function as in the tests above, whose code calls the others. `known`: whether the layer sees all of them before it translates one.
function family_(base, data, known) {
  const count = 2 + upTo(6), list = Array.from({ length: count }, (_, n) => ({ n, a: base + 0x800 + n * PART, kind: pick(['neat', 'neat', 'near', 'wild']), pointer: base + WHOLE_ROOM - 128 + n * 8, vague: false })), image = new Uint8Array(WHOLE_ROOM);
  list.known = known; list.data = data;
  for (const f of [...list].reverse()) { image.set(member(f, list), f.a - base); image.set(le(f.a, 8), f.pointer - base); }
  const top = { n: -1, kind: 'top', wide: Array.from({ length: 16 }, (_, x) => x), every: true, rules: false }, p = new Part(base + wrap([]).length - TAIL), has = new Set([...FREE, ...top.wide.map((x) => x + 16)]);
  const bad = middle(p, has, [0x28, 0x30, 0x38], list, top, 3 + upTo(8)), code = wrap([{ bytes: p.out }]); USE = FREE; WIDE = top.wide;
  if (code.length > 0x800) return family_(base, data, known); image.set(code); return { image, bad, kinds: list.map((f) => f.kind).join(' ') };
}
function families(count, usual) {
  const image = new Uint8Array(SIZE), view = new DataView(image.buffer), drivers = [], bad = [], kinds = [], from = CODE + 0x100000, each = 7; let at_ = CODE; const known = !!upTo(3);
  for (let n = 0; n < count; n++) {
    const state = STATE + n * EACH, s = new Uint8Array(EACH); start(new DataView(s.buffer), 0); new DataView(s.buffer).setBigInt64(120, BigInt(BASE + state + MEMORY), true); image.set(s, state);
    const f = family_(BASE + from + n * WHOLE_ROOM, BASE + state + MEMORY, known); image.set(f.image, from + n * WHOLE_ROOM); bad.push(f.bad); kinds.push(f.kinds);
  }
  for (let n = 0; n < count; n += each) {
    const p = new Part(BASE + at_).add([0x48, 0x83, 0xec, 0x28]); drivers.push(p.a);
    for (let k = n; k < Math.min(n + each, count); k++) p.add([0xb9, ...le(BASE + STATE + k * EACH, 4)]).far([0xe8], BASE + from + k * WHOLE_ROOM);
    p.add([0x48, 0x83, 0xc4, 0x28, 0xc3]); image.set(p.out, at_); at_ += (p.out.length + 31) & ~15;
  }
  view.setUint32(0, drivers.length, true); drivers.forEach((d, k) => view.setUint32(4 + k * 4, d, true));
  const [real_, layer] = both(image, drivers, known ? 64 : 1, usual); let wrong_ = 0;
  for (let n = 0; n < count; n++) { const d = differences(real_, layer, n, bad[n]); if (d.length) { wrong_++; if (wrong_ < 4) console.log(`calls, test ${n} (${kinds[n]}; ${known ? 'all known' : 'one by one'}, ${usual ? 'rules' : 'nothing'} taken for granted) at ${(BASE + from + n * WHOLE_ROOM).toString(16)}: ${d.slice(0, 5).join('; ')}`); } }
  return wrong_;
}

{ const n = Math.max(200, Math.min(900, count >> 1)); let wrong_ = 0; for (const usual of [true, true, false]) wrong_ += families(n, usual); failed += wrong_; console.log(`${n * 3} families of functions that call one another, ${wrong_} different`); }

// Whole programs, built twice: optimised and not. The same function must give the same answer.
const programs = ['choices', 'sparse', 'deep', 'arguments', 'pointers', 'numbers', 'floats', 'wide', 'text', 'tails'];
for (const build of ['quick', 'plain']) {
  const dll = here(`../bench/out/${build}.dll`), m = new Machine({ megabytes: 64 }), { names } = m.load(new Uint8Array(fs.readFileSync(dll)));
  for (const name of programs) {
    const want = execFileSync(here('../bench/out/native.exe'), [dll, name, '50', '1'], { encoding: 'utf8' }).split(' ')[0];
    let got; try { got = String(BigInt.asUintN(64, m.call(names[name], 50))); } catch (e) { got = e.message; }
    if (got !== want) { failed++; console.log(`${build} ${name}: real ${want}, layer ${got}`); }
  }
}
console.log(failed ? `${failed} differences` : 'no differences');
process.exit(failed ? 1 : 0);

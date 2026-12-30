// Instructions that programs hardly ever use: the old floating-point unit (x87), MMX, strings that run backwards and a few
// others. translate.mjs does not turn these into WebAssembly. It writes down the registers an instruction looks at, asks
// here, and reads back the ones it changed. That is a hundred times slower than the rest, and it does not matter: what
// matters is that the program goes on.
//
// The old unit counts with 80 bits on a real processor and with 64 here, which is what Windows sets it to for a program.
import { BASE } from './core.mjs';
import { decode } from './decode.mjs';

export const RARE = BASE + 0x400; // 16 registers, then the flags; 16 xmm registers from + 0x100
export const FPU = BASE + 0x600, FPU_SIZE = 0x90; // every thread has its own: 8 numbers, then the four below, then the MMX registers. All zero is how it begins
const FLAGS = RARE + 0x80, XMM = RARE + 0x100, TOP = FPU + 64, CONTROL = FPU + 68, STATUS = FPU + 72, FULL = FPU + 76, MM = FPU + 80;
const C = 1, P = 4, Z = 64, S = 128, O = 2048; // as pushf writes them

const signed = (v, bits) => (bits === 64 ? BigInt.asIntN(64, v) : (v << (32 - bits)) >> (32 - bits));
const clamp = (v, low, high) => (v < low ? low : v > high ? high : v);
const even = (x) => { const f = Math.floor(x), d = x - f; return d < 0.5 ? f : d > 0.5 ? f + 1 : f % 2 === 0 ? f : f + 1; }; // to the nearest whole number, and between two to the even one

export class Rare {
  constructor(machine) { this.m = machine; this.seen = new Map(); }
  forget() { this.seen.clear(); }

  run(pc, down) {
    this.m.look(); // another core may have made the memory larger since this one's turn began, and what is meant can lie in the new part
    const key = down ? -pc : pc; let i = this.seen.get(key);
    if (!i) { if (this.seen.size > 4096) this.seen.clear(); this.seen.set(key, (i = decode(this.m.view, pc, down))); }
    this.v = this.m.view; this[i.what](i);
  }

  // ---- registers and memory
  get(r) { return this.v.getBigUint64(RARE + r * 8, true); }
  set(r, v) { this.v.setBigUint64(RARE + r * 8, BigInt.asUintN(64, BigInt(v)), true); }
  low(r) { return this.v.getUint32(RARE + r * 8, true); }
  address(m) { // the low 32 bits, as everywhere
    let a = Number(BigInt.asUintN(32, BigInt(m.d))); if (m.b >= 0) a += this.low(m.b); if (m.x >= 0) a += this.low(m.x) * 2 ** m.s; return a % 4294967296;
  }
  flags(on, off) { this.v.setUint32(FLAGS, (this.v.getUint32(FLAGS, true) & ~(on | off)) | on, true); }
  number(at, s) { return s === 8 ? this.v.getBigUint64(at, true) : s === 4 ? this.v.getUint32(at, true) : s === 2 ? this.v.getUint16(at, true) : this.v.getUint8(at); }
  put(at, v, s) { if (s === 8) this.v.setBigUint64(at, BigInt.asUintN(64, BigInt(v)), true); else if (s === 4) this.v.setUint32(at, Number(v), true); else if (s === 2) this.v.setUint16(at, Number(v), true); else this.v.setUint8(at, Number(v)); }
  part(r, v, s) { if (s === 8) this.set(r, v); else if (s === 4) this.set(r, BigInt(Number(v) >>> 0)); else { const n = BigInt(s * 8); this.set(r, ((this.get(r) >> n) << n) | BigInt.asUintN(s * 8, BigInt(v))); } } // the way a register changes: 4 bytes clear the rest, fewer leave it

  // ---- the old floating-point unit. st(0) is the top of a stack of eight numbers.
  get top() { return this.v.getInt32(TOP, true); }
  st(k) { return this.v.getFloat64(FPU + ((this.top + k) & 7) * 8, true); }
  put_(k, x) { const n = (this.top + k) & 7; this.v.setFloat64(FPU + n * 8, x, true); this.v.setInt32(FULL, this.v.getInt32(FULL, true) | (1 << n), true); }
  push(x) { this.v.setInt32(TOP, (this.top - 1) & 7, true); this.put_(0, x); }
  pop() { const n = this.top, x = this.st(0); this.v.setInt32(FULL, this.v.getInt32(FULL, true) & ~(1 << n), true); this.v.setInt32(TOP, (n + 1) & 7, true); return x; }
  get control() { return this.v.getInt32(CONTROL, true) ^ 0x27f; } set control(n) { this.v.setInt32(CONTROL, n ^ 0x27f, true); }
  get status() { return (this.v.getInt32(STATUS, true) & 0x4700) | (this.top << 11); }
  bits(c3, c2, c0, c1 = 0) { this.v.setInt32(STATUS, (c3 ? 0x4000 : 0) | (c2 ? 0x400 : 0) | (c1 ? 0x200 : 0) | (c0 ? 0x100 : 0), true); }
  compare(a, b) { if (a !== a || b !== b) this.bits(1, 1, 1); else this.bits(a === b, 0, a < b); }
  compareFlags(a, b) { const none = a !== a || b !== b; this.flags((none || a < b ? C : 0) | (none ? P : 0) | (none || a === b ? Z : 0), C | P | Z | S | O); }
  round(x) { switch ((this.control >> 10) & 3) { case 0: return even(x); case 1: return Math.floor(x); case 2: return Math.ceil(x); default: return Math.trunc(x); } }
  count(k, a, b) { switch (k) { case 0: return a + b; case 1: return a * b; case 4: return a - b; case 5: return b - a; case 6: return a / b; default: return b / a; } }
  whole(at, x, s, cut) { // writes a whole number; too large or not a number gives the smallest one
    const n = cut ? Math.trunc(x) : this.round(x), edge = 2 ** (s * 8 - 1), good = n >= -edge && n < edge;
    this.put(at, good ? BigInt(n) : -(1n << BigInt(s * 8 - 1)), s === 8 ? 8 : s);
    return undefined;
  }
  long(at) { // 80 bits: 64 of the number with its leading one, then the exponent and the sign
    const m = this.v.getBigUint64(at, true), e = this.v.getUint16(at + 8, true), sign = e & 0x8000 ? -1 : 1, x = e & 0x7fff;
    if (x === 0x7fff) return BigInt.asUintN(63, m) ? NaN : sign * Infinity;
    if (!m) return sign * 0;
    let n = Number(m), p = x - 16383 - 63; while (p > 900) { n *= 2 ** 900; p -= 900; } while (p < -900) { n *= 2 ** -900; p += 900; }
    return sign * n * 2 ** p;
  }
  putLong(at, value) {
    const f = new DataView(new ArrayBuffer(8)); f.setFloat64(0, value); const b = f.getBigUint64(0), sign = Number(b >> 63n) << 15; let e = Number((b >> 52n) & 2047n), m = b & ((1n << 52n) - 1n);
    if (e === 2047) { e = 0x7fff; m = (1n << 63n) | (m << 11n); } else if (e) { m = (1n << 63n) | (m << 11n); e += 16383 - 1023; } else if (m) { let k = 0n; while (!((m << k) >> 63n)) k++; m <<= k; e = 16383 - 1022 - 52 + 63 - Number(k); }
    this.v.setBigUint64(at, m, true); this.v.setUint16(at + 8, sign | e, true);
  }
  tag() { let t = 0; const full = this.v.getInt32(FULL, true); for (let n = 0; n < 8; n++) { const x = this.v.getFloat64(FPU + n * 8, true); t |= (full & (1 << n) ? (x === 0 ? 1 : Number.isFinite(x) ? 0 : 2) : 3) << (n * 2); } return t; }
  environment(at) { this.m.bytes.fill(0, at, at + 28); this.put(at, 0xffff0000 | this.control, 4); this.put(at + 4, 0xffff0000 | this.status, 4); this.put(at + 8, 0xffff0000 | this.tag(), 4); this.put(at + 24, 0xffff0000, 4); }
  settings(at) { this.control = this.v.getUint16(at, true); const s = this.v.getUint16(at + 4, true), t = this.v.getUint16(at + 8, true); this.v.setInt32(STATUS, s & 0x4700, true); this.v.setInt32(TOP, (s >> 11) & 7, true); let full = 0; for (let n = 0; n < 8; n++) if (((t >> (n * 2)) & 3) !== 3) full |= 1 << n; this.v.setInt32(FULL, full, true); }
  reset() { this.control = 0x37f; this.v.setInt32(STATUS, 0, true); this.v.setInt32(TOP, 0, true); this.v.setInt32(FULL, 0, true); }

  x87({ a, k, group, rm }) {
    const at = a ? this.address(a) : 0;
    if (a) return this.x87memory(group, k, at);
    const r = rm, x = this.st(0), y = this.st(r), f = this.v.getUint32(FLAGS, true);
    const moves = () => [f & C, f & Z, f & (C | Z), f & P][k & 3];
    switch (group) {
      case 0: if (k === 2 || k === 3) { this.compare(x, y); if (k === 3) this.pop(); } else this.put_(0, this.count(k, x, y)); return;
      case 1:
        if (k === 0) this.push(y); else if (k === 1) { this.put_(0, y); this.put_(r, x); } else if (k >= 4) this.special((k - 4) * 8 + r, x); return;
      case 2: if (k < 4) { if (moves()) this.put_(0, y); } else if (k === 5 && r === 1) { this.compare(x, y); this.pop(); this.pop(); } else this.wrong(); return;
      case 3:
        if (k < 4) { if (!moves()) this.put_(0, y); } else if (k === 4) { if (r === 3) this.reset(); else if (r === 2) this.v.setInt32(STATUS, this.v.getInt32(STATUS, true) & 0x4700, true); } else if (k === 5 || k === 6) this.compareFlags(x, y); else this.wrong(); return;
      case 4: if (k === 2 || k === 3) { this.compare(x, y); if (k === 3) this.pop(); } else this.put_(r, this.count(k ^ (k > 3 ? 1 : 0), y, x)); return; // here "reversed" is the other way round
      case 5:
        if (k === 0) this.v.setInt32(FULL, this.v.getInt32(FULL, true) & ~(1 << ((this.top + r) & 7)), true); else if (k === 2 || k === 3) { this.put_(r, x); if (k === 3) this.pop(); } else if (k === 4 || k === 5) { this.compare(x, y); if (k === 5) this.pop(); } else this.wrong(); return;
      case 6:
        if (k === 3) { this.compare(x, this.st(1)); this.pop(); this.pop(); } else if (k === 2) { this.compare(x, y); this.pop(); } else { this.put_(r, this.count(k ^ (k > 3 ? 1 : 0), y, x)); this.pop(); } return;
      default:
        if (k === 4 && r === 0) this.part(0, this.status, 2); else if (k === 5 || k === 6) { this.compareFlags(x, y); this.pop(); } else this.wrong();
    }
  }
  wrong() { throw new Error('an instruction of the old floating-point unit that does not exist'); }
  x87memory(group, k, at) {
    const v = this.v;
    if (!(group & 1)) { // counting with a number in memory
      const y = group === 0 ? v.getFloat32(at, true) : group === 2 ? v.getInt32(at, true) : group === 4 ? v.getFloat64(at, true) : v.getInt16(at, true), x = this.st(0);
      if (k === 2 || k === 3) { this.compare(x, y); if (k === 3) this.pop(); } else this.put_(0, this.count(k, x, y)); return;
    }
    const x = this.st(0);
    switch (group * 8 + k) {
      case 8: this.push(v.getFloat32(at, true)); return; case 10: v.setFloat32(at, x, true); return; case 11: v.setFloat32(at, x, true); this.pop(); return;
      case 12: this.settings(at); return; case 13: this.control = v.getUint16(at, true); return; case 14: this.environment(at); return; case 15: v.setUint16(at, this.control, true); return;
      case 24: this.push(v.getInt32(at, true)); return; case 25: this.whole(at, x, 4, true); this.pop(); return; case 26: this.whole(at, x, 4); return; case 27: this.whole(at, x, 4); this.pop(); return;
      case 29: this.push(this.long(at)); return; case 31: this.putLong(at, x); this.pop(); return;
      case 40: this.push(v.getFloat64(at, true)); return; case 41: this.whole(at, x, 8, true); this.pop(); return; case 42: v.setFloat64(at, x, true); return; case 43: v.setFloat64(at, x, true); this.pop(); return;
      case 44: this.settings(at); for (let n = 0; n < 8; n++) v.setFloat64(FPU + ((this.top + n) & 7) * 8, this.long(at + 28 + n * 10), true); return;
      case 46: this.environment(at); for (let n = 0; n < 8; n++) this.putLong(at + 28 + n * 10, this.st(n)); this.reset(); return;
      case 47: v.setUint16(at, this.status, true); return;
      case 56: this.push(v.getInt16(at, true)); return; case 57: this.whole(at, x, 2, true); this.pop(); return; case 58: this.whole(at, x, 2); return; case 59: this.whole(at, x, 2); this.pop(); return;
      case 60: { let n = 0; for (let j = 8; j >= 0; j--) { const b = v.getUint8(at + j); n = n * 100 + (b >> 4) * 10 + (b & 15); } this.push(v.getUint8(at + 9) & 128 ? -n : n); return; } // two digits in each byte
      case 61: this.push(Number(v.getBigInt64(at, true))); return;
      case 62: { let n = BigInt(Math.abs(this.round(x)) || 0); for (let j = 0; j < 9; j++) { const d = Number(n % 100n); v.setUint8(at + j, (Math.floor(d / 10) << 4) | d % 10); n /= 100n; } v.setUint8(at + 9, x < 0 ? 128 : 0); this.pop(); return; }
      case 63: this.whole(at, x, 8); this.pop(); return;
      default: this.wrong();
    }
  }
  special(n, x) { // what stands alone: no operand, always st(0) and sometimes st(1)
    const CONSTANTS = [1, Math.log2(10), Math.LOG2E, Math.PI, Math.LOG10E * Math.LN2, Math.LN2, 0], y = this.st(1);
    if (n >= 8 && n < 15) { this.push(CONSTANTS[n - 8]); return; }
    const rest = (near) => { // what is left after dividing, and the lowest bits of how often it went in
      if (!Number.isFinite(x) || y === 0 || y !== y) { this.put_(0, NaN); this.bits(0, 0, 0); return; } if (!Number.isFinite(y)) { this.bits(0, 0, 0); return; }
      let r = x % y, q = Math.abs(Math.trunc((x - r) / y)) % 8; if (near) { const a = Math.abs(r), h = Math.abs(y) / 2; if (a > h || (a === h && q & 1)) { r -= Math.sign(r) * Math.abs(y); q = (q + 1) % 8; } }
      this.put_(0, r); this.bits(q & 2, 0, q & 4, q & 1);
    };
    switch (n) {
      case 0: this.put_(0, -x); return; case 1: this.put_(0, Math.abs(x)); return; case 4: this.compare(x, 0); return;
      case 5: { const empty = !(this.v.getInt32(FULL, true) & (1 << this.top)), minus = Object.is(x, -0) || x < 0; if (empty) this.bits(1, 0, 1, minus); else if (x !== x) this.bits(0, 0, 1, minus); else if (!Number.isFinite(x)) this.bits(0, 1, 1, minus); else if (x === 0) this.bits(1, 0, 0, minus); else this.bits(0, 1, 0, minus); return; }
      case 16: this.put_(0, Math.expm1(x * Math.LN2)); return;
      case 17: this.pop(); this.put_(0, y * Math.log2(x)); return;
      case 18: this.put_(0, Math.tan(x)); this.push(1); this.bits(0, 0, 0); return;
      case 19: this.pop(); this.put_(0, Math.atan2(y, x)); return;
      case 20: { if (x === 0) { this.put_(0, -Infinity); this.push(x); return; } if (!Number.isFinite(x)) { this.put_(0, Math.abs(x)); this.push(x); return; } let e = Math.floor(Math.log2(Math.abs(x))); if (2 ** e > Math.abs(x)) e--; else if (2 ** (e + 1) <= Math.abs(x)) e++; this.put_(0, e); this.push(x / 2 ** e); return; }
      case 21: rest(true); return;
      case 22: this.v.setInt32(TOP, (this.top - 1) & 7, true); return; case 23: this.v.setInt32(TOP, (this.top + 1) & 7, true); return;
      case 24: rest(false); return;
      case 25: this.pop(); this.put_(0, y * Math.log1p(x) * Math.LOG2E); return;
      case 26: this.put_(0, Math.sqrt(x)); return;
      case 27: this.put_(0, Math.sin(x)); this.push(Math.cos(x)); this.bits(0, 0, 0); return;
      case 28: this.put_(0, this.round(x)); return;
      case 29: { const e = clamp(Math.trunc(y), -40000, 40000); let r = x; for (let left = e; left;) { const s = clamp(left, -1000, 1000); r *= 2 ** s; left -= s; } this.put_(0, r); return; }
      case 30: this.put_(0, Math.sin(x)); this.bits(0, 0, 0); return; case 31: this.put_(0, Math.cos(x)); this.bits(0, 0, 0); return;
      default: this.wrong();
    }
  }

  // ---- MMX: eight registers of 8 bytes, which share their place with the numbers above
  mm(n) { return this.m.bytes.slice(MM + n * 8, MM + n * 8 + 8); }
  operand(o, n) { const at = o.m ? this.address(o) : o.x !== undefined ? XMM + o.x * 16 : MM + o.mm * 8; return this.m.bytes.slice(at, at + n); }
  mmx({ how: op, lane, a, b, k, s }) {
    const { bytes } = this.m, put = (v) => bytes.set(v, MM + a.mm * 8), view = (u) => new DataView(u.buffer, u.byteOffset, u.length);
    switch (op) {
      case 'emms': this.v.setInt32(FULL, 0, true); this.v.setInt32(TOP, 0, true); return;
      case 'in': { const v = b.r !== undefined ? this.get(b.r) : this.number(this.address(b), s); this.v.setBigUint64(MM + a.mm * 8, BigInt.asUintN(s * 8, BigInt(v)), true); return; } // movd and movq from outside
      case 'out': { const v = this.v.getBigUint64(MM + b.mm * 8, true), n = BigInt.asUintN(s * 8, v); if (a.r !== undefined) this.set(a.r, n); else this.put(this.address(a), s === 8 ? n : Number(n), s); return; }
      case 'load': put(this.operand(b, 8)); return;
      case 'store': bytes.set(this.mm(b.mm), this.address(a)); return;
      case 'toX': bytes.fill(0, XMM + a.x * 16, XMM + a.x * 16 + 16); bytes.set(this.mm(b.mm), XMM + a.x * 16); return;
      case 'mask': { let n = 0; this.mm(b.mm).forEach((x, j) => { n |= (x >> 7) << j; }); this.set(a.r, n); return; }
      case 'pick': this.set(a.r, view(this.mm(b.mm)).getUint16((k & 3) * 2, true)); return;
      case 'plant': this.v.setUint16(MM + a.mm * 8 + (k & 3) * 2, b.r !== undefined ? this.low(b.r) & 65535 : this.number(this.address(b), 2), true); return;
      case 'some': { const at = Number(this.get(7) & 0xffffffffn), v = this.mm(a.mm), m = this.mm(b.mm); m.forEach((x, j) => { if (x & 128) bytes[at + j] = v[j]; }); return; } // maskmovq
      case 'fromInts': { const v = view(this.operand(b, 8)), wide = lane === 64, at = XMM + a.x * 16; for (const j of [0, 1]) if (wide) this.v.setFloat64(at + j * 8, v.getInt32(j * 4, true), true); else this.v.setFloat32(at + j * 4, v.getInt32(j * 4, true), true); return; }
      case 'toInts': { const v = view(this.operand(b, lane === 64 ? 16 : 8)), out = new Uint8Array(8); for (const j of [0, 1]) { const x = lane === 64 ? v.getFloat64(j * 8, true) : v.getFloat32(j * 4, true), n = k ? Math.trunc(x) : even(x); view(out).setInt32(j * 4, n >= -2147483648 && n < 2147483648 ? n : -2147483648, true); } put(out); return; }
    }
    put(this.lanes(op, lane, this.mm(a.mm), k !== undefined && !b ? k : this.operand(b, 8), k));
  }
  // The same operations as in translate.mjs, on however many bytes there are. b: bytes, or the number of bits for a shift.
  lanes(op, bits, a, b, k) {
    const n = a.length, size = bits / 8, out = new Uint8Array(n), A = new DataView(a.buffer, a.byteOffset, n), B = typeof b === 'number' ? null : new DataView(b.buffer, b.byteOffset, n), R = new DataView(out.buffer);
    const read = (v, j, s = size, sign = false) => { const x = s === 1 ? v.getUint8(j) : s === 2 ? v.getUint16(j * 2, true) : s === 4 ? v.getUint32(j * 4, true) : v.getBigUint64(j * 8, true); return sign ? signed(x, s * 8) : x; };
    const write = (j, x, s = size) => { if (s === 1) R.setUint8(j, x & 255); else if (s === 2) R.setUint16(j * 2, x & 65535, true); else if (s === 4) R.setUint32(j * 4, x >>> 0, true); else R.setBigUint64(j * 8, BigInt.asUintN(64, BigInt(x)), true); };
    const each = (f, sign = false) => { for (let j = 0; j < n / size; j++) write(j, f(read(A, j, size, sign), read(B, j, size, sign), j)); return out; }, top = 2 ** bits, half = top / 2, on = bits === 64 ? -1n : -1;
    switch (op) {
      case 'and': for (let j = 0; j < n; j++) out[j] = a[j] & b[j]; return out; case 'andn': for (let j = 0; j < n; j++) out[j] = ~a[j] & b[j]; return out;
      case 'or': for (let j = 0; j < n; j++) out[j] = a[j] | b[j]; return out; case 'xor': for (let j = 0; j < n; j++) out[j] = a[j] ^ b[j]; return out;
      case 'padd': return each((x, y) => x + y); case 'psub': return each((x, y) => x - y);
      case 'paddus': return each((x, y) => Math.min(x + y, top - 1)); case 'psubus': return each((x, y) => Math.max(x - y, 0));
      case 'paddss': return each((x, y) => clamp(x + y, -half, half - 1), true); case 'psubss': return each((x, y) => clamp(x - y, -half, half - 1), true);
      case 'pmull': return each((x, y) => Math.imul(x, y)); case 'pmulhs': return each((x, y) => (x * y) >> 16, true); case 'pmulhu': return each((x, y) => (x * y) >>> 16);
      case 'pmulhrs': return each((x, y) => ((x * y >> 14) + 1) >> 1, true); case 'pavg': return each((x, y) => (x + y + 1) >> 1);
      case 'pminu': return each((x, y) => Math.min(x, y)); case 'pmaxu': return each((x, y) => Math.max(x, y)); case 'pmins': return each((x, y) => Math.min(x, y), true); case 'pmaxs': return each((x, y) => Math.max(x, y), true);
      case 'peq': return each((x, y) => (x === y ? on : 0)); case 'pgt': return each((x, y) => (x > y ? on : 0), true);
      case 'pabs': return each((x, y) => Math.abs(y), true); case 'psign': return each((x, y) => (y < 0 ? -x : y === 0 ? 0 : x), true);
      case 'unpckl': case 'unpckh': { const from = op === 'unpckh' ? n / size / 2 : 0; for (let j = 0; j < n / size / 2; j++) { write(j * 2, read(A, from + j)); write(j * 2 + 1, read(B, from + j)); } return out; }
      case 'packs': case 'packus': { const h = size / 2, e = 2 ** (h * 8), [low, high] = op === 'packs' ? [-e / 2, e / 2 - 1] : [0, e - 1], c = n / size; for (let j = 0; j < c; j++) { write(j, clamp(read(A, j, size, true), low, high), h); write(c + j, clamp(read(B, j, size, true), low, high), h); } return out; }
      case 'pmaddwd': for (let j = 0; j < n / 4; j++) write(j, (read(A, j * 2, 2, true) * read(B, j * 2, 2, true) + read(A, j * 2 + 1, 2, true) * read(B, j * 2 + 1, 2, true)) | 0, 4); return out;
      case 'pmaddub': for (let j = 0; j < n / 2; j++) write(j, clamp(a[j * 2] * signed(b[j * 2], 8) + a[j * 2 + 1] * signed(b[j * 2 + 1], 8), -32768, 32767), 2); return out;
      case 'pmuludq': for (let j = 0; j < n / 8; j++) write(j, BigInt(read(A, j * 2, 4)) * BigInt(read(B, j * 2, 4)), 8); return out;
      case 'psad': for (let j = 0; j < n / 8; j++) { let t = 0; for (let q = 0; q < 8; q++) t += Math.abs(a[j * 8 + q] - b[j * 8 + q]); write(j, BigInt(t), 8); } return out;
      case 'phadd': case 'phsub': case 'phaddss': case 'phsubss': { const c = n / size, f = (v, j) => { const x = read(v, j * 2, size, true), y = read(v, j * 2 + 1, size, true), r = op.startsWith('phadd') ? x + y : x - y; return op.endsWith('ss') ? clamp(r, -half, half - 1) : r; }; for (let j = 0; j < c / 2; j++) { write(j, f(A, j)); write(c / 2 + j, f(B, j)); } return out; }
      case 'pshufb': for (let j = 0; j < n; j++) out[j] = b[j] & 128 ? 0 : a[b[j] & (n - 1)]; return out;
      case 'pshufw': for (let j = 0; j < 4; j++) write(j, read(B, (k >> (j * 2)) & 3, 2), 2); return out;
      case 'palignr': for (let j = 0; j < n; j++) { const q = j + k; out[j] = q < n ? b[q] : q < n * 2 ? a[q - n] : 0; } return out;
      case 'psrlv': case 'psrav': case 'psllv': {
        const by = B ? B.getBigUint64(0, true) : BigInt(b), most = by >= BigInt(bits); if (most && op !== 'psrav') return out; const c = most ? bits - 1 : Number(by);
        for (let j = 0; j < n / size; j++) { const x = read(A, j, size, op === 'psrav'); write(j, bits === 64 ? (op === 'psllv' ? x << BigInt(c) : x >> BigInt(c)) : op === 'psllv' ? x << c : op === 'psrav' ? x >> c : x >>> c); } return out;
      }
      default: throw new Error('no such packed operation: ' + op);
    }
  }

  // ---- xmm registers: the few that translate.mjs leaves to this
  packed({ how: op, lane, a, b, k }) { const at = XMM + a.x * 16; this.m.bytes.set(this.lanes(op, lane, this.m.bytes.slice(at, at + 16), this.operand(b, 16), k), at); }
  least({ a, b }) { const v = new DataView(this.operand(b, 16).buffer), at = XMM + a.x * 16; let n = 0; for (let j = 1; j < 8; j++) if (v.getUint16(j * 2, true) < v.getUint16(n * 2, true)) n = j; this.m.bytes.fill(0, at, at + 16); this.v.setUint16(at, v.getUint16(n * 2, true), true); this.v.setUint16(at + 2, n, true); }
  apart({ a, b, k }) { // mpsadbw: how much 4 bytes differ from those at eight places in a row
    const at = XMM + a.x * 16, x = this.m.bytes.slice(at, at + 16), y = this.operand(b, 16), from = k & 4, to = (k & 3) * 4;
    for (let j = 0; j < 8; j++) { let t = 0; for (let q = 0; q < 4; q++) t += Math.abs(x[from + j + q] - y[to + q]); this.v.setUint16(at + j * 2, t, true); }
  }
  store({ a, b }) { const at = this.low(7), v = this.operand(a, 16), m = this.operand(b, 16); m.forEach((x, j) => { if (x & 128) this.m.bytes[at + j] = v[j]; }); } // maskmovdqu
  find({ a, b, k, s, counted }) { // text search that answers with a mask in xmm0. The other kind is in machine.mjs
    const wide = k & 1, n = wide ? 8 : 16, sign = k & 2, get = (u) => { const v = new DataView(u.buffer); return Array.from({ length: n }, (_, j) => (wide ? (sign ? v.getInt16(j * 2, true) : v.getUint16(j * 2, true)) : sign ? v.getInt8(j) : v.getUint8(j))); };
    const x = get(this.operand(a, 16)), y = get(this.operand(b, 16)), long = (r, l) => { if (!counted) { const e = l.indexOf(0); return e < 0 ? n : e; } const v = s === 8 ? BigInt.asIntN(64, this.get(r)) : BigInt(this.low(r) | 0); return Math.min(n, Number(v < 0n ? -v : v)); }, p = long(0, x), q = long(2, y);
    let bits = 0;
    for (let j = 0; j < n; j++) {
      let on = false;
      switch ((k >> 2) & 3) {
        case 0: on = j < q && x.slice(0, p).includes(y[j]); break;
        case 1: for (let e = 0; j < q && e + 1 < p; e += 2) if (y[j] >= x[e] && y[j] <= x[e + 1]) on = true; break;
        case 2: on = j < p && j < q ? x[j] === y[j] : j >= p && j >= q; break;
        default: on = true; for (let e = 0; e < p && j + e < n; e++) if (j + e >= q || x[e] !== y[j + e]) { on = false; break; }
      }
      if (on) bits |= 1 << j;
    }
    const how = (k >> 4) & 3; if (how === 1) bits ^= 2 ** n - 1; else if (how === 3) for (let j = 0; j < q; j++) bits ^= 1 << j;
    this.m.bytes.fill(0, XMM, XMM + 16); if (k & 64) { for (let j = 0; j < n; j++) if (bits & (1 << j)) { if (wide) this.v.setUint16(XMM + j * 2, 65535, true); else this.v.setUint8(XMM + j, 255); } } else this.v.setUint16(XMM, bits, true);
    this.flags((bits ? C : 0) | (q < n ? Z : 0) | (p < n ? S : 0) | (bits & 1 ? O : 0), C | P | Z | S | O);
  }

  // ---- strings that run backwards, and a repeated lods. rep: 0, F3 (while equal) or F2 (until equal)
  string({ kind, s, rep, down }) {
    const step = down ? -s : s, two = kind === 'movs' || kind === 'cmps', from = two || kind === 'lods', to = kind !== 'lods'; let si = this.low(6), di = this.low(7), n = rep ? this.get(1) : 1n, x = 0, y = 0, did = 0n;
    while (n > 0n) {
      switch (kind) {
        case 'movs': this.put(di, this.number(si, s), s); break; case 'stos': this.put(di, s === 8 ? this.get(0) : this.low(0), s); break; case 'lods': this.part(0, this.number(si, s), s); break;
        case 'scas': x = s === 8 ? this.get(0) : (this.low(0) & (s === 4 ? -1 : 2 ** (s * 8) - 1)) >>> 0; y = this.number(di, s); break; case 'cmps': x = this.number(si, s); y = this.number(di, s); break;
      }
      if (from) si += step; if (to) di += step; n--; did++; if ((kind === 'scas' || kind === 'cmps') && rep && (x === y) !== (rep === 0xf3)) break;
    }
    const by = did * BigInt(step); if (from) this.set(6, this.get(6) + by); if (to) this.set(7, this.get(7) + by); if (rep) this.set(1, n);
    if ((kind === 'scas' || kind === 'cmps') && did) this.minus(x, y, s);
  }
  minus(x, y, s) { const n = s * 8, a = BigInt(x), b = BigInt(y), r = BigInt.asUintN(n, a - b), top = 1n << BigInt(n - 1); let p = Number(r & 255n); p ^= p >> 4; p ^= p >> 2; p ^= p >> 1; this.flags((a < b ? C : 0) | (p & 1 ? 0 : P) | (r ? 0 : Z) | (r & top ? S : 0) | ((a ^ b) & (a ^ r) & top ? O : 0), C | P | Z | S | O); }

  // ---- the rest
  translate_() { this.part(0, this.v.getUint8((this.low(3) + (this.low(0) & 255)) % 4294967296), 1); } // xlat
  enter({ n }) { const sp = this.get(4) - 8n; this.put(Number(sp & 0xffffffffn), this.get(5), 8); this.set(5, sp); this.set(4, sp - BigInt(n)); }
  double({ a, b, k, left }) { // shld and shrd of 16 bits
    const at = a.m ? this.address(a) : 0, x = a.m ? this.number(at, 2) : this.low(a.r) & 65535, y = this.low(b.r) & 65535, n = (k ?? this.low(1)) & 31; if (!n) return;
    const long = (BigInt(x) << 32n) | (BigInt(y) << 16n) | BigInt(x); // what comes after y is not defined; real processors take x again
    const r = Number(left ? (long >> BigInt(32 - n)) & 65535n : (long >> BigInt(n)) & 65535n), out = Number(left ? (long >> BigInt(48 - n)) & 1n : (long >> BigInt(n - 1)) & 1n);
    if (a.m) this.put(at, r, 2); else this.part(a.r, r, 2); let p = r & 255; p ^= p >> 4; p ^= p >> 2; p ^= p >> 1;
    this.flags((out ? C : 0) | (p & 1 ? 0 : P) | (r ? 0 : Z) | (r & 0x8000 ? S : 0) | ((r ^ x) & 0x8000 ? O : 0), C | P | Z | S | O);
  }
  keepAll({ a }) { // fxsave
    const at = this.address(a), v = this.v; this.m.bytes.fill(0, at, at + 416); v.setUint16(at, this.control, true); v.setUint16(at + 2, this.status, true); v.setUint8(at + 4, v.getInt32(FULL, true)); v.setUint32(at + 24, 0x1f80, true); v.setUint32(at + 28, 0xffff, true);
    for (let n = 0; n < 8; n++) this.putLong(at + 32 + n * 16, this.st(n)); this.m.bytes.copyWithin(at + 160, XMM, XMM + 256);
  }
  bringAll({ a }) { // fxrstor
    const at = this.address(a), v = this.v, s = v.getUint16(at + 2, true); this.control = v.getUint16(at, true); v.setInt32(STATUS, s & 0x4700, true); v.setInt32(TOP, (s >> 11) & 7, true); v.setInt32(FULL, v.getUint8(at + 4), true);
    for (let n = 0; n < 8; n++) v.setFloat64(FPU + ((this.top + n) & 7) * 8, this.long(at + 32 + n * 16), true); this.m.bytes.copyWithin(XMM, at + 160, at + 416);
  }
}

// Writes WebAssembly modules byte by byte.
import { JUMPS } from './jumps.mjs';

export const I32 = 0x7f, I64 = 0x7e, F32 = 0x7d, F64 = 0x7c, V128 = 0x7b, NONE = 0x40;

// Bytes one after another, in a buffer that grows. The buffers of finished functions are used again for the next ones: a game has 85,000.
const spare = [], LARGEST = 1 << 18;
class Bytes {
  constructor() { this.b = spare.pop() ?? new Uint8Array(4096); this.n = 0; }
  room(n) { if (this.n + n > this.b.length) { const b = new Uint8Array(Math.max(this.b.length * 2, this.n + n)); b.set(this.b.subarray(0, this.n)); this.b = b; } }
  byte(x) { if (this.n === this.b.length) this.room(1); this.b[this.n++] = x; }
  bytes(list) { this.room(list.length); const { b } = this; let k = this.n; for (let j = 0; j < list.length; j++) b[k++] = list[j]; this.n = k; }
  unsigned(n) { // a number without a sign, 7 bits at a time. It can have 32 bits, which are too many for JavaScript's >>
    if (!(n >= 0)) throw new RangeError('not a number that can be written: ' + n); this.room(5); const { b } = this; let k = this.n;
    while (n > 127) { b[k++] = (n & 127) | 128; n = n < 2147483648 ? n >> 7 : Math.floor(n / 128); }
    b[k++] = n; this.n = k;
  }
  signed(n) {
    if (n >= -64 && n < 64) { this.byte(Number(n) & 127); return; }
    this.room(10); const { b } = this; let k = this.n;
    if (typeof n === 'bigint') { if (n > -9007199254740992n && n < 9007199254740992n) n = Number(n); else for (n = BigInt.asIntN(64, n); ;) { const x = Number(n & 127n); n >>= 7n; if ((n === 0n && x < 64) || (n === -1n && x > 63)) { b[k++] = x; this.n = k; return; } b[k++] = x | 128; } }
    for (;;) { const x = n & 127; n = n >= -2147483648 && n < 2147483648 ? n >> 7 : Math.floor(n / 128); if ((n === 0 && x < 64) || (n === -1 && x > 63)) { b[k++] = x; this.n = k; return; } b[k++] = x | 128; }
  }
  get out() { return this.b.subarray(0, this.n); }
  over() { if (this.b.length <= LARGEST && spare.length < 8) spare.push(this.b); this.b = null; } // it is not needed any more
}

const OP = {
  unreachable: 0x00, else: 0x05, end: 0x0b, return: 0x0f, drop: 0x1a, select: 0x1b,
  'i32.eqz': 0x45, 'i32.eq': 0x46, 'i32.ne': 0x47, 'i32.lt_s': 0x48, 'i32.lt_u': 0x49, 'i32.gt_s': 0x4a, 'i32.gt_u': 0x4b, 'i32.le_s': 0x4c, 'i32.le_u': 0x4d, 'i32.ge_s': 0x4e, 'i32.ge_u': 0x4f,
  'i64.eqz': 0x50, 'i64.eq': 0x51, 'i64.ne': 0x52, 'i64.lt_s': 0x53, 'i64.lt_u': 0x54, 'i64.gt_s': 0x55, 'i64.gt_u': 0x56, 'i64.le_s': 0x57, 'i64.le_u': 0x58, 'i64.ge_s': 0x59, 'i64.ge_u': 0x5a,
  'f32.eq': 0x5b, 'f32.ne': 0x5c, 'f32.lt': 0x5d, 'f32.gt': 0x5e, 'f32.le': 0x5f, 'f32.ge': 0x60, 'f64.eq': 0x61, 'f64.ne': 0x62, 'f64.lt': 0x63, 'f64.gt': 0x64, 'f64.le': 0x65, 'f64.ge': 0x66,
  'i32.clz': 0x67, 'i32.ctz': 0x68, 'i32.popcnt': 0x69, 'i32.add': 0x6a, 'i32.sub': 0x6b, 'i32.mul': 0x6c, 'i32.div_s': 0x6d, 'i32.div_u': 0x6e, 'i32.rem_s': 0x6f, 'i32.rem_u': 0x70,
  'i32.and': 0x71, 'i32.or': 0x72, 'i32.xor': 0x73, 'i32.shl': 0x74, 'i32.shr_s': 0x75, 'i32.shr_u': 0x76, 'i32.rotl': 0x77, 'i32.rotr': 0x78,
  'i64.clz': 0x79, 'i64.ctz': 0x7a, 'i64.popcnt': 0x7b, 'i64.add': 0x7c, 'i64.sub': 0x7d, 'i64.mul': 0x7e, 'i64.div_s': 0x7f, 'i64.div_u': 0x80, 'i64.rem_s': 0x81, 'i64.rem_u': 0x82,
  'i64.and': 0x83, 'i64.or': 0x84, 'i64.xor': 0x85, 'i64.shl': 0x86, 'i64.shr_s': 0x87, 'i64.shr_u': 0x88, 'i64.rotl': 0x89, 'i64.rotr': 0x8a,
  'f32.ceil': 0x8d, 'f32.floor': 0x8e, 'f32.trunc': 0x8f, 'f64.ceil': 0x9b, 'f64.floor': 0x9c, 'f64.trunc': 0x9d,
  'f32.sqrt': 0x91, 'f32.add': 0x92, 'f32.sub': 0x93, 'f32.mul': 0x94, 'f32.div': 0x95, 'f32.nearest': 0x90,
  'f64.nearest': 0x9e, 'f64.sqrt': 0x9f, 'f64.add': 0xa0, 'f64.sub': 0xa1, 'f64.mul': 0xa2, 'f64.div': 0xa3,
  'i32.wrap_i64': 0xa7, 'i64.extend_i32_s': 0xac, 'i64.extend_i32_u': 0xad,
  'f32.convert_i32_s': 0xb2, 'f32.convert_i64_s': 0xb4, 'f32.demote_f64': 0xb6, 'f64.convert_i32_s': 0xb7, 'f64.convert_i64_s': 0xb9, 'f64.promote_f32': 0xbb,
  'i32.reinterpret_f32': 0xbc, 'i64.reinterpret_f64': 0xbd, 'f32.reinterpret_i32': 0xbe, 'f64.reinterpret_i64': 0xbf,
  'i32.extend8_s': 0xc0, 'i32.extend16_s': 0xc1, 'i64.extend8_s': 0xc2, 'i64.extend16_s': 0xc3, 'i64.extend32_s': 0xc4,
};
const LOADS = {
  'i32.load': 0x28, 'i64.load': 0x29, 'f32.load': 0x2a, 'f64.load': 0x2b, 'i32.load8_s': 0x2c, 'i32.load8_u': 0x2d, 'i32.load16_s': 0x2e, 'i32.load16_u': 0x2f,
  'i32.store': 0x36, 'i64.store': 0x37, 'f32.store': 0x38, 'f64.store': 0x39, 'i32.store8': 0x3a, 'i32.store16': 0x3b,
};
const FC = { 'i32.trunc_sat_f32_s': 0, 'i32.trunc_sat_f64_s': 2, 'i64.trunc_sat_f32_s': 4, 'i64.trunc_sat_f64_s': 6 };
const FD_LOADS = { 'v128.load': 0, 'v128.store': 11, 'v128.load32_zero': 92, 'v128.load64_zero': 93 };
const FD_LANE_LOADS = { 'v128.load64_lane': 87, 'v128.store64_lane': 91, 'v128.store32_lane': 90 };
const FD_LANES = { 'i8x16.extract_lane_u': 22, 'i8x16.replace_lane': 23, 'i16x8.extract_lane_u': 25, 'i16x8.replace_lane': 26, 'i32x4.extract_lane': 27, 'i32x4.replace_lane': 28, 'i64x2.extract_lane': 29, 'i64x2.replace_lane': 30, 'f32x4.extract_lane': 31, 'f32x4.replace_lane': 32, 'f64x2.extract_lane': 33, 'f64x2.replace_lane': 34 };
const FD = {
  'i8x16.swizzle': 14, 'v128.any_true': 83, 'i8x16.abs': 96, 'i8x16.shr_s': 108, 'i8x16.min_s': 118, 'i8x16.max_s': 120, 'i16x8.extadd_pairwise_i8x16_u': 125, 'i32x4.extadd_pairwise_i16x8_u': 127, 'i16x8.abs': 128, 'i16x8.q15mulr_sat_s': 130, 'i16x8.narrow_i32x4_u': 134,
  'i16x8.extend_low_i8x16_s': 135, 'i16x8.extend_low_i8x16_u': 137, 'i32x4.extend_low_i16x8_s': 167, 'i32x4.extend_low_i16x8_u': 169, 'i64x2.extend_low_i32x4_s': 199, 'i64x2.extend_low_i32x4_u': 201, 'i64x2.extend_high_i32x4_u': 202,
  'i16x8.min_u': 151, 'i16x8.max_u': 153, 'i32x4.abs': 160, 'i32x4.mul': 181, 'i32x4.min_s': 182, 'i32x4.min_u': 183, 'i32x4.max_s': 184, 'i32x4.max_u': 185, 'i64x2.shr_s': 204, 'i64x2.eq': 214, 'i64x2.gt_s': 217, 'i64x2.extmul_low_i32x4_s': 220,
  'f32x4.ceil': 103, 'f32x4.floor': 104, 'f32x4.trunc': 105, 'f64x2.ceil': 116, 'f64x2.floor': 117, 'f64x2.trunc': 122, 'i32x4.relaxed_trunc_f32x4_s': 0x101, 'i32x4.relaxed_trunc_f64x2_s_zero': 0x103,
  'f64x2.nearest': 148, 'i32x4.trunc_sat_f64x2_s_zero': 252, 'i8x16.avgr_u': 123, 'i16x8.avgr_u': 155, 'i32x4.extmul_low_i16x8_s': 188, 'i32x4.extmul_high_i16x8_s': 189, 'i32x4.extmul_low_i16x8_u': 190, 'i32x4.extmul_high_i16x8_u': 191,
  'i8x16.add_sat_s': 111, 'i8x16.add_sat_u': 112, 'i8x16.sub_sat_s': 114, 'i8x16.sub_sat_u': 115, 'i16x8.add_sat_s': 143, 'i16x8.add_sat_u': 144, 'i16x8.sub_sat_s': 146, 'i16x8.sub_sat_u': 147,
  'i8x16.splat': 15, 'i16x8.splat': 16, 'i32x4.splat': 17, 'i64x2.splat': 18, 'f32x4.splat': 19, 'f64x2.splat': 20,
  'i8x16.eq': 35, 'i8x16.gt_s': 39, 'i16x8.eq': 45, 'i16x8.gt_s': 49, 'i32x4.eq': 55, 'i32x4.gt_s': 59,
  'f32x4.eq': 65, 'f32x4.ne': 66, 'f32x4.lt': 67, 'f32x4.gt': 68, 'f32x4.le': 69, 'f32x4.ge': 70, 'f64x2.eq': 71, 'f64x2.ne': 72, 'f64x2.lt': 73, 'f64x2.gt': 74, 'f64x2.le': 75, 'f64x2.ge': 76,
  'v128.not': 77, 'v128.and': 78, 'v128.andnot': 79, 'v128.or': 80, 'v128.xor': 81, 'v128.bitselect': 82,
  'f32x4.demote_f64x2_zero': 94, 'f64x2.promote_low_f32x4': 95, 'i8x16.bitmask': 100, 'i16x8.bitmask': 0x84, 'i8x16.narrow_i16x8_s': 101, 'i8x16.narrow_i16x8_u': 102,
  'i8x16.add': 110, 'i8x16.sub': 113, 'i8x16.min_u': 119, 'i8x16.max_u': 121, 'i16x8.narrow_i32x4_s': 133, 'i16x8.shl': 139, 'i16x8.shr_s': 140, 'i16x8.shr_u': 141, 'i16x8.add': 142, 'i16x8.sub': 145, 'i16x8.mul': 149, 'i16x8.min_s': 150, 'i16x8.max_s': 152,
  'i32x4.bitmask': 164, 'i32x4.shl': 171, 'i32x4.shr_s': 172, 'i32x4.shr_u': 173, 'i32x4.add': 174, 'i32x4.sub': 177, 'i32x4.dot_i16x8_s': 186,
  'i64x2.bitmask': 196, 'i64x2.shl': 203, 'i64x2.shr_u': 205, 'i64x2.add': 206, 'i64x2.sub': 209, 'i64x2.extmul_low_i32x4_u': 222,
  'f32x4.nearest': 106, 'f32x4.sqrt': 227, 'f32x4.add': 228, 'f32x4.sub': 229, 'f32x4.mul': 230, 'f32x4.div': 231, 'f32x4.pmin': 234, 'f32x4.pmax': 235,
  'f64x2.sqrt': 239, 'f64x2.add': 240, 'f64x2.sub': 241, 'f64x2.mul': 242, 'f64x2.div': 243, 'f64x2.pmin': 246, 'f64x2.pmax': 247,
  'i32x4.trunc_sat_f32x4_s': 248, 'f32x4.convert_i32x4_s': 250, 'f64x2.convert_low_i32x4_s': 254,
};

// Changes that no other core can get in between: [number, how the address must be aligned].
const ATOMICS = {};
for (const [n, first] of Object.entries({ load: 0x10, store: 0x17, 'rmw.add': 0x1e, 'rmw.sub': 0x25, 'rmw.and': 0x2c, 'rmw.or': 0x33, 'rmw.xor': 0x3a, 'rmw.xchg': 0x41, 'rmw.cmpxchg': 0x48 })) {
  const [a, b] = n.split('.'), end = n === 'store' ? '' : '_u';
  [['i32', '', 2], ['i64', '', 3], ['i32', 8, 0], ['i32', 16, 1], ['i64', 8, 0], ['i64', 16, 1], ['i64', 32, 2]].forEach(([t, bits, size], k) => { ATOMICS[`${t}.atomic.${a}${bits}${b ? '.' + b : ''}${bits ? end : ''}`] = [first + k, size]; });
}

// The same as bytes: the first in the low 8 bits and so on, and above 24 how many there are.
const CODES = new Map(), MEMORY = new Map(), wide = (first, n) => (n < 128 ? (2 << 24) | (n << 8) | first : (3 << 24) | ((n >> 7) << 16) | (((n & 127) | 128) << 8) | first);
for (const n in OP) CODES.set(n, (1 << 24) | OP[n]); for (const n in FC) CODES.set(n, wide(0xfc, FC[n])); for (const n in FD) CODES.set(n, wide(0xfd, FD[n]));
for (const n in LOADS) MEMORY.set(n, (1 << 24) | LOADS[n]); for (const list of [FD_LOADS, FD_LANE_LOADS]) for (const n in list) MEMORY.set(n, wide(0xfd, list[n]));
const float = new Float32Array(1), double = new Float64Array(1), floatBytes = new Uint8Array(float.buffer), doubleBytes = new Uint8Array(double.buffer);

// The body of one function: plain code goes in, bytes come out.
export class Body extends Bytes {
  constructor(params = 0) { super(); this.params = params; this.locals = []; this.depth = 0; this.moves = []; } // moves: where it names another function of the same module (see near)
  local(type) { this.locals.push(type); return this.params + this.locals.length - 1; }
  op(a, b, c, d, e, f, g, h, i) { // up to eight at once. Not as a list, which would be one more thing to clear away for each of a million calls
    this.code(CODES, a); if (b === undefined) return this; this.code(CODES, b); if (c === undefined) return this; this.code(CODES, c); if (d === undefined) return this; this.code(CODES, d);
    if (e !== undefined) this.code(CODES, e); if (f !== undefined) this.code(CODES, f); if (g !== undefined) this.code(CODES, g); if (h !== undefined) this.code(CODES, h); if (i !== undefined) throw new Error('too many operations at once'); return this;
  }
  code(list, name) {
    const v = list.get(name); if (v === undefined) throw new Error('no wasm operation ' + name);
    this.room(3); const { b, n } = this; b[n] = v & 255; if (v >= 2 << 24) b[n + 1] = (v >> 8) & 255; if (v >= 3 << 24) b[n + 2] = (v >> 16) & 255; this.n = n + (v >> 24);
  }
  get(i) { this.byte(0x20); this.unsigned(i); return this; }
  set(i) { this.byte(0x21); this.unsigned(i); return this; }
  tee(i) { this.byte(0x22); this.unsigned(i); return this; }
  i32(n) { this.byte(0x41); this.signed(n | 0); return this; }
  i64(n) { this.byte(0x42); this.signed(typeof n === 'bigint' || Number.isSafeInteger(n) ? n : BigInt(n)); return this; }
  f32(n) { float[0] = n; this.byte(0x43); this.bytes(floatBytes); return this; }
  f64(n) { double[0] = n; this.byte(0x44); this.bytes(doubleBytes); return this; }
  v128(bytes) { this.byte(0xfd); this.byte(12); this.bytes(bytes); return this; }
  shuffle(lanes) { this.byte(0xfd); this.byte(13); this.bytes(lanes); return this; }
  lane(n, k) { this.byte(0xfd); this.byte(FD_LANES[n]); this.byte(k); return this; }
  mem(n, offset = 0, lane) { // alignment is only a hint, and 1 is always right
    this.code(MEMORY, n); this.byte(0); this.unsigned(offset);
    if (lane !== undefined) this.byte(lane);
    return this;
  }
  atomic(n, offset = 0) { const l = ATOMICS[n]; this.byte(0xfe); this.byte(l[0]); this.byte(l[1]); this.unsigned(offset); return this; } // here the alignment has to be the real one
  fence() { this.byte(0xfe); this.byte(3); this.byte(0); return this; }
  copy() { this.byte(0xfc); this.byte(10); this.byte(0); this.byte(0); return this; }
  fill() { this.byte(0xfc); this.byte(11); this.byte(0); return this; }
  block(t = NONE) { this.byte(0x02); this.byte(t); this.depth++; return this; }
  loop(t = NONE) { this.byte(0x03); this.byte(t); this.depth++; return this; }
  if(t = NONE) { this.byte(0x04); this.byte(t); this.depth++; return this; }
  end() { this.byte(0x0b); this.depth--; return this; }
  br(label) { this.byte(0x0c); this.unsigned(this.depth - label); return this; } // label: the depth right after it was opened
  brIf(label) { this.byte(0x0d); this.unsigned(this.depth - label); return this; }
  brTable(labels, other) { this.byte(0x0e); this.unsigned(labels.length); for (let k = 0; k < labels.length; k++) this.unsigned(this.depth - labels[k]); this.unsigned(this.depth - other); return this; }
  call(f) { this.byte(0x10); this.unsigned(f); return this; }
  callIndirect(type) { this.byte(0x11); this.unsigned(type); this.byte(0); return this; }
  tail(f) { if (!JUMPS) return this.call(f).op('return'); this.byte(0x12); this.unsigned(f); return this; }
  near(f, tail = false) { if (tail && !JUMPS) return this.near(f).op('return'); this.byte(tail ? 0x12 : 0x10); this.moves.push(this.n); this.byte((f & 127) | 128); this.byte(((f >> 7) & 127) | 128); this.byte((f >> 14) & 127); return this; } // always three bytes, so that the number can be changed when the function goes to another module
  tailIndirect(type) { if (!JUMPS) return this.callIndirect(type).op('return'); this.byte(0x13); this.unsigned(type); this.byte(0); return this; }
}

// One finished function as bytes, its length first. Kept as they are, 80,000 functions take a tenth of what lists of numbers take.
// The body is used up by this.
export function packed(body) { // -> { bytes, moves }
  const { locals, moves } = body, l = new Bytes(), all = new Bytes(); let runs = 0;
  for (let k = 0; k < locals.length; k++) if (locals[k] !== locals[k - 1]) runs++;
  l.unsigned(runs); for (let k = 0, from = 0; k < locals.length; k++) if (locals[k] !== locals[k + 1]) { l.unsigned(k + 1 - from); l.byte(locals[k]); from = k + 1; }
  all.unsigned(l.n + body.n + 1); const head = all.n + l.n, bytes = new Uint8Array(head + body.n + 1);
  bytes.set(all.out); bytes.set(l.out, all.n); bytes.set(body.out, head); bytes[bytes.length - 1] = 0x0b; l.over(); all.over(); body.over();
  for (let k = 0; k < moves.length; k++) moves[k] += head; return { bytes, moves };
}
export function move({ bytes, moves }, by) { for (let k = 0; k < moves.length; k++) { const at = moves[k], f = ((bytes[at] & 127) | ((bytes[at + 1] & 127) << 7) | (bytes[at + 2] << 14)) + by; bytes[at] = (f & 127) | 128; bytes[at + 1] = ((f >> 7) & 127) | 128; bytes[at + 2] = f >> 14; } }

// types: [[params], [results]]; imports: {module, name, func | memory | table}; functions: {type, body or bytes}; elements: [table slot, function index]
// block: [first function, how many], put into the table one after another from the slot that the imported number says.
export function module({ types, imports, functions, elements = [], exports = [], block = null }) {
  const file = new Bytes(); file.bytes([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
  const section = (id, count, write) => { const s = new Bytes(); s.unsigned(count); write(s); file.byte(id); file.unsigned(s.n); file.bytes(s.out); s.over(); };
  const text = (s, t) => { const b = new TextEncoder().encode(t); s.unsigned(b.length); s.bytes(b); };
  section(1, types.length, (s) => { for (const [p, r] of types) { s.byte(0x60); s.unsigned(p.length); s.bytes(p); s.unsigned(r.length); s.bytes(r); } });
  section(2, imports.length, (s) => {
    for (const i of imports) {
      text(s, i.module); text(s, i.name);
      if (i.func !== undefined) { s.byte(0); s.unsigned(i.func); } else if (i.number) s.bytes([3, 0x7f, 0]); else if (i.memory) { s.byte(2); s.byte(i.memory.shared ? 3 : i.memory.max ? 1 : 0); s.unsigned(i.memory.min); if (i.memory.max) s.unsigned(i.memory.max); } else { s.bytes([1, 0x70, 0]); s.unsigned(i.table.min); }
    }
  });
  section(3, functions.length, (s) => { for (const f of functions) s.unsigned(f.type); });
  if (exports.length) section(7, exports.length, (s) => { for (const [name, f] of exports) { text(s, name); s.byte(0); s.unsigned(f); } });
  if (block) section(9, 1, (s) => { s.bytes([0, 0x23, 0, 0x0b]); s.unsigned(block[1]); for (let k = 0; k < block[1]; k++) s.unsigned(block[0] + k); });
  if (elements.length) section(9, elements.length, (s) => { for (const [slot, f] of elements) { s.byte(0); s.byte(0x41); s.signed(slot); s.byte(0x0b); s.byte(1); s.unsigned(f); } });
  const code = functions.map((f) => f.bytes ?? packed(f.body).bytes), count = new Bytes(); count.unsigned(functions.length); let size = count.n; for (const b of code) size += b.length;
  file.byte(10); file.unsigned(size); file.bytes(count.out); count.over();
  const out = new Uint8Array(file.n + size - count.n); out.set(file.out); let p = file.n; file.over();
  for (const b of code) { out.set(b, p); p += b.length; }
  return out;
}

// Whether this browser on this processor turns decimal numbers into whole ones exactly as x86 does (0x80000000 for
// anything too large or not a number). Browsers may offer the processor's own instruction; on other processors it differs.
export const EXACT = (() => {
  try {
    const f = new Body(1); f.get(0).op('f32x4.splat', 'i32x4.relaxed_trunc_f32x4_s').lane('i32x4.extract_lane', 0);
    const g = new Body(1); g.get(0).op('f64x2.splat', 'i32x4.relaxed_trunc_f64x2_s_zero').lane('i32x4.extract_lane', 0);
    const m = module({ types: [[[F32], [I32]], [[F64], [I32]]], imports: [], functions: [{ type: 0, body: f }, { type: 1, body: g }], exports: [['f', 0], ['g', 1]] });
    const e = new WebAssembly.Instance(new WebAssembly.Module(m)).exports;
    return [NaN, 3e9, -3e9, Infinity, -Infinity, 2147483648].every((x) => e.f(x) === -2147483648 && e.g(x) === -2147483648) && e.f(-1.9) === -1 && e.g(2.9) === 2;
  } catch { return false; }
})();

// Writes WebAssembly modules byte by byte.
import { JUMPS } from './jumps.mjs';

export const I32 = 0x7f, I64 = 0x7e, F32 = 0x7d, F64 = 0x7c, V128 = 0x7b, NONE = 0x40;

export function unsigned(out, n) {
  n = BigInt(n);
  do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; out.push(b); } while (n);
}
export function signed(out, n) {
  if (typeof n === 'number' && n >= -64 && n < 64) { out.push(n & 0x7f); return; }
  n = BigInt(n);
  for (;;) {
    const b = Number(n & 0x7fn); n >>= 7n;
    if ((n === 0n && !(b & 0x40)) || (n === -1n && b & 0x40)) { out.push(b); return; }
    out.push(b | 0x80);
  }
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

// The body of one function: plain code goes in, bytes come out.
export class Body {
  out = []; locals = []; depth = 0; moves = []; // moves: where in `out` it names another function of the same module (see near)
  constructor(params = 0) { this.params = params; }
  local(type) { this.locals.push(type); return this.params + this.locals.length - 1; }
  op(...names) { for (const n of names) { const o = OP[n]; if (o !== undefined) this.out.push(o); else this.wide(n); } return this; }
  wide(n) {
    if (FD[n] !== undefined) { this.out.push(0xfd); unsigned(this.out, FD[n]); } else if (FC[n] !== undefined) this.out.push(0xfc, FC[n]); else throw new Error('no wasm operation ' + n);
  }
  get(i) { this.out.push(0x20); unsigned(this.out, i); return this; }
  set(i) { this.out.push(0x21); unsigned(this.out, i); return this; }
  tee(i) { this.out.push(0x22); unsigned(this.out, i); return this; }
  i32(n) { this.out.push(0x41); signed(this.out, n | 0); return this; }
  i64(n) { this.out.push(0x42); signed(this.out, BigInt.asIntN(64, BigInt(n))); return this; }
  f32(n) { this.out.push(0x43, ...new Uint8Array(new Float32Array([n]).buffer)); return this; }
  f64(n) { this.out.push(0x44, ...new Uint8Array(new Float64Array([n]).buffer)); return this; }
  v128(bytes) { this.out.push(0xfd, 12, ...bytes); return this; }
  shuffle(lanes) { this.out.push(0xfd, 13, ...lanes); return this; }
  lane(n, k) { this.out.push(0xfd, FD_LANES[n], k); return this; }
  mem(n, offset = 0, lane) { // alignment is only a hint, and 1 is always right
    if (LOADS[n] !== undefined) this.out.push(LOADS[n]); else { this.out.push(0xfd); unsigned(this.out, FD_LOADS[n] ?? FD_LANE_LOADS[n]); }
    this.out.push(0); unsigned(this.out, offset);
    if (lane !== undefined) this.out.push(lane);
    return this;
  }
  atomic(n, offset = 0) { const [code, size] = ATOMICS[n]; this.out.push(0xfe, code, size); unsigned(this.out, offset); return this; } // here the alignment has to be the real one
  fence() { this.out.push(0xfe, 3, 0); return this; }
  copy() { this.out.push(0xfc, 10, 0, 0); return this; }
  fill() { this.out.push(0xfc, 11, 0); return this; }
  block(t = NONE) { this.out.push(0x02, t); this.depth++; return this; }
  loop(t = NONE) { this.out.push(0x03, t); this.depth++; return this; }
  if(t = NONE) { this.out.push(0x04, t); this.depth++; return this; }
  end() { this.out.push(0x0b); this.depth--; return this; }
  br(label) { this.out.push(0x0c); unsigned(this.out, this.depth - label); return this; } // label: the depth right after it was opened
  brIf(label) { this.out.push(0x0d); unsigned(this.out, this.depth - label); return this; }
  brTable(labels, other) { this.out.push(0x0e); unsigned(this.out, labels.length); for (const l of [...labels, other]) unsigned(this.out, this.depth - l); return this; }
  call(f) { this.out.push(0x10); unsigned(this.out, f); return this; }
  callIndirect(type) { this.out.push(0x11); unsigned(this.out, type); this.out.push(0); return this; }
  tail(f) { if (!JUMPS) return this.call(f).op('return'); this.out.push(0x12); unsigned(this.out, f); return this; }
  near(f, tail = false) { if (tail && !JUMPS) return this.near(f).op('return'); this.out.push(tail ? 0x12 : 0x10); this.moves.push(this.out.length); this.out.push((f & 127) | 128, ((f >> 7) & 127) | 128, (f >> 14) & 127); return this; } // always three bytes, so that the number can be changed when the function goes to another module
  tailIndirect(type) { if (!JUMPS) return this.callIndirect(type).op('return'); this.out.push(0x13); unsigned(this.out, type); this.out.push(0); return this; }
}

// One finished function as bytes, its length first. Kept as they are, 80,000 functions take a tenth of what lists of numbers take.
export function packed(body) { // -> { bytes, moves }
  const b = [], runs = [], all = [];
  for (const t of body.locals) { const last = runs.at(-1); if (last && last[0] === t) last[1]++; else runs.push([t, 1]); }
  unsigned(b, runs.length); for (const [t, n] of runs) { unsigned(b, n); b.push(t); }
  unsigned(all, b.length + body.out.length + 1); const head = all.length + b.length, bytes = new Uint8Array(head + body.out.length + 1);
  bytes.set(all); bytes.set(b, all.length); bytes.set(body.out, head); bytes[bytes.length - 1] = 0x0b; return { bytes, moves: body.moves.map((at) => at + head) };
}
export function move({ bytes, moves }, by) { for (const at of moves) { const f = ((bytes[at] & 127) | ((bytes[at + 1] & 127) << 7) | (bytes[at + 2] << 14)) + by; bytes[at] = (f & 127) | 128; bytes[at + 1] = ((f >> 7) & 127) | 128; bytes[at + 2] = f >> 14; } }
const append = (to, from) => { for (let i = 0; i < from.length; i++) to.push(from[i]); };

// types: [[params], [results]]; imports: {module, name, func | memory | table}; functions: {type, body or bytes}; elements: [table slot, function index]
// block: [first function, how many], put into the table one after another from the slot that the imported number says.
export function module({ types, imports, functions, elements = [], exports = [], block = null }) {
  const file = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
  const section = (id, count, write) => { const s = []; unsigned(s, count); write(s); file.push(id); unsigned(file, s.length); append(file, s); };
  const text = (s, t) => { const b = new TextEncoder().encode(t); unsigned(s, b.length); append(s, b); };
  section(1, types.length, (s) => { for (const [p, r] of types) { s.push(0x60); unsigned(s, p.length); append(s, p); unsigned(s, r.length); append(s, r); } });
  section(2, imports.length, (s) => {
    for (const i of imports) {
      text(s, i.module); text(s, i.name);
      if (i.func !== undefined) { s.push(0); unsigned(s, i.func); } else if (i.number) s.push(3, 0x7f, 0); else if (i.memory) { s.push(2, i.memory.shared ? 3 : i.memory.max ? 1 : 0); unsigned(s, i.memory.min); if (i.memory.max) unsigned(s, i.memory.max); } else { s.push(1, 0x70, 0); unsigned(s, i.table.min); }
    }
  });
  section(3, functions.length, (s) => { for (const f of functions) unsigned(s, f.type); });
  if (exports.length) section(7, exports.length, (s) => { for (const [name, f] of exports) { text(s, name); s.push(0); unsigned(s, f); } });
  if (block) section(9, 1, (s) => { s.push(0, 0x23, 0, 0x0b); unsigned(s, block[1]); for (let k = 0; k < block[1]; k++) unsigned(s, block[0] + k); });
  if (elements.length) section(9, elements.length, (s) => { for (const [slot, f] of elements) { s.push(0, 0x41); signed(s, slot); s.push(0x0b, 1); unsigned(s, f); } });
  const code = functions.map((f) => f.bytes ?? packed(f.body).bytes), count = []; unsigned(count, functions.length);
  file.push(10); unsigned(file, code.reduce((n, b) => n + b.length, count.length)); append(file, count);
  const out = new Uint8Array(code.reduce((n, b) => n + b.length, file.length)); out.set(file); let p = file.length;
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

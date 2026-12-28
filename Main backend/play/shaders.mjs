// Shaders: small programs that run on the graphics card. Windows games ship them compiled for Direct3D 11 (DXBC). This reads
// that code and writes the same program in the browser's own shader language (WGSL). Written from Microsoft's public
// documentation of the format, and checked against the listings that Microsoft's own compiler prints.
import { format } from './formats.mjs';

export const NAMES = ('add and break breakc call callc case continue continuec cut default deriv_rtx deriv_rty discard div dp2 dp3 dp4 else emit emitThenCut endif endloop endswitch eq exp frc ftoi ftou ge iadd if ieq ige ilt imad imax imin imul ine ineg ishl ishr itof label ld ld_ms log loop lt mad min max customdata mov movc mul ne nop not or resinfo ret retc round_ne round_ni round_pi round_z rsq sample sample_c sample_c_lz sample_l sample_d sample_b sqrt switch sincos udiv ult uge umul umad umax umin ushr utof xor '
  + 'dcl_resource dcl_constantbuffer dcl_sampler dcl_indexrange dcl_outputtopology dcl_inputprimitive dcl_maxout dcl_input dcl_input_sgv dcl_input_siv dcl_input_ps dcl_input_ps_sgv dcl_input_ps_siv dcl_output dcl_output_sgv dcl_output_siv dcl_temps dcl_indexableTemp dcl_globalFlags reserved lod gather4 samplepos sampleinfo reserved1 hs_decls hs_control_point_phase hs_fork_phase hs_join_phase emit_stream cut_stream emitThenCut_stream interface_call bufinfo deriv_rtx_coarse deriv_rtx_fine deriv_rty_coarse deriv_rty_fine gather4_c gather4_po gather4_po_c rcp f32tof16 f16tof32 uaddc usubb countbits firstbit_hi firstbit_lo firstbit_shi ubfe ibfe bfi bfrev swapc '
  + 'dcl_stream dcl_function_body dcl_function_table dcl_interface dcl_input_control_point_count dcl_output_control_point_count dcl_tessellator_domain dcl_tessellator_partitioning dcl_tessellator_output_primitive dcl_hs_max_tessfactor dcl_hs_fork_phase_instance_count dcl_hs_join_phase_instance_count dcl_thread_group dcl_uav_typed dcl_uav_raw dcl_uav_structured dcl_tgsm_raw dcl_tgsm_structured dcl_resource_raw dcl_resource_structured ld_uav_typed store_uav_typed ld_raw store_raw ld_structured store_structured atomic_and atomic_or atomic_xor atomic_cmp_store atomic_iadd atomic_imax atomic_imin atomic_umax atomic_umin '
  + 'imm_atomic_alloc imm_atomic_consume imm_atomic_iadd imm_atomic_and imm_atomic_or imm_atomic_xor imm_atomic_exch imm_atomic_cmp_exch imm_atomic_imax imm_atomic_imin imm_atomic_umax imm_atomic_umin sync').split(' ');
const TEMP = 0, INPUT = 1, OUTPUT = 2, ARRAY = 3, NUMBER = 4, SAMPLER = 6, RESOURCE = 7, CONSTANTS = 8, TABLE = 9, PRIMITIVE = 11, DEPTH = 12, NOTHING = 13, MASK = 15, ANY = 30, SHARED = 31, THREAD = 32, GROUP = 33, INSIDE = 34, COVERAGE = 35, FLAT = 36, INSTANCE = 37, DEPTH_MORE = 38, DEPTH_LESS = 39;
const STAGES = ['ps', 'vs', 'gs', 'hs', 'ds', 'cs'], SHAPES = ['', 'buffer', '1d', '2d', '2d-ms', '3d', 'cube', '1d-array', '2d-array', '2d-ms-array', 'cube-array', 'raw', 'structured'], L = 'xyzw';

// ---- reading
function signature(v, at, size, wide) { // which values go in or out, and where
  const list = [], n = v.getUint32(at, true), lead = wide ? 4 : 0;
  for (let k = 0; k < n; k++) {
    const p = at + 8 + k * size + lead; let q = at + v.getUint32(p, true), name = ''; for (let c; (c = v.getUint8(q++)); ) name += String.fromCharCode(c);
    list.push({ name: name.toUpperCase(), index: v.getUint32(p + 4, true), system: v.getUint32(p + 8, true), type: ['', 'u', 'i', 'f'][v.getUint32(p + 12, true)] ?? 'f', reg: v.getUint32(p + 16, true), mask: v.getUint8(p + 20) });
  }
  return list;
}
export function read(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), s = { in: [], out: [], ops: [] };
  if (v.getUint32(0, true) !== 0x43425844) throw new Error('not a compiled Direct3D shader');
  for (let k = 0, n = v.getUint32(28, true); k < n; k++) {
    const at = v.getUint32(32 + k * 4, true), tag = String.fromCharCode(...bytes.subarray(at, at + 4)), p = at + 8;
    if (tag === 'ISGN') s.in = signature(v, p, 24); else if (tag === 'OSGN') s.out = signature(v, p, 24); else if (tag === 'ISG1') s.in = signature(v, p, 32, true); else if (tag === 'OSG1') s.out = signature(v, p, 32, true); else if (tag === 'OSG5') s.out = signature(v, p, 28, true);
    else if (tag === 'SHDR' || tag === 'SHEX') code(s, new Uint32Array(bytes.slice(p, p + v.getUint32(at + 4, true)).buffer));
  }
  return s;
}
function code(s, w) {
  s.stage = STAGES[w[0] >>> 16]; s.model = `${(w[0] >> 4) & 15}.${w[0] & 15}`; let p = 2; const end = w[1];
  const operand = () => {
    const t = w[p++], o = { kind: (t >>> 12) & 255, many: t & 3, index: [] }, mode = (t >> 2) & 3; let more = t >>> 31;
    if (o.many === 2) { if (mode === 0) o.mask = (t >> 4) & 15; o.sel = mode === 1 ? [0, 1, 2, 3].map((k) => (t >> (4 + k * 2)) & 3) : mode === 2 ? Array(4).fill((t >> 4) & 3) : [0, 1, 2, 3]; o.one = mode === 2; }
    while (more) { const e = w[p++]; more = e >>> 31; if ((e & 63) === 1) { const m = (e >> 6) & 255; o.minus = !!(m & 1); o.abs = !!(m & 2); } }
    if (o.kind === NUMBER) { const n = o.many === 2 ? 4 : 1; o.values = [...w.subarray(p, p + n)]; p += n; return o; }
    for (let k = 0, n = (t >>> 20) & 3; k < n; k++) { const how = (t >>> (22 + k * 3)) & 7, i = { at: 0 }; if (how === 0 || how === 3) i.at = w[p++]; else if (how !== 2) throw new Error('a 64-bit place in a shader'); if (how >= 2) i.by = operand(); o.index.push(i); }
    return o;
  };
  while (p < end) {
    const at = p, t = w[p++], id = t & 0x7ff, name = NAMES[id], o = { name, t, args: [] }; let length = (t >>> 24) & 127;
    if (name === 'customdata') { length = w[p++]; if (t >>> 11 === 3) o.table = w.slice(p, at + length); p = at + length; s.ops.push(o); continue; }
    if (!name) throw new Error('shader instruction ' + id);
    for (let more = t >>> 31; more; ) { const e = w[p++]; more = e >>> 31; if ((e & 63) === 1) o.offset = [9, 13, 17].map((b) => ((e >> b) << 28) >> 28); }
    const stop = at + length; o.sat = !!(t & 0x2000); o.nonzero = !!(t & 0x40000);
    if (/^dcl_(temps|maxout|thread_group|indexableTemp|hs_|stream$)/.test(name)) { o.n = [...w.subarray(p, stop)]; p = stop; }
    else if (name.startsWith('dcl_') && !/^dcl_(input|output|uav|tgsm|resource|sampler|constant|indexrange)/.test(name)) p = stop;
    else if (/^dcl_(outputtopology|inputprimitive|input_control|output_control)/.test(name)) p = stop;
    else { while (p < stop && !(name.startsWith('dcl_') && o.args.length)) o.args.push(operand()); o.n = [...w.subarray(p, stop)]; }
    p = stop; s.ops.push(o);
  }
}

// ---- writing. Every register holds four plain 32-bit words, and each instruction says whether it means them as numbers with a
// point (f), whole numbers (i, u) or just bits (r).
const T = { f: 'f32', i: 'i32', u: 'u32', r: 'u32' }, vec = (n, t) => (n === 1 ? T[t] : `vec${n}<${T[t]}>`);
const as = (n, t, x) => (t === 'u' || t === 'r' ? x : `bitcast<${vec(n, t)}>(${x})`), bits = (n, t, x) => (t === 'u' || t === 'r' ? x : `bitcast<${vec(n, 'u')}>(${x})`);
const real = new DataView(new ArrayBuffer(4));
function number(v, t) {
  if (t === 'f') { real.setUint32(0, v); const f = real.getFloat32(0); return Number.isFinite(f) ? (Object.is(f, -0) ? '-0f' : `${Number(f.toPrecision(9))}f`) : `bitcast<f32>(K(${v >>> 0}u))`; }
  return t === 'i' ? (v === 0x80000000 ? 'bitcast<i32>(0x80000000u)' : `${v | 0}i`) : `${v >>> 0}u`;
}
const yes = (n, x) => (n === 1 ? `select(0u, 0xffffffffu, ${x})` : `select(vec${n}<u32>(), vec${n}<u32>(0xffffffffu), ${x})`);
const each = (f) => (n, ...a) => (n === 1 ? f(...a) : `vec${n}(${Array.from({ length: n }, (_, k) => f(...a.map((x) => `(${x}).${L[k]}`))).join(', ')})`);
const same = (n, x) => (n === 1 ? x : `vec${n}(${x})`), shift = (n, x) => `(${x} & ${same(n, '31u')})`;
// what comes out, what goes in, and how it is written; n is how many parts are worked on at once
const fits = (w, o) => `min(${w} & 31u, 32u - (${o} & 31u))`; // bits that would go past the end of the number are left out
const PLAIN = {
  add: ['f', 'ff', (n, a, b) => `${a} + ${b}`], mul: ['f', 'ff', (n, a, b) => `${a} * ${b}`], div: ['f', 'ff', (n, a, b) => `${a} / ${b}`], mad: ['f', 'fff', (n, a, b, c) => `${a} * ${b} + ${c}`], min: ['f', 'ff', (n, a, b) => `min(${a}, ${b})`], max: ['f', 'ff', (n, a, b) => `max(${a}, ${b})`],
  exp: ['f', 'f', (n, a) => `exp2(${a})`], log: ['f', 'f', (n, a) => `log2(${a})`], frc: ['f', 'f', (n, a) => `fract(${a})`], rsq: ['f', 'f', (n, a) => `inverseSqrt(${a})`], sqrt: ['f', 'f', (n, a) => `sqrt(${a})`], rcp: ['f', 'f', (n, a) => `${same(n, '1f')} / ${a}`],
  round_ne: ['f', 'f', (n, a) => `round(${a})`], round_ni: ['f', 'f', (n, a) => `floor(${a})`], round_pi: ['f', 'f', (n, a) => `ceil(${a})`], round_z: ['f', 'f', (n, a) => `trunc(${a})`],
  deriv_rtx: ['f', 'f', (n, a) => `dpdx(${a})`], deriv_rty: ['f', 'f', (n, a) => `dpdy(${a})`], deriv_rtx_coarse: ['f', 'f', (n, a) => `dpdxCoarse(${a})`], deriv_rty_coarse: ['f', 'f', (n, a) => `dpdyCoarse(${a})`], deriv_rtx_fine: ['f', 'f', (n, a) => `dpdxFine(${a})`], deriv_rty_fine: ['f', 'f', (n, a) => `dpdyFine(${a})`],
  lt: ['r', 'ff', (n, a, b) => yes(n, `${a} < ${b}`)], ge: ['r', 'ff', (n, a, b) => yes(n, `${a} >= ${b}`)], eq: ['r', 'ff', (n, a, b) => yes(n, `${a} == ${b}`)], ne: ['r', 'ff', (n, a, b) => yes(n, `${a} != ${b}`)],
  ilt: ['r', 'ii', (n, a, b) => yes(n, `${a} < ${b}`)], ige: ['r', 'ii', (n, a, b) => yes(n, `${a} >= ${b}`)], ieq: ['r', 'uu', (n, a, b) => yes(n, `${a} == ${b}`)], ine: ['r', 'uu', (n, a, b) => yes(n, `${a} != ${b}`)], ult: ['r', 'uu', (n, a, b) => yes(n, `${a} < ${b}`)], uge: ['r', 'uu', (n, a, b) => yes(n, `${a} >= ${b}`)],
  ftoi: ['i', 'f', (n, a) => `${vec(n, 'i')}(${a})`], ftou: ['u', 'f', (n, a) => `${vec(n, 'u')}(${a})`], itof: ['f', 'i', (n, a) => `${vec(n, 'f')}(${a})`], utof: ['f', 'u', (n, a) => `${vec(n, 'f')}(${a})`],
  iadd: ['u', 'uu', (n, a, b) => `${a} + ${b}`], ineg: ['u', 'u', (n, a) => `(~${a}) + ${same(n, '1u')}`], imad: ['u', 'uuu', (n, a, b, c) => `${a} * ${b} + ${c}`], umad: ['u', 'uuu', (n, a, b, c) => `${a} * ${b} + ${c}`], imax: ['i', 'ii', (n, a, b) => `max(${a}, ${b})`], imin: ['i', 'ii', (n, a, b) => `min(${a}, ${b})`], umax: ['u', 'uu', (n, a, b) => `max(${a}, ${b})`], umin: ['u', 'uu', (n, a, b) => `min(${a}, ${b})`],
  and: ['u', 'uu', (n, a, b) => `${a} & ${b}`], or: ['u', 'uu', (n, a, b) => `${a} | ${b}`], xor: ['u', 'uu', (n, a, b) => `${a} ^ ${b}`], not: ['u', 'u', (n, a) => `~${a}`], ishl: ['u', 'uu', (n, a, b) => `${a} << ${shift(n, b)}`], ushr: ['u', 'uu', (n, a, b) => `${a} >> ${shift(n, b)}`], ishr: ['i', 'iu', (n, a, b) => `${a} >> ${shift(n, b)}`],
  mov: ['r', 'r', (n, a) => a], movc: ['r', 'urr', (n, c, a, b) => `select(${b}, ${a}, ${c} != ${vec(n, 'u')}())`], nop: null,
  countbits: ['u', 'u', (n, a) => `countOneBits(${a})`], bfrev: ['u', 'u', (n, a) => `reverseBits(${a})`], firstbit_lo: ['u', 'u', (n, a) => `firstTrailingBit(${a})`], firstbit_hi: ['u', 'u', each((a) => `select(countLeadingZeros(${a}), 0xffffffffu, ${a} == 0u)`)], firstbit_shi: ['u', 'i', each((a) => `highest(${a})`)],
  ubfe: ['u', 'uuu', each((w, o, a) => `extractBits(${a}, ${o} & 31u, ${fits(w, o)})`)], ibfe: ['i', 'uui', each((w, o, a) => `extractBits(${a}, ${o} & 31u, ${fits(w, o)})`)], bfi: ['u', 'uuuu', each((w, o, a, b) => `insertBits(${b}, ${a}, ${o} & 31u, ${fits(w, o)})`)],
  f32tof16: ['u', 'f', each((a) => `pack2x16float(vec2(${a}, 0f))`)], f16tof32: ['f', 'u', each((a) => `unpack2x16float(${a}).x`)],
};
const HELP = {
  K: 'fn K(x: u32) -> u32 { return x; }', highest: 'fn highest(x: i32) -> u32 { let y = bitcast<u32>(select(x, ~x, x < 0i)); return select(countLeadingZeros(y), 0xffffffffu, y == 0u); }',
  high: 'fn high(a: u32, b: u32) -> u32 { let al = a & 0xffffu; let ah = a >> 16u; let bl = b & 0xffffu; let bh = b >> 16u; let m = ah * bl + ((al * bl) >> 16u); let k = (m & 0xffffu) + al * bh; return ah * bh + (m >> 16u) + (k >> 16u); }',
  ihigh: 'fn ihigh(a: u32, b: u32) -> u32 { return high(a, b) - select(0u, b, (a >> 31u) == 1u) - select(0u, a, (b >> 31u) == 1u); }',
  over: 'fn over(a: u32, b: u32) -> u32 { return select(a / max(b, 1u), 0xffffffffu, b == 0u); }', rest: 'fn rest(a: u32, b: u32) -> u32 { return select(a % max(b, 1u), 0xffffffffu, b == 0u); }',
  small: 'fn small(x: u32, m: u32) -> f32 { let e = x >> m; let f = f32(x & ((1u << m) - 1u)) / f32(1u << m); if (e == 0u) { return f * exp2(-14f); } return (1f + f) * exp2(f32(e) - 15f); }',
};
// how the bits of one element of a typed buffer become four values, and back
function unpack(code) {
  const f = format(code); if (!f?.bytes) throw new Error('no such buffer format ' + code);
  const name = { 6: 'rgb32float', 7: 'rgb32uint', 8: 'rgb32sint' }[code] ?? f.name.replace(/-srgb$/, ''), m = /^(bgra|rgba|rgb|rg|r)(8|16|32)(\w+)$/.exec(name), one = f.kind === 'float' ? 0x3f800000 : 1, all = [];
  if (name.startsWith('rg11b10')) return { f, text: 'let q = at(0u); return bitcast<vec4<u32>>(vec4<f32>(small(q & 2047u, 6u), small((q >> 11u) & 2047u, 6u), small(q >> 22u, 5u), 1f));' };
  if (name.startsWith('rgb10a2')) return { f, text: f.kind === 'uint' ? 'let q = at(0u); return vec4<u32>(q & 1023u, (q >> 10u) & 1023u, (q >> 20u) & 1023u, q >> 30u);' : 'let q = at(0u); return bitcast<vec4<u32>>(vec4<f32>(vec4<u32>(q & 1023u, (q >> 10u) & 1023u, (q >> 20u) & 1023u, q >> 30u)) / vec4<f32>(1023f, 1023f, 1023f, 3f));' };
  if (!m) throw new Error('no such buffer format ' + name);
  const [, parts, size, type] = m, n = parts.length, b = +size / 8;
  for (let k = 0; k < 4; k++) {
    const from = parts === 'bgra' && k < 3 ? 2 - k : k; if (k >= n) { all.push(k === 3 ? `${one}u` : '0u'); continue; } if (b === 4) { all.push(`at(${k * 4}u)`); continue; }
    const raw = `extractBits(at(${(from * b) & ~3}u), ${((from * b) & 3) * 8}u + low, ${size}u)`, whole = `extractBits(bitcast<i32>(at(${(from * b) & ~3}u)), ${((from * b) & 3) * 8}u + low, ${size}u)`;
    all.push(type === 'uint' ? raw : type === 'sint' ? `bitcast<u32>(${whole})` : type === 'float' ? `bitcast<u32>(unpack2x16float(${raw}).x)` : type === 'snorm' ? `bitcast<u32>(max(f32(${whole}) / ${2 ** (size - 1) - 1}f, -1f))` : `bitcast<u32>(f32(${raw}) / ${2 ** size - 1}f)`);
  }
  return { f, text: `return vec4<u32>(${all.join(', ')});` };
}
function pack(code) { // -> [words to write], each a piece of WGSL that uses the value v (four plain words)
  const f = format(code), n = f.bytes, name = f.name, x = 'bitcast<vec4<f32>>(v)';
  if (/^(rgba|rg|r)32/.test(name)) return Array.from({ length: n / 4 }, (_, k) => `v.${L[k]}`);
  if (/^(rgba|rg)16float/.test(name)) return [`pack2x16float(${x}.xy)`, `pack2x16float(${x}.zw)`].slice(0, n / 4); if (/^(rgba|rg)16(u|s)int/.test(name)) return ['(v.x & 0xffffu) | (v.y << 16u)', '(v.z & 0xffffu) | (v.w << 16u)'].slice(0, n / 4);
  if (/^(rgba|rg)16unorm/.test(name)) return [`pack2x16unorm(${x}.xy)`, `pack2x16unorm(${x}.zw)`].slice(0, n / 4); if (name.startsWith('rgba8unorm')) return [`pack4x8unorm(${x})`]; if (name.startsWith('bgra8unorm')) return [`pack4x8unorm(${x}.zyxw)`]; if (name === 'rgba8snorm') return [`pack4x8snorm(${x})`]; if (/^rgba8(u|s)int/.test(name)) return ['(v.x & 255u) | ((v.y & 255u) << 8u) | ((v.z & 255u) << 16u) | (v.w << 24u)'];
  throw new Error('cannot write buffers of ' + name);
}
const HOW = { 0: 'perspective', 1: 'flat', 2: 'perspective', 3: 'perspective, centroid', 4: 'linear', 5: 'linear, centroid', 6: 'perspective, sample', 7: 'linear, sample' };
export const PLACES = { info: 15, sampler: 16, view: 32, any: 160, count: 170 }; // where things are bound; constant buffers come first

// what a shader needs from outside: { constants, samplers, views, any, inputs, targets, ... }
export function needs(s) {
  if (s.needs) return s.needs; const o = { stage: s.stage, constants: new Map(), samplers: new Map(), views: new Map(), any: new Map(), inputs: new Map(), targets: [], builtins: new Map(), group: null }, at = (a) => a.index[0].at;
  for (const { name, t, args, n } of s.ops) {
    const a = args[0];
    if (name === 'dcl_constantbuffer') o.constants.set(at(a), a.index[1].at || 4096); else if (name === 'dcl_sampler') o.samplers.set(at(a), { compare: ((t >> 11) & 15) === 1 });
    else if (name === 'dcl_resource') o.views.set(at(a), { shape: SHAPES[(t >> 11) & 31], type: ['', 'f', 'f', 'i', 'u', 'f', 'f'][n[0] & 15] ?? 'f' }); else if (name === 'dcl_resource_raw') o.views.set(at(a), { shape: 'raw' }); else if (name === 'dcl_resource_structured') o.views.set(at(a), { shape: 'structured', stride: n[0] });
    else if (name === 'dcl_uav_typed') o.any.set(at(a), { shape: SHAPES[(t >> 11) & 31], type: ['', 'f', 'f', 'i', 'u', 'f', 'f'][n[0] & 15] ?? 'f' }); else if (name === 'dcl_uav_raw') o.any.set(at(a), { shape: 'raw' }); else if (name === 'dcl_uav_structured') o.any.set(at(a), { shape: 'structured', stride: n[0], counts: !!(t & 0x800000) });
    else if (name === 'dcl_input_ps') { const i = o.inputs.get(at(a)); o.inputs.set(at(a), { how: HOW[(t >> 11) & 15], mask: (i?.mask ?? 0) | a.mask }); }
    else if (/^dcl_input.*_s[gi]v$/.test(name)) { if (!o.builtins.has(at(a))) o.builtins.set(at(a), []); o.builtins.get(at(a)).push({ what: n[0], mask: a.mask }); }
    else if (name === 'dcl_thread_group') o.group = n;
    else if (/^(sample_c|gather4_c|gather4_po_c)/.test(name)) { const r = args.find((x) => x.kind === RESOURCE); o.views.get(at(r)).depth = true; }
    else if (/atomic/.test(name)) { const r = args.find((x) => x.kind === ANY); if (r) { const u = o.any.get(at(r)); if (/alloc|consume/.test(name)) u.counts = true; else u.atomic = true; } }
    else if (name === 'ld_uav_typed') o.any.get(at(args[2])).read = true; else if (name === 'store_uav_typed') o.any.get(at(a)).written = true; else if (/^(sampleinfo|samplepos)$/.test(name)) o.samples = true;
  }
  for (const e of s.out) if (s.stage === 'ps' && e.reg < 8 && e.name === 'SV_TARGET') o.targets[e.reg] = e.type; else if (s.stage === 'ps' && e.name.startsWith('SV_DEPTH')) o.depth = true;
  o.buffers = [...o.views].filter(([, v]) => /buffer|raw|structured/.test(v.shape)).map(([k]) => 't' + k).concat([...o.any].filter(([, v]) => /buffer|raw|structured/.test(v.shape)).map(([k]) => 'u' + k)); // these get a line each in "info"
  return (s.needs = o);
}

// options: group (which bind group), next (a vertex shader's reader: needs().inputs of the pixel shader), kinds { register: type } of
// vertices, formats { t3: code, u0: code } of what is bound, targets [type of each target], two (both colours of one target)
// A geometry shader that only hands its triangle on, often to a layer of a deep picture. The browser has no such stage, so the
// vertex shader does its part: which value goes where, and which layer the triangle is for.
export function passes(s) {
  const temps = new Map(), out = new Map(), sent = [], ops = s.ops.filter((o) => !/^dcl_|^nop$/.test(o.name)), row = (m, k) => { if (!m.has(k)) m.set(k, [0, 0, 0, 0]); return m.get(k); };
  const get = (o, k) => { // a number, or [corner, value, part]
    const part = o.kind === NUMBER ? (o.many === 2 ? k : 0) : o.sel?.[k] ?? k; if (o.abs || (o.minus && o.kind !== NUMBER)) throw 0;
    if (o.kind === NUMBER) return o.values[part] | 0; if (o.kind === TEMP) return row(temps, o.index[0].at)[part]; if (o.kind !== INPUT || o.index.length !== 2) throw 0;
    const [a, b] = o.index.map((i) => i.at + (i.by ? get(i.by, 0) : 0)); if (!Number.isInteger(a) || !Number.isInteger(b)) throw 0; return [a, b, part];
  };
  const SUM = { iadd: (a, b) => (a + b) | 0, ige: (a, b) => (a >= b ? -1 : 0), ilt: (a, b) => (a < b ? -1 : 0), uge: (a, b) => (a >>> 0 >= b >>> 0 ? -1 : 0), ult: (a, b) => (a >>> 0 < b >>> 0 ? -1 : 0), ieq: (a, b) => (a === b ? -1 : 0), ine: (a, b) => (a !== b ? -1 : 0) };
  try {
    for (let at = 0, steps = 0; at < ops.length; at++) {
      const { name, args: [d, a, b], nonzero } = ops[at]; if (++steps > 400) return null;
      if (name === 'ret') break; if (/^emit/.test(name)) { sent.push(new Map([...out].map(([k, v]) => [k, [...v]]))); if (sent.length > 3) return null; continue; } if (/^cut/.test(name) || name === 'loop') continue;
      if (name === 'endloop') { let deep = 0; while (at-- > 0) if (ops[at].name === 'endloop') deep++; else if (ops[at].name === 'loop' && !deep--) break; continue; }
      if (name === 'breakc') { const v = get(d, 0); if (typeof v !== 'number') return null; if (!!v === !!nonzero) { let deep = 0; while (++at < ops.length) if (ops[at].name === 'loop') deep++; else if (ops[at].name === 'endloop' && !deep--) break; } continue; }
      if ((name !== 'mov' && !SUM[name]) || ops[at].sat || (d.kind !== TEMP && d.kind !== OUTPUT) || d.index[0].by) return null;
      const got = [0, 1, 2, 3].map((k) => { if (!(d.mask & (1 << k))) return null; const x = get(a, k); if (name === 'mov') return x; const y = get(b, k); if (typeof x !== 'number' || typeof y !== 'number') throw 0; return SUM[name](x, y); }), to = row(d.kind === TEMP ? temps : out, d.index[0].at); got.forEach((x, k) => { if (x !== null) to[k] = x; });
    }
  } catch (e) { if (e === 0) return null; throw e; }
  const layer = s.out.find((e) => e.system === 4), from = new Map(); if (sent.length !== 3) return null;
  for (const [k, v] of sent[0]) { // every corner has to go the same way, and only the layer may come from another corner
    for (let p = 0; p < 4; p++) { const l = sent.map((m) => m.get(k)[p]); if (l.every((x) => typeof x === 'number' && x === l[0])) continue; if (!l.every((x, c) => Array.isArray(x) && x[1] === l[0][1] && x[2] === l[0][2] && (x[0] === c || k === layer?.reg))) return null; }
    from.set(k, v.map((x) => (Array.isArray(x) ? [x[1], x[2]] : x)));
  }
  return { from, position: s.out.find((e) => e.system === 1), layer };
}

/* Waiting for the whole group (sync) inside an if or a loop only works when every thread of the group goes the same way.
   Direct3D takes the program's word for that where the choice comes from the group's shared memory; the browser wants to be
   sure and refuses the shader. So the first thread decides for all of them, which is the same answer.
   Gives the instructions whose choice is made that way, and the fences that no thread waits at, inside choices of its own. */
export function together(ops) {
  const agree = new Set(), alone = new Set(), all = [], stack = [], OPEN = { if: 1, loop: 1, switch: 1 }, SHUT = { endif: 1, endloop: 1, endswitch: 1 }, waits = (o) => o.name === 'sync' && ((o.t >> 11) & 1) === 1;
  ops.forEach((o, k) => { if (SHUT[o.name]) stack.pop().end = k; else { all.push({ o, k, up: stack.at(-1) }); if (OPEN[o.name]) stack.push(all.at(-1)); } });
  const syncs = all.filter((x) => waits(x.o)); if (!syncs.length) { for (const x of all) if (x.o.name === 'sync' && x.up) alone.add(x.o); return { agree, alone }; }
  const line = (x) => { const l = []; for (let u = x.up; u; u = u.up) l.push(u); return l; }, mark = (x) => { if (agree.has(x.o)) return false; agree.add(x.o); return true; }, held = (x) => x.o.name === 'loop' ? syncs.some((q) => q.k > x.k && q.k < x.end) : agree.has(x.o);
  for (const x of syncs) for (const u of line(x)) if (u.o.name !== 'loop') mark(u);
  for (let more = true; more;) { more = false; for (const x of all) { // leaving a loop that waits, or the shader before a wait, is a choice for all of them too
    const n = x.o.name, up = line(x), to = /^break/.test(n) ? up.find((u) => u.o.name !== 'if') : /^continue/.test(n) ? up.find((u) => u.o.name === 'loop') : null, matters = to ? held(to) : /^retc?$/.test(n) && syncs.some((q) => q.k > x.k || up.some((u) => u.o.name === 'loop' && q.k > u.k && q.k < u.end));
    if (!matters) continue; const between = to ? up.slice(0, up.indexOf(to)) : up; if (between.some((u) => u.o.name === 'loop' && !held(u))) continue; // threads that go round a different number of times can't agree
    for (const u of between) if (u.o.name !== 'loop' && mark(u)) more = true; if (n.endsWith('c') && mark(x)) more = true;
  } }
  for (const x of all) if (x.o.name === 'sync' && !waits(x.o) && line(x).some((u) => !held(u))) alone.add(x.o);
  return { agree, alone };
}

export function write(s, options = {}) {
  const n = needs(s), g = options.group ?? 0, out = [], used = new Set(), code = [], turnOn = new Set(); let pad = '  ', last = 0; const line = (t) => code.push(pad + t), help = (h) => { used.add(h); return h; };
  const group = s.stage === 'cs' ? together(s.ops) : { agree: new Set(), alone: new Set() }, temps = new Map(), ranges = {}, icb = s.ops.find((o) => o.table)?.table, info = `info${g}`;
  for (const { name, args, n: m } of s.ops) if (name === 'dcl_indexrange') ranges[args[0].kind] = true; else if (name === 'dcl_temps') temps.count = m[0]; else if (name === 'dcl_indexableTemp') temps.set(m[0], m[1]);

  // ---- reading and writing one operand
  const place = (i) => (i.by ? (i.at ? `${src(i.by, 'u', [0])} + ${i.at}u` : src(i.by, 'u', [0])) : `${i.at}u`);
  const base = (o) => {
    const [a, b] = o.index;
    switch (o.kind) {
      case TEMP: return `r${a.at}`; case ARRAY: return `x${a.at}[${place(b)}]`; case CONSTANTS: return `cb${g}_${a.at}[${place(b)}]`; case TABLE: return `icb[${place(a)}]`;
      case INPUT: return b ? `v[${place(b)}]` : ranges[INPUT] ? `v[${place(a)}]` : `v${a.at}`; case OUTPUT: return ranges[OUTPUT] ? `o[${place(a)}]` : `o${a.at}`;
      case PRIMITIVE: return 'prim'; case DEPTH: case DEPTH_MORE: case DEPTH_LESS: return 'od'; case MASK: return 'om'; case COVERAGE: return 'cover'; case THREAD: return 'thread'; case GROUP: return 'group'; case INSIDE: return 'inside'; case FLAT: return 'flat_'; case INSTANCE: return 'vec4<u32>()';
      default: throw new Error('shader operand ' + o.kind);
    }
  };
  const single = new Set([PRIMITIVE, DEPTH, DEPTH_MORE, DEPTH_LESS, MASK, FLAT, COVERAGE]);
  function src(o, t, at) { // at: which parts are wanted
    const n = at.length; if (t === 'r' && (o.minus || o.abs)) return bits(n, 'f', src(o, 'f', at));
    let x;
    if (o.kind === NUMBER) { const v = at.map((k) => number(o.values[o.many === 2 ? k : 0], t)); if (v.some((q) => q.includes('K('))) help('K'); x = n === 1 ? v[0] : v.every((q) => q === v[0]) ? `${vec(n, t)}(${v[0]})` : `${vec(n, t)}(${v.join(', ')})`; }
    else if (single.has(o.kind)) x = as(n, t, n === 1 ? base(o) : `vec${n}<u32>(${base(o)})`); else { const parts = at.map((k) => L[(o.sel ?? [0, 0, 0, 0])[k]]).join(''); x = as(n, t, `${base(o)}${parts === 'xyzw' ? '' : '.' + parts}`); }
    if (o.abs) x = `abs(${x})`; if (o.minus) x = t === 'u' ? `(~${x} + ${same(n, '1u')})` : `(-${x})`; return x;
  }
  const parts = (o) => (o.many === 2 ? [0, 1, 2, 3].filter((k) => o.mask & (1 << k)) : [0]);
  function put(o, t, x, sat) { // x: as many values as the operand has parts
    if (o.kind === NOTHING) return; const at = parts(o), n = at.length, to = base(o); if (sat) x = `saturate(${x})`; x = bits(n, t, x);
    if (single.has(o.kind)) line(`${to} = ${x};`); else if (n === 4) line(`${to} = ${x};`); else if (n === 1) line(`${to}.${L[at[0]]} = ${x};`); else { const k = `k${last++}`; line(`let ${k} = ${x}; ${at.map((p, i) => `${to}.${L[p]} = ${k}.${L[i]};`).join(' ')}`); }
  }
  const pick = (o, d, all, t) => { const at = parts(d), l = at.map((k) => L[o.sel[k]]).join(''); return `${all}${l === 'xyzw' ? '' : '.' + l}`; }; // a result, in the order the instruction asks for

  // ---- pictures and buffers
  const view = (o) => (o.kind === ANY ? n.any : n.views).get(o.index[0].at), name = (o) => (o.kind === SHARED ? `g${o.index[0].at}` : o.kind === ANY ? `u${o.index[0].at}` : `t${g}_${o.index[0].at}`), sampler = (o) => `s${g}_${o.index[0].at}`;
  const FLATS = { '1d': 1, '2d': 2, '3d': 3, cube: 3, '1d-array': 1, '2d-array': 2, 'cube-array': 3, '2d-ms': 2, '2d-ms-array': 2 }, size = (v) => FLATS[v.shape], layered = (v) => v.shape.endsWith('array');
  const where = (o, v) => { const k = size(v), at = v.shape.startsWith('1d') ? `vec2<f32>(${src(o, 'f', [0])}, 0.5f)` : src(o, 'f', [0, 1, 2].slice(0, k)); return at + (layered(v) ? `, i32(round(${src(o, 'f', [k])}))` : ''); };
  const nudge = (op, v) => (op.offset?.some((q) => q) && !v.shape.startsWith('cube') ? `, vec${size(v) === 3 ? 3 : 2}<i32>(${op.offset.slice(0, size(v) === 3 ? 3 : 2).map((q) => q + 'i').join(', ')})` : '');
  const four = (v, x) => (v.depth ? `vec4<f32>(${x}, 0f, 0f, 1f)` : x), kindOf = (v) => (v.depth ? 'f' : v.type ?? 'u');
  const word = (o, k) => `${o.kind === SHARED ? 'gw' : 'w'}_${name(o)}(${k})`; // one word of a buffer, 0 when it is past the end
  const sharedAtomic = new Set(s.ops.filter((o) => /atomic/.test(o.name)).flatMap((o) => o.args.filter((a) => a.kind === SHARED).map((a) => a.index[0].at))), tgsm = new Map();
  const stride = (o) => (o.kind === SHARED ? tgsm.get(o.index[0].at).stride : view(o).stride), loose = (o) => (o.kind === SHARED ? sharedAtomic.has(o.index[0].at) : !!view(o).atomic);
  const element = (o, a) => { const v = o.kind === SHARED ? tgsm.get(o.index[0].at) : view(o); if (v.shape === 'structured') return `(${src(a, 'u', [0])} * ${v.stride / 4}u + (${src(a, 'u', [1])} >> 2u))`; if (v.shape === 'raw') return `(${src(a, 'u', [0])} >> 2u)`; if (v.shape === 'buffer') return src(a, 'u', [0]); throw new Error('counting in a picture'); };
  const spot = (o, k) => (o.kind === SHARED ? `g${o.index[0].at}[${k}]` : `${name(o)}[${info}[${line_(o)}].x + ${k}]`), line_ = (o) => 1 + n.buffers.indexOf((o.kind === ANY ? 'u' : 't') + o.index[0].at) + 'u';
  const load = (d, r, k, sat) => { const at = parts(d).map((p) => r.sel[p]), b = `b${last++}`; line(`let ${b} = ${k};`); put(d, 'u', at.length === 1 ? word(r, `${b} + ${at[0]}u`) : `vec${at.length}<u32>(${at.map((p) => word(r, `${b} + ${p}u`)).join(', ')})`); };
  const save = (r, k, x) => { const at = parts(r), b = `b${last++}`; line(`let ${b} = ${k};`); at.forEach((p) => { const q = `${b} + ${p}u`, w = src(x, 'u', [p]); line(r.kind === ANY ? `if (${q} < ${info}[${line_(r)}].y) { ${loose(r) ? `atomicStore(&${spot(r, `(${q})`)}, ${w})` : `${spot(r, `(${q})`)} = ${w}`}; }` : loose(r) ? `atomicStore(&${spot(r, q)}, ${w});` : `${spot(r, q)} = ${w};`); }); };

  // A picture whose parts are in other places than the game thinks (letters are kept as one grey part, and the game looks for them
  // in the transparency). Most phones cannot put them right by themselves, so it is done here. '000r': three times nothing, then the first part.
  const turnOf = (r) => { const v = view(r), c = r.kind === RESOURCE && v.shape !== 'buffer' ? options.formats?.[`t${r.index[0].at}`] : undefined; return c === undefined ? null : format(c)?.swizzle ?? null; };
  const turned = (r, x) => { const w = turnOf(r); if (!w) return x; const t = kindOf(view(r)), id = `turn${last++}`; line(`let ${id} = ${x};`); return `${vec(4, t)}(${[...w].map((c) => ('rgba'.includes(c) ? `${id}.${L['rgba'.indexOf(c)]}` : c + t)).join(', ')})`; };
  const gathered = (r, q, x) => { const w = turnOf(r)?.[q.sel?.[0] ?? 0]; if (!w) return x; const t = kindOf(view(r)); return 'rgba'.includes(w) ? x.replace(/^textureGather\(\d/, `textureGather(${'rgba'.indexOf(w)}`) : `${vec(4, t)}(${w}${t})`; };
  const TEXTURE = {
    sample: (o, v, [, a, r, q]) => `textureSample(${name(r)}, ${sampler(q)}, ${where(a, v)}${nudge(o, v)})`, sample_b: (o, v, [, a, r, q, b]) => `textureSampleBias(${name(r)}, ${sampler(q)}, ${where(a, v)}, ${src(b, 'f', [0])}${nudge(o, v)})`,
    sample_l: (o, v, [, a, r, q, b]) => `textureSampleLevel(${name(r)}, ${sampler(q)}, ${where(a, v)}, ${v.depth ? `i32(${src(b, 'f', [0])})` : src(b, 'f', [0])}${nudge(o, v)})`,
    sample_d: (o, v, [, a, r, q, x, y]) => { const k = [0, 1, 2].slice(0, size(v)), d = (e) => (v.shape.startsWith('1d') ? `vec2<f32>(${src(e, 'f', [0])}, 0f)` : src(e, 'f', k)); return `textureSampleGrad(${name(r)}, ${sampler(q)}, ${where(a, v)}, ${d(x)}, ${d(y)}${nudge(o, v)})`; },
    sample_c: (o, v, [, a, r, q, b]) => `textureSampleCompare(${name(r)}, ${sampler(q)}, ${where(a, v)}, ${src(b, 'f', [0])}${nudge(o, v)})`, sample_c_lz: (o, v, [, a, r, q, b]) => `textureSampleCompareLevel(${name(r)}, ${sampler(q)}, ${where(a, v)}, ${src(b, 'f', [0])}${nudge(o, v)})`,
    gather4: (o, v, [, a, r, q]) => `textureGather(${v.depth ? '' : `${q.sel?.[0] ?? 0}, `}${name(r)}, ${sampler(q)}, ${where(a, v)}${nudge(o, v)})`, gather4_c: (o, v, [, a, r, q, b]) => `textureGatherCompare(${name(r)}, ${sampler(q)}, ${where(a, v)}, ${src(b, 'f', [0])}${nudge(o, v)})`,
    gather4_po: (o, v, [, a, f, r, q]) => `textureGather(${v.depth ? '' : `${q.sel?.[0] ?? 0}, `}${name(r)}, ${sampler(q)}, ${src(a, 'f', [0, 1])} + vec2<f32>(${src(f, 'i', [0, 1])}) / vec2<f32>(textureDimensions(${name(r)}))${layered(v) ? `, i32(round(${src(a, 'f', [2])}))` : ''})`,
    gather4_po_c: (o, v, [, a, f, r, q, b]) => `textureGatherCompare(${name(r)}, ${sampler(q)}, ${src(a, 'f', [0, 1])} + vec2<f32>(${src(f, 'i', [0, 1])}) / vec2<f32>(textureDimensions(${name(r)}))${layered(v) ? `, i32(round(${src(a, 'f', [2])}))` : ''}, ${src(b, 'f', [0])})`,
  };
  const cell = (a, v, move) => { const k = size(v), t = v.shape.startsWith('1d') ? `vec2<i32>(${src(a, 'i', [0])}, 0i)` : src(a, 'i', [0, 1, 2].slice(0, k)), m = move?.some((q) => q) ? ` + vec${Math.max(2, k)}<i32>(${move.slice(0, Math.max(2, k)).map((q) => q + 'i').join(', ')})` : ''; return `${t}${m}${layered(v) ? `, ${src(a, 'i', [k])}` : ''}`; };
  const all = (v, x) => (v.depth ? `vec4<f32>(${x}, 0f, 0f, 1f)` : x), choose = (o, x) => { if (!group.agree.has(o)) return x; const id = last++; line(`if (flat_ == 0u) { decided = ${x}; } let d${id} = workgroupUniformLoad(&decided);`); return `d${id}`; }, test = (o, a) => `${choose(o, src(a, 'u', [0]))} ${o.nonzero ? '!=' : '=='} 0u`, ATOM = { iadd: 'Add', and: 'And', or: 'Or', xor: 'Xor', imax: 'Max', imin: 'Min', umax: 'Max', umin: 'Min', exch: 'Exchange' };

  function step(o) {
    const { name: op, args: a } = o, [d] = a, p = PLAIN[op];
    if (p) {
      const at = parts(d), k = at.length, raw = op === 'mov' && (o.sat || a[1].minus || a[1].abs) ? 'f' : op === 'movc' && (o.sat || a[2].minus || a[2].abs || a[3].minus || a[3].abs) ? 'f' : null; if (d.kind === NOTHING) return;
      return put(d, raw ?? p[0], p[2](k, ...a.slice(1).map((x, i) => src(x, raw && p[1][i] === 'r' ? raw : p[1][i], at))), o.sat);
    }
    if (TEXTURE[op]) {
      const r = a.find((x) => x.kind === RESOURCE), v = view(r), t = kindOf(v), k = parts(d).length, x = TEXTURE[op](o, v, a); let got = `q${last++}`, whole = op.startsWith('gather') ? (op.endsWith('_c') ? x : gathered(r, a.find((y) => y.kind === SAMPLER), x)) : op.startsWith('sample_c') ? `vec4<f32>(${x})` : turned(r, all(v, x)); line(`let ${got} = ${whole};`);
      return put(d, t, pick(r, d, got), o.sat);
    }
    switch (op) {
      case 'dp2': case 'dp3': case 'dp4': { const at = [0, 1, 2, 3].slice(0, +op[2]), k = parts(d).length; return put(d, 'f', same(k, `dot(${src(a[1], 'f', at)}, ${src(a[2], 'f', at)})`), o.sat); }
      case 'sincos': { const x = [a[0], a[1]].map((q, i) => (q.kind === NOTHING ? null : `${i ? 'cos' : 'sin'}(${src(a[2], 'f', parts(q))})`)), t = last++; x.forEach((e, i) => e && line(`let ${'sc'[i]}${t} = ${e};`)); x.forEach((e, i) => e && put(a[i], 'f', `${'sc'[i]}${t}`, o.sat)); return; }
      case 'udiv': case 'imul': case 'umul': {
        const t = last++, f = op === 'udiv' ? ['over', 'rest'] : [op === 'imul' ? 'ihigh' : 'high', null]; [0, 1].forEach((i) => { const q = a[i]; if (q.kind === NOTHING) return; const at = parts(q), [x, y] = [src(a[2], 'u', at), src(a[3], 'u', at)]; if (f[i]) { help(f[i]); if (f[i] === 'ihigh') help('high'); } line(`let ${'hl'[i]}${t} = ${f[i] ? each((m, w) => `${f[i]}(${m}, ${w})`)(at.length, x, y) : `${x} * ${y}`};`); });
        [0, 1].forEach((i) => a[i].kind !== NOTHING && put(a[i], 'u', `${'hl'[i]}${t}`)); return;
      }
      case 'uaddc': case 'usubb': { const t = last++, at = parts(a[0].kind === NOTHING ? a[1] : a[0]), k = at.length, [x, y] = [src(a[2], 'u', at), src(a[3], 'u', at)], z = vec(k, 'u'); line(`let e${t} = ${x} ${op === 'uaddc' ? '+' : '-'} ${y}; let f${t} = select(${z}(), ${same(k, '1u')}, ${op === 'uaddc' ? `e${t} < ${x}` : `${x} < ${y}`});`); put(a[0], 'u', `e${t}`); return put(a[1], 'u', `f${t}`); }
      case 'swapc': { const t = last++, at = parts(a[0]), at1 = parts(a[1]), c = (l) => `${src(a[2], 'u', l)} != ${vec(l.length, 'u')}()`; line(`let e${t} = select(${src(a[3], 'r', at)}, ${src(a[4], 'r', at)}, ${c(at)}); let f${t} = select(${src(a[4], 'r', at1)}, ${src(a[3], 'r', at1)}, ${c(at1)});`); put(a[0], 'r', `e${t}`); return put(a[1], 'r', `f${t}`); }
      case 'ld': case 'ld_ms': {
        const [, c, r, m] = a, v = view(r), t = kindOf(v), got = `q${last++}`; if (v.shape === 'buffer') { line(`let ${got} = e_${name(r)}(${src(c, 'u', [0])});`); return put(d, 'u', pick(r, d, got)); }
        line(`let ${got} = ${turned(r, all(v, `textureLoad(${name(r)}, ${cell(c, v, o.offset)}, ${op === 'ld' ? src(c, 'i', [3]) : src(m, 'i', [0])})`))};`); return put(d, t, pick(r, d, got));
      }
      case 'ld_uav_typed': { const [, c, r] = a, v = view(r), got = `q${last++}`; if (v.shape === 'buffer') { line(`let ${got} = e_${name(r)}(${src(c, 'u', [0])});`); return put(d, 'u', pick(r, d, got)); } line(`let ${got} = textureLoad(${name(r)}, ${cell(c, v)});`); return put(d, v.type, pick(r, d, got)); }
      case 'store_uav_typed': { const v = view(d), [, c, x] = a; if (v.shape === 'buffer') return line(`p_${name(d)}(${src(c, 'u', [0])}, ${src(x, 'u', [0, 1, 2, 3])});`); return line(`textureStore(${name(d)}, ${cell(c, v)}, ${src(x, v.type, [0, 1, 2, 3])});`); }
      case 'ld_raw': return load(d, a[2], `(${src(a[1], 'u', [0])} >> 2u)`); case 'ld_structured': return load(d, a[3], `${src(a[1], 'u', [0])} * ${stride(a[3]) / 4}u + (${src(a[2], 'u', [0])} >> 2u)`);
      case 'store_raw': return save(d, `(${src(a[1], 'u', [0])} >> 2u)`, a[2]); case 'store_structured': return save(d, `${src(a[1], 'u', [0])} * ${stride(d) / 4}u + (${src(a[2], 'u', [0])} >> 2u)`, a[3]);
      case 'resinfo': {
        const [, m, r] = a, v = view(r), how = (o.t >> 11) & 3, k = size(v), lv = `i32(${src(m, 'u', [0])})`, ms = v.shape.startsWith('2d-ms'), id = last++; line(`let z${id} = textureDimensions(${name(r)}${ms || r.kind === ANY ? '' : `, ${lv}`});`);
        const f = how === 2 ? (q) => q : (q) => `bitcast<u32>(f32(${q}))`, inv = how === 1 ? (q) => `bitcast<u32>(1f / f32(${q}))` : f, dims = [`z${id}.x`, k > 1 || v.shape.startsWith('1d') ? `z${id}.y` : null, v.shape === '3d' ? `z${id}.z` : null], w = [inv(dims[0]), v.shape === '1d' ? '0u' : v.shape === '1d-array' ? f(`textureNumLayers(${name(r)})`) : inv(dims[1]), v.shape === '3d' ? inv(dims[2]) : layered(v) && k !== 1 ? f(`textureNumLayers(${name(r)})`) : '0u', f(ms || r.kind === ANY ? '1u' : `textureNumLevels(${name(r)})`)];
        line(`let q${id} = vec4<u32>(${w.join(', ')});`); return put(d, 'u', pick(r, d, `q${id}`));
      }
      case 'bufinfo': { const r = a[1], v = view(r); return put(d, 'u', same(parts(d).length, `${info}[${line_(r)}].z`)); }
      case 'sampleinfo': return put(d, (o.t >> 11) & 3 ? 'u' : 'f', same(parts(d).length, (o.t >> 11) & 3 ? '1u' : '1f')); case 'samplepos': return put(d, 'f', same(parts(d).length, '0f'));
      case 'lod': { const [, c, r, q] = a, v = view(r), k = size(v), at = [0, 1, 2].slice(0, k), id = last++, x = src(c, 'f', at); line(`let z${id} = ${vec(k, 'f')}(textureDimensions(${name(r)})${k === 1 ? '.x' : ''}); let a${id} = dpdx(${x}) * z${id}; let c${id} = dpdy(${x}) * z${id}; let q${id} = vec4<f32>(vec2<f32>(0.5f * log2(max(max(dot(a${id}, a${id}), dot(c${id}, c${id})), 1e-12f))), 0f, 0f);`.replace(/dot\((\w+), \1\)/g, k === 1 ? '$1 * $1' : '$&')); line(`let y${id} = vec4<f32>(clamp(q${id}.x, 0f, f32(textureNumLevels(${name(r)}) - 1u)), q${id}.y, 0f, 0f);`); return put(d, 'f', pick(r, d, `y${id}`)); }
      case 'imm_atomic_alloc': return put(d, 'u', `atomicAdd(&c_${name(a[1])}, 1u)`); case 'imm_atomic_consume': return put(d, 'u', `atomicSub(&c_${name(a[1])}, 1u) - 1u`);
      case 'atomic_cmp_store': case 'imm_atomic_cmp_exch': { const [r, at, c, x] = op === 'atomic_cmp_store' ? a : a.slice(1), id = last++; line(`var y${id} = ${src(c, 'u', [0])}; loop { let z = atomicCompareExchangeWeak(&${spot(r, element(r, at))}, ${src(c, 'u', [0])}, ${src(x, 'u', [0])}); y${id} = z.old_value; if (z.exchanged || z.old_value != ${src(c, 'u', [0])}) { break; } }`); return op.startsWith('imm') ? put(d, 'u', `y${id}`) : undefined; }
      case 'sync': { const f = (o.t >> 11) & 15; if (group.alone.has(o)) return; if (f & 6 && !(f & 1)) return line('storageBarrier();'); if (f & 1) line('workgroupBarrier();'); if (f & 12) line('storageBarrier();'); return; }
      case 'discard': return line(`if (${test(o, d)}) { discard; }`); case 'if': line(`if (${test(o, d)}) {`); pad += '  '; return; case 'else': pad = pad.slice(2); line('} else {'); pad += '  '; return;
      case 'loop': line('loop {'); pad += '  '; return; case 'endif': case 'endloop': pad = pad.slice(2); return line('}'); case 'break': case 'continue': return line(op + ';'); case 'breakc': return line(`if (${test(o, d)}) { break; }`); case 'continuec': return line(`if (${test(o, d)}) { continue; }`); case 'ret': return line('return;'); case 'retc': return line(`if (${test(o, d)}) { return; }`);
      case 'switch': line(`switch (${group.agree.has(o) ? `bitcast<i32>(${choose(o, src(d, 'u', [0]))})` : src(d, 'i', [0])}) {`); s.cases = [...(s.cases ?? []), { open: false, labels: [], other: false }]; pad += '  '; return;
      case 'case': case 'default': { const c = s.cases.at(-1); if (c.open) { pad = pad.slice(2); line('}'); c.open = false; } c.labels.push(op === 'default' ? 'default' : `${src(d, 'i', [0])}`); if (op === 'default') c.other = true; return; }
      case 'endswitch': { const c = s.cases.pop(); if (c.labels.length) begin(c); if (c.open) { pad = pad.slice(2); line('}'); } if (!c.other) line('default: {}'); pad = pad.slice(2); return line('}'); }
    }
    const m = /^(imm_)?atomic_(\w+)$/.exec(op); if (m && ATOM[m[2]]) {
      const [r, at, x] = m[1] ? a.slice(1) : a, signed = /^i(max|min)/.test(m[2]); // the card's atomics here work on unsigned numbers: signed ones are compared with the sign turned round
      if (signed) { const id = last++, q = `&${spot(r, element(r, at))}`; line(`var y${id} = atomicLoad(${q}); loop { let z = atomicCompareExchangeWeak(${q}, y${id}, bitcast<u32>(${m[2].slice(1)}(bitcast<i32>(y${id}), ${src(x, 'i', [0])}))); if (z.exchanged) { break; } y${id} = z.old_value; }`); return m[1] ? put(d, 'u', `y${id}`) : undefined; }
      const e = `atomic${ATOM[m[2]]}(&${spot(r, element(r, at))}, ${src(x, 'u', [0])})`; return m[1] && d.kind !== NOTHING ? put(d, 'u', e) : line(e + ';');
    }
    throw new Error('shader instruction ' + op);
  }
  const begin = (c) => { line(c.labels.length === 1 && c.labels[0] === 'default' ? 'default: {' : `case ${c.labels.join(', ')}: {`); pad += '  '; c.labels = []; c.open = true; };

  // ---- the body
  for (const o of s.ops) {
    if (o.name === 'dcl_tgsm_raw') tgsm.set(o.args[0].index[0].at, { shape: 'raw', words: o.n[0] / 4 }); else if (o.name === 'dcl_tgsm_structured') tgsm.set(o.args[0].index[0].at, { shape: 'structured', stride: o.n[0], words: (o.n[0] * o.n[1]) / 4 });
    if (o.name.startsWith('dcl_') || o.table || o.name === 'nop' || o.name === 'customdata') continue;
    const c = s.cases?.at(-1); if (c?.labels.length && o.name !== 'case' && o.name !== 'default' && o.name !== 'endswitch') begin(c); step(o);
  }
  if (/^\s*return;$/.test(code.at(-1))) code.pop();

  // ---- what is outside
  const at = (kind, k) => `@group(${g}) @binding(${kind + k})`, count = (k) => 1 + n.buffers.indexOf(k) + 'u', body = code.join('\n'), first = [...n.builtins.values()].flat().some((b) => (s.stage === 'vs' ? b.what === 6 || b.what === 8 : b.what === 4)); n.info = !!(n.buffers.length || first || options.after);
  for (const [k, m] of n.constants) out.push(`${at(0, k)} var<uniform> cb${g}_${k}: array<vec4<u32>, ${m}>;`);
  if (n.info) out.push(`${at(PLACES.info, 0)} var<uniform> ${info}: array<vec4<u32>, ${1 + n.buffers.length}>;`);
  for (const [k, m] of n.samplers) out.push(`${at(PLACES.sampler, k)} var s${g}_${k}: sampler${m.compare ? '_comparison' : ''};`);
  const words = (id, key, v, mode) => { // a buffer is a row of words
    const small = mode && v.written && v.shape === 'buffer' && unpack(options.formats?.[key] ?? 2).f.bytes < 4, loose = mode && (v.atomic || small); out.push( // small: neighbours in one word may be written at the same moment
      `${at(mode ? PLACES.any : PLACES.view, +key.slice(1))} var<storage, ${mode ? 'read_write' : 'read'}> ${id}: array<${loose ? 'atomic<u32>' : 'u32'}>;`);
    const one = (q) => (loose ? `atomicLoad(&${id}[${q}])` : `${id}[${q}]`); out.push(`fn w_${id}(k: u32) -> u32 { if (k >= ${info}[${count(key)}].y) { return 0u; } return ${one(`${info}[${count(key)}].x + k`)}; }`);
    if (v.shape !== 'buffer') return; const u = unpack(options.formats?.[key] ?? 2); if (u.text.includes('small(')) help('small'); const b = u.f.bytes; // x counts bytes for these, so that small elements can start anywhere
    out.push(`fn e_${id}(i: u32) -> vec4<u32> { if (i >= ${info}[${count(key)}].z) { return vec4<u32>(); } let byte = ${info}[${count(key)}].w + i * ${b}u; let low = (byte & 3u) * 8u; ${u.text.replace(/at\((\d+)u\)/g, (_, q) => one(`(byte >> 2u) + ${q / 4}u`)).replace(/\+ low/g, b < 4 ? '+ low' : '+ 0u')} }`);
    if (v.written) out.push(`fn p_${id}(i: u32, v: vec4<u32>) { if (i >= ${info}[${count(key)}].z) { return; } let byte = ${info}[${count(key)}].w + i * ${b}u; ${b < 4 ? `let low = (byte & 3u) * 8u; let all = ${b === 1 ? 'packed(v) & 255u' : 'packed(v) & 65535u'}; atomicAnd(&${id}[byte >> 2u], ~(${2 ** (b * 8) - 1}u << low)); atomicOr(&${id}[byte >> 2u], all << low);`.replace(/packed\(v\)/, narrow(u.f)) : pack(options.formats?.[key] ?? 2).map((x, q) => (loose ? `atomicStore(&${id}[(byte >> 2u) + ${q}u], ${x});` : `${id}[(byte >> 2u) + ${q}u] = ${x};`)).join(' ')} }`);
  };
  const narrow = (f) => (f.name.endsWith('unorm') ? `u32(round(saturate(bitcast<f32>(v.x)) * ${2 ** (f.bytes * 8) - 1}f))` : f.name === 'r16float' ? 'pack2x16float(vec2<f32>(bitcast<f32>(v.x), 0f))' : 'v.x');
  const SHAPE = (v) => v.shape.replace(/^1d/, '2d').replace('-ms-array', '-ms').replace('-', '_');
  for (const [k, v] of n.views) { const id = `t${g}_${k}`; if (/buffer|raw|structured/.test(v.shape)) words(id, 't' + k, v, false); else out.push(`${at(PLACES.view, k)} var ${id}: ${v.depth ? `texture_depth_${SHAPE(v)}` : v.shape.startsWith('2d-ms') ? `texture_multisampled_2d<${T[v.type]}>` : `texture_${SHAPE(v)}<${T[v.type]}>`};`); }
  for (const [k, v] of n.any) { const id = `u${k}`; if (/buffer|raw|structured/.test(v.shape)) words(id, id, v, true); else out.push(`${at(PLACES.any, k)} var ${id}: texture_storage_${SHAPE(v).replace('cube', '2d')}<${options.formats?.[id] ? format(options.formats[id]).name.replace('-srgb', '') : v.type === 'f' ? 'rgba16float' : v.type === 'u' ? 'r32uint' : 'r32sint'}, ${v.read ? 'read_write' : 'write'}>;`); if (v.counts) out.push(`${at(PLACES.count, k)} var<storage, read_write> c_${id}: atomic<u32>;`); }
  for (const [k, v] of tgsm) { const loose = sharedAtomic.has(k); out.push(`var<workgroup> g${k}: array<${loose ? 'atomic<u32>' : 'u32'}, ${v.words}>;`, `fn gw_g${k}(k: u32) -> u32 { return ${loose ? `atomicLoad(&g${k}[k])` : `g${k}[k]`}; }`); }
  if (group.agree.size) out.push('var<workgroup> decided: u32;');
  if (icb) out.push(`const icb = array<vec4<u32>, ${icb.length / 4}>(${Array.from({ length: icb.length / 4 }, (_, k) => `vec4<u32>(${[...icb.subarray(k * 4, k * 4 + 4)].map((x) => x + 'u').join(', ')})`).join(', ')});`);

  // ---- the way in and out
  const ins = [], set = [], outs = [], end = [], inputs = new Set(), regs = (kind) => new Set(s.ops.filter((o) => o.name.startsWith(kind === INPUT ? 'dcl_input' : 'dcl_output') && o.args[0]?.kind === kind).map((o) => o.args[0].index.at(-1).at));
  const vIn = regs(INPUT), vOut = regs(OUTPUT), V = (k) => (ranges[INPUT] ? `v[${k}]` : `v${k}`); let O = (k) => (ranges[OUTPUT] ? `o[${k}]` : `o${k}`);
  if (ranges[INPUT]) out.push(`var<private> v: array<vec4<u32>, ${Math.max(...vIn) + 1}>;`); else for (const k of vIn) out.push(`var<private> v${k}: vec4<u32>;`);
  if (ranges[OUTPUT]) out.push(`var<private> o: array<vec4<u32>, ${Math.max(...vOut) + 1}>;`); else for (const k of vOut) out.push(`var<private> o${k}: vec4<u32>;`);
  const special = (id, builtin, value, type = 'vec3<u32>', holds = 'vec4<u32>') => { if (!new RegExp(`\\b${id}\\b`).test(body)) return; out.push(`var<private> ${id}: ${holds};`); ins.push(`@builtin(${builtin}) in_${id}: ${type}`); set.push(`${id} = ${value(`in_${id}`)};`); };
  special('thread', 'global_invocation_id', (x) => `vec4<u32>(${x}, 0u)`); special('group', 'workgroup_id', (x) => `vec4<u32>(${x}, 0u)`); special('inside', 'local_invocation_id', (x) => `vec4<u32>(${x}, 0u)`); special('flat_', 'local_invocation_index', (x) => x, 'u32', 'u32'); special('cover', 'sample_mask', (x) => x, 'u32', 'u32');
  if (/\bprim\b/.test(body)) { turnOn.add('primitive_index'); special('prim', 'primitive_index', (x) => x, 'u32', 'u32'); }
  const letters = (m) => [0, 1, 2, 3].filter((k) => m & (1 << k)), DONE = {};
  if (s.stage === 'vs') for (const e of s.in) if (!e.system && vIn.has(e.reg)) { const t = options.kinds?.[e.reg] ?? e.type; if (!inputs.has(e.reg)) { inputs.add(e.reg); ins.push(`@location(${e.reg}) in_${e.reg}: ${vec(4, t)}`); set.push(`${V(e.reg)} = ${bits(4, t, `in_${e.reg}`)};`); } }
  if (s.stage === 'ps') for (const [k, i] of n.inputs) { const flat = i.how === 'flat'; ins.push(`@location(${k}) @interpolate(${i.how}) in_${k}: vec4<${flat ? 'u32' : 'f32'}>`); set.push(`${V(k)} = ${flat ? `in_${k}` : bits(4, 'f', `in_${k}`)};`); }
  const BUILT = { 1: ['position', 'vec4<f32>', (x) => `bitcast<vec4<u32>>(vec4<f32>(${x}.xyz, 1f / ${x}.w))`], 6: ['vertex_index', 'u32', (x) => `(${x} - ${info}[0].x)`], 8: ['instance_index', 'u32', (x) => `(${x} - ${info}[0].y)`], 7: ['primitive_index', 'u32', (x) => x], 9: ['front_facing', 'bool', (x) => `select(0u, 0xffffffffu, ${x})`], 10: ['sample_index', 'u32', (x) => x] };
  for (const [k, l] of n.builtins) for (const { what, mask } of l) {
    if (what === 4 || what === 5) { set.push(...letters(mask).map((q) => `${V(k)}.${L[q]} = ${what === 4 && s.stage === 'ps' ? `${info}[0].z` : '0u'};`)); continue; } const b = BUILT[what]; if (!b) throw new Error('shader input ' + what); if (what === 7) turnOn.add('primitive_index');
    if (!DONE[what]) { DONE[what] = true; ins.push(`@builtin(${b[0]}) in_b${what}: ${b[1]}`); } set.push(what === 1 ? `${V(k)} = ${b[2]('in_b1')};` : `${letters(mask).map((q) => `${V(k)}.${L[q]} = ${b[2](`in_b${what}`)};`).join(' ')}`);
  }
  if (s.stage === 'vs') {
    const via = options.after, plainO = O; if (via) O = (k) => `vec4<u32>(${(via.from.get(k) ?? [0, 0, 0, 0]).map((q) => (Array.isArray(q) ? (vOut.has(q[0]) ? `${plainO(q[0])}.${L[q[1]]}` : '0u') : `${q >>> 0}u`)).join(', ')})`;
    const pos = via ? via.position : s.out.find((e) => e.system === 1), clips = s.out.filter((e) => e.system === 2); outs.push('@builtin(position) @invariant pos: vec4<f32>'); end.push(pos ? `z.pos = bitcast<vec4<f32>>(${O(pos.reg)});` : 'z.pos = vec4<f32>();');
    if (clips.length && options.clips !== false) { turnOn.add('clip_distances'); const l = clips.flatMap((e) => letters(e.mask).map((q) => `bitcast<f32>(${O(e.reg)}.${L[q]})`)); outs.push(`@builtin(clip_distances) clip: array<f32, ${l.length}>`); l.forEach((x, k) => end.push(`z.clip[${k}] = ${x};`)); }
    for (const [k, i] of options.next ?? []) { const flat = i.how === 'flat', has = via ? via.from.has(k) : vOut.has(k); outs.push(`@location(${k}) @interpolate(${i.how}) l${k}: vec4<${flat ? 'u32' : 'f32'}>`); if (has) end.push(`z.l${k} = ${flat ? O(k) : `bitcast<vec4<f32>>(${O(k)})`};`); }
    if (via?.layer) end.push(`if (${O(via.layer.reg)}.${L[letters(via.layer.mask)[0]]} != ${info}[0].z) { z.pos = vec4<f32>(0f, 0f, -1f, 1f); }`); // meant for another layer
  } else if (s.stage === 'ps') {
    n.targets.forEach((t, k) => { if (options.joined && k === 1) { if (vOut.has(0) && vOut.has(1)) end.push(`z.c0.w = dot(bitcast<vec4<f32>>(${O(1)}).xyz, vec3<f32>(0.3333));`); return; } if (options.targets && !options.targets[k] && !(options.two && k === 1)) return; if (!vOut.has(k)) return; if (options.two) turnOn.add('dual_source_blending'); outs.push(`${options.two ? `@location(0) @blend_src(${k})` : `@location(${k})`} c${k}: ${vec(4, t)}`); end.push(`z.c${k} = ${as(4, t, O(k))};`); });
    if (/\bod\b/.test(body)) { out.push('var<private> od: u32;'); outs.push('@builtin(frag_depth) depth: f32'); end.push('z.depth = bitcast<f32>(od);'); } if (/\bom\b/.test(body)) { out.push('var<private> om: u32;'); outs.push('@builtin(sample_mask) mask: u32'); end.push('z.mask = om;'); }
  }
  const vars = []; for (let k = 0; k < (temps.count ?? 0); k++) if (new RegExp(`\\br${k}\\b`).test(body)) vars.push(`  var r${k}: vec4<u32>;`); for (const [k, m] of temps) vars.push(`  var x${k}: array<vec4<u32>, ${m}>;`);
  const head = { vs: '@vertex', ps: '@fragment', cs: `@compute @workgroup_size(${n.group?.join(', ')})` }[s.stage]; if (!head) throw new Error('no such kind of shader here: ' + s.stage);
  const back = outs.length ? ' -> Z' : '';
  return [...[...turnOn].map((x) => `enable ${x};`), 'diagnostic(off, derivative_uniformity);', ...[...used].map((h) => HELP[h]), ...out, `fn body() {`, ...vars, body, '}', ...(outs.length ? [`struct Z { ${outs.join(', ')} };`] : []), `${head} fn main(${ins.join(', ')})${back} {`, ...set.map((x) => '  ' + x), '  body();', ...(outs.length ? ['  var z: Z;', ...end.map((x) => '  ' + x), '  return z;'] : []), '}'].join('\n');
}

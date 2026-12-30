// Direct3D 11 and DXGI, the side a program sees: it makes objects, sets the state, and draws. What is set is remembered here;
// drawing itself is the card's job (gpu.mjs). Written from Microsoft's public documentation.
import { blank } from './brush.mjs';
import { INTERFACES } from './interfaces.mjs';
import { depthOf, format, level } from './formats.mjs';
import { Thing, kind, object } from './objects.mjs';
import { XMMS } from './translate.mjs';
import { SCREEN } from './system.mjs';

const BAD = 0x80070057, NOT_FOUND = 0x887a0002, BUSY = 0x887a000a, NO = 0x80004001, SAME = 1;
const DEFAULT = 0, IMMUTABLE = 1, DYNAMIC = 2, STAGING = 3, BIND = { VERTEX: 1, INDEX: 2, CONSTANT: 4, SHADER: 8, TARGET: 0x20, DEPTH: 0x40, ANY: 0x80 };
const BUFFER = 1, T1 = 2, T2 = 3, T3 = 4; // what a resource says it is
const NAME = 'WebGPU';
// Unreal asks the card which objects were hidden, and with one card it waits for that until the last picture is finished: the
// program, the painter and the card then work one after the other. With two cards in the PC it takes the answers from the
// picture before that and never waits. Here the card is always a picture behind, as if there were two, so that is what it is
// told. Where a program keeps the number of cards, by the time it was built and its size.
const CARDS = { '5a2714e6 65b9c00': 0x44264e0 }; // 1.10
export function cards(w) {
  const { exe, m } = w; if (!exe) return; const base = exe.base % 4294967296, v = m.view, pe = base + v.getUint32(base + 0x3c, true), at = CARDS[`${v.getUint32(pe + 8, true).toString(16)} ${v.getUint32(pe + 80, true).toString(16)}`];
  if (at && v.getUint32(base + at, true) === 1) v.setUint32(base + at, 2, true);
}

const it = (w, p) => (p ? w.objects.get(p) : null);
const words = (w, p, n) => Array.from({ length: n }, (_, k) => w.u32(p + k * 4));
const floats = (w, p, n) => Array.from({ length: n }, (_, k) => w.m.view.getFloat32(p + k * 4, true));
const alike = (l, n, each, read) => { if (l.length !== n) return false; for (let k = 0; k < n; k++) for (let j = 0; j < each; j++) if (l[k][j] !== read(k * each + j)) return false; return true; }; // is what is set already the same? Unreal says some things again before every draw
const list = (w, p, n) => Array.from({ length: n }, (_, k) => (p ? it(w, w.u64(p + k * 8)) : null) ?? null);
const hold = (w, o) => { o.hold(); return o.p; };

// ---- what every object of a kind can do
const PRIVATE = { SetPrivateData: () => 0, SetPrivateDataInterface: () => 0, GetPrivateData: () => NOT_FOUND, SetEvictionPriority: () => 0, GetEvictionPriority: () => 0 };
const CHILD = { ...PRIVATE, GetDevice(p, out) { this.set64(out, hold(this, this.card)); } };
const make = (name, functions = {}) => kind(name, INTERFACES[name].slice(0, -1), INTERFACES[name].at(-1), functions);
const plain = (name) => make('ID3D11' + name, CHILD);
const KINDS = Object.fromEntries('VertexShader HullShader DomainShader GeometryShader PixelShader ComputeShader InputLayout ClassLinkage'.split(' ').map((n) => [n, plain(n)]));
const DESC = { ...CHILD, GetDesc(p, out) { it(this, p).desc.forEach((v, k) => this.set32(out + k * 4, v)); } };
for (const n of ['BlendState', 'DepthStencilState', 'RasterizerState', 'SamplerState']) KINDS[n] = make('ID3D11' + n, DESC);
KINDS.Query = make('ID3D11Query', { ...DESC, GetDataSize(p) { return it(this, p).size; } }); KINDS.Predicate = make('ID3D11Predicate', { ...DESC, GetDataSize(p) { return it(this, p).size; } });
const RESOURCE = { ...DESC, GetType(p, out) { this.set32(out, it(this, p).type); } };
KINDS.Buffer = make('ID3D11Buffer', { ...RESOURCE, GetDesc(p, out) { const b = it(this, p); [b.size, b.usage, b.bind, b.cpu, b.misc, b.stride].forEach((v, k) => this.set32(out + k * 4, v)); } }); KINDS.Texture1D = make('ID3D11Texture1D', RESOURCE); KINDS.Texture2D = make('ID3D11Texture2D', RESOURCE); KINDS.Texture3D = make('ID3D11Texture3D', RESOURCE);
const VIEW = { ...DESC, GetResource(p, out) { this.set64(out, hold(this, it(this, p).resource)); } };
for (const n of ['ShaderResourceView', 'RenderTargetView', 'DepthStencilView', 'UnorderedAccessView']) KINDS[n] = make('ID3D11' + n, VIEW);

class Made extends Thing { // whatever Direct3D makes; a view keeps its resource alive
  p = 0; id = 0; slot = 0;
  gone(w) { const r = this.resource; if (this.maps) for (const m of this.maps.values()) w.release(m.at); if (!r) { w.gpu.drop?.(this); return; } if (w.gpu.born) w.gpu.drop(this); if (!r.drop()) { r.gone(w); w.objects.delete(r.p); w.release(r.p); } }
}
class Bytes extends Made { type = BUFFER; size = 0; usage = 0; bind = 0; cpu = 0; misc = 0; stride = 0; } // 1.10 makes 38,000 buffers, so one is kept small: a few numbers, nothing twice, and no function of its own
function born(w, name, state, out) { // makes an object and hands its address over
  const p = object(w, KINDS[name], state, name === 'Buffer' ? Bytes : Made), o = it(w, p); o.p = p; o.id = (w.card.last = (w.card.last ?? 0) + 1); w.gpu.born?.(name, state, o); o.resource?.hold();
  if (out) w.set64(out, p); return 0;
}

// ---- resources
function first(w, p, count) { return p ? Array.from({ length: count }, (_, k) => ({ at: w.u64(p + k * 16), line: w.u32(p + k * 16 + 8), layer: w.u32(p + k * 16 + 12) })) : null; }
function texture(w, name, type, desc, t, data, out) {
  if (!t.mips) t.mips = 1 + Math.floor(Math.log2(Math.max(t.width, t.height, t.depth)));
  t.format = t.bind & BIND.DEPTH ? depthOf(t.code) : format(t.code); if (!t.format?.name) { w.log?.('no such picture format', t.code); return BAD; }
  desc = [...desc]; desc[name === 'Texture1D' ? 1 : name === 'Texture2D' ? 2 : 3] = t.mips;
  const start = first(w, data, t.mips * t.layers); if (!out) return SAME;
  const o = { type, desc, ...t }; born(w, name, o, out); const r = it(w, w.u64(out)); w.gpu.texture(r);
  start?.forEach((s, k) => { const mip = k % t.mips, l = level(r, mip); if (s.at) w.gpu.fill(r, k, { x: 0, y: 0, z: 0, width: l.width, height: l.height, depth: l.depth }, w.m.bytes, s.at, s.line || l.line, s.layer || l.size); });
  return 0;
}
const MAKE = {
  CreateBuffer(p, d, data, out) {
    const [size, usage, bind, cpu, misc, stride] = words(this, d, 6); if (!out) return SAME;
    born(this, 'Buffer', { size, usage, bind, cpu, misc, stride }, out); const b = it(this, this.u64(out)), at = data ? this.u64(data) : 0;
    this.gpu.buffer(b); if (at) this.gpu.write(b, 0, this.m.bytes.subarray(at % 4294967296, at % 4294967296 + size)); return 0;
  },
  CreateTexture1D(p, d, data, out) { const v = words(this, d, 8); return texture(this, 'Texture1D', T1, v, { width: v[0], height: 1, depth: 1, mips: v[1], layers: v[2], code: v[3], samples: 1, usage: v[4], bind: v[5], cpu: v[6], misc: v[7], dimension: '1d' }, data, out); },
  CreateTexture2D(p, d, data, out) { const v = words(this, d, 11); return texture(this, 'Texture2D', T2, v, { width: v[0], height: v[1], depth: 1, mips: v[2], layers: v[3], code: v[4], samples: v[5], usage: v[7], bind: v[8], cpu: v[9], misc: v[10], dimension: '2d' }, data, out); },
  CreateTexture3D(p, d, data, out) { const v = words(this, d, 9); return texture(this, 'Texture3D', T3, v, { width: v[0], height: v[1], depth: v[2], mips: v[3], layers: 1, code: v[4], samples: 1, usage: v[5], bind: v[6], cpu: v[7], misc: v[8], dimension: '3d' }, data, out); },
};

// ---- views. Every one ends up as { shape, code, mip, mips, layer, layers } for a texture or { first, elements, raw } for a buffer.
const SHAPES = { shader: ['', 'buffer', '1d', '1d-array', '2d', '2d-array', '2d-ms', '2d-ms-array', '3d', 'cube', 'cube-array', 'buffer'], target: ['', 'buffer', '1d', '1d-array', '2d', '2d-array', '2d-ms', '2d-ms-array', '3d'], depth: ['', '1d', '1d-array', '2d', '2d-array', '2d-ms', '2d-ms-array'], any: ['', 'buffer', '1d', '1d-array', '2d', '2d-array', '', '', '3d'] };
function view(w, name, use, resource, d, out) {
  const r = it(w, resource); if (!r) return BAD; if (!out) return SAME;
  let code = r.code ?? 0, shape = r.type === BUFFER ? 'buffer' : r.type === T3 ? '3d' : r.type === T1 ? (r.layers > 1 ? '1d-array' : '1d') : r.samples > 1 ? '2d-ms' : r.layers > 1 ? '2d-array' : '2d', dim = SHAPES[use].indexOf(shape), a = use === 'shader' ? [0, 0xffffffff, 0, 0xffffffff] : [0, 0, 0xffffffff, 0], flags = 0; // without a description: all of it
  if (shape === 'buffer') a = [0, Math.floor(r.size / (r.stride || 4)), 0, 0];
  if (d) { const v = words(w, d, 6); code = v[0] || code; dim = v[1]; shape = SHAPES[use][dim]; if (use === 'depth') { flags = v[2]; a = v.slice(3); } else a = v.slice(2); }
  const v = { resource: r, code, shape, use, desc: d ? words(w, d, 6) : use === 'depth' ? [code, dim, 0, ...a.slice(0, 3)] : [code, dim, ...a], flags };
  if (shape === 'buffer') Object.assign(v, { first: a[0], elements: a[1], raw: !!(a[2] & 1), counter: use === 'any' ? a[2] >> 1 : 0 });
  else if (use === 'shader') { const ms = shape.startsWith('2d-ms'), cubes = shape.startsWith('cube'); Object.assign(v, { mip: ms ? 0 : a[0], mips: ms ? 1 : Math.min(a[1], r.mips - a[0]), layer: ms ? a[0] : shape.endsWith('array') ? a[2] : 0, layers: shape === 'cube' ? 6 : !shape.endsWith('array') ? 1 : ms ? a[1] : Math.min(cubes ? a[3] * 6 : a[3] || r.layers, r.layers - a[2]) }); }
  else { const ms = shape.startsWith('2d-ms'), array = shape.endsWith('array') || shape === '3d', most = shape === '3d' ? Math.max(1, r.depth >> a[0]) : r.layers; Object.assign(v, { mip: ms ? 0 : a[0], mips: 1, layer: array ? (ms ? a[0] : a[1]) : 0, layers: array ? Math.min(ms ? a[1] : a[2], most - (ms ? a[0] : a[1])) : 1 }); }
  if (use === 'depth') v.format = depthOf(code); else if (shape !== 'buffer') v.format = format(code);
  return born(w, name, v, out);
}
Object.assign(MAKE, {
  CreateShaderResourceView(p, r, d, out) { return view(this, 'ShaderResourceView', 'shader', r, d, out); }, CreateRenderTargetView(p, r, d, out) { return view(this, 'RenderTargetView', 'target', r, d, out); },
  CreateDepthStencilView(p, r, d, out) { return view(this, 'DepthStencilView', 'depth', r, d, out); }, CreateUnorderedAccessView(p, r, d, out) { return view(this, 'UnorderedAccessView', 'any', r, d, out); },
});

// ---- shaders and states
const paint = (w, wait) => { if (wait) return w.outside(wait, 'waiting for a graphics program'); }; // a new one is compiled first
// What the card says later: a promise of the browser, or with a painter of its own (brush.mjs) something to look at now and then.
const later = (w, v, why) => { if (!v?.until) return w.outside(v, why); const from = performance.now(); return w.threads.leave(v.until, Infinity, why).then((x) => { const m = w.threads.waited; m.set(why, (m.get(why) ?? 0) + performance.now() - from); return x; }); };
const shader = (name, stage, place = 4) => function (p, at, size) { const out = this.ptr(place), bytes = this.m.bytes.slice(at % 4294967296, at % 4294967296 + size); if (!out) return SAME; born(this, name, { stage, bytes }, out); this.gpu.shader(it(this, this.u64(out))); return 0; };
for (const [n, s] of [['Vertex', 'vs'], ['Pixel', 'ps'], ['Geometry', 'gs'], ['Hull', 'hs'], ['Domain', 'ds'], ['Compute', 'cs']]) MAKE[`Create${n}Shader`] = shader(n + 'Shader', s);
MAKE.CreateGeometryShaderWithStreamOutput = shader('GeometryShader', 'gs', 9);
const state = (name, count, read) => function (p, d, out) { if (!out) return SAME; const desc = words(this, d, count); return born(this, name, { desc, ...read(this, d, desc) }, out); };
Object.assign(MAKE, {
  CreateInputLayout(p, d, n) {
    const out = this.ptr(5), at = new Map(), elements = []; if (!out) return SAME;
    for (let k = 0; k < n; k++) { // an offset of -1 means "right after the one before it"
      const q = d + k * 32, [index, code, slot, given, instance, step] = words(this, q + 8, 6), bytes = format(code)?.bytes ?? 16, from = given === 0xffffffff ? Math.ceil((at.get(slot) ?? 0) / Math.min(4, bytes)) * Math.min(4, bytes) : given;
      at.set(slot, from + bytes); elements.push({ name: this.narrow(this.u64(q)).toUpperCase(), index, code, slot, offset: from, instance: !!instance, step });
    }
    return born(this, 'InputLayout', { elements }, out);
  },
  CreateBlendState: state('BlendState', 66, (w, d, v) => ({ coverage: !!v[0], targets: Array.from({ length: 8 }, (_, k) => { const q = v.slice(2 + (v[1] ? k : 0) * 8, 10 + (v[1] ? k : 0) * 8); return { on: !!q[0], color: q.slice(1, 4), alpha: q.slice(4, 7), mask: q[7] & 15 }; }) })),
  CreateDepthStencilState: state('DepthStencilState', 13, (w, d, v) => ({ depth: !!v[0], write: !!v[1], test: v[2], stencil: !!v[3], read: v[4] & 255, mask: (v[4] >> 8) & 255, front: v.slice(5, 9), back: v.slice(9, 13) })),
  CreateRasterizerState: state('RasterizerState', 10, (w, d, v) => ({ wire: v[0] === 2, cull: v[1], ccw: !!v[2], bias: v[3] | 0, clamp: w.m.view.getFloat32(d + 16, true), slope: w.m.view.getFloat32(d + 20, true), clip: !!v[6], scissor: !!v[7] })),
  CreateSamplerState: state('SamplerState', 13, (w, d, v) => ({ filter: v[0], address: v.slice(1, 4), bias: w.m.view.getFloat32(d + 16, true), anisotropy: v[5], test: v[6], border: floats(w, d + 28, 4), low: w.m.view.getFloat32(d + 44, true), high: w.m.view.getFloat32(d + 48, true) })),
  CreateQuery: state('Query', 2, (w, d, v) => ({ ask: v[0], size: [4, 8, 8, 16, 88, 4][v[0]] ?? 16 })), CreatePredicate: state('Predicate', 2, (w, d, v) => ({ ask: v[0], size: 4 })), CreateCounter: () => NO, CreateDeferredContext: () => NO, OpenSharedResource: () => NO,
  CreateClassLinkage(p, out) { return born(this, 'ClassLinkage', {}, out); },
  CheckFormatSupport(p, code, out) { const n = this.gpu.can(code); this.set32(out, n); return n ? 0 : 0x80004005; },
  CheckMultisampleQualityLevels(p, code, samples, out) { this.set32(out, samples === 1 || samples === 4 ? 1 : 0); return 0; },
  CheckCounterInfo(p, out) { this.zero(out, 12); }, CheckCounter: () => BAD, CheckFeatureSupport(p, what, out, size) { this.zero(out, size); return 0; }, // no extras, and only one thread should make things
  GetFeatureLevel: () => 0xb000, GetCreationFlags(p) { return it(this, p).flags; }, GetDeviceRemovedReason: () => 0, SetExceptionMode: () => 0, GetExceptionMode: () => 0, ...PRIVATE,
  GetImmediateContext(p, out) { this.set64(out, hold(this, this.painter)); },
});
KINDS.Device = make('ID3D11Device', MAKE);

// ---- the context: what is set now, and drawing with it
const STAGES = ['VS', 'PS', 'GS', 'HS', 'DS', 'CS'];
const DRAW = {
  ...CHILD, GetType: () => 0, GetContextFlags: () => 0, FinishCommandList: () => NO, ExecuteCommandList: () => 0, SetResourceMinLOD: () => 0, GetResourceMinLOD: () => 0, SOSetTargets: () => 0, SetPredication: () => 0,
  IASetInputLayout(p, l) { this.set.layout = it(this, l); this.gpu.setLayout?.(this.set.layout); }, IASetPrimitiveTopology(p, n) { this.set.shape = n; this.gpu.setShape?.(n); }, IASetIndexBuffer(p, b, code, offset) { const i = this.set.index; i.buffer = it(this, b); i.code = code; i.offset = offset; this.gpu.setIndex?.(i.buffer, code, offset); },
  IASetVertexBuffers(p, from, n, buffers) { const strides = this.ptr(4), offsets = this.ptr(5); for (let k = 0; k < n; k++) { const v = this.set.vertices[from + k]; v.buffer = buffers ? it(this, this.u64(buffers + k * 8)) : null; v.stride = this.u32(strides + k * 4); v.offset = this.u32(offsets + k * 4); } this.gpu.setVertices?.(from, n, this.set.vertices); },
  OMSetRenderTargets(p, n, targets, depth) { const s = this.set; for (let k = 0; k < 8; k++) s.targets[k] = k < n && targets ? it(this, this.u64(targets + k * 8)) ?? null : null; s.depth = it(this, depth); s.any.fill(null); this.gpu.aim?.(this.set); },
  OMSetRenderTargetsAndUnorderedAccessViews(p, n, targets, depth) {
    const s = this.set, from = this.arg(4), many = this.arg(5), l = this.ptr(6);
    if (n !== -1 && n !== 0xffffffff) { for (let k = 0; k < 8; k++) s.targets[k] = k < n && targets ? it(this, this.u64(targets + k * 8)) ?? null : null; s.depth = it(this, depth); }
    if (many !== -1) { s.any.fill(null); list(this, l, many).forEach((v, k) => { s.any[from + k] = v; }); } this.gpu.aim?.(this.set);
  },
  OMSetBlendState(p, b, factor, mask) { const s = this.set; s.blend = it(this, b); s.factor = factor ? floats(this, factor, 4) : [1, 1, 1, 1]; s.samples = mask >>> 0; this.gpu.setBlend?.(s.blend, s.factor, s.samples); }, OMSetDepthStencilState(p, d, ref) { this.set.test = it(this, d); this.set.ref = ref & 255; this.gpu.setTest?.(this.set.test, ref & 255); }, RSSetState(p, r) { this.set.raster = it(this, r); this.gpu.setRaster?.(this.set.raster); },
  RSSetViewports(p, n, at) { const v = this.m.view; if (alike(this.set.viewports, n, 6, (k) => v.getFloat32(at + k * 4, true))) return; this.set.viewports = Array.from({ length: n }, (_, k) => floats(this, at + k * 24, 6)); this.gpu.setViewports?.(this.set.viewports); }, RSSetScissorRects(p, n, at) { const v = this.m.view; if (alike(this.set.scissors, n, 4, (k) => v.getInt32(at + k * 4, true))) return; this.set.scissors = Array.from({ length: n }, (_, k) => words(this, at + k * 16, 4).map((v) => v | 0)); this.gpu.setScissors?.(this.set.scissors); },
  CSSetUnorderedAccessViews(p, from, n, l) { const counts = this.ptr(4); list(this, l, n).forEach((v, k) => { this.set.csAny[from + k] = v; if (v && counts && this.i32(counts + k * 4) !== -1) this.gpu.count?.(v, this.u32(counts + k * 4)); }); this.gpu.setOutputs?.(from, n, this.set.csAny); },
  Draw(p, count, start) { return paint(this, this.gpu.draw(this.set, { count, start, instances: 1, first: 0 })); }, DrawInstanced(p, count, instances, start) { return paint(this, this.gpu.draw(this.set, { count, start, instances, first: this.arg(4) })); },
  DrawIndexed(p, count, start, base) { return paint(this, this.gpu.draw(this.set, { indexed: true, count, start, base: base | 0, instances: 1, first: 0 })); }, DrawIndexedInstanced(p, count, instances, start) { return paint(this, this.gpu.draw(this.set, { indexed: true, count, start, instances, base: this.arg(4), first: this.arg(5) })); },
  DrawInstancedIndirect(p, b, at) { return paint(this, this.gpu.draw(this.set, { indirect: it(this, b), at })); }, DrawIndexedInstancedIndirect(p, b, at) { return paint(this, this.gpu.draw(this.set, { indexed: true, indirect: it(this, b), at })); }, DrawAuto: () => 0,
  Dispatch(p, x, y, z) { return paint(this, this.gpu.compute(this.set, { x, y, z })); }, DispatchIndirect(p, b, at) { return paint(this, this.gpu.compute(this.set, { indirect: it(this, b), at })); },
  ClearRenderTargetView(p, v, color) { const o = it(this, v); if (o) this.gpu.clear(o, floats(this, color, 4)); }, ClearDepthStencilView(p, v, what) { const o = it(this, v); if (o) this.gpu.clearDepth(o, what & 1 ? this.m.view.getFloat32(XMMS + 48, true) : null, what & 2 ? this.arg(4) & 255 : null); },
  ClearUnorderedAccessViewUint(p, v, q) { const o = it(this, v); if (o) this.gpu.clearAny(o, words(this, q, 4), false); }, ClearUnorderedAccessViewFloat(p, v, q) { const o = it(this, v); if (o) this.gpu.clearAny(o, floats(this, q, 4), true); },
  GenerateMips(p, v) { const o = it(this, v); if (o) this.gpu.smaller(o); }, CopyStructureCount(p, b, at, v) { this.gpu.copyCount?.(it(this, b), at, it(this, v)); },
  CopyResource(p, to, from) { this.gpu.copyAll(it(this, to), it(this, from)); }, ResolveSubresource(p, to, k, from) { this.gpu.resolve(it(this, to), k, it(this, from), this.arg(4), this.arg(5)); },
  CopySubresourceRegion(p, to, k, x) { const box = this.ptr(8); this.gpu.copy(it(this, to), k, [x, this.arg(4), this.arg(5)], it(this, this.ptr(6)), this.arg(7), box ? words(this, box, 6) : null); },
  UpdateSubresource(p, to, k, box) {
    const r = it(this, to), from = this.ptr(4), line = this.arg(5) >>> 0, layer = this.arg(6) >>> 0, b = box ? words(this, box, 6) : null; if (!r) return;
    if (r.type === BUFFER) { const at = b ? b[0] : 0, n = (b ? b[3] : r.size) - at; if (n > 0) this.gpu.write(r, at, this.m.bytes.subarray(from % 4294967296, from % 4294967296 + n)); return; }
    const l = level(r, k % r.mips), part = b ? { x: b[0], y: b[1], z: b[2], width: b[3] - b[0], height: b[4] - b[1], depth: b[5] - b[2] } : { x: 0, y: 0, z: 0, width: l.width, height: l.height, depth: l.depth };
    if (part.width > 0 && part.height > 0 && part.depth > 0) this.gpu.fill(r, k, part, this.m.bytes, from, line, layer);
  },
  // The program writes into its own memory, and the card gets it when it says it is done. Reading waits for the card.
  Map(p, what, k, how) {
    const flags = this.arg(4), out = this.ptr(5), r = it(this, what); if (!r) return BAD;
    r.maps ??= new Map(); let m = r.maps.get(k); const l = r.type === BUFFER ? { line: r.size, size: r.size, depth: 1 } : level(r, k % r.mips);
    const line = r.type === BUFFER ? l.line : Math.ceil(l.line / 256) * 256, layer = r.type === BUFFER ? l.size : line * l.rows;
    if (!m) { m = { size: layer * l.depth, line, layer }; m.at = this.allocate(m.size + 256); r.maps.set(k, m); }
    if (r.type === BUFFER && how !== 1 && how !== 5) this.gpu.renew(r);
    m.how = how; const done = () => { if (out) { this.set64(out, m.at); this.set32(out + 8, m.line); this.set32(out + 12, m.layer); } return 0; };
    if (how !== 1 && how !== 3) return done();
    const bytes = this.gpu.read(r, k, m, !!(flags & 0x100000)); if (bytes === null) return BUSY; // it asked not to wait
    return bytes instanceof Promise || bytes?.until ? later(this, bytes, 'waiting for the graphics card to give something back').then((b) => { this.m.bytes.set(b, m.at % 4294967296); return done(); }) : (bytes && this.m.bytes.set(bytes, m.at % 4294967296), done());
  },
  Unmap(p, what, k) {
    const r = it(this, what), m = r?.maps?.get(k); if (!m || m.how === 1) return;
    if (r.type === BUFFER) this.gpu.written(r, this.m.bytes.subarray(m.at % 4294967296, m.at % 4294967296 + r.size), m.how); else { const l = level(r, k % r.mips); this.gpu.fill(r, k, { x: 0, y: 0, z: 0, width: l.width, height: l.height, depth: l.depth }, this.m.bytes, m.at, m.line, m.layer); }
  },
  Begin(p, q) { this.gpu.begin?.(it(this, q)); }, End(p, q) { const o = it(this, q); o.ended = this.now(); this.gpu.end?.(o); },
  GetData(p, q, out, size) { // timers count the way the program expects: a number of billionths of a second
    const o = it(this, q), flags = this.arg(4), ready = this.gpu.answer?.(o, flags); if (ready instanceof Promise || ready?.until) return later(this, ready, 'waiting for an answer of the graphics card').then((v) => tell(this, o, v, out)); return ready === null ? SAME : tell(this, o, ready, out);
  },
  Flush() { this.gpu.flush?.(); }, ClearState() { this.set = blank(); if (this.gpu.setNothing) this.gpu.setNothing(); else this.gpu.aim?.(this.set); },
};
function tell(w, o, v, out) {
  if (!out) return 0; const big = (n) => w.set64(out, BigInt(Math.round(n)));
  if (o.ask === 0) w.set32(out, 1); else if (o.ask === 1) big(v ?? 1); else if (o.ask === 2) big(o.ended ?? 0); else if (o.ask === 3) { big(1e9); w.set32(out + 8, 0); } else if (o.ask === 5) w.set32(out, v === 0 ? 0 : 1); else w.zero(out, o.size);
  return 0;
}
for (const n of STAGES) {
  const s = n.toLowerCase();
  DRAW[n + 'SetShader'] = function (p, o) { const x = this.set[s].shader = it(this, o) ?? null; this.gpu.setShader?.(s, x); };
  for (const [what, key] of [['ConstantBuffers', 'buffers'], ['ShaderResources', 'views'], ['Samplers', 'samplers']]) {
    DRAW[`${n}Set${what}`] = function (p, from, n, l) { const to = this.set[s][key]; for (let k = 0; k < n; k++) to[from + k] = l ? it(this, this.u64(l + k * 8)) ?? null : null; this.gpu.setPlaces?.(key, s, from, n, to); };
    DRAW[`${n}Get${what}`] = function (p, from, n, l) { for (let k = 0; k < n; k++) { const o = this.set[s][key][from + k]; this.set64(l + k * 8, o ? hold(this, o) : 0); } };
  }
  DRAW[n + 'GetShader'] = function (p, out, classes, count) { const o = this.set[s].shader; this.set64(out, o ? hold(this, o) : 0); if (count) this.set32(count, 0); };
}
const give = (w, out, o) => w.set64(out, o ? hold(w, o) : 0);
Object.assign(DRAW, {
  OMGetRenderTargets(p, n, l, depth) { for (let k = 0; l && k < n; k++) give(this, l + k * 8, this.set.targets[k]); if (depth) give(this, depth, this.set.depth); }, OMGetBlendState(p, out, factor, mask) { if (out) give(this, out, this.set.blend); if (factor) this.set.factor.forEach((v, k) => this.m.view.setFloat32(factor + k * 4, v, true)); if (mask) this.set32(mask, this.set.samples); },
  OMGetDepthStencilState(p, out, ref) { if (out) give(this, out, this.set.test); if (ref) this.set32(ref, this.set.ref); }, RSGetState(p, out) { give(this, out, this.set.raster); }, IAGetInputLayout(p, out) { give(this, out, this.set.layout); }, IAGetPrimitiveTopology(p, out) { this.set32(out, this.set.shape); },
  RSGetViewports(p, n, at) { const l = this.set.viewports; if (at) l.forEach((v, k) => v.forEach((f, j) => this.m.view.setFloat32(at + k * 24 + j * 4, f, true))); this.set32(n, l.length); }, RSGetScissorRects(p, n, at) { const l = this.set.scissors; if (at) l.forEach((v, k) => v.forEach((f, j) => this.set32(at + k * 16 + j * 4, f))); this.set32(n, l.length); },
  IAGetIndexBuffer(p, b, code, at) { const i = this.set.index; if (b) give(this, b, i.buffer); if (code) this.set32(code, i.code); if (at) this.set32(at, i.offset); },
  IAGetVertexBuffers(p, from, n, l) { const strides = this.ptr(4), offsets = this.ptr(5); for (let k = 0; k < n; k++) { const v = this.set.vertices[from + k]; if (l) give(this, l + k * 8, v.buffer); if (strides) this.set32(strides + k * 4, v.stride); if (offsets) this.set32(offsets + k * 4, v.offset); } },
});
KINDS.Context = make('ID3D11DeviceContext', DRAW);

// ---- DXGI: which card and screen there are, and the pictures that go to the screen
const mode = (w, p, width, height, code) => [width, height, 60, 1, code, 1, 0].forEach((v, k) => w.set32(p + k * 4, v));
const sizes = () => [...[[1280, 720], [1366, 768], [1600, 900]].filter(([a]) => a < SCREEN[0]), SCREEN];
const describe = (w, p, more) => { w.zero(p, more ? 312 : 304); w.putWide(p, NAME); w.set32(p + 256, 0x4e4f); w.set32(p + 260, 1); { const n = (w.host.memory ?? 4) < 4 ? 2 ** 29 : 2 ** 30; w.set64(p + 272, n); w.set64(p + 288, n); } /* what it may use on the card, and beside it: a tab gets less than a program of its own */ w.set32(p + 296, 1); return 0; };
KINDS.Output = make('IDXGIOutput', {
  ...PRIVATE, GetParent(p, id, out) { give(this, out, this.adapter); return 0; }, WaitForVBlank: () => 0, TakeOwnership: () => 0, ReleaseOwnership: () => 0, SetGammaControl: () => 0, GetGammaControlCapabilities(p, out) { this.zero(out, 20); return 0; }, GetFrameStatistics: () => NOT_FOUND,
  GetDesc(p, out) { this.zero(out, 96); this.putWide(out, '\\\\.\\DISPLAY1'); this.set32(out + 72, SCREEN[0]); this.set32(out + 76, SCREEN[1]); this.set32(out + 80, 1); this.set32(out + 84, 1); this.set64(out + 88, 0x90); return 0; },
  GetDisplayModeList(p, code, flags, count) { const out = this.ptr(4), room = this.u32(count), all = sizes(); this.set32(count, all.length); if (!out) return 0; if (room < all.length) return 0x887a0003; all.forEach(([a, b], k) => mode(this, out + k * 28, a, b, code)); return 0; },
  FindClosestMatchingMode(p, wanted, out) { const [a, b, , , code] = words(this, wanted, 5), best = sizes().reduce((x, y) => (Math.abs(y[0] - a) + Math.abs(y[1] - b) < Math.abs(x[0] - a) + Math.abs(x[1] - b) ? y : x), SCREEN); mode(this, out, ...(a ? best : SCREEN), code || 28); return 0; },
});
KINDS.Adapter = make('IDXGIAdapter1', {
  ...PRIVATE, GetParent(p, id, out) { give(this, out, this.factory); return 0; }, GetDesc(p, out) { return describe(this, out); }, GetDesc1(p, out) { return describe(this, out, true); }, CheckInterfaceSupport(p, id, out) { if (out) this.set64(out, 0x1f0000000000n); return 0; },
  EnumOutputs(p, k, out) { this.set64(out, 0); if (k) return NOT_FOUND; if (!this.output) born(this, 'Output', {}, 0); this.output ??= [...this.objects.values()].at(-1); give(this, out, this.output); return 0; },
});
function remake(w, s) { // the picture that is drawn to and shown
  const { width, height, code } = s, out = w.allocate(8);
  texture(w, 'Texture2D', T2, [width, height, 1, 1, code, 1, 0, DEFAULT, BIND.TARGET | BIND.SHADER, 0, 0], { width, height, depth: 1, mips: 1, layers: 1, code, samples: 1, usage: DEFAULT, bind: BIND.TARGET | BIND.SHADER, cpu: 0, misc: 0, dimension: '2d', shown: true }, 0, out);
  s.back = it(w, w.u64(out)); w.release(out);
}
KINDS.SwapChain = make('IDXGISwapChain', {
  ...PRIVATE, GetParent(p, id, out) { give(this, out, this.factory); return 0; }, GetDevice(p, id, out) { give(this, out, this.card); return 0; }, GetContainingOutput(p, out) { return KINDS.Adapter.functions.EnumOutputs.call(this, p, 0, out); }, GetFrameStatistics: () => NOT_FOUND,
  GetBuffer(p, n, id, out) { if (n) return BAD; give(this, out, it(this, p).back); return 0; }, SetFullscreenState: () => 0, GetFullscreenState(p, on, out) { if (on) this.set32(on, 0); if (out) this.set64(out, 0); return 0; }, ResizeTarget(p, mode) { const w = this.windows.get(it(this, p).window), width = this.u32(mode), height = this.u32(mode + 4); if (w && width && height && (w.width !== width || w.height !== height)) this.host.fit?.(width, height); return 0; }, // the player chose another size in the program: Windows gives its window that size
  GetLastPresentCount(p, out) { this.set32(out, it(this, p).shown); return 0; },
  GetDesc(p, out) { const s = it(this, p); this.m.bytes.set(s.given, out); this.set32(out, s.width); this.set32(out + 4, s.height); this.set32(out + 16, s.code); return 0; },
  ResizeBuffers(p, n, width, height) { const s = it(this, p), win = this.windows.get(s.window), code = this.arg(4); Object.assign(s, { width: width || win?.width || s.width, height: height || win?.height || s.height, code: code || s.code }); if (!--s.back.count) { s.back.gone?.(); this.objects.delete(s.back.p); } remake(this, s); return 0; },
  Present(p, wait, flags) { const s = it(this, p); if (flags & 1) return 0; if (!s.shown++) cards(this); return after(later(this, this.gpu.present(s.back, this.windows.get(s.window), wait), 'waiting for the screen'), () => 0); },
});
const after = (v, then) => (v instanceof Promise ? v.then(then) : then(v));
function chain(w, d, out) {
  const s = { given: w.m.bytes.slice(d, d + 72), width: w.u32(d), height: w.u32(d + 4), code: w.u32(d + 16) || 28, window: w.u64(d + 48), shown: 0 }, win = w.windows.get(s.window);
  s.width ||= win?.width ?? 1280; s.height ||= win?.height ?? 720; born(w, 'SwapChain', s, out); remake(w, it(w, w.u64(out))); return 0;
}
KINDS.Factory = make('IDXGIFactory1', {
  ...PRIVATE, GetParent: () => 0x80004002, IsCurrent: () => 1, MakeWindowAssociation: () => 0, GetWindowAssociation(p, out) { this.set64(out, 0); return 0; }, CreateSoftwareAdapter: () => NO,
  EnumAdapters(p, k, out) { this.set64(out, 0); if (k) return NOT_FOUND; give(this, out, this.adapter); return 0; }, EnumAdapters1(p, k, out) { this.set64(out, 0); if (k) return NOT_FOUND; give(this, out, this.adapter); return 0; },
  CreateSwapChain(p, device, d, out) { return chain(this, d, out); },
});
KINDS.Bridge = make('IDXGIDevice1', { ...PRIVATE, GetParent(p, id, out) { give(this, out, this.adapter); return 0; }, GetAdapter(p, out) { give(this, out, this.adapter); return 0; }, SetGPUThreadPriority: () => 0, GetGPUThreadPriority(p, out) { this.set32(out, 0); return 0; }, SetMaximumFrameLatency: () => 0, GetMaximumFrameLatency(p, out) { this.set32(out, 3); return 0; } });

const one = (w, name, state = {}) => { const p = object(w, KINDS[name], state), o = it(w, p); o.p = p; o.count = 1e6; return o; }; // there is one of each for as long as the program runs
function factory(id, out) {
  if (!this.factory) { this.card ??= {}; this.factory = one(this, 'Factory'); this.adapter = one(this, 'Adapter'); }
  give(this, out, this.factory); return 0;
}
export const DIRECT3D = {
  CreateDXGIFactory: factory, CreateDXGIFactory1: factory,
  D3D11CreateDevice(adapter, type, software, flags) {
    const levels = this.ptr(4), n = this.arg(5), device = this.ptr(7), level = this.ptr(8), context = this.ptr(9);
    if (levels && !words(this, levels, n).includes(0xb000)) return 0x887a0004;
    if (this.host.gpu === null) return 0x887a0004; // this browser has no 3D graphics, and the program is told so
    if (!this.factory) factory.call(this, 0, this.allocate(8)); if (!this.gpu) this.gpu = this.host.gpu ?? new Proxy({}, { get: (_, k) => (k === 'can' ? () => 0xffffffff : () => undefined) });
    if (level) this.set32(level, 0xb000); if (!device && !context) return SAME;
    if (!this.painter) { this.card = Object.assign(one(this, 'Device', { flags }), { last: 0 }); this.painter = one(this, 'Context'); this.set = blank(); this.now = () => (performance.now() - this.began) * 1e6; this.card.kin = { [INTERFACES.IDXGIDevice1[0]]: 'Bridge', [INTERFACES.IDXGIDevice1[1]]: 'Bridge' }; this.gpu.begin_?.(this); }
    if (device) give(this, device, this.card); if (context) give(this, context, this.painter); return 0;
  },
};
export const bridge = (w, o, id) => { const n = o.kin?.[id]; return n ? (o[n] ??= one(w, n)) : null; }; // the same thing seen through another interface
export const GRAPHICS_WAITS = ['IDXGISwapChain::Present', ...'Map GetData Draw DrawIndexed DrawInstanced DrawIndexedInstanced DrawInstancedIndirect DrawIndexedInstancedIndirect Dispatch DispatchIndirect'.split(' ').map((n) => 'ID3D11DeviceContext::' + n)];

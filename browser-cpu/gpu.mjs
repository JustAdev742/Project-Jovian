// The graphics card behind Direct3D (direct3d.mjs), drawn with the browser's own graphics: WebGPU. Direct3D changes things
// one at a time and draws at once; WebGPU wants everything for a draw together, in passes that are sent in one go. So what a
// program sets is only looked at when it draws, and what it writes goes into "rings": big buffers that are filled in order.
import { VERTEX, format, level } from './formats.mjs';
import { PLACES, needs, passes, read, write } from './shaders.mjs';

const RING = 8 << 20, LINE = 256, CONSTANT = 4, ANY = 0x80, TARGET = 0x20, DEPTH = 0x40, SHADER = 8, DYNAMIC = 2, STAGING = 3, WANTED = ['depth32float-stencil8', 'rg11b10ufloat-renderable', 'bgra8unorm-storage', 'texture-formats-tier1', 'texture-formats-tier2', 'texture-compression-bc', 'texture-compression-bc-sliced-3d', 'dual-source-blending', 'float32-filterable', 'float32-blendable', 'indirect-first-instance', 'depth-clip-control', 'clip-distances', 'primitive-index', 'texture-component-swizzle'];
const COMPARE = ['always', 'never', 'less', 'equal', 'less-equal', 'greater', 'not-equal', 'greater-equal', 'always'], FACTOR = ['zero', 'zero', 'one', 'src', 'one-minus-src', 'src-alpha', 'one-minus-src-alpha', 'dst-alpha', 'one-minus-dst-alpha', 'dst', 'one-minus-dst', 'src-alpha-saturated', 'one', 'one', 'constant', 'one-minus-constant', 'src1', 'one-minus-src1', 'src1-alpha', 'one-minus-src1-alpha'];
const JOIN = ['add', 'add', 'subtract', 'reverse-subtract', 'min', 'max'], STENCIL = ['keep', 'keep', 'zero', 'replace', 'increment-clamp', 'decrement-clamp', 'invert', 'increment-wrap', 'decrement-wrap'], TOPOLOGY = { 1: 'point-list', 2: 'line-list', 3: 'line-strip', 4: 'triangle-list', 5: 'triangle-strip' }, WRAP = ['clamp-to-edge', 'repeat', 'mirror-repeat', 'clamp-to-edge', 'clamp-to-edge', 'mirror-repeat'];
const PLAIN_TEST = { depth: true, write: true, test: 2, stencil: false }, PLAIN_RASTER = { cull: 3, ccw: false, bias: 0, clamp: 0, slope: 0, clip: true, scissor: false }, up = (n, to) => Math.ceil(n / to) * to;
const SHAPE = { '1d': '2d', '1d-array': '2d-array', '2d-ms': '2d', '2d-ms-array': '2d' }, shape = (s) => SHAPE[s] ?? s, COPY = `@group(0) @binding(0) var t: texture_2d<f32>; @group(0) @binding(1) var s: sampler; struct V { @builtin(position) p: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) k: u32) -> V { let c = vec2<f32>(f32((k << 1u) & 2u), f32(k & 2u)); return V(vec4<f32>(c * vec2<f32>(2f, -2f) + vec2<f32>(-1f, 1f), 0f, 1f), c); } @fragment fn fs(v: V) -> @location(0) vec4<f32> { return textureSampleLevel(t, s, v.uv, 0f); } @fragment fn show(v: V) -> @location(0) vec4<f32> { return vec4<f32>(textureSampleLevel(t, s, v.uv, 0f).rgb, 1f); }`;

export class Card {
  static async open(canvas, { log = () => {}, shown = () => {} } = {}) {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }); if (!adapter) throw new Error('This browser has no WebGPU, which 3D graphics need');
    const limits = {}; for (const k of ['maxTextureDimension2D', 'maxTextureArrayLayers', 'maxBufferSize', 'maxStorageBufferBindingSize', 'maxUniformBufferBindingSize', 'maxSampledTexturesPerShaderStage', 'maxSamplersPerShaderStage', 'maxStorageBuffersPerShaderStage', 'maxStorageTexturesPerShaderStage', 'maxUniformBuffersPerShaderStage', 'maxInterStageShaderVariables', 'maxVertexBuffers', 'maxVertexAttributes', 'maxColorAttachments', 'maxColorAttachmentBytesPerSample', 'maxComputeInvocationsPerWorkgroup', 'maxComputeWorkgroupSizeX', 'maxComputeWorkgroupSizeY', 'maxComputeWorkgroupSizeZ', 'maxComputeWorkgroupStorageSize', 'maxBindingsPerBindGroup']) if (adapter.limits[k] !== undefined) limits[k] = adapter.limits[k];
    return new Card(await adapter.requestDevice({ requiredFeatures: WANTED.filter((f) => adapter.features.has(f)), requiredLimits: limits }), canvas, log, shown);
  }
  constructor(device, canvas, log, shown) {
    Object.assign(this, { device, canvas, log, shown, q: device.queue, epoch: 1, chunks: [], chunk: null, encoder: null, pass: null, compute_: null, at: null, clears: new Map(), layouts: new Map(), pipes: new Map(), modules: new Map(), samplers: new Map(), said: new Map(), late: new Set(), asked: [], weight: { pictures: 0, buffers: 0, count: 0 }, stats: { draws: 0, passes: 0, pipelines: 0, frames: 0, ms: 0 } });
    this.USES = GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX | GPUBufferUsage.UNIFORM | GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    this.nothing = device.createBuffer({ size: 65536, usage: this.USES }); this.empties = new Map(); this.last = Promise.resolve();
    device.onuncapturederror = (e) => this.say(e.error.message.split('\n')[0].slice(0, 400), e.error.message); device.lost.then((i) => this.say('the graphics card was lost: ' + i.message));
  }
  say(what, more = what) { const n = (this.said.get(what) ?? 0) + 1; this.said.set(what, n); if (n === 1) this.log(more); } // each complaint once
  begin_(w) { this.w = w; }
  weigh(o, kind, bytes) { const w = this.weight; if (o.heavy) { w[o.heavy[0]] -= o.heavy[1]; w.count--; o.heavy = null; } if (kind) { o.heavy = [kind, bytes]; w[kind] += bytes; w.count++; } } // how much of the card's memory is in use
  can(code) { const f = format(code); if (!f) return 0; if (!f.name) return 0x3; return f.kind === 'depth' ? 0x10b30 | 0x630000 : f.block > 1 ? 0x8213f0 : 0x7ffffff & ~0x10000 & ~(f.kind === 'float' ? 0 : 0x82200); }

  // ---- the ring: everything the program writes for this batch of commands
  slice(size) {
    const n = up(Math.max(size, 16), LINE); let c = this.chunk;
    if (!c || c.used + n > c.size) { c = this.chunks.find((x) => !x.used && x.size >= n); if (!c) { const room = Math.max(RING, n); c = { size: room, used: 0, bytes: new Uint8Array(room), gpu: this.device.createBuffer({ size: room, usage: this.USES }) }; this.chunks.push(c); } this.chunk = c; }
    const at = c.used; c.used += n; return { gpu: c.gpu, at, bytes: c.bytes, size: n };
  }
  flush() { // sends all commands so far
    this.stop(); this.settle(); for (const b of this.late) this.finish(b); this.late.clear();
    for (const c of this.chunks) if (c.used) { this.q.writeBuffer(c.gpu, 0, c.bytes, 0, c.used); c.used = 0; } if (this.chunks.length > 12) for (const c of this.chunks.splice(12)) c.gpu.destroy();
    this.chunk = null; if (this.encoder || this.set_?.asked.some((q) => q !== this.asking)) { this.collect(); // a question about nothing still gets its answer
      this.q.submit([this.e.finish()]); this.encoder = null; this.after?.(); } this.epoch++;
  }
  get e() { return (this.encoder ??= this.device.createCommandEncoder()); }
  stop() { if (this.pass) { if (this.asking?.open) { this.pass.endOcclusionQuery(); this.asking.open = false; } this.pass.end(); this.pass = null; this.at = null; } if (this.compute_) { this.compute_.end(); this.compute_ = null; } }

  // ---- buffers. Ones that change often live in the ring, in the version that a draw needs; the others have a place of their own.
  buffer(b) { b.often = b.usage === DYNAMIC || !!(b.bind & CONSTANT); b.version = 1; b.copy = b.bind & CONSTANT ? new Uint8Array(up(b.size, 16)) : null; if (b.usage === STAGING) return; if (!b.often) { b.gpu = this.device.createBuffer({ size: up(Math.max(b.size, 4), 16), usage: this.USES }); this.weigh(b, 'buffers', b.gpu.size); } }
  source(b) { if (b.copy) return b.copy; const m = b.maps?.get(0); return m ? this.w.m.bytes.subarray(m.at % 4294967296, (m.at % 4294967296) + b.size) : b.first; } // what an often-changed buffer holds now
  write(b, at, bytes) { // UpdateSubresource, or what a buffer starts with
    if (b.usage === STAGING || (b.often && !b.copy)) { b.first ??= new Uint8Array(b.size); b.first.set(bytes, at); b.version++; return; }
    if (b.copy) { b.copy.set(bytes, at); b.version++; return; }
    let from = bytes, n = bytes.length; if (n & 3) { from = new Uint8Array(up(n, 4)); from.set(bytes); n = from.length; }
    if (b.used !== this.epoch) { this.q.writeBuffer(b.gpu, at, from, 0, n); return; }
    const s = this.slice(n); s.bytes.set(from, s.at); this.stop(); this.e.copyBufferToBuffer(s.gpu, s.at, b.gpu, at, n);
  }
  written(b, bytes, how) { // Unmap
    if (b.copy) { b.copy.set(bytes); b.version++; return; } if (!b.often) { this.write(b, 0, bytes); return; }
    if (how === 5 && b.place && b.place.epoch === this.epoch) this.late.add(b); else b.version++; // 5: "I only added to it": the ring gets the additions just before they are sent
  }
  renew(b) { if (this.late.delete(b)) this.finish(b); } // about to be overwritten: keep what earlier draws need
  finish(b) { const p = b.place, s = this.source(b); if (p?.bytes && s) p.bytes.set(s, p.at); }
  find(b, room = 0) { // -> { gpu, at, size } to bind
    if (!b) return { gpu: this.nothing, at: 0, size: 65536 };
    if (!b.often) { b.used = this.epoch; return { gpu: b.gpu, at: 0, size: b.gpu?.size ?? 0 }; }
    const p = b.place; if (p && p.version === b.version && p.size >= room && (p.own || p.epoch === this.epoch)) return p;
    const src = this.source(b), size = Math.max(up(b.size, 16), room);
    if (p && p.version === b.version && !b.copy && !p.own && b.size > 1024) { const gpu = this.device.createBuffer({ size, usage: this.USES }); if (src) { const n = b.size & ~3; this.q.writeBuffer(gpu, 0, src, 0, n); if (n !== b.size) { const t = new Uint8Array(4); t.set(src.subarray(n)); this.q.writeBuffer(gpu, n, t); } } b.own?.destroy(); b.own = gpu; return (b.place = { gpu, at: 0, size, version: b.version, own: true }); } // unchanged since the last batch
    const s = this.slice(size); if (src) s.bytes.set(src, s.at); s.bytes.fill(0, s.at + (src?.length ?? 0), s.at + s.size); return (b.place = { gpu: s.gpu, at: s.at, bytes: s.bytes, size: s.size, version: b.version, epoch: this.epoch });
  }

  // ---- textures
  texture(r) {
    if (r.usage === STAGING) { r.back = new Map(); return; }
    const f = r.format, use = GPUTextureUsage, plain = f.name.replace('-srgb', ''), twin = /^(rgba8unorm|bgra8unorm|bc\d-rgba-unorm)/.test(f.name) ? [plain, plain + '-srgb'] : [];
    let usage = use.TEXTURE_BINDING | use.COPY_SRC | use.COPY_DST; if (r.bind & (TARGET | DEPTH) || r.samples > 1) usage |= use.RENDER_ATTACHMENT; if (r.bind & ANY) usage |= use.STORAGE_BINDING | (f.kind === 'float' && f.block === 1 && f.name !== 'rgb9e5ufloat' ? use.RENDER_ATTACHMENT : 0);
    if (r.misc & 1 && f.block === 1) usage |= use.RENDER_ATTACHMENT; const name = r.bind & ANY && f.name.endsWith('-srgb') ? plain : f.name; r.name = name;
    r.gpu = this.device.createTexture({ size: [up(r.width, f.block), up(r.height, f.block), r.dimension === '3d' ? r.depth : r.layers], mipLevelCount: r.mips, sampleCount: r.samples > 1 ? 4 : 1, dimension: r.dimension === '3d' ? '3d' : '2d', format: name, usage, viewFormats: twin.filter((x) => x !== name) });
    let dots = 0; for (let k = 0; k < r.mips; k++) dots += Math.max(1, Math.ceil((r.width >> k) / f.block)) * Math.max(1, Math.ceil((r.height >> k) / f.block)) * (r.dimension === '3d' ? Math.max(1, r.depth >> k) : r.layers); this.weigh(r, 'pictures', dots * f.bytes * (r.samples > 1 ? 4 : 1));
  }
  fill(r, k, b, bytes, at, line, layer) { // puts dots into one level
    if (r.usage === STAGING) { r.changed = true; return; } if (!r.gpu) return; const { block } = r.format, mip = k % r.mips, slot = Math.floor(k / r.mips), rows = Math.ceil(b.height / block), across = Math.ceil(b.width / block) * r.format.bytes;
    if (r.format.kind === 'depth' && r.name !== 'depth16unorm') return; const to = { texture: r.gpu, mipLevel: mip, origin: [b.x, b.y, r.dimension === '3d' ? b.z : slot] }, size = [up(b.width, block), up(b.height, block), b.depth]; at %= 4294967296;
    this.settle(r); if (r.used !== this.epoch) { this.q.writeTexture(to, bytes, { offset: at, bytesPerRow: line, rowsPerImage: b.depth > 1 ? Math.max(rows, Math.floor(layer / line)) : rows }, size); return; }
    const wide = up(across, LINE), s = this.slice(wide * rows * b.depth); // already used in this batch: keep the order
    for (let z = 0; z < b.depth; z++) for (let y = 0; y < rows; y++) { const from = at + z * layer + y * line; s.bytes.set(bytes.subarray(from, from + across), s.at + (z * rows + y) * wide); }
    this.stop(); this.e.copyBufferToTexture({ buffer: s.gpu, offset: s.at, bytesPerRow: wide, rowsPerImage: rows }, to, size);
  }
  drop(o) { this.weigh(o); if (o.gpu?.destroy) { const { gpu, own } = o, end = () => { gpu.destroy(); own?.destroy(); }; if (o.used === this.epoch) this.last.then(() => this.q.onSubmittedWorkDone()).then(end); else end(); } else o.own?.destroy(); this.late.delete(o); o.gpu = null; }
  look(v) { // a texture as a shader sees it
    if (v.gpu) return v.gpu; const r = v.resource, f = v.format, d = { dimension: shape(v.shape), baseMipLevel: v.mip, mipLevelCount: v.mips, baseArrayLayer: v.shape === '3d' ? 0 : v.layer, arrayLayerCount: v.shape === '3d' ? 1 : v.layers };
    if (r.format.kind === 'depth') d.aspect = f?.aspect ?? 'depth-only'; else if (f.name !== r.name) d.format = r.bind & ANY && f.name.replace('-srgb', '') === r.name ? f.name : f.name;
    if (v.use === 'any') { delete d.format; d.mipLevelCount = 1; } else if (f?.swizzle && this.device.features.has('texture-component-swizzle')) d.swizzle = f.swizzle;
    return (v.gpu = r.gpu.createView(d));
  }
  aimed(v, layer = v.layer) { // ... and as something to draw on
    v.faces ??= new Map(); if (!v.faces.has(layer)) { const three = v.shape === '3d', name = v.format.name; v.faces.set(layer, v.resource.gpu.createView({ dimension: three ? '3d' : '2d', baseMipLevel: v.mip, mipLevelCount: 1, ...(three ? {} : { baseArrayLayer: layer, arrayLayerCount: 1 }), ...(v.use === 'depth' || name === v.resource.name ? {} : { format: name }) })); }
    return v.faces.get(layer);
  }
  empty(kind) { // what a shader reads where nothing is bound
    if (!this.empties.has(kind)) { const [type, dim, ms] = kind.split('|'), three = dim === '3d', t = this.device.createTexture({ size: [1, 1, dim.startsWith('cube') ? 6 : 1], dimension: three ? '3d' : '2d', sampleCount: ms ? 4 : 1, format: type === 'depth' ? 'depth32float' : type === 'u' ? 'r32uint' : type === 'i' ? 'r32sint' : 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | (ms || type === 'depth' ? GPUTextureUsage.RENDER_ATTACHMENT : 0) }); this.empties.set(kind, t.createView({ dimension: dim })); }
    return this.empties.get(kind);
  }

  // ---- clearing waits for the pass that draws on it, which can then start clean for free
  key(v, layer) { return `${v.resource.id}/${v.mip}/${layer}`; }
  clear(v, color) { this.stop(); for (let k = 0; k < v.layers; k++) this.clears.set(this.key(v, v.layer + k), { v, layer: v.layer + k, color }); }
  clearDepth(v, depth, stencil) { this.stop(); for (let k = 0; k < v.layers; k++) { const id = this.key(v, v.layer + k), old = this.clears.get(id); this.clears.set(id, { v, layer: v.layer + k, depth: depth ?? old?.depth ?? null, stencil: stencil ?? old?.stencil ?? null }); } }
  settle(only) { // does the clears that no pass took
    if (!this.clears.size) return; for (const [id, c] of this.clears) { if (only && c.v.resource !== only) continue; this.clears.delete(id); this.stop(); if (!c.v.resource.gpu) continue; c.v.resource.used = this.epoch; this.e.beginRenderPass(c.color ? { colorAttachments: [this.color(c.v, c.layer, c)] } : { colorAttachments: [], depthStencilAttachment: this.deep(c.v, c.layer, c) }).end(); }
  }
  color(v, layer, c) { const a = { view: this.aimed(v, layer), loadOp: c ? 'clear' : 'load', storeOp: 'store' }; if (c) a.clearValue = c.color; if (v.shape === '3d') a.depthSlice = layer; return a; }
  deep(v, layer, c) {
    const a = { view: this.aimed(v, layer) }, stencil = v.format.name.includes('stencil'), still = v.flags & 1, calm = v.flags & 2;
    if (still && !(c && c.depth !== null)) a.depthReadOnly = true; else { a.depthLoadOp = c && c.depth !== null ? 'clear' : 'load'; a.depthStoreOp = 'store'; if (a.depthLoadOp === 'clear') a.depthClearValue = Math.min(1, Math.max(0, c.depth)); }
    if (stencil) { if (calm && !(c && c.stencil !== null)) a.stencilReadOnly = true; else { a.stencilLoadOp = c && c.stencil !== null ? 'clear' : 'load'; a.stencilStoreOp = 'store'; if (a.stencilLoadOp === 'clear') a.stencilClearValue = c.stencil; } } return a;
  }
  aim() {}
  start(set, layer) { // the pass that draws on what is set now
    const id = set.targets.map((v) => v?.id ?? 0).join() + '|' + (set.depth?.id ?? 0) + '|' + layer; if (this.pass && this.at === id) return true;
    this.stop(); const take = (v) => { const k = this.key(v, v.layer + layer), c = this.clears.get(k); this.clears.delete(k); return c; }, one = set.targets.find(Boolean) ?? set.depth; if (!one) return false;
    const colors = set.targets.map((v) => (v?.resource.gpu ? [v, take(v)] : null)), deep = set.depth?.resource.gpu ? [set.depth, take(set.depth)] : null; while (colors.length && !colors.at(-1)) colors.pop(); this.settle();
    for (const v of [...set.targets, set.depth]) if (v) v.resource.used = this.epoch;
    const d = { colorAttachments: colors.map((c) => c && this.color(c[0], c[0].layer + layer, c[1])) }; if (deep) d.depthStencilAttachment = this.deep(deep[0], deep[0].layer + layer, deep[1]);
    if (this.asking) { this.pool(); d.occlusionQuerySet = this.set_.gpu; }
    this.pass = this.e.beginRenderPass(d); this.at = id; this.stats.passes++; this.size = [Math.max(1, one.resource.width >> one.mip), Math.max(1, one.resource.height >> one.mip)]; this.state = {}; return true;
  }

  // ---- shaders
  shader(o) { try { o.code = read(o.bytes); if (o.stage === 'gs') { o.passes = passes(o.code); if (!o.passes) throw new Error('this kind is not here yet'); } else if (o.stage !== 'hs' && o.stage !== 'ds') o.needs = needs(o.code); } catch (e) { this.say(`shader ${o.stage}: ${e.message}`); o.bad = true; } o.bytes = null; }
  module(o, id, options) { // the same shader can be needed in a few forms: what it draws on or reads from decides
    const key = o.id + '|' + id; let m = this.modules.get(key);
    if (!m) { let text; try { text = write(o.code, options); } catch (e) { this.say(`shader ${o.stage}: ${e.message}`); o.bad = true; return null; } m = this.device.createShaderModule({ code: text }); this.modules.set(key, m); this.check?.(m, text, o); }
    return m;
  }
  sampler(s, plain) { // plain: for pictures that cannot be smoothed
    const id = s ? s.id * 2 + (plain ? 1 : 0) : -1; let g = this.samplers.get(id); if (g) return g;
    if (!s) g = this.device.createSampler({}); else {
      const f = s.filter, on = (b) => (!plain && f & b ? 'linear' : 'nearest'), all = on(16) === 'linear' && on(4) === 'linear' && on(1) === 'linear', d = { addressModeU: WRAP[s.address[0]], addressModeV: WRAP[s.address[1]], addressModeW: WRAP[s.address[2]], minFilter: on(16), magFilter: on(4), mipmapFilter: on(1), lodMinClamp: Math.max(0, s.low), lodMaxClamp: Math.min(1000, Math.max(0, s.low, s.high)) };
      if ((f & 0x40) && all) d.maxAnisotropy = Math.min(16, Math.max(1, s.anisotropy)); if (f & 0x80) d.compare = COMPARE[s.test]; g = this.device.createSampler(d);
    }
    this.samplers.set(id, g); return g;
  }
  smooth(s) { return !!(s && s.filter & 0x55); }

  // Everything one shader reads: which kinds of things (that makes the layout and the shader's form) and the things themselves.
  gather(o, place, group, set, any, draw) {
    const n = o.needs, entries = [], kinds = []; let id = '', forms = ''; const formats = {}, put = (binding, resource, kind, key) => { entries.push({ binding, resource }); kinds.push([binding, kind]); id += key + ';'; };
    for (const [k, m] of n.constants) { const p = this.find(place.buffers[k], m * 16); put(k, { buffer: p.gpu, offset: p.at, size: m * 16 }, { buffer: { type: 'uniform' } }, 'c' + k); }
    const rows = [[draw.first, draw.instance, draw.layer, 0]], onTarget = (r) => set && (set.targets.some((v) => v?.resource === r) || (set.depth?.resource === r && !(set.depth.flags & 1))), written = (r) => any?.some((v) => v?.resource === r);
    const bufferView = (v, m, reg, how) => {
      if (!v || v.shape !== 'buffer') { rows.push([0, 0, 0, 0]); if (m.shape === 'buffer') { formats[reg] = m.type === 'u' ? 42 : m.type === 'i' ? 43 : 2; forms += reg + formats[reg]; } return { buffer: how ? this.spare(reg) : this.nothing, offset: 0, size: 65536 }; }
      const b = v.resource, p = this.find(b), step = m.shape === 'structured' ? m.stride : m.shape === 'raw' ? 4 : format(v.code)?.bytes ?? 16, from = v.first * step, bytes = Math.max(0, Math.min(v.elements * step, b.size - from)); rows.push([from >>> 2, bytes >>> 2, m.shape === 'raw' ? bytes : Math.floor(bytes / step), from]);
      if (m.shape === 'buffer') { formats[reg] = v.code; forms += reg + v.code; } return { buffer: p.gpu, offset: p.at, size: Math.min(up(b.size, 4), this.device.limits.maxStorageBufferBindingSize) };
    };
    const flat = new Set();
    for (const [k, m] of n.views) {
      const v = place.views[k]; if (/buffer|raw|structured/.test(m.shape)) { put(PLACES.view + k, bufferView(v && !written(v.resource) ? v : null, m, 't' + k, false), { buffer: { type: 'read-only-storage' } }, 'b' + k); continue; }
      const dim = shape(m.shape), ms = m.shape.startsWith('2d-ms'), good = v?.resource.gpu && v.shape !== 'buffer' && shape(v.shape) === dim && (v.resource.samples > 1) === ms && !onTarget(v.resource) && !written(v.resource), r = v?.resource, deep = good && r.format.kind === 'depth' && v.format?.aspect !== 'stencil-only';
      const kind = m.depth ? 'depth' : m.type === 'u' ? 'uint' : m.type === 'i' ? 'sint' : deep || ms || good && v.format.rough ? 'unfilterable-float' : 'float'; let use = good ? this.look(v) : null; if (good) { this.settle(r); r.used = this.epoch; if (m.depth && !deep) use = null; if (!m.depth && (r.format.kind === 'uint') !== (m.type === 'u') && !(r.format.kind === 'depth') && (v.format.kind === 'uint' ? 'u' : v.format.kind === 'sint' ? 'i' : 'f') !== m.type) use = null; }
      if (kind === 'unfilterable-float') flat.add(k); put(PLACES.view + k, use ?? this.empty(`${m.depth ? 'depth' : m.type}|${dim}|${ms ? 'ms' : ''}`), { texture: { sampleType: kind, viewDimension: dim, multisampled: ms } }, `t${k}${kind[0]}${kind[1]}${dim}`);
    }
    const hard = flat.size > 0; for (const [k, m] of n.samplers) { const s = place.samplers[k], pair = hard && (o.pairs ??= pairs(o.code)).get(k), plain = !!pair && [...pair].some((t) => flat.has(t)); const type = m.compare ? 'comparison' : plain || !this.smooth(s) ? 'non-filtering' : 'filtering'; put(PLACES.sampler + k, m.compare && !(s?.filter & 0x80) ? (this.shadow ??= this.device.createSampler({ compare: 'less-equal' })) : this.sampler(s, plain), { sampler: { type } }, `s${k}${type[0]}`); }
    for (const [k, m] of n.any) {
      const v = any?.[k]; if (/buffer|raw|structured/.test(m.shape)) { put(PLACES.any + k, bufferView(v, m, 'u' + k, true), { buffer: { type: 'storage' } }, 'w' + k); if (m.counts) put(PLACES.count + k, { buffer: v ? (v.counter_ ??= this.device.createBuffer({ size: 16, usage: this.USES })) : this.spare('c' + k) }, { buffer: { type: 'storage' } }, 'n' + k); continue; }
      const r = v?.resource, code = r?.gpu ? v.code : m.type === 'u' ? 3 : m.type === 'i' ? 4 : 10, name = r?.gpu ? v.format.name.replace('-srgb', '') : format(code).name; if (r?.gpu) { this.settle(r); r.used = this.epoch; } formats['u' + k] = code; forms += 'u' + k + name; put(PLACES.any + k, r?.gpu ? this.look(v) : this.lost(k, name, shape(m.shape)), { storageTexture: { access: m.read ? 'read-write' : 'write-only', format: name, viewDimension: shape(m.shape).replace('cube', '2d-array') } }, `p${k}${name}${m.read ? 'r' : 'w'}${shape(m.shape)}`);
    }
    const first = o.stage === 'vs' && [...n.builtins.values()].flat().some((b) => b.what === 6 || b.what === 8) || draw.layered && o.stage === 'vs';
    if (n.buffers.length || first) { const s = this.slice(rows.length * 16), v = new DataView(s.bytes.buffer, s.at); rows.flat().forEach((x, i) => v.setUint32(i * 4, x, true)); put(PLACES.info, { buffer: s.gpu, offset: s.at, size: rows.length * 16 }, { buffer: { type: 'uniform' } }, 'i'); }
    const layoutId = o.stage + group + id; let layout = this.layouts.get(layoutId);
    if (!layout) { const visibility = { vs: GPUShaderStage.VERTEX, ps: GPUShaderStage.FRAGMENT, cs: GPUShaderStage.COMPUTE }[o.stage]; layout = this.device.createBindGroupLayout({ entries: kinds.map(([binding, k]) => ({ binding, visibility, ...k })) }); layout.id = this.layouts.size + 1; this.layouts.set(layoutId, layout); }
    return { layout, formats, forms, entries };
  }
  lost(k, name, dim) { // what a shader writes to a picture that is not set is lost. One for each place: two may not share one
    const id = `lost ${k} ${name} ${dim}`; this.spares ??= new Map(); let v = this.spares.get(id); if (v) return v;
    const deep = dim === '3d', t = this.device.createTexture({ size: [1, 1, 1], format: name, dimension: deep ? '3d' : '2d', usage: GPUTextureUsage.STORAGE_BINDING }); v = t.createView({ dimension: dim.replace('cube', '2d-array') }); this.spares.set(id, v); return v;
  }
  spare(k) { this.spares ??= new Map(); if (!this.spares.has(k)) this.spares.set(k, this.device.createBuffer({ size: 65536, usage: this.USES })); return this.spares.get(k); }

  // ---- drawing
  draw(set, d) {
    const vs = set.vs.shader, ps = set.ps.shader; if (!vs || vs.bad || ps?.bad || (!d.indirect && !(d.count && d.instances))) return; if (set.hs.shader || !TOPOLOGY[set.shape]) { this.say('tessellation is not here yet'); return; }
    const one = set.targets.find(Boolean) ?? set.depth; if (!one) return; const gs = set.gs.shader; if (gs?.bad) return;
    if (gs) { const n = one.layers; for (let k = 0; k < n; k++) this.one(set, d, vs, ps, gs, k); } else this.one(set, d, vs, ps, null, 0);
  }
  one(set, d, vs, ps, gs, layer) {
    const about = { first: d.indirect ? 0 : d.indexed ? d.base >>> 0 : d.start, instance: d.first ?? 0, layer, layered: !!gs }, a = this.gather(vs, set.vs, 0, set, null, about), b = ps ? this.gather(ps, set.ps, 1, set, set.any, about) : null; if (!a || (ps && !b)) return;
    const pipe = this.pipeline(set, d, vs, ps, gs, a, b); if (!pipe) return; const ibuf = d.indexed ? this.find(set.index.buffer) : null, slots = pipe.slots.map((s) => [this.find(set.vertices[s].buffer), set.vertices[s]]), from = d.indirect ? this.find(d.indirect) : null;
    if (!this.start(set, layer)) return; const p = this.pass, s = this.state, r = set.raster ?? PLAIN_RASTER, [w, h] = this.size; this.stats.draws++;
    if (s.pipe !== pipe) { p.setPipeline(pipe.gpu); s.pipe = pipe; }
    p.setBindGroup(0, this.device.createBindGroup({ layout: a.layout, entries: a.entries })); if (b) p.setBindGroup(1, this.device.createBindGroup({ layout: b.layout, entries: b.entries }));
    const v = set.viewports[0]; if (v && s.view !== v) { s.view = v; const [x, y, vw, vh, lo, hi] = v; if (vw < 1 || vh < 1) { s.none = true; } else { s.none = false; p.setViewport(x, y, vw, vh, Math.min(1, Math.max(0, lo)), Math.min(1, Math.max(lo, 0, hi))); } } if (s.none) return;
    const c = r.scissor ? set.scissors[0] : null, box = c ? [Math.min(w, Math.max(0, c[0])), Math.min(h, Math.max(0, c[1])), Math.min(w, Math.max(0, c[2])), Math.min(h, Math.max(0, c[3]))] : [0, 0, w, h], [x0, y0, x1, y1] = box, sid = x0 + y0 * 65536 + x1 * 4294967296 + y1 * 7; if (x1 <= x0 || y1 <= y0) return; if (s.box !== box.join()) { s.box = box.join(); p.setScissorRect(x0, y0, x1 - x0, y1 - y0); }
    if (set.depth && s.ref !== set.ref) { s.ref = set.ref; p.setStencilReference(set.ref); } if (s.factor !== set.factor) { s.factor = set.factor; p.setBlendConstant(set.factor); }
    slots.forEach(([g, q], k) => { const at = g.at + (q.buffer ? q.offset : 0), size = g.gpu === this.nothing ? 65536 : Math.max(0, g.size - q.offset); p.setVertexBuffer(k, g.gpu, at, size); });
    if (this.asking && !this.asking.open) { p.beginOcclusionQuery(this.asking.slot); this.asking.open = true; }
    if (!d.indexed) { if (from) p.drawIndirect(from.gpu, from.at + d.at); else p.draw(d.count, d.instances, d.start, d.first); return; }
    if (!set.index.buffer) return; p.setIndexBuffer(ibuf.gpu, set.index.code === 42 ? 'uint32' : 'uint16', ibuf.at + set.index.offset, Math.max(0, ibuf.size - set.index.offset)); if (from) p.drawIndexedIndirect(from.gpu, from.at + d.at); else p.drawIndexed(d.count, d.instances, d.start, d.base, d.first);
  }
  pipeline(set, d, vs, ps, gs, a, b) {
    const { layout } = set, test = set.test ?? PLAIN_TEST, r = set.raster ?? PLAIN_RASTER, deep = set.depth, strides = []; if (layout) for (const e of layout.elements) strides[e.slot] = set.vertices[e.slot].stride;
    const id = [vs.id, ps?.id ?? 0, gs?.id ?? 0, layout?.id ?? 0, set.blend?.id ?? 0, set.test?.id ?? 0, set.raster?.id ?? 0, set.shape, d.indexed && (set.shape === 5 || set.shape === 3) ? set.index.code : 0, a.layout.id, b?.layout.id ?? 0, a.forms, b?.forms ?? '', strides.join('.'), set.targets.map((v) => v?.format.name ?? '').join(), deep ? deep.format.name + (deep.flags & 3) : '', one(set), set.samples].join('|');
    let p = this.pipes.get(id); if (p !== undefined) return p; const t0 = performance.now(); this.pipes.set(id, null);
    // what each corner brings, matched by name to what the shader wants
    const slots = [], buffers = [], kinds = {}; for (const w of vs.code.in) {
      if (w.system || !w.mask) continue; const e = layout?.elements.find((x) => x.name === w.name && x.index === w.index), f = e && VERTEX[e.code]; if (!f) { this.say(`a corner without ${w.name}${w.index}`); return null; }
      let k = slots.indexOf(e.slot); if (k < 0) { k = slots.push(e.slot) - 1; buffers.push({ arrayStride: strides[e.slot], stepMode: e.instance ? 'instance' : 'vertex', attributes: [] }); } if (buffers[k].attributes.some((x) => x.shaderLocation === w.reg)) continue; buffers[k].attributes.push({ shaderLocation: w.reg, offset: e.offset, format: f[0] }); kinds[w.reg] = f[0].startsWith('uint') ? 'u' : f[0].startsWith('sint') ? 'i' : 'f';
    }
    for (const x of buffers) if (x.arrayStride & 3) { this.say('corners of ' + x.arrayStride + ' bytes'); x.arrayStride = up(x.arrayStride, 4); }
    const next = ps?.needs.inputs ?? new Map(), blend = set.blend, two = blend?.targets[0].on && [...blend.targets[0].color.slice(0, 2), ...blend.targets[0].alpha.slice(0, 2)].some((x) => x >= 16) && ps?.needs.targets.length > 1;
    const vm = this.module(vs, [a.forms, JSON.stringify(kinds), [...next].map(([k, i]) => k + i.how).join(), gs?.id ?? 0].join('|'), { group: 0, kinds, formats: a.formats, next, after: gs?.passes }), pm = ps && this.module(ps, [b.forms, two, set.targets.map((v) => (v ? 1 : 0)).join('')].join('|'), { group: 1, formats: b.formats, two, targets: set.targets.map((v) => !!v) }); if (!vm || (ps && !pm)) return null;
    const targets = set.targets.map((v, k) => {
      if (!v) return null; const f = blend?.targets[k], has = ps?.needs.targets[k], c = { format: v.format.name, writeMask: has ? f?.mask ?? 15 : 0 }; if (v.format.kind === 'float' && f?.on) c.blend = { color: mix(f.color), alpha: mix(f.alpha) }; return c;
    }); while (targets.length && !targets.at(-1)) targets.pop();
    const desc = { layout: this.device.createPipelineLayout({ bindGroupLayouts: b ? [a.layout, b.layout] : [a.layout] }), vertex: { module: vm, buffers }, primitive: { topology: TOPOLOGY[set.shape], cullMode: ['none', 'none', 'front', 'back'][r.cull], frontFace: r.ccw ? 'ccw' : 'cw', unclippedDepth: !r.clip && this.device.features.has('depth-clip-control') }, multisample: { count: (set.targets.find(Boolean) ?? deep).resource.samples > 1 ? 4 : 1 } };
    if (d.indexed && (set.shape === 5 || set.shape === 3)) desc.primitive.stripIndexFormat = set.index.code === 42 ? 'uint32' : 'uint16';
    if (pm || targets.length) { if (pm) desc.fragment = { module: pm, targets }; else { desc.fragment = { module: (this.blank ??= this.device.createShaderModule({ code: '@fragment fn main() {}' })), targets: targets.map((t) => t && { ...t, writeMask: 0 }) }; } }
    if (deep) { const bias = set.shape >= 4 ? { depthBias: r.bias, depthBiasSlopeScale: r.slope, depthBiasClamp: r.clamp } : {}, st = deep.format.name.includes('stencil') && test.stencil, face = ([fail, deepFail, pass, fn]) => ({ failOp: STENCIL[fail], depthFailOp: STENCIL[deepFail], passOp: STENCIL[pass], compare: COMPARE[fn] }), calm = deep.flags & 2; desc.depthStencil = { format: deep.format.name, depthWriteEnabled: !!(test.depth && test.write) && !(deep.flags & 1), depthCompare: test.depth ? COMPARE[test.test] : 'always', ...bias, ...(st ? { stencilFront: calmed(face(test.front), calm), stencilBack: calmed(face(test.back), calm), stencilReadMask: test.read, stencilWriteMask: calm ? 0 : test.mask } : {}) }; }
    p = { gpu: this.device.createRenderPipeline(desc), slots }; this.pipes.set(id, p); this.stats.pipelines++; this.stats.ms += performance.now() - t0; return p;
  }
  compute(set, d) {
    const cs = set.cs.shader; if (!cs || cs.bad) return; const a = this.gather(cs, set.cs, 0, null, set.csAny, { first: 0, instance: 0, layer: 0 }); if (!a) return; const id = `cs|${cs.id}|${a.layout.id}|${a.forms}`; let p = this.pipes.get(id);
    if (p === undefined) { const m = this.module(cs, a.forms, { group: 0, formats: a.formats }); p = m ? { gpu: this.device.createComputePipeline({ layout: this.device.createPipelineLayout({ bindGroupLayouts: [a.layout] }), compute: { module: m } }) } : null; this.pipes.set(id, p); this.stats.pipelines++; } if (!p) return;
    const from = d.indirect ? this.find(d.indirect) : null; this.settle(); if (this.pass) this.stop(); this.compute_ ??= this.e.beginComputePass(); const c = this.compute_; c.setPipeline(p.gpu); c.setBindGroup(0, this.device.createBindGroup({ layout: a.layout, entries: a.entries })); if (from) c.dispatchWorkgroupsIndirect(from.gpu, from.at + d.at); else c.dispatchWorkgroups(d.x, d.y, d.z);
  }

  // ---- copies
  copyAll(to, from) { if (!to || !from) return; if (to.type === 1) { this.copy(to, 0, [0, 0, 0], from, 0, null); return; } for (let k = 0; k < Math.min(to.mips * to.layers, from.mips * from.layers); k++) this.copy(to, k, [0, 0, 0], from, k, null); }
  copy(to, k, [x, y, z], from, k2, box) {
    if (!to || !from) return; this.stop();
    if (to.type === 1) { const f = from.usage === STAGING ? null : this.find(from), at = box ? box[0] : 0, n = up((box ? box[3] : from.size) - at, 4); if (to.usage === STAGING) { this.e.copyBufferToBuffer(f.gpu, f.at + at, this.back(to, 0, up(to.size, 16)), x, n); return; } if (!f) { this.write(to, x, this.source(from).subarray(at, at + n)); return; } if (to.often) { this.say('a copy into a changing buffer'); return; } to.used = this.epoch; this.e.copyBufferToBuffer(f.gpu, f.at + at, to.gpu, x, n); return; }
    const l = level(from, k2 % from.mips), b = box ? { x: box[0], y: box[1], z: box[2], width: box[3] - box[0], height: box[4] - box[1], depth: box[5] - box[2] } : { x: 0, y: 0, z: 0, width: l.width, height: l.height, depth: l.depth }, three = from.dimension === '3d';
    if (from.usage === STAGING) { const m = from.maps?.get(k2); if (m) this.fill(to, k, { ...b, x, y, z }, this.w.m.bytes, m.at + (b.y / from.format.block) * m.line + (b.x / from.format.block) * from.format.bytes, m.line, m.layer); return; }
    if (!from.gpu) return; this.settle(); from.used = this.epoch; const block = from.format.block, size = [up(b.width, block), up(b.height, block), b.depth], src = { texture: from.gpu, mipLevel: k2 % from.mips, origin: [b.x, b.y, three ? b.z : Math.floor(k2 / from.mips)] };
    if (to.usage === STAGING) { const t = level(to, k % to.mips), line = up(t.line, LINE), deep = from.format.kind === 'depth'; if (deep && from.name === 'depth24plus-stencil8') { this.say('reading back this kind of depth'); return; } this.e.copyTextureToBuffer({ ...src, ...(deep ? { aspect: 'depth-only' } : {}) }, { buffer: this.back(to, k, line * t.rows * t.depth), offset: (y / block) * line + (x / block) * to.format.bytes, bytesPerRow: line, rowsPerImage: t.rows }, size); return; }
    if (!to.gpu) return; to.used = this.epoch; this.e.copyTextureToTexture(src, { texture: to.gpu, mipLevel: k % to.mips, origin: [x, y, to.dimension === '3d' ? z : Math.floor(k / to.mips)] }, size);
  }
  back(r, k, size) { r.back ??= new Map(); let b = r.back.get(k); if (!b || b.busy) { b = { gpu: this.device.createBuffer({ size: up(size, 16), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }) }; r.back.set(k, b); } b.fresh = true; return b.gpu; }
  read(r, k, m, hurry) { // what the card wrote, back in the program's memory
    const b = r.back?.get(k); if (!b?.fresh) return undefined; if (hurry && !b.done) { if (!b.busy) this.fetch(b); return null; } if (!b.busy) this.fetch(b); return b.busy.then((bytes) => { b.fresh = false; r.back.delete(k); return bytes.subarray(0, Math.min(bytes.length, m.size)); });
  }
  fetch(b) { this.flush(); b.busy = b.gpu.mapAsync(GPUMapMode.READ).then(() => { const x = new Uint8Array(b.gpu.getMappedRange()).slice(); b.gpu.destroy(); b.done = true; return x; }); }
  resolve(to, k, from) { if (!to?.gpu || !from?.gpu) return; this.stop(); this.settle(); if (from.samples <= 1) { this.copy(to, k, [0, 0, 0], from, 0, null); return; } to.used = from.used = this.epoch; this.e.beginRenderPass({ colorAttachments: [{ view: from.gpu.createView(), resolveTarget: to.gpu.createView({ dimension: '2d', baseMipLevel: k % to.mips, mipLevelCount: 1, baseArrayLayer: Math.floor(k / to.mips), arrayLayerCount: 1 }), loadOp: 'load', storeOp: 'store' }] }).end(); }
  copier(name, entry) { this.copiers ??= new Map(); const id = name + entry; if (!this.copiers.has(id)) { this.copyCode ??= this.device.createShaderModule({ code: COPY }); this.copiers.set(id, this.device.createRenderPipeline({ layout: 'auto', vertex: { module: this.copyCode, entryPoint: 'vs' }, fragment: { module: this.copyCode, entryPoint: entry, targets: [{ format: name }] } })); } return this.copiers.get(id); }
  onto(view, name, entry, from) { const p = this.copier(name, entry), e = this.e.beginRenderPass({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }] }); this.soft ??= this.device.createSampler({ minFilter: 'linear', magFilter: 'linear' }); e.setPipeline(p); e.setBindGroup(0, this.device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: from }, { binding: 1, resource: this.soft }] })); e.draw(3); e.end(); }
  smaller(v) { // each level half the size of the one before
    const r = v.resource; if (!r.gpu || r.dimension === '3d' || r.format.block > 1) return; this.stop(); this.settle(); r.used = this.epoch; const one = (mip, layer) => r.gpu.createView({ dimension: '2d', baseMipLevel: mip, mipLevelCount: 1, baseArrayLayer: layer, arrayLayerCount: 1, format: v.format.name });
    for (let l = 0; l < v.layers; l++) for (let m = v.mip + 1; m < v.mip + v.mips; m++) this.onto(one(m, v.layer + l), v.format.name, 'fs', one(m - 1, v.layer + l));
  }
  clearAny(v, values, real) {
    const r = v.resource; if (r.type !== 1) { if (r.gpu && v.format.kind === 'float') this.clear({ ...v, faces: null, format: format(v.code), id: v.id }, real ? values : values.map((x) => x / 255)); else this.say('clearing a picture of whole numbers'); return; }
    const p = this.find(r), step = r.stride || format(v.code)?.bytes || 4, at = v.first * step, n = Math.min(v.elements * step, r.size - at) & ~3; this.stop(); if (n <= 0) return; if (values.every((x) => !x)) { this.e.clearBuffer(p.gpu, p.at + at, n); return; }
    const s = this.slice(n), d = new DataView(s.bytes.buffer, s.at), parts = v.raw || r.stride ? 1 : Math.max(1, step / 4); for (let k = 0; k < n / 4; k++) if (real) d.setFloat32(k * 4, values[k % parts], true); else d.setUint32(k * 4, values[k % parts], true); this.e.copyBufferToBuffer(s.gpu, s.at, p.gpu, p.at + at, n);
  }

  // ---- questions: did anything of this get drawn?
  pool() { if (!this.set_ || this.set_.used >= 2048) this.set_ = { gpu: this.device.createQuerySet({ type: 'occlusion', count: 2048 }), used: 0, asked: [] }; }
  begin(q) { if (q.ask !== 1 && q.ask !== 5) return; this.stop(); this.pool(); q.answer = undefined; q.slot = this.set_.used++; q.open = false; q.from = this.set_; q.epoch = this.epoch; this.asking = q; this.set_.asked.push(q); q.ready = new Promise((r) => { q.tell = r; }); }
  end(q) { if (this.asking !== q) return; if (q.open) { this.pass.endOcclusionQuery(); q.open = false; q.any = true; } this.asking = null; }
  collect() { // with the commands of this batch: bring the answers home
    const s = this.set_, l = s?.asked.filter((q) => q !== this.asking); if (!l?.length) return; const n = s.used, a = this.device.createBuffer({ size: n * 8, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }), b = this.device.createBuffer({ size: n * 8, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    this.e.resolveQuerySet(s.gpu, 0, n, a, 0); this.e.copyBufferToBuffer(a, 0, b, 0, n * 8); s.asked = s.asked.filter((q) => q === this.asking); if (!this.asking) this.set_ = null;
    this.after = () => { this.after = null; b.mapAsync(GPUMapMode.READ).then(() => { const v = new BigUint64Array(b.getMappedRange()); for (const q of l) { q.answer = q.any || q.epoch ? Number(v[q.slot]) : 0; q.tell(q.answer); } b.destroy(); a.destroy(); if (this.set_ !== s) s.gpu.destroy(); }).catch(() => { for (const q of l) q.tell((q.answer = 1)); }); };
  }
  answer(q, flags) { if (q.ask !== 1 && q.ask !== 5) return undefined; if (q.answer !== undefined) return q.answer; if (!q.ready) return 1; if (q.epoch === this.epoch) { if (flags & 1) return null; this.flush(); } return q.ready; }

  // ---- showing the picture
  async present(back, win, wait) {
    this.settle(); this.stop();
    if (this.canvas && back?.gpu) {
      if (!this.context) { this.context = this.canvas.getContext('webgpu'); this.show = navigator.gpu.getPreferredCanvasFormat(); this.context.configure({ device: this.device, format: this.show, alphaMode: 'opaque' }); }
      if (this.canvas.width !== back.width || this.canvas.height !== back.height) { this.canvas.width = back.width; this.canvas.height = back.height; } this.onto(this.context.getCurrentTexture().createView(), this.show, 'show', (back.flat ??= back.gpu.createView({ format: back.name.replace('-srgb', '') })));
    }
    this.flush(); this.stats.frames++; this.shown(back?.width, back?.height); const before = this.last; this.last = this.q.onSubmittedWorkDone(); await before; // one picture may wait for the card, not a queue of them
    await new Promise((r) => (wait && self.requestAnimationFrame ? requestAnimationFrame(r) : this.turn(r)));
  }
  turn(r) { if (!this.door) { this.door = new MessageChannel(); this.waiting = []; this.door.port1.onmessage = () => this.waiting.shift()(); } this.waiting.push(r); this.door.port2.postMessage(0); } // lets the browser do its part
}
const one = (set) => (set.targets.find(Boolean) ?? set.depth).resource.samples > 1 ? 4 : 1, calmed = (f, calm) => (calm ? { ...f, failOp: 'keep', depthFailOp: 'keep', passOp: 'keep' } : f);
const mix = ([src, dst, op]) => (op >= 4 ? { srcFactor: 'one', dstFactor: 'one', operation: JOIN[op] } : { srcFactor: FACTOR[src], dstFactor: FACTOR[dst], operation: JOIN[op] });
function pairs(s) { const m = new Map(); for (const o of s.ops) { const t = o.args.find((a) => a.kind === 7), q = o.args.find((a) => a.kind === 6); if (t && q && !o.name.startsWith('dcl')) { const k = q.index[0].at; if (!m.has(k)) m.set(k, new Set()); m.get(k).add(t.index[0].at); } } return m; }

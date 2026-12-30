// The graphics card behind Direct3D (direct3d.mjs), drawn with the browser's own graphics: WebGPU. Direct3D changes things
// one at a time and draws at once; WebGPU wants everything for a draw together, in passes that are sent in one go. So what a
// program sets is only looked at when it draws, and what it writes goes into "rings": big buffers that are filled in order.
import { can } from './brush.mjs';
import { VERTEX, format, level, skipped } from './formats.mjs';
import { PLACES, needs, passes, read, write } from './shaders.mjs';
import { Repack, has, instead } from './repack.mjs';

const RING = 8 << 20, HEAP = 1 << 20, PAGE = 4 << 20, MANY = 2048, LINE = 256, HELD = 16, CONSTANT = 4, ANY = 0x80, TARGET = 0x20, DEPTH = 0x40, SHADER = 8, DYNAMIC = 2, STAGING = 3, WANTED = ['depth32float-stencil8', 'rg11b10ufloat-renderable', 'bgra8unorm-storage', 'texture-formats-tier1', 'texture-formats-tier2', 'texture-compression-bc', 'texture-compression-bc-sliced-3d', 'dual-source-blending', 'float32-filterable', 'float32-blendable', 'indirect-first-instance', 'depth-clip-control', 'clip-distances', 'primitive-index', 'texture-component-swizzle'];
const COMPARE = ['always', 'never', 'less', 'equal', 'less-equal', 'greater', 'not-equal', 'greater-equal', 'always'], FACTOR = ['zero', 'zero', 'one', 'src', 'one-minus-src', 'src-alpha', 'one-minus-src-alpha', 'dst-alpha', 'one-minus-dst-alpha', 'dst', 'one-minus-dst', 'src-alpha-saturated', 'one', 'one', 'constant', 'one-minus-constant', 'src1', 'one-minus-src1', 'src1-alpha', 'one-minus-src1-alpha'];
const JOIN = ['add', 'add', 'subtract', 'reverse-subtract', 'min', 'max'], STENCIL = ['keep', 'keep', 'zero', 'replace', 'increment-clamp', 'decrement-clamp', 'invert', 'increment-wrap', 'decrement-wrap'], TOPOLOGY = { 1: 'point-list', 2: 'line-list', 3: 'line-strip', 4: 'triangle-list', 5: 'triangle-strip' }, WRAP = ['clamp-to-edge', 'repeat', 'mirror-repeat', 'clamp-to-edge', 'clamp-to-edge', 'mirror-repeat'];
const PLAIN_TEST = { depth: true, write: true, test: 2, stencil: false }, PLAIN_RASTER = { cull: 3, ccw: false, bias: 0, clamp: 0, slope: 0, clip: true, scissor: false }, up = (n, to) => Math.ceil(n / to) * to;
const SHAPE = { '1d': '2d', '1d-array': '2d-array', '2d-ms': '2d', '2d-ms-array': '2d' }, shape = (s) => SHAPE[s] ?? s, COPY = `@group(0) @binding(0) var t: texture_2d<f32>; @group(0) @binding(1) var s: sampler; struct V { @builtin(position) p: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) k: u32) -> V { let c = vec2<f32>(f32((k << 1u) & 2u), f32(k & 2u)); return V(vec4<f32>(c * vec2<f32>(2f, -2f) + vec2<f32>(-1f, 1f), 0f, 1f), c); } @fragment fn fs(v: V) -> @location(0) vec4<f32> { return textureSampleLevel(t, s, v.uv, 0f); } @fragment fn show(v: V) -> @location(0) vec4<f32> { return vec4<f32>(textureSampleLevel(t, s, v.uv, 0f).rgb, 1f); }`;

const digest = (s) => { let a = 0xdeadbeef, b = 0x41c6ce57; for (let k = 0; k < s.length; k++) { const c = s.charCodeAt(k); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); } return (a >>> 0).toString(36) + (b >>> 0).toString(36) + s.length.toString(36); };
const WIDE = 16384; // from this size on, only the used part of a changing buffer is sent

// What the graphics chips of phones often don't have: with `phone`, a PC does without it too, to find out what goes wrong there.
const RARE = /compression-bc|float32-(filterable|blendable)|dual-source|bgra8unorm-storage|depth-clip-control|swizzle|clip-distances|primitive-index/;

export class Card {
  // lost(why): the card is gone, and every picture with it. finest: pictures of the world larger than this leave out their
  // largest sizes, which only show from very near. light: the device has little memory, so less is kept at hand.
  static async open(canvas, { log = () => {}, shown = () => {}, lost = null, finest = Infinity, light = false, phone = false } = {}) {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }); if (!adapter) throw new Error('This browser has no WebGPU, which 3D graphics need');
    const limits = {}; for (const k of ['maxTextureDimension2D', 'maxTextureArrayLayers', 'maxBufferSize', 'maxStorageBufferBindingSize', 'maxUniformBufferBindingSize', 'maxSampledTexturesPerShaderStage', 'maxSamplersPerShaderStage', 'maxStorageBuffersPerShaderStage', 'maxStorageTexturesPerShaderStage', 'maxUniformBuffersPerShaderStage', 'maxInterStageShaderVariables', 'maxVertexBuffers', 'maxVertexAttributes', 'maxColorAttachments', 'maxColorAttachmentBytesPerSample', 'maxComputeInvocationsPerWorkgroup', 'maxComputeWorkgroupSizeX', 'maxComputeWorkgroupSizeY', 'maxComputeWorkgroupSizeZ', 'maxComputeWorkgroupStorageSize', 'maxBindingsPerBindGroup', 'maxDynamicUniformBuffersPerPipelineLayout']) if (adapter.limits[k] !== undefined) limits[k] = adapter.limits[k];
    return new Card(await adapter.requestDevice({ requiredFeatures: WANTED.filter((f) => adapter.features.has(f) && !(phone && RARE.test(f))), requiredLimits: phone ? { ...limits, maxInterStageShaderVariables: 16 } : limits }), canvas, log, shown, lost, finest, light);
  }
  constructor(device, canvas, log, shown, lost, finest = Infinity, light = false) {
    Object.assign(this, { finest, light, forms: new Map(), repack: null, soft32: device.features.has('float32-filterable'), device, canvas, log, shown, q: device.queue, epoch: 1, chunks: [], chunk: null, encoder: null, pass: null, compute_: null, at: null, clears: new Map(), layouts: new Map(), pipes: new Map(), modules: new Map(), samplers: new Map(), said: new Map(), late: new Set(), wideFrom: WIDE, programs: new Map(), compiling: 0, todo: [], texts: new Map(), made: new Map(), open_: new Map(), held: [], soon: [], foreseeing: false, nowhere: { gpu: null, at: 0, size: 0 }, noted: new Set(), box: null, end_: 0, most: Math.min(light ? 4 : 8, Math.max(2, (navigator.hardwareConcurrency ?? 4) >> 1)), wides: new Set(), pools: new Map(), left: [], reached: null, asked: [], weight: { pictures: 0, sheets: 0, buffers: 0, count: 0 }, stats: { draws: 0, passes: 0, pipelines: 0, frames: 0, ms: 0, sets: 0, fresh: 0, sent: 0, same: 0 }, aimed: 1, turns: 0, sets: [], afters: [], heaps: [], places: new Map(), gone: [], books: [16, LINE].map((line) => ({ line, page: null, free: new Map() })), returned: [], plans: [], last_: { ids: [], pipe: null } });
    const most = Math.min(10, device.limits.maxDynamicUniformBuffersPerPipelineLayout ?? 8); this.moving = { vs: most >> 1, ps: most - (most >> 1), cs: most };
    this.USES = GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX | GPUBufferUsage.UNIFORM | GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    this.nothing = this.room(65536); this.empties = new Map(); this.last = Promise.resolve();
    device.onuncapturederror = (e) => this.say(e.error.message.split('\n')[0].slice(0, 400), e.error.message); device.lost.then((i) => { const why = `the graphics card was lost: ${i.message || i.reason || 'no reason given'}`; this.say(why); if (i.reason !== 'destroyed') lost?.(why); });
  }
  room(size, usage = this.USES) { const b = this.device.createBuffer({ size, usage }); b.n = this.numbers = (this.numbers ?? 0) + 1; return b; } // a buffer on the card, with a number to know it by
  say(what, more = what) { const n = (this.said.get(what) ?? 0) + 1; this.said.set(what, n); if (n === 1) this.log(more); } // each complaint once
  begin_(w) { this.w = w; }
  weigh(o, kind, bytes) { const w = this.weight; if (o.heavy) { w[o.sort] -= o.heavy; w.count--; o.heavy = 0; } if (kind) { if (o.sort !== kind) o.sort = kind; o.heavy = bytes; w[kind] += bytes; w.count++; } } // how much of the card's memory is in use
  can(code) { return can(code); }

  // ---- the ring: everything the program writes for this batch of commands
  slice(size) {
    const n = up(Math.max(size, 16), LINE); let c = this.chunk;
    if (!c || c.used + n > c.size) { c = this.chunks.find((x) => !x.used && x.size >= n); if (!c) { const room = Math.max(this.light ? RING >> 2 : RING, n); c = { size: room, used: 0, bytes: new Uint8Array(room), gpu: this.room(room) }; this.chunks.push(c); } this.chunk = c; }
    const at = c.used; c.used += n; return { gpu: c.gpu, at, bytes: c.bytes, size: n };
  }
  flush() { // sends all commands so far
    this.repack?.run(); // pictures that are packed anew go first
    this.stop(); this.settle(); for (const b of this.late) this.finish(b); this.late.clear(); for (const b of this.wides) this.send(b); this.wides.clear();
    for (const h of this.heaps) if (h.high > h.low) { this.q.writeBuffer(h.gpu, h.low, h.bytes, h.low, h.high - h.low); this.stats.sent += h.high - h.low; h.low = HEAP; h.high = 0; }
    for (const p of this.gone) { const l = this.places.get(p.size); if (l) l.push(p); else this.places.set(p.size, [p]); } this.gone.length = 0; const sent = this.returned.length > 0;
    for (const c of this.chunks) if (c.used) { this.q.writeBuffer(c.gpu, 0, c.bytes, 0, c.used); this.stats.sent += c.used; c.used = 0; }
    this.chunk = null; if (this.open_.size) this.open_.clear(); if (this.encoder || this.set_?.asked.some((q) => q !== this.asking)) { this.collect(); // a question about nothing still gets its answer
      this.q.submit([this.e.finish()]); this.encoder = null; for (const f of this.afters.splice(0)) f(); }
    const keep = this.light ? 2 : 12; if (this.chunks.length > keep) for (const c of this.chunks.splice(keep)) c.gpu.destroy(); // each is there twice, here and on the card. Only now: the batch just sent still reads them, and one that uses something destroyed is lost
    if (this.left.length) { for (const p of this.left) { const l = this.pools.get(p.size); if (!l) this.pools.set(p.size, [p.gpu]); else if (l.length < 8) l.push(p.gpu); else p.gpu.destroy(); } this.left.length = 0; } if (sent) this.takeBack(); this.epoch++; if (!(this.epoch & 255)) this.tidy();
  }
  get e() { return (this.encoder ??= this.device.createCommandEncoder()); }
  stop() { if (this.pass) { if (this.asking?.open) { this.pass.endOcclusionQuery(); this.asking.open = false; } this.pass.end(); this.pass = this.asks = null; this.at = null; } if (this.compute_) { this.compute_.end(); this.compute_ = null; } }

  // ---- the heap: places for small buffers whose contents stay the same from picture to picture, so that they are sent once and
  // what is bound for a draw stays the same too. A place that is given back is used again after the commands so far are sent.
  settleDown(b, src, size) {
    size = up(size, LINE); let p = this.places.get(size)?.pop();
    if (!p) { let h = this.heaps.at(-1); if (!h || h.used + size > HEAP) this.heaps.push(h = { gpu: this.room(HEAP), bytes: new Uint8Array(HEAP), used: 0, low: HEAP, high: 0 }); p = { heap: h, gpu: h.gpu, at: h.used, size }; h.used += size; }
    const { heap } = p; heap.bytes.set(src, p.at); heap.bytes.fill(0, p.at + src.length, p.at + size); heap.low = Math.min(heap.low, p.at); heap.high = Math.max(heap.high, p.at + size);
    return (b.place = { gpu: p.gpu, at: p.at, size, version: b.version, own: true, heap: p });
  }
  leaveHeap(b) { if (b.place?.heap) { this.gone.push(b.place.heap); b.place = null; } }

  // ---- pages for small buffers that hardly ever change. A buffer of its own takes at least 64 KB of the card's memory, however
  // small it is, and 1.10 has tens of thousands: the corners of every object. Here they lie side by side. Only ones that programs
  // on the card never write to: a page is one buffer for the browser, which can't be read and written in the same pass.
  lend(size, line) { // -> a place as find() gives it, and how much room it really has
    const book = this.books[line === LINE ? 1 : 0], room = up(size, Math.max(line, 2 ** (Math.floor(Math.log2(size)) - 3))); // about eight sizes for each doubling
    const free = book.free.get(room); let p = null; while (free?.length && !p) { p = free.pop(); if (p.page.over) p = null; }
    if (!p) { let g = book.page; if (!g || g.used + room > PAGE) g = book.page = { gpu: this.room(PAGE), used: 0, live: 0, over: false, book }; p = { gpu: g.gpu, at: g.used, size, room, page: g }; g.used += room; }
    p.size = size; p.page.live++; return p;
  }
  takeBack() { // once the commands that may use them are sent
    for (const p of this.returned) { const { page } = p, { book } = page; if (!--page.live && page !== book.page) { page.over = true; page.gpu.destroy(); continue; } const l = book.free.get(p.room); if (l) l.push(p); else book.free.set(p.room, [p]); } this.returned.length = 0;
  }

  // ---- buffers. Ones that change often live in the ring, in the version that a draw needs; the others have a place of their own.
  buffer(b) { b.often = b.usage === DYNAMIC || !!(b.bind & CONSTANT); b.version = 1; b.copy = b.bind & CONSTANT ? new Uint8Array(up(b.size, 16)) : null; if (b.usage === STAGING) return; if (b.often) return;
    const size = up(Math.max(b.size, 4), 16);
    if (size <= 65536 && !(b.bind & ~(1 | 2 | SHADER)) && !b.misc) { const p = b.found = this.lend(size, b.bind & SHADER ? LINE : 16); this.weigh(b, 'buffers', p.room); } else { b.found = { gpu: this.room(size), at: 0, size, room: size, page: null }; this.weigh(b, 'buffers', size); } b.gpu = b.found.gpu; b.at = b.found.at;
  }
  source(b) { if (b.copy) return b.copy; const m = b.maps?.get(0); return m ? this.w.m.bytes.subarray(m.at % 4294967296, (m.at % 4294967296) + b.size) : b.first; } // what an often-changed buffer holds now
  write(b, at, bytes) { // UpdateSubresource, or what a buffer starts with
    if (b.usage === STAGING || (b.often && !b.copy)) { b.first ??= new Uint8Array(b.size); b.first.set(bytes, at); b.version++; return; }
    if (b.copy) { b.copy.set(bytes, at); b.version++; return; }
    this.touch(b); let from = bytes, n = bytes.length; if (n & 3) { from = new Uint8Array(up(n, 4)); from.set(bytes); n = from.length; }
    if (b.used !== this.epoch) { this.q.writeBuffer(b.gpu, b.at + at, from, 0, n); return; }
    const s = this.slice(n); s.bytes.set(from, s.at); this.stop(); this.e.copyBufferToBuffer(s.gpu, s.at, b.gpu, b.at + at, n);
  }
  written(b, bytes, how) { // Unmap
    if (b.copy) { b.copy.set(bytes); b.version++; return; } if (!b.often) { this.write(b, 0, bytes); return; } this.filled(b, how);
  }
  arrived(b, bytes, at, how, last) { // the same when it comes over from another core, perhaps in parts
    if (b.usage !== STAGING && !b.often) { this.write(b, at, bytes); return; } (b.copy ?? (b.first ??= new Uint8Array(b.size))).set(bytes, at); if (last) if (b.copy) b.version++; else this.filled(b, how);
  }
  filled(b, how) {
    if (how === 5 && b.place?.wide) { b.place.from = b.place.to = 0; return; } // what draws use from now on is sent again
    if (how === 5 && b.place && b.place.epoch === this.epoch) this.late.add(b); else b.version++; // 5: "I only added to it": the ring gets the additions just before they are sent
  }
  renew(b) { if (this.late.delete(b)) this.finish(b); if (this.wides.delete(b)) this.send(b); } // about to be overwritten: keep what earlier draws need
  finish(b) { const p = b.place, s = this.source(b); if (p?.bytes && s) p.bytes.set(s, p.at); }
  // Large buffers that are filled anew for every picture (menus, particles) are mostly empty: 1.10 has one of 2 MB for its
  // menus and uses a tenth of it. Each version has a buffer on the card to itself, and only the bytes that draws use are sent.
  wide(b, low, high) {
    let p = b.place;
    if (!p || p.version !== b.version) { if (p) this.leaveWide(b); const size = up(b.size, 16); p = b.place = { gpu: this.pools.get(size)?.pop() ?? this.room(size), at: 0, size, version: b.version, own: true, wide: true, low: size, high: 0, from: 0, to: 0 }; }
    if (low >= p.from && high <= p.to) return p; if (low < p.low) p.low = low; if (high > p.high) p.high = high; this.wides.add(b); return p;
  }
  send(b) {
    const p = b.place, src = this.source(b), low = p.low & ~3, high = Math.min(up(p.high, 4), p.size); p.low = p.size; p.high = 0; if (!src || high <= low) return;
    const whole = Math.min(high, src.length & ~3); if (whole > low) this.q.writeBuffer(p.gpu, low, src, low, whole - low); if (whole < high && whole < src.length) { const t = new Uint8Array(4); t.set(src.subarray(whole)); this.q.writeBuffer(p.gpu, whole, t); }
    this.stats.sent += high - low; if (p.to > p.from && low <= p.to && high >= p.from) { p.from = Math.min(p.from, low); p.to = Math.max(p.to, high); } else { p.from = low; p.to = high; }
  }
  leaveWide(b) { if (this.wides.delete(b)) this.send(b); this.left.push(b.place); b.place = null; }
  // The bytes of its corners that a draw uses: [first, one past the last], or null for all. The numbers of the corners tell.
  reach(set, d) {
    if (d.indirect) return null; if (!d.indexed) return [d.start, d.start + d.count]; const b = set.index.buffer; if (!b?.often || d.count > 60000) return null;
    const src = this.source(b), wide = set.index.code === 42, at = src ? src.byteOffset + set.index.offset + d.start * (wide ? 4 : 2) : 0; if (!src || at & (wide ? 3 : 1)) return null;
    const n = Math.min(d.count, (src.byteOffset + src.length - at) >> (wide ? 2 : 1)); if (n <= 0) return null; const list = wide ? new Uint32Array(src.buffer, at, n) : new Uint16Array(src.buffer, at, n), cut = wide ? 0xffffffff : 0xffff; let low = cut, high = 0;
    for (let k = 0; k < n; k++) { const x = list[k]; if (x === cut) continue; if (x < low) low = x; if (x > high) high = x; } return low > high ? null : [low + d.base, high + d.base + 1];
  }
  corner(set, d, k, layout) { // the buffer behind one row of corners
    const q = set.vertices[k], b = q.buffer; if (!b?.often || b.copy || b.size < this.wideFrom) return this.find(b);
    let r = null; if (q.stride) { const each = layout.steps ??= []; const once = each[k] ??= { one: layout.elements.some((e) => e.slot === k && e.instance) }; r = once.one ? (d.indirect ? null : [d.first ?? 0, (d.first ?? 0) + d.instances]) : (this.reached ??= this.reach(set, d) ?? 0); }
    if (!r) return this.wide(b, 0, b.size); return this.wide(b, Math.max(0, q.offset + r[0] * q.stride), Math.min(b.size, q.offset + (r[1] + 1) * q.stride));
  }
  find(b, room = 0) { // -> { gpu, at, size } to bind
    if (!b) return { gpu: this.nothing, at: 0, size: 65536 };
    if (!b.often) { b.used = this.epoch; return b.found; }
    if (!b.copy && b.size >= this.wideFrom && b.size >= room) return this.wide(b, 0, b.size);
    const p = b.place; if (p && p.version === b.version && p.size >= room && (p.own || p.epoch === this.epoch)) return p;
    const src = this.source(b), size = Math.max(up(b.size, 16), room); if (p?.heap) this.leaveHeap(b);
    if (p && p.version === b.version && b.copy && !p.heap && size <= 65536) return this.settleDown(b, src, size); // the same as in the last batch
    if (p && p.version === b.version && !b.copy && !p.own && b.size > 1024) { const gpu = this.room(size); if (src) { const n = b.size & ~3; this.q.writeBuffer(gpu, 0, src, 0, n); if (n !== b.size) { const t = new Uint8Array(4); t.set(src.subarray(n)); this.q.writeBuffer(gpu, n, t); } } b.own?.destroy(); b.own = gpu; return (b.place = { gpu, at: 0, size, version: b.version, own: true }); } // unchanged since the last batch
    if (this.sizes) { const k = `${b.usage}/${b.bind.toString(16)}/${b.size}`; this.sizes.set(k, (this.sizes.get(k) ?? 0) + size); } // for finding waste
    const s = this.slice(size); if (src) s.bytes.set(src, s.at); s.bytes.fill(0, s.at + (src?.length ?? 0), s.at + s.size); return (b.place = { gpu: s.gpu, at: s.at, bytes: s.bytes, size: s.size, version: b.version, epoch: this.epoch });
  }

  // ---- textures
  texture(r) {
    if (r.usage === STAGING) { r.back = new Map(); return; }
    const f = r.format, as = r.as = f.block > 1 ? instead(f.name, this.device.features) : null, made = as ?? f, use = GPUTextureUsage, plain = made.name.replace('-srgb', ''), twin = /^(rgba8unorm|bgra8unorm|bc\d-rgba-unorm|etc2-)/.test(made.name) ? [plain, plain + '-srgb'] : [];
    let usage = use.TEXTURE_BINDING | use.COPY_SRC | use.COPY_DST; if (r.bind & (TARGET | DEPTH) || r.samples > 1) usage |= use.RENDER_ATTACHMENT; if (r.bind & ANY) usage |= use.STORAGE_BINDING | (f.kind === 'float' && f.block === 1 && f.name !== 'rgb9e5ufloat' ? use.RENDER_ATTACHMENT : 0);
    if (r.misc & 1 && f.block === 1) usage |= use.RENDER_ATTACHMENT; const name = r.bind & ANY && f.name.endsWith('-srgb') ? plain : made.name; r.name = name; if (as && !has(as.from)) this.say(`pictures of the kind ${f.name} stay empty on this device`);
    const s = r.skip = skipped(r, this.finest), mips = r.mips - s, wide = (k) => Math.max(1, r.width >> k), tall = (k) => Math.max(1, r.height >> k);
    r.gpu = this.device.createTexture({ size: [up(wide(s), f.block), up(tall(s), f.block), r.dimension === '3d' ? r.depth : r.layers], mipLevelCount: mips, sampleCount: r.samples > 1 ? 4 : 1, dimension: r.dimension === '3d' ? '3d' : '2d', format: name, usage, viewFormats: twin.filter((x) => x !== name) });
    let dots = 0; for (let k = s; k < r.mips; k++) dots += Math.ceil(wide(k) / made.block) * Math.ceil(tall(k) / made.block) * (r.dimension === '3d' ? Math.max(1, r.depth >> k) : r.layers); const bytes = dots * made.bytes * (r.samples > 1 ? 4 : 1); this.weigh(r, r.bind & (TARGET | DEPTH | ANY) ? 'sheets' : 'pictures', bytes);
    r.form = f.name; const n = this.forms.get(f.name) ?? [0, 0]; n[0]++; n[1] += bytes; this.forms.set(f.name, n); r.weighs = bytes;
  }
  fill(r, k, b, bytes, at, line, layer) { // puts dots into one level
    if (r.usage === STAGING) { r.changed = true; return; } if (!r.gpu) return; this.touch(r); const { block } = r.format, mip = k % r.mips, slot = Math.floor(k / r.mips), rows = Math.ceil(b.height / block), across = Math.ceil(b.width / block) * r.format.bytes;
    if (r.format.kind === 'depth' && r.name !== 'depth16unorm') return; if (mip < r.skip) return; const to = { texture: r.gpu, mipLevel: mip - r.skip, origin: [b.x, b.y, r.dimension === '3d' ? b.z : slot] }, size = [up(b.width, block), up(b.height, block), b.depth]; at %= 4294967296;
    if (r.as) { // packed anew, on the card
      if (!has(r.as.from)) return; if (r.used === this.epoch) this.flush(); this.repack ??= new Repack(this.device);
      for (let z = 0; z < b.depth; z++) this.repack.add(r.as, { ...to, origin: [b.x, b.y, r.dimension === '3d' ? b.z + z : slot] }, bytes, at + z * layer, line, Math.ceil(b.width / block), rows, b.width, b.height); return;
    }
    this.settle(r); if (r.used !== this.epoch) { this.q.writeTexture(to, bytes, { offset: at, bytesPerRow: line, rowsPerImage: b.depth > 1 ? Math.max(rows, Math.floor(layer / line)) : rows }, size); return; }
    const wide = up(across, LINE), s = this.slice(wide * rows * b.depth); // already used in this batch: keep the order
    for (let z = 0; z < b.depth; z++) for (let y = 0; y < rows; y++) { const from = at + z * layer + y * line; s.bytes.set(bytes.subarray(from, from + across), s.at + (z * rows + y) * wide); }
    this.stop(); this.e.copyBufferToTexture({ buffer: s.gpu, offset: s.at, bytesPerRow: wide, rowsPerImage: rows }, to, size);
  }
  // What the open batch uses is destroyed once that is sent, and not before: a batch with something destroyed in it is refused as a whole, and the painter may wait long for a program in between.
  drop(o) { this.weigh(o); if (o.plan || o.latePlan) this.plans = this.plans.filter((p) => p !== o.plan && p !== o.latePlan); if (o.form) { const n = this.forms.get(o.form); n[0]--; n[1] -= o.weighs; o.form = null; } if (o.as) this.repack?.run(); this.leaveHeap(o); if (o.place?.wide) this.leaveWide(o); if (o.found?.page) this.returned.push(o.found); else if (o.gpu?.destroy) { const { gpu, own } = o, end = () => { gpu.destroy(); own?.destroy(); }; if (o.used === this.epoch) this.afters.push(end); else end(); } else if (o.own) { const { own } = o; this.afters.push(() => own.destroy()); o.own = null; } this.late.delete(o); o.gpu = null; if (o.found) o.found = null; }
  look(v) { // a texture as a shader sees it
    if (v.gpu) return v.gpu; const r = v.resource, f = v.format, skip = r.skip ?? 0, d = { dimension: shape(v.shape), baseMipLevel: Math.max(0, v.mip - skip), mipLevelCount: Math.max(1, v.mips - Math.max(0, skip - v.mip)), baseArrayLayer: v.shape === '3d' ? 0 : v.layer, arrayLayerCount: v.shape === '3d' ? 1 : v.layers };
    if (r.format.kind === 'depth') d.aspect = f?.aspect ?? 'depth-only'; else { const want = r.as ? instead(f.name, this.device.features).name : f.name; if (want !== r.name) d.format = want; }
    if (v.use === 'any') { delete d.format; d.mipLevelCount = 1; } else if (f?.swizzle && this.device.features.has('texture-component-swizzle')) d.swizzle = f.swizzle;
    return (v.gpu = r.gpu.createView(d));
  }
  sheet(v, layer = v.layer) { // ... and as something to draw on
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
    if (!this.clears.size) return; for (const [id, c] of this.clears) { if (only && c.v.resource !== only) continue; this.clears.delete(id); this.stop(); if (!c.v.resource.gpu) continue; c.v.resource.used = this.epoch; this.touch(c.v.resource); this.e.beginRenderPass(c.color ? { colorAttachments: [this.color(c.v, c.layer, c)] } : { colorAttachments: [], depthStencilAttachment: this.deep(c.v, c.layer, c) }).end(); }
  }
  color(v, layer, c) { const a = { view: this.sheet(v, layer), loadOp: c ? 'clear' : 'load', storeOp: 'store' }; if (c) a.clearValue = c.color; if (v.shape === '3d') a.depthSlice = layer; return a; }
  deep(v, layer, c) {
    const a = { view: this.sheet(v, layer) }, stencil = v.format.name.includes('stencil'), still = v.flags & 1, calm = v.flags & 2;
    if (still && !(c && c.depth !== null)) a.depthReadOnly = true; else { a.depthLoadOp = c && c.depth !== null ? 'clear' : 'load'; a.depthStoreOp = 'store'; if (a.depthLoadOp === 'clear') a.depthClearValue = Math.min(1, Math.max(0, c.depth)); }
    if (stencil) { if (calm && !(c && c.stencil !== null)) a.stencilReadOnly = true; else { a.stencilLoadOp = c && c.stencil !== null ? 'clear' : 'load'; a.stencilStoreOp = 'store'; if (a.stencilLoadOp === 'clear') a.stencilClearValue = c.stencil; } } return a;
  }
  // What is drawn on now may not be read at the same time. A number says for each resource whether it is one of those.
  // What is drawn on can't be read at the same time, and a shader that tries reads nothing. That goes for the size and the
  // layers that are drawn on, not for the whole picture: programs shrink a picture by reading one size and drawing the next.
  aim(set) { const n = ++this.aimed; for (const v of set.targets) if (v) this.mark(v, n); const d = set.depth; if (d && !(d.flags & 1)) this.mark(d, n); for (const v of set.any) if (v) this.mark(v, n); }
  mark(v, n) { const r = v.resource; if (r.aimed !== n) { r.aimed = n; r.parts = []; } r.parts.push(v); }
  taken(v) { const r = v.resource; return r.aimed === this.aimed && r.parts.some((o) => o.mip >= v.mip && o.mip < v.mip + v.mips && (r.dimension === '3d' || (o.layer < v.layer + v.layers && v.layer < o.layer + o.layers))); }
  start(set, layer) { // the pass that draws on what is set now
    if (this.pass && this.under === this.aimed && this.face === layer) return true; const id = set.targets.map((v) => v?.id ?? 0).join() + '|' + (set.depth?.id ?? 0) + '|' + layer; if (this.pass && this.at === id) { this.under = this.aimed; return true; }
    this.stop(); const take = (v) => { const k = this.key(v, v.layer + layer), c = this.clears.get(k); this.clears.delete(k); return c; }, one = set.targets.find(Boolean) ?? set.depth; if (!one) return false;
    const colors = set.targets.map((v) => (v?.resource.gpu ? [v, take(v)] : null)), deep = set.depth?.resource.gpu ? [set.depth, take(set.depth)] : null; while (colors.length && !colors.at(-1)) colors.pop(); this.settle();
    for (const v of [...set.targets, set.depth]) if (v) { v.resource.used = this.epoch; this.touch(v.resource); }
    const d = { colorAttachments: colors.map((c) => c && this.color(c[0], c[0].layer + layer, c[1])) }; if (deep) d.depthStencilAttachment = this.deep(deep[0], deep[0].layer + layer, deep[1]);
    if (this.asking) { this.asks = this.asking.from; d.occlusionQuerySet = this.asks.gpu; }
    this.pass = this.e.beginRenderPass(d); if (this.tally) { const k = `${set.targets.map((v) => v?.format.name ?? '').join()}|${set.depth?.format.name ?? ''} ${one.resource.width >> one.mip}x${one.resource.height >> one.mip}`; this.now_ = this.tally.get(k) ?? [0, 0, 0]; this.tally.set(k, this.now_); this.now_[0]++; } this.at = id; this.under = this.aimed; this.face = layer; this.stats.passes++; this.size = [Math.max(1, one.resource.width >> one.mip), Math.max(1, one.resource.height >> one.mip)]; this.state = { vb: [] }; return true;
  }

  // ---- shaders
  // A shader is kept as the bytes it came in. Read, it takes forty times as much memory (165 KB), and a program makes hundreds. Reading
  // takes a tenth of a millisecond, so that is done when it is first drawn with, and again when it has to be written in another form.
  shader() {}
  opened(o) { let c = this.open_.get(o); if (!c) this.open_.set(o, c = read(o.bytes)); return c; } // until this batch is sent: what is needed now is mostly needed twice
  learn(o) { o.known = true; try { const c = this.opened(o); if (o.stage === 'gs') { o.passes = passes(c); if (!o.passes) throw new Error('this kind is not here yet'); } else if (o.stage !== 'hs' && o.stage !== 'ds') o.needs = needs(c); } catch (e) { this.say(`shader ${o.stage}: ${e.message}`); o.bad = true; } }
  module(o, id, options) { // the same shader can be needed in a few forms: what it draws on or reads from decides
    const key = o.id + '|' + id; let m = this.modules.get(key);
    if (!m) { let text; try { text = write(this.opened(o), options); } catch (e) { this.say(`shader ${o.stage}: ${e.message}`); o.bad = true; return null; } m = { name: digest(text), gpu: null, again: () => write(this.opened(o), options) }; this.open_.set(m, text); this.jot(m.name, ['text', m.name, text]); this.modules.set(key, m); this.check?.(this.real(m), text, o); }
    return m;
  }
  // The browser gets the text of a shader only when it has something to compile, for what earlier visits needed is there already. And it
  // keeps about 1.4 MB for each one as long as we hold on to it, though a finished program no longer needs it: so only the last few are held.
  real(m) { if (!m.gpu) { m.gpu = this.device.createShaderModule({ code: this.open_.get(m) ?? m.again() }); this.held.push(m); if (this.held.length > (this.light ? HELD / 2 : HELD)) this.held.shift().gpu = null; } return m.gpu; }
  sampler(s, plain) { // plain: for pictures that cannot be smoothed
    const id = s ? s.id * 2 + (plain ? 1 : 0) : -1; let g = this.samplers.get(id); if (g) return g;
    if (!s) g = this.device.createSampler({}); else {
      const f = s.filter, on = (b) => (!plain && f & b ? 'linear' : 'nearest'), all = on(16) === 'linear' && on(4) === 'linear' && on(1) === 'linear', d = { addressModeU: WRAP[s.address[0]], addressModeV: WRAP[s.address[1]], addressModeW: WRAP[s.address[2]], minFilter: on(16), magFilter: on(4), mipmapFilter: on(1), lodMinClamp: Math.max(0, s.low), lodMaxClamp: Math.min(1000, Math.max(0, s.low, s.high)) };
      if ((f & 0x40) && all) d.maxAnisotropy = Math.min(16, Math.max(1, s.anisotropy)); if (f & 0x80) d.compare = COMPARE[s.test]; g = this.device.createSampler(d);
    }
    this.samplers.set(id, g); return g;
  }
  smooth(s) { return !!(s && s.filter & 0x55); }

  // Everything one shader reads. A game draws a thousand times for a picture, mostly with things that it has drawn with
  // before. So what is bound is remembered as a list of numbers; only a list that has not been seen yet costs real work.
  plan(o, late) {
    const n = o.needs, loose = (m) => /buffer|raw|structured/.test(m.shape), first = late || [...n.builtins.values()].flat().some((b) => (o.stage === 'vs' ? b.what === 6 || b.what === 8 : b.what === 4)), info = first || n.buffers.length > 0;
    let left = this.moving[o.stage] - (info ? 1 : 0), moving = 0; // constants whose place may change from draw to draw without a new list
    const constants = [...n.constants].sort((a, b) => a[0] - b[0]).map(([k, m]) => ({ k, size: m * 16, moves: left-- > 0 ? moving++ : -1 }));
    const p = { constants, views: [...n.views].map(([k, m]) => ({ k, m, buffer: loose(m), dim: shape(m.shape), ms: m.shape.startsWith('2d-ms') })), samplers: [...n.samplers], any: [...n.any].map(([k, m]) => ({ k, m, buffer: loose(m) })), first, info: info ? moving++ : -1, offsets: new Uint32Array(moving), ids: [], now: null, seen: new Map() };
    this.plans.push(p); return p;
  }
  gather(o, place, group, set, any, draw) {
    const late = !!draw.layered && o.stage === 'vs', p = late ? (o.latePlan ??= this.plan(o, true)) : (o.plan ??= this.plan(o, false)), { ids, offsets } = p, aimed = this.aimed; let n = 0, same = p.now !== null;
    for (const c of p.constants) { const f = this.find(place.buffers[c.k], c.size); let x = f.gpu.n; if (ids[n] !== x) { ids[n] = x; same = false; } n++; if (c.moves >= 0) offsets[c.moves] = f.at; else { x = f.at; if (ids[n] !== x) { ids[n] = x; same = false; } n++; } }
    for (const w of p.views) {
      const v = place.views[w.k], r = v?.resource; let x = 0;
      if (w.buffer) { if (v && v.shape === 'buffer' && r.aimed !== aimed) { const f = this.find(r); x = v.id; if (ids[n] !== f.gpu.n) { ids[n] = f.gpu.n; same = false; } n++; if (ids[n] !== f.at) { ids[n] = f.at; same = false; } n++; } } // two more numbers, so a list with a buffer never looks like one without
      else if (r?.gpu && v.shape !== 'buffer' && (v.dim ??= shape(v.shape)) === w.dim && (r.samples > 1) === w.ms && !this.taken(v)) { x = v.id; if (this.clears.size) this.settle(r); r.used = this.epoch; }
      x = -x; if (ids[n] !== x) { ids[n] = x; same = false; } n++;
    }
    for (const [k] of p.samplers) { const x = place.samplers[k]?.id ?? 0; if (ids[n] !== x) { ids[n] = x; same = false; } n++; }
    for (const w of p.any) {
      const v = any?.[w.k], r = v?.resource; let x = v?.id ?? 0;
      if (w.buffer) { if (v && v.shape === 'buffer') { this.touch(r); const f = this.find(r); if (ids[n] !== f.gpu.n) { ids[n] = f.gpu.n; same = false; } n++; if (ids[n] !== f.at) { ids[n] = f.at; same = false; } n++; } } else if (r?.gpu) { if (this.clears.size) this.settle(r); r.used = this.epoch; this.touch(r); }
      x = -x; if (ids[n] !== x) { ids[n] = x; same = false; } n++;
    }
    if (ids.length !== n) { ids.length = n; same = false; }
    let e = p.now; if (!same) { const id = ids.join(); e = p.seen.get(id); if (!e) { e = this.bind(o, p, place, group, any); p.seen.set(id, e); this.stats.fresh++; } p.now = e; }
    e.epoch = this.epoch;
    if (p.info >= 0) { // the lines about this draw and about each buffer
      if (e.sent !== this.epoch || (p.first && (e.rows[0] !== draw.first >>> 0 || e.rows[1] !== draw.instance >>> 0 || e.rows[2] !== draw.layer))) {
        if (p.first) { e.rows[0] = draw.first; e.rows[1] = draw.instance; e.rows[2] = draw.layer; } const s = this.slice(e.rows.length * 4); s.bytes.set(e.lines, s.at); e.from = s.gpu; e.at = s.at; e.sent = this.epoch;
      }
      offsets[p.info] = e.at; e.group = e.groups.get(e.from.n); if (!e.group) { e.group = this.device.createBindGroup({ layout: e.layout, entries: [...e.entries, { binding: PLACES.info, resource: { buffer: e.from, offset: 0, size: e.rows.length * 4 } }] }); e.groups.set(e.from.n, e.group); }
    }
    return e;
  }
  // The real work: which kinds of things (that makes the layout and the shader's form) and the things themselves.
  // looks: only the first part, for a draw that comes later. Nothing is made for it but the layout, and its pictures may not be there yet.
  bind(o, p, place, group, any, looks = false) {
    const n = o.needs, entries = [], kinds = [], rows = [[0, 0, 0, 0]], formats = {}, flat = new Set(), aimed = this.aimed; let id = '', forms = ''; const put = (binding, resource, kind, key) => { entries.push({ binding, resource }); kinds.push([binding, kind]); id += key + ';'; };
    const there = (r) => r?.gpu || looks && r?.early;
    for (const c of p.constants) { const f = looks ? null : this.find(place.buffers[c.k], c.size), moves = c.moves >= 0; put(c.k, f && { buffer: f.gpu, offset: moves ? 0 : f.at, size: c.size }, { buffer: { type: 'uniform', hasDynamicOffset: moves } }, (moves ? 'm' : 'c') + c.k); }
    const bufferView = (v, m, reg, how) => {
      if (!v || v.shape !== 'buffer') { rows.push([0, 0, 0, 0]); if (m.shape === 'buffer') { formats[reg] = m.type === 'u' ? 42 : m.type === 'i' ? 43 : 2; forms += reg + formats[reg]; } return { buffer: how ? this.spare(reg) : this.nothing, offset: 0, size: 65536 }; }
      const b = v.resource, f = looks ? this.nowhere : this.find(b), step = m.shape === 'structured' ? m.stride : m.shape === 'raw' ? 4 : format(v.code)?.bytes ?? 16, from = v.first * step, bytes = Math.max(0, Math.min(v.elements * step, b.size - from)); rows.push([from >>> 2, bytes >>> 2, m.shape === 'raw' ? bytes : Math.floor(bytes / step), from]);
      if (m.shape === 'buffer') { formats[reg] = v.code; forms += reg + v.code; } return { buffer: f.gpu, offset: f.at, size: Math.min(up(b.size, 4), this.device.limits.maxStorageBufferBindingSize) };
    };
    for (const { k, m, buffer, dim, ms } of p.views) {
      const v = place.views[k], r = v?.resource; if (buffer) { put(PLACES.view + k, bufferView(v && r.aimed !== aimed ? v : null, m, 't' + k, false), { buffer: { type: 'read-only-storage' } }, 'b' + k); continue; }
      const good = there(r) && v.shape !== 'buffer' && shape(v.shape) === dim && (r.samples > 1) === ms && !this.taken(v), deep = good && r.format.kind === 'depth' && v.format?.aspect !== 'stencil-only';
      const kind = m.depth ? 'depth' : m.type === 'u' ? 'uint' : m.type === 'i' ? 'sint' : deep || ms || good && (v.format.rough || !this.soft32 && v.format.name.includes('32float')) ? 'unfilterable-float' : 'float'; let use = good ? looks || this.look(v) : null; if (good) { if (m.depth && !deep) use = null; if (!m.depth && (r.format.kind === 'uint') !== (m.type === 'u') && !(r.format.kind === 'depth') && (v.format.kind === 'uint' ? 'u' : v.format.kind === 'sint' ? 'i' : 'f') !== m.type) use = null; }
      const turn = good && use && v.format.swizzle; if (turn && !this.device.features.has('texture-component-swizzle')) { formats['t' + k] = v.code; forms += `t${k}~${turn}`; } // the shader puts the parts in their places itself
      if (kind === 'unfilterable-float') flat.add(k); put(PLACES.view + k, looks ? null : use ?? this.empty(`${m.depth ? 'depth' : m.type}|${dim}|${ms ? 'ms' : ''}`), { texture: { sampleType: kind, viewDimension: dim, multisampled: ms } }, `t${k}${kind[0]}${kind[1]}${dim}`);
    }
    const hard = flat.size > 0; for (const [k, m] of p.samplers) { const s = place.samplers[k], pair = hard && (o.pairs ??= pairs(this.opened(o))).get(k), plain = !!pair && [...pair].some((t) => flat.has(t)); const type = m.compare ? 'comparison' : plain || !this.smooth(s) ? 'non-filtering' : 'filtering'; put(PLACES.sampler + k, looks ? null : m.compare && !(s?.filter & 0x80) ? (this.shadow ??= this.device.createSampler({ compare: 'less-equal' })) : this.sampler(s, plain), { sampler: { type } }, `s${k}${type[0]}`); }
    for (const { k, m, buffer } of p.any) {
      const v = any?.[k]; if (buffer) { put(PLACES.any + k, bufferView(v, m, 'u' + k, true), { buffer: { type: 'storage' } }, 'w' + k); if (m.counts) put(PLACES.count + k, looks ? null : { buffer: v ? (v.counter_ ??= this.room(16)) : this.spare('c' + k) }, { buffer: { type: 'storage' } }, 'n' + k); continue; }
      const r = there(v?.resource), code = r ? v.code : m.type === 'u' ? 3 : m.type === 'i' ? 4 : 10, name = r ? v.format.name.replace('-srgb', '') : format(code).name; formats['u' + k] = code; forms += 'u' + k + name; put(PLACES.any + k, looks ? null : r ? this.look(v) : this.lost(k, name, shape(m.shape)), { storageTexture: { access: m.read ? 'read-write' : 'write-only', format: name, viewDimension: shape(m.shape).replace('cube', '2d-array') } }, `p${k}${name}${m.read ? 'r' : 'w'}${shape(m.shape)}`);
    }
    if (p.info >= 0) { kinds.push([PLACES.info, { buffer: { type: 'uniform', hasDynamicOffset: true } }]); id += 'i'; }
    const layoutId = o.stage + group + id; let layout = this.layouts.get(layoutId);
    if (!layout) { const visibility = { vs: GPUShaderStage.VERTEX, ps: GPUShaderStage.FRAGMENT, cs: GPUShaderStage.COMPUTE }[o.stage]; const lines = kinds.map(([binding, k]) => ({ binding, visibility, ...k })); layout = this.device.createBindGroupLayout({ entries: lines }); layout.lines = lines; layout.id = this.layouts.size + 1; this.layouts.set(layoutId, layout); }
    if (looks) return { layout, formats, forms }; if (p.info < 0) return { layout, formats, forms, offsets: p.offsets, group: this.device.createBindGroup({ layout, entries }), epoch: this.epoch }; // thousands of these are remembered: no more than it takes
    const numbers = new Uint32Array(rows.flat()); return { layout, formats, forms, offsets: p.offsets, group: null, epoch: this.epoch, entries, rows: numbers, lines: new Uint8Array(numbers.buffer), sent: 0, from: null, at: 0, groups: new Map() };
  }
  tidy() { const old = this.light ? 700 : 2000; for (const p of this.plans) for (const [id, e] of p.seen) if (this.epoch - e.epoch > old && e !== p.now) p.seen.delete(id); } // lists that nothing was drawn with for a while
  lost(k, name, dim) { // what a shader writes to a picture that is not set is lost. One for each place: two may not share one
    const id = `lost ${k} ${name} ${dim}`; this.spares ??= new Map(); let v = this.spares.get(id); if (v) return v;
    const deep = dim === '3d', t = this.device.createTexture({ size: [1, 1, 1], format: name, dimension: deep ? '3d' : '2d', usage: GPUTextureUsage.STORAGE_BINDING }); v = t.createView({ dimension: dim.replace('cube', '2d-array') }); this.spares.set(id, v); return v;
  }
  spare(k) { this.spares ??= new Map(); if (!this.spares.has(k)) this.spares.set(k, this.device.createBuffer({ size: 65536, usage: this.USES })); return this.spares.get(k); }

  // ---- drawing
  draw(set, d) {
    const vs = set.vs.shader, ps = set.ps.shader, gs = set.gs.shader; if (vs && !vs.known) this.learn(vs); if (ps && !ps.known) this.learn(ps); if (gs && !gs.known) this.learn(gs); if (!vs || vs.bad || ps?.bad || (!d.indirect && !(d.count && d.instances))) return; if (set.hs.shader || !TOPOLOGY[set.shape]) { this.say('tessellation is not here yet'); return; }
    const one = set.targets.find(Boolean) ?? set.depth; if (!one || gs?.bad) return;
    if (gs) {
      const recipe = this.recipe(set, d, vs, ps, gs), made = one.resource.made; if (recipe && made && made.recipe.length === recipe.length && recipe.every((x, k) => x === made.recipe[k]) && set.targets.every((v, k) => !v || v.resource.turn === made.turns[k])) { this.stats.same++; return; }
      const n = one.layers; for (let k = 0; k < n; k++) { const wait = this.one(set, d, vs, ps, gs, k); if (wait) return wait.then(() => this.draw(set, d)); } // all layers use the same program, so it is always the first one that waits
      this.stop(); const now = this.recipe(set, d, vs, ps, gs); one.resource.made = now && { recipe: now, turns: set.targets.map((v) => v?.resource.turn) }; return; // stop: whoever draws on it next begins a pass, and that is noticed
    }
    const wait = this.one(set, d, vs, ps, null, 0); if (wait) return wait.then(() => this.draw(set, d));
  }
  // Unreal fills deep pictures anew for every picture it shows, a table of colours and the light in the air, mostly with the values they
  // have already. Each layer needs a pass of its own here, and in 1.10 those were 56 of 94. So all that such a draw depends on is written
  // down as numbers; when they are the same again and nobody has changed the picture since, it holds what would be drawn.
  recipe(set, d, vs, ps, gs) { // -> the numbers, or null when it can't be told
    if (this.asking || d.indirect || set.depth || !ps || set.any.some(Boolean) || set.targets.some((v, k) => v && set.blend?.targets[k].on)) return null;
    const l = [vs.id, ps.id, gs.id, set.layout?.id ?? 0, set.blend?.id ?? 0, set.raster?.id ?? 0, set.shape, set.samples, d.indexed ? 1 : 0, d.count, d.start, d.base ?? 0, d.instances, d.first, ...(set.viewports[0] ?? []), ...(set.raster?.scissor ? set.scissors[0] ?? [] : [])], used = new Set(), seen = new Set(); for (const v of set.targets) { l.push(v?.id ?? 0); if (v) used.add(v.resource); }
    const plain = (b, ...more) => { if (b?.often) return false; l.push(b?.id ?? 0, b?.turn ?? 0, ...more); return true; }; // what a changing buffer holds is not followed, except for constants
    if (set.layout) for (const e of set.layout.elements) { const q = set.vertices[e.slot]; if (!plain(q.buffer, q.stride, q.offset)) return null; } if (d.indexed && !plain(set.index.buffer, set.index.code, set.index.offset)) return null;
    for (const [o, place] of [[vs, set.vs], [ps, set.ps]]) {
      if (o.needs.any.size) return null; o.reads ??= reads(this.opened(o));
      for (const [k, parts] of o.reads) { const b = place.buffers[k], c = b?.copy, all = parts ?? Array(o.needs.constants.get(k)).fill(15); if (b && !c) return null; l.push(b ? 1 : 0); if (!c) continue; const w = new Uint32Array(c.buffer, c.byteOffset, c.length >> 2); all.forEach((m, row) => { for (let j = 0; j < 4; j++) if (m & (1 << j)) l.push(w[row * 4 + j] ?? 0); }); }
      for (const k of o.needs.views.keys()) { const v = place.views[k], r = v?.resource; if (r?.often || r && used.has(r)) return null; l.push(v?.id ?? 0, r?.turn ?? 0); if (r) seen.add(r); } for (const k of o.needs.samplers.keys()) l.push(place.samplers[k]?.id ?? 0);
    }
    for (const { v } of this.clears.values()) if (used.has(v.resource) || seen.has(v.resource)) return null; return l; // a clear that still waits would change it
  }
  // A draw that comes later in the list: its graphics program is ordered now, and nothing else happens (painter.mjs, Scout).
  foresee(set, d) {
    const vs = set.vs.shader, ps = set.ps.shader, gs = set.gs.shader; for (const o of [vs, ps, gs]) if (o && !o.known) this.learn(o); if (!vs || vs.bad || ps?.bad || gs?.bad || set.hs.shader || !TOPOLOGY[set.shape] || !(set.targets.find(Boolean) ?? set.depth)) return;
    const a = this.bind(vs, gs ? (vs.latePlan ??= this.plan(vs, true)) : (vs.plan ??= this.plan(vs, false)), set.vs, 0, null, true), b = ps ? this.bind(ps, ps.plan ??= this.plan(ps, false), set.ps, 1, set.any, true) : null;
    this.foreseeing = true; try { this.pipeline(set, d, vs, ps, gs, a, b); } catch { this.pipes.delete(this.last_.ids.join('|')); } finally { this.foreseeing = false; } // it is said when the draw itself comes
    if (this.open_.size > 32) this.open_.clear();
  }
  touch(r) { r.turn = ++this.turns; } // something is written to it
  one(set, d, vs, ps, gs, layer) {
    this.reached = null; const about = this.about ??= {}; about.first = d.indirect ? 0 : d.indexed ? d.base : d.start; about.instance = d.first ?? 0; about.layer = layer; about.layered = !!gs;
    const a = this.gather(vs, set.vs, 0, set, null, about), b = ps ? this.gather(ps, set.ps, 1, set, set.any, about) : null, pipe = this.pipeline(set, d, vs, ps, gs, a, b); if (!pipe) return; if (!pipe.gpu) { const { of } = pipe; if (of.bad) return; if (!of.gpu) { if (!of.wait) this.order(of, of.desc); return of.wait; } pipe.gpu = of.gpu; }
    const { slots } = pipe, places = this.corners ??= []; for (let k = 0; k < slots.length; k++) places[k] = this.corner(set, d, slots[k], set.layout); const x = set.index.buffer, y = d.indirect ? 0 : set.index.code === 42 ? 4 : 2, ibuf = !d.indexed ? null : x?.often && !x.copy && x.size >= this.wideFrom && y ? this.wide(x, Math.min(x.size, set.index.offset + d.start * y), Math.min(x.size, set.index.offset + (d.start + d.count) * y)) : this.find(x), from = d.indirect ? this.find(d.indirect) : null;
    if (!this.start(set, layer)) return; const p = this.pass, s = this.state, r = set.raster ?? PLAIN_RASTER, [w, h] = this.size; this.stats.draws++; if (this.tally) { this.now_[1]++; if (this.asking) this.now_[2]++; }
    if (s.pipe !== pipe) { p.setPipeline(pipe.gpu); s.pipe = pipe; }
    this.use(p, 0, a, s); if (b) this.use(p, 1, b, s);
    const v = set.viewports[0]; if (v && s.view !== v) { s.view = v; const [x, y, vw, vh, lo, hi] = v; if (vw < 1 || vh < 1) { s.none = true; } else { s.none = false; p.setViewport(x, y, vw, vh, Math.min(1, Math.max(0, lo)), Math.min(1, Math.max(lo, 0, hi))); } } if (s.none) return;
    const c = r.scissor ? set.scissors[0] : null; let x0 = 0, y0 = 0, x1 = w, y1 = h; if (c) { x0 = Math.min(w, Math.max(0, c[0])); y0 = Math.min(h, Math.max(0, c[1])); x1 = Math.min(w, Math.max(0, c[2])); y1 = Math.min(h, Math.max(0, c[3])); } if (x1 <= x0 || y1 <= y0) return;
    if (s.x0 !== x0 || s.y0 !== y0 || s.x1 !== x1 || s.y1 !== y1) { s.x0 = x0; s.y0 = y0; s.x1 = x1; s.y1 = y1; p.setScissorRect(x0, y0, x1 - x0, y1 - y0); }
    if (set.depth && s.ref !== set.ref) { s.ref = set.ref; p.setStencilReference(set.ref); } if (s.factor !== set.factor) { s.factor = set.factor; p.setBlendConstant(set.factor); }
    for (let k = 0; k < slots.length; k++) { const g = places[k], q = set.vertices[slots[k]], at = g.at + (q.buffer ? q.offset : 0), size = g.gpu === this.nothing ? 65536 : Math.max(0, g.size - q.offset), o = s.vb[k]; if (o && o.n === g.gpu.n && o.at === at && o.size === size) continue; if (o) { o.n = g.gpu.n; o.at = at; o.size = size; } else s.vb[k] = { n: g.gpu.n, at, size }; p.setVertexBuffer(k, g.gpu, at, size); }
    if (this.asking && !this.asking.open) { p.beginOcclusionQuery(this.asking.slot); this.asking.open = this.asking.any = true; }
    if (!d.indexed) { if (from) p.drawIndirect(from.gpu, from.at + d.at); else p.draw(d.count, d.instances, d.start, d.first); return; }
    if (!set.index.buffer) return; const at = ibuf.at + set.index.offset, size = Math.max(0, ibuf.size - set.index.offset); if (s.in !== ibuf.gpu.n || s.iat !== at || s.isize !== size || s.icode !== set.index.code) { s.in = ibuf.gpu.n; s.iat = at; s.isize = size; s.icode = set.index.code; p.setIndexBuffer(ibuf.gpu, set.index.code === 42 ? 'uint32' : 'uint16', at, size); }
    if (from) p.drawIndexedIndirect(from.gpu, from.at + d.at); else p.drawIndexed(d.count, d.instances, d.start, d.base, d.first);
  }
  use(p, k, e, s) { // binds what gather() found, unless the last draw had the same
    const n = e.offsets.length, was = k ? (s.b1 ??= []) : (s.b0 ??= []); let same = (k ? s.g1 : s.g0) === e.group; for (let i = 0; i < n; i++) if (was[i] !== e.offsets[i]) { was[i] = e.offsets[i]; same = false; }
    if (same) return; if (k) s.g1 = e.group; else s.g0 = e.group; this.stats.sets++; if (n) p.setBindGroup(k, e.group, e.offsets, 0, n); else p.setBindGroup(k, e.group);
  }
  pipeline(set, d, vs, ps, gs, a, b) {
    const { layout } = set, l = this.last_, { ids } = l, strip = d.indexed && (set.shape === 5 || set.shape === 3) ? set.index.code : 0; let same = l.pipe !== undefined, n = 0; const is = (x) => { if (ids[n] !== x) { ids[n] = x; same = false; } n++; };
    if (l.aimed !== this.aimed) { l.aimed = this.aimed; l.targets = set.targets.map((v) => v?.format.name ?? '').join() + '|' + (set.depth ? set.depth.format.name + (set.depth.flags & 3) : '') + '|' + one(set); }
    is(vs.id); is(ps?.id ?? 0); is(gs?.id ?? 0); is(layout?.id ?? 0); is(set.blend?.id ?? 0); is(set.test?.id ?? 0); is(set.raster?.id ?? 0); is(set.shape); is(strip); is(a.layout.id); is(b?.layout.id ?? 0); is(a.forms); is(b?.forms ?? ''); is(l.targets); is(set.samples);
    if (layout) for (const k of (layout.uses ??= [...new Set(layout.elements.map((e) => e.slot))])) is(set.vertices[k].stride); if (ids.length !== n) { ids.length = n; same = false; }
    if (same) return l.pipe; const id = ids.join('|'); return (l.pipe = this.make(id, set, d, vs, ps, gs, a, b));
  }
  make(id, set, d, vs, ps, gs, a, b) {
    const { layout } = set, test = set.test ?? PLAIN_TEST, r = set.raster ?? PLAIN_RASTER, deep = set.depth, strides = []; if (layout) for (const e of layout.elements) strides[e.slot] = set.vertices[e.slot].stride;
    let p = this.pipes.get(id); if (p !== undefined) return p; const t0 = performance.now(); this.pipes.set(id, null);
    // what each corner brings, matched by name to what the shader wants
    const slots = [], buffers = [], kinds = {}; for (const w of this.opened(vs).in) {
      if (w.system || !w.mask) continue; const e = layout?.elements.find((x) => x.name === w.name && x.index === w.index), f = e && VERTEX[e.code]; if (!f) { this.say(`a corner without ${w.name}${w.index}`); return null; }
      let k = slots.indexOf(e.slot); if (k < 0) { k = slots.push(e.slot) - 1; buffers.push({ arrayStride: strides[e.slot], stepMode: e.instance ? 'instance' : 'vertex', attributes: [] }); } if (buffers[k].attributes.some((x) => x.shaderLocation === w.reg)) continue; buffers[k].attributes.push({ shaderLocation: w.reg, offset: e.offset, format: f[0] }); kinds[w.reg] = f[0].startsWith('uint') ? 'u' : f[0].startsWith('sint') ? 'i' : 'f';
    }
    for (const x of buffers) if (x.arrayStride & 3) { this.say('corners of ' + x.arrayStride + ' bytes'); x.arrayStride = up(x.arrayStride, 4); }
    const next = ps?.needs.inputs ?? new Map(), blend = set.blend, two = blend?.targets[0].on && [...blend.targets[0].color.slice(0, 2), ...blend.targets[0].alpha.slice(0, 2)].some((x) => x >= 16) && ps?.needs.targets.length > 1, joined = two && !this.device.features.has('dual-source-blending'), clips = this.device.features.has('clip-distances'); // joined: a card that cannot take two colours at once gets the second as one shade of grey
    const vm = this.module(vs, [clips, a.forms, JSON.stringify(kinds), [...next].map(([k, i]) => k + i.how).join(), gs?.id ?? 0].join('|'), { group: 0, kinds, formats: a.formats, next, after: gs?.passes, clips }), pm = ps && this.module(ps, [b.forms, two, joined, set.targets.map((v) => (v ? 1 : 0)).join('')].join('|'), { group: 1, formats: b.formats, two: two && !joined, joined, targets: set.targets.map((v) => !!v) }); if (!vm || (ps && !pm)) return null;
    const targets = set.targets.map((v, k) => {
      if (!v) return null; const f = blend?.targets[k], has = ps?.needs.targets[k], c = { format: v.format.name, writeMask: has ? f?.mask ?? 15 : 0 }; if (v.format.kind === 'float' && f?.on) { const one = (l) => mix(joined ? l.map((x, n) => (n < 2 && x >= 16 ? 5 + (x & 1) : x)) : l); c.blend = { color: one(f.color), alpha: one(f.alpha) }; } return c;
    }); while (targets.length && !targets.at(-1)) targets.pop();
    const desc = { layout: this.device.createPipelineLayout({ bindGroupLayouts: b ? [a.layout, b.layout] : [a.layout] }), vertex: { module: vm, buffers }, primitive: { topology: TOPOLOGY[set.shape], cullMode: ['none', 'none', 'front', 'back'][r.cull], frontFace: r.ccw ? 'ccw' : 'cw', unclippedDepth: !r.clip && this.device.features.has('depth-clip-control') }, multisample: { count: (set.targets.find(Boolean) ?? deep).resource.samples > 1 ? 4 : 1 } };
    if (d.indexed && (set.shape === 5 || set.shape === 3)) desc.primitive.stripIndexFormat = set.index.code === 42 ? 'uint32' : 'uint16';
    if (pm || targets.length) { if (pm) desc.fragment = { module: pm, targets }; else { desc.fragment = { module: this.empty_(), targets: targets.map((t) => t && { ...t, writeMask: 0 }) }; } }
    if (deep) { const bias = set.shape >= 4 ? { depthBias: r.bias, depthBiasSlopeScale: r.slope, depthBiasClamp: r.clamp } : {}, st = deep.format.name.includes('stencil') && test.stencil, face = ([fail, deepFail, pass, fn]) => ({ failOp: STENCIL[fail], depthFailOp: STENCIL[deepFail], passOp: STENCIL[pass], compare: COMPARE[fn] }), calm = deep.flags & 2; desc.depthStencil = { format: deep.format.name, depthWriteEnabled: !!(test.depth && test.write) && !(deep.flags & 1), depthCompare: test.depth ? COMPARE[test.test] : 'always', ...bias, ...(st ? { stencilFront: calmed(face(test.front), calm), stencilBack: calmed(face(test.back), calm), stencilReadMask: test.read, stencilWriteMask: calm ? 0 : test.mask } : {}) }; }
    p = { gpu: null, slots, of: this.compile(desc, b ? [a.layout, b.layout] : [a.layout]) }; this.pipes.set(id, p); this.stats.ms += performance.now() - t0; return p;
  }
  empty_() { if (!this.blank) { const text = '@fragment fn main() {}'; this.blank = { name: digest(text), gpu: null, again: () => text }; this.jot(this.blank.name, ['text', this.blank.name, text]); } return this.blank; }

  // ---- compiling. The browser needs 10 to 400 ms to make a graphics program for this card. That happens beside everything
  // else: only the thread that draws with a new one waits for it. What was needed is written down on this device, in `box`
  // (see saved.mjs), and the next time it is compiled ahead, while the game still loads.
  compile(desc, layouts) { // -> { gpu, wait, bad }: gpu is null until it is there, and wait a promise of that
    const key = JSON.stringify({ ...desc, layout: layouts.map((l) => l.lines) }, (k, v) => (k === 'module' ? v.name : v)); let p = this.programs.get(key);
    if (!p) { p = { gpu: null, wait: null, bad: false, key }; this.programs.set(key, p); this.jot(key, ['program', key]); }
    if (p.gpu || p.wait || p.bad) return p; if (!this.foreseeing) this.order(p, desc); else if (!p.desc) { p.desc = desc; this.soon.push(p); this.ahead_(); } return p;
  }
  order(p, desc) {
    p.desc = null; const make = desc.compute ? 'createComputePipelineAsync' : 'createRenderPipelineAsync'; this.compiling++; this.stats.pipelines++; for (const k of ['vertex', 'fragment', 'compute']) if (desc[k]) desc[k] = { ...desc[k], module: this.real(desc[k].module) };
    p.wait = this.device[make](desc).then((g) => { p.gpu = g; }, (e) => { p.bad = true; this.say('a graphics program: ' + String(e.message).split('\n')[0].slice(0, 300), e.message); }).then(() => { p.wait = null; this.compiling--; this.ahead_(); });
  }
  ahead_() { // the next ones, a few at once: those that the list will need soon, then those of last time
    while (this.soon.length && this.compiling < this.most) { const p = this.soon.shift(); if (p.desc) this.order(p, p.desc); }
    while (this.todo.length && this.compiling < this.most) {
      const p = this.todo.shift(); if (p.gpu || p.wait || p.bad) continue;
      try { const d = JSON.parse(p.key), part = (x) => x && { ...x, module: this.said_(x.module) }; if (d.vertex) d.vertex = part(d.vertex); if (d.fragment) d.fragment = part(d.fragment); if (d.compute) d.compute = part(d.compute); d.layout = this.device.createPipelineLayout({ bindGroupLayouts: d.layout.map((entries) => this.device.createBindGroupLayout({ entries })) }); this.order(p, d); } catch { this.programs.delete(p.key); }
    }
    if (!this.todo.length) { this.texts.clear(); this.made.clear(); }
  }
  said_(name) { let m = this.made.get(name); if (!m) { if (!this.texts.has(name)) throw new Error('its text is missing'); const text = this.texts.get(name); m = { name, gpu: null, again: () => text }; this.made.set(name, m); } return m; }
  remember(box) { // reads what earlier visits needed
    const v = new DataView(new ArrayBuffer(4)), words = new TextDecoder(), size = box.size(); let at = 0;
    try { while (at + 4 <= size) { v.setUint32(0, new DataView(box.read(at, 4).buffer).getUint32(0)); const n = v.getUint32(0); if (!n || at + 4 + n > size) break; const [kind, a, b] = JSON.parse(words.decode(box.read(at + 4, n))); at += 4 + n; if (kind === 'text') { this.texts.set(a, b); this.noted.add(a); } else { const p = { gpu: null, wait: null, bad: false, key: a }; this.programs.set(a, p); this.todo.push(p); this.noted.add(a); } } } catch { /* the rest cannot be read: it is written anew */ }
    if (at < size) box.cut(at); this.box = box; this.end_ = at; this.ahead_();
  }
  jot(name, what) { // writes one thing down, once
    if (!this.box || this.noted.has(name)) return; this.noted.add(name); const text = new TextEncoder().encode(JSON.stringify(what)), out = new Uint8Array(4 + text.length); new DataView(out.buffer).setUint32(0, text.length); out.set(text, 4);
    try { this.box.write(this.end_, out); this.end_ += out.length; } catch { this.box = null; } // no room: it works without
  }
  compute(set, d) {
    const cs = set.cs.shader; if (cs && !cs.known) this.learn(cs); if (!cs || cs.bad) return; const n = this.aimed = this.aimed + 1; for (const v of set.csAny) if (v) this.mark(v, n); const a = this.gather(cs, set.cs, 0, null, set.csAny, { first: 0, instance: 0, layer: 0 }); this.aim(set); const id = `cs|${cs.id}|${a.layout.id}|${a.forms}`; let p = this.pipes.get(id);
    if (p === undefined) { const m = this.module(cs, a.forms, { group: 0, formats: a.formats }); p = m ? { gpu: null, of: this.compile({ layout: this.device.createPipelineLayout({ bindGroupLayouts: [a.layout] }), compute: { module: m } }, [a.layout]) } : null; this.pipes.set(id, p); } if (!p) return; if (!p.gpu) { if (p.of.bad) return; if (!p.of.gpu) return p.of.wait.then(() => this.compute(set, d)); p.gpu = p.of.gpu; }
    const from = d.indirect ? this.find(d.indirect) : null; this.settle(); if (this.pass) this.stop(); this.compute_ ??= this.e.beginComputePass(); const c = this.compute_; c.setPipeline(p.gpu); if (a.offsets.length) c.setBindGroup(0, a.group, a.offsets, 0, a.offsets.length); else c.setBindGroup(0, a.group); if (from) c.dispatchWorkgroupsIndirect(from.gpu, from.at + d.at); else c.dispatchWorkgroups(d.x, d.y, d.z);
  }

  // ---- copies
  copyAll(to, from) { if (!to || !from) return; if (to.type === 1) { this.copy(to, 0, [0, 0, 0], from, 0, null); return; } for (let k = 0; k < Math.min(to.mips * to.layers, from.mips * from.layers); k++) this.copy(to, k, [0, 0, 0], from, k, null); }
  copy(to, k, [x, y, z], from, k2, box) {
    if (!to || !from) return; this.stop();
    if (to.type === 1) { const f = from.usage === STAGING ? null : this.find(from), at = box ? box[0] : 0, n = up((box ? box[3] : from.size) - at, 4); if (to.usage === STAGING) { this.e.copyBufferToBuffer(f.gpu, f.at + at, this.back(to, 0, up(to.size, 16)), x, n); return; } if (!f) { this.write(to, x, this.source(from).subarray(at, at + n)); return; } if (to.often) { this.say('a copy into a changing buffer'); return; } to.used = this.epoch; this.touch(to); if (f.gpu !== to.gpu) { this.e.copyBufferToBuffer(f.gpu, f.at + at, to.gpu, to.at + x, n); return; } const s = this.slice(n); this.e.copyBufferToBuffer(f.gpu, f.at + at, s.gpu, s.at, n); this.e.copyBufferToBuffer(s.gpu, s.at, to.gpu, to.at + x, n); return; } // both on one page: by way of the ring
    const l = level(from, k2 % from.mips), b = box ? { x: box[0], y: box[1], z: box[2], width: box[3] - box[0], height: box[4] - box[1], depth: box[5] - box[2] } : { x: 0, y: 0, z: 0, width: l.width, height: l.height, depth: l.depth }, three = from.dimension === '3d';
    if (from.usage === STAGING) { const m = from.maps?.get(k2); if (m) this.fill(to, k, { ...b, x, y, z }, this.w.m.bytes, m.at + (b.y / from.format.block) * m.line + (b.x / from.format.block) * from.format.bytes, m.line, m.layer); return; }
    if (!from.gpu || k2 % from.mips < from.skip) return; if (from.as || to.as) this.repack?.run(); this.settle(); from.used = this.epoch; const block = (from.as ?? from.format).block, size = [up(b.width, block), up(b.height, block), b.depth], src = { texture: from.gpu, mipLevel: k2 % from.mips - from.skip, origin: [b.x, b.y, three ? b.z : Math.floor(k2 / from.mips)] };
    if (to.usage === STAGING) { if (from.as) { this.say('reading back a picture that was packed anew'); return; } const t = level(to, k % to.mips), line = up(t.line, LINE), deep = from.format.kind === 'depth'; if (deep && from.name === 'depth24plus-stencil8') { this.say('reading back this kind of depth'); return; } this.e.copyTextureToBuffer({ ...src, ...(deep ? { aspect: 'depth-only' } : {}) }, { buffer: this.back(to, k, line * t.rows * t.depth), offset: (y / block) * line + (x / block) * to.format.bytes, bytesPerRow: line, rowsPerImage: t.rows }, size); return; }
    if (!to.gpu || k % to.mips < to.skip) return; to.used = this.epoch; this.touch(to); this.e.copyTextureToTexture(src, { texture: to.gpu, mipLevel: k % to.mips - to.skip, origin: [x, y, to.dimension === '3d' ? z : Math.floor(k / to.mips)] }, size);
  }
  back(r, k, size) { r.back ??= new Map(); let b = r.back.get(k); if (!b || b.busy) { b = { gpu: this.device.createBuffer({ size: up(size, 16), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }) }; r.back.set(k, b); } b.fresh = true; return b.gpu; }
  read(r, k, m, hurry) { // what the card wrote, back in the program's memory
    const b = r.back?.get(k); if (!b?.fresh) return undefined; if (hurry && !b.done) { if (!b.busy) this.fetch(b); return null; } if (!b.busy) this.fetch(b); return b.busy.then((bytes) => { b.fresh = false; r.back.delete(k); return bytes.subarray(0, Math.min(bytes.length, m.size)); });
  }
  fetch(b) { this.flush(); b.busy = b.gpu.mapAsync(GPUMapMode.READ).then(() => { const x = new Uint8Array(b.gpu.getMappedRange()).slice(); b.gpu.destroy(); b.done = true; return x; }); }
  resolve(to, k, from) { if (!to?.gpu || !from?.gpu) return; this.stop(); this.settle(); if (from.samples <= 1) { this.copy(to, k, [0, 0, 0], from, 0, null); return; } to.used = from.used = this.epoch; this.touch(to); this.e.beginRenderPass({ colorAttachments: [{ view: from.gpu.createView(), resolveTarget: to.gpu.createView({ dimension: '2d', baseMipLevel: k % to.mips, mipLevelCount: 1, baseArrayLayer: Math.floor(k / to.mips), arrayLayerCount: 1 }), loadOp: 'load', storeOp: 'store' }] }).end(); }
  copier(name, entry) { this.copiers ??= new Map(); const id = name + entry; if (!this.copiers.has(id)) { this.copyCode ??= this.device.createShaderModule({ code: COPY }); this.copiers.set(id, this.device.createRenderPipeline({ layout: 'auto', vertex: { module: this.copyCode, entryPoint: 'vs' }, fragment: { module: this.copyCode, entryPoint: entry, targets: [{ format: name }] } })); } return this.copiers.get(id); }
  onto(view, name, entry, from) { const p = this.copier(name, entry), e = this.e.beginRenderPass({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }] }); this.soft ??= this.device.createSampler({ minFilter: 'linear', magFilter: 'linear' }); e.setPipeline(p); e.setBindGroup(0, this.device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: from }, { binding: 1, resource: this.soft }] })); e.draw(3); e.end(); }
  smaller(v) { // each level half the size of the one before
    const r = v.resource; if (!r.gpu || r.dimension === '3d' || r.format.block > 1) return; this.stop(); this.settle(); r.used = this.epoch; this.touch(r); const one = (mip, layer) => r.gpu.createView({ dimension: '2d', baseMipLevel: mip, mipLevelCount: 1, baseArrayLayer: layer, arrayLayerCount: 1, format: v.format.name });
    for (let l = 0; l < v.layers; l++) for (let m = v.mip + 1; m < v.mip + v.mips; m++) this.onto(one(m, v.layer + l), v.format.name, 'fs', one(m - 1, v.layer + l));
  }
  clearAny(v, values, real) {
    const r = v.resource; if (r.type !== 1) { if (r.gpu && v.format.kind === 'float') this.clear({ ...v, faces: null, format: format(v.code), id: v.id }, real ? values : values.map((x) => x / 255)); else this.say('clearing a picture of whole numbers'); return; }
    this.touch(r); const p = this.find(r), step = r.stride || format(v.code)?.bytes || 4, at = v.first * step, n = Math.min(v.elements * step, r.size - at) & ~3; this.stop(); if (n <= 0) return; if (values.every((x) => !x)) { this.e.clearBuffer(p.gpu, p.at + at, n); return; }
    const s = this.slice(n), d = new DataView(s.bytes.buffer, s.at), parts = v.raw || r.stride ? 1 : Math.max(1, step / 4); for (let k = 0; k < n / 4; k++) if (real) d.setFloat32(k * 4, values[k % parts], true); else d.setUint32(k * 4, values[k % parts], true); this.e.copyBufferToBuffer(s.gpu, s.at, p.gpu, p.at + at, n);
  }

  // ---- questions: did anything of this get drawn?
  pool() { // the list that questions are written to; a full one is brought home and a new one begun
    if (this.set_?.used >= MANY) { this.stop(); this.collect(); }
    this.set_ ??= Object.assign(this.sets.pop() ?? { gpu: this.device.createQuerySet({ type: 'occlusion', count: MANY }), sum: this.device.createBuffer({ size: MANY * 8, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }), home: this.device.createBuffer({ size: MANY * 8, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }) }, { used: 0, asked: [] });
  }
  // Each time a question is asked it gets a record of its own, with its place in the list: programs ask again before the last answer has come.
  begin(q) {
    if (q.ask !== 1 && q.ask !== 5) return; if (this.asking) this.end(this.asking.q); this.pool(); if (this.pass && this.asks !== this.set_) this.stop();
    const a = { q, slot: this.set_.used++, from: this.set_, open: false, any: false, sum: 0, answer: undefined, epoch: this.epoch }; a.ready = new Promise((r) => { a.tell = r; }); q.last = this.asking = a; this.set_.asked.push(a);
  }
  end(q) { const a = this.asking; if (a?.q !== q) return; if (a.open) { this.pass.endOcclusionQuery(); a.open = false; } a.epoch = this.epoch; this.asking = null; }
  collect() { // the answers of all questions in the list come back together
    const s = this.set_, now = this.asking, l = s?.asked.filter((a) => a !== now).map((a) => ({ a, slot: a.slot, any: a.any, last: true })); if (!s || (!l.length && !now?.any)) return; const n = s.used * 8;
    if (now?.from === s && now.any) l.push({ a: now, slot: now.slot, any: true, last: false }); // one that isn't over yet goes on in the next list, and what it counted so far is kept
    this.e.resolveQuerySet(s.gpu, 0, s.used, s.sum, 0); this.e.copyBufferToBuffer(s.sum, 0, s.home, 0, n); this.set_ = null;
    if (now) { this.pool(); now.slot = this.set_.used++; now.from = this.set_; now.any = false; this.set_.asked.push(now); }
    const tell = (a, last, value) => { a.sum += value; if (last) { a.answer = a.sum; a.tell(a.sum); } };
    this.afters.push(() => { s.home.mapAsync(GPUMapMode.READ, 0, n).then(() => { const v = new Uint32Array(s.home.getMappedRange(0, n)); for (const { a, slot, any, last } of l) tell(a, last, any ? v[slot * 2] + v[slot * 2 + 1] * 4294967296 : 0); s.home.unmap(); this.sets.push(s); }).catch(() => { for (const { a, last } of l) tell(a, last, 1); }); });
  }
  answer(q, flags) { if (q.ask !== 1 && q.ask !== 5) return undefined; const a = q.last; if (!a) return 1; if (a.answer !== undefined) return a.answer; if (a.epoch === this.epoch) { if (flags & 1) return null; this.flush(); } return a.ready; }

  // ---- showing the picture
  async present(back, win, wait) {
    this.settle(); this.stop();
    if (this.canvas && back?.gpu) {
      if (!this.context) { this.context = this.canvas.getContext('webgpu'); this.show = navigator.gpu.getPreferredCanvasFormat(); this.context.configure({ device: this.device, format: this.show, alphaMode: 'opaque' }); }
      if (this.canvas.width !== back.width || this.canvas.height !== back.height) { this.canvas.width = back.width; this.canvas.height = back.height; } this.onto(this.context.getCurrentTexture().createView(), this.show, 'show', (back.flat ??= back.gpu.createView({ format: back.name.replace('-srgb', '') })));
    }
    this.flush(); this.stats.frames++; this.shown(back?.width, back?.height); const before = this.last, t = performance.now(); this.last = this.q.onSubmittedWorkDone(); this.last.then(() => { const now = performance.now(); this.busy.ms += now - Math.max(t, this.busy.until); this.busy.until = now; this.busy.pictures++; }, () => {}); await before; // one picture may wait for the card, not a queue of them
    // With "wait": no more pictures than the screen shows. One that took longer than the screen needs has waited enough.
    if (wait && self.requestAnimationFrame && performance.now() - (this.shownAt ?? 0) < this.period * 0.9) await new Promise((r) => this.refresh(r)); else await new Promise((r) => this.turn(r));
    this.shownAt = performance.now();
  }
  period = 1000 / 60;
  busy = { ms: 0, pictures: 0, until: 0, asked: 0 };
  pace() { // since the last time this was asked: how long the card needed for a picture, in milliseconds, and which part of the time it was at work
    const { ms, pictures, asked } = this.busy, now = performance.now(); Object.assign(this.busy, { ms: 0, pictures: 0, asked: now }); return pictures > 7 ? [ms / pictures, ms / (now - asked)] : [0, 0];
  }
  refresh(r) { // a tab nobody sees gets no refreshes; its program must go on, or the server of a match gives it up
    let id, late; const go = (at) => { cancelAnimationFrame(id); clearTimeout(late); if (at) { const d = at - (this.beat ?? 0); this.beat = at; if (d > 2 && d < 40) this.period += (d - this.period) * (d < this.period ? 0.2 : 0.01); } r(); };
    id = requestAnimationFrame(go); late = setTimeout(go, 100);
  }
  turn(r) { if (!this.door) { this.door = new MessageChannel(); this.waiting = []; this.door.port1.onmessage = () => this.waiting.shift()(); } this.waiting.push(r); this.door.port2.postMessage(0); } // lets the browser do its part
}
const one = (set) => (set.targets.find(Boolean) ?? set.depth).resource.samples > 1 ? 4 : 1, calmed = (f, calm) => (calm ? { ...f, failOp: 'keep', depthFailOp: 'keep', passOp: 'keep' } : f);
const mix = ([src, dst, op]) => (op >= 4 ? { srcFactor: 'one', dstFactor: 'one', operation: JOIN[op] } : { srcFactor: FACTOR[src], dstFactor: FACTOR[dst], operation: JOIN[op] });
function pairs(s) { const m = new Map(); for (const o of s.ops) { const t = o.args.find((a) => a.kind === 7), q = o.args.find((a) => a.kind === 6); if (t && q && !o.name.startsWith('dcl')) { const k = q.index[0].at; if (!m.has(k)) m.set(k, new Set()); m.get(k).add(t.index[0].at); } } return m; }
// Which constants a shader really reads: [register -> a mask of the four parts for each row, or null when it looks them up by number]. A program
// leaves in the others whatever was there before.
function reads(s) { const m = new Map(), look = (a) => { for (const i of a.index ?? []) if (i.by) look(i.by); if (a.kind !== 8) return; const [k, row] = a.index; if (row.by) { m.set(k.at, null); return; } if (m.get(k.at) === null) return; if (!m.has(k.at)) m.set(k.at, []); const l = m.get(k.at); l[row.at] = (l[row.at] ?? 0) | (a.sel ?? [0, 1, 2, 3]).reduce((n, p) => n | (1 << p), 0); }; for (const o of s.ops) if (!o.name.startsWith('dcl')) for (const a of o.args) look(a); return m; }

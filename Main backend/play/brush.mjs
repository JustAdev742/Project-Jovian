// Drawing on a processor core of its own. The thread of the program that draws only writes down what it wants, as short
// lists of numbers in memory that two workers share. The painter (painter.mjs), in the other worker, reads them in order and
// talks to the graphics card. So making a picture no longer costs the program's own core any time, and the program is never
// held up while the browser prepares something. Only this layer's own code runs there, never the program's, which is why
// it also works where a program itself can't be spread over several cores: on the chips of phones.
//
// Brush has the functions of Card (gpu.mjs) that Direct3D needs (direct3d.mjs), so either can stand behind it.
import { format, skipped } from './formats.mjs';

// The shared memory, in numbers of 4 bytes: a few to talk with, the answers, a place to bring things home, then the list.
export const HEAD = {
  WRITTEN: 0, READ: 1, // how far the list is written, and how far it is done
  ASLEEP: 2, FULL: 3, // the painter sleeps; the program waits for room in the list
  SHOWN: 4, // how many pictures are finished
  BELL: 5, // what the core that draws sleeps at, when it is not the first one
  STATE: 6, // 0: the painter is getting ready, 1: it has a card, 2: this browser has none, 3: the card is gone
  HOME: 7, TICKET: 8, SIZE: 9, LEFT: 10, // something that comes home: is there a piece now, for which question, how much, and how much follows
};
export const QUESTIONS = 16384, ANSWERS = 64, PARCEL = ANSWERS + QUESTIONS * 2, PIECE = 1 << 18, LIST = PARCEL + PIECE / 4;
export const OP = Object.fromEntries('SKIP NEW DROP WRITE WRITTEN RENEW FILL DRAW COMPUTE CLEAR DEPTH ANY SMALLER COPY RESOLVE READ BEGIN END FLUSH PRESENT TARGETS LAYOUT SHAPE INDEX VERTICES BLEND TEST RASTER VIEWPORTS SCISSORS OUTPUTS SHADER BUFFERS VIEWS SAMPLERS BLANK COUNT TALLY'.split(' ').map((n, k) => [n, k]));
export const STAGES = ['vs', 'ps', 'gs', 'hs', 'ds', 'cs'], STAGING = 3, BUFFER = 1;
export const THINGS = ['Buffer', 'Texture1D', 'Texture2D', 'Texture3D', 'ShaderResourceView', 'RenderTargetView', 'DepthStencilView', 'UnorderedAccessView', 'VertexShader', 'PixelShader', 'GeometryShader', 'HullShader', 'DomainShader', 'ComputeShader', 'InputLayout', 'BlendState', 'DepthStencilState', 'RasterizerState', 'SamplerState', 'Query', 'Predicate'];
export const paper = (light) => new SharedArrayBuffer((LIST + (light ? 1 << 21 : 1 << 22)) * 4); // room for 8 or 16 MB of list
const OFTEN = 4096, words = new TextEncoder();

export class Brush {
  constructor(shared, { finest = Infinity } = {}) {
    this.I = new Int32Array(shared); this.F = new Float32Array(shared); this.B = new Uint8Array(shared); this.size = this.I.length - LIST; this.mask = this.size - 1; this.finest = finest;
    this.at = this.told = this.done = 0; this.free = []; this.slots = 0; this.asked = 0; this.tickets = new Map(); this.ticket = 0; this.compiling = 0; this.forms = new Map(); this.weight = {}; this.late = {}; // late: how many pictures ago something was asked that the program had to wait for: [how often, for how many milliseconds]
    this.stats = { draws: 0, passes: 0, pipelines: 0, frames: 0, ms: 0, sets: 0, fresh: 0, sent: 0 };
  }
  begin_(w) { this.w = w; }
  can(code) { return can(code); }

  // ---- the list
  put(op, n) { // room for a command with n numbers -> where they go
    n++; let p = this.at & this.mask;
    if (p + n > this.size) { const rest = this.size - p; this.room(rest + n); this.I[LIST + p] = OP.SKIP | (rest << 8); this.at = (this.at + rest) | 0; p = 0; } else this.room(n);
    this.I[LIST + p] = op | (n << 8); this.at = (this.at + n) | 0; return LIST + p + 1;
  }
  room(n) {
    if (((this.at - this.told) | 0) > OFTEN) this.tell();
    if (this.size - ((this.at - this.done) | 0) >= n) return;
    for (const I = this.I; ;) { // the painter is a whole list behind: let it catch up
      this.done = Atomics.load(I, HEAD.READ); if (this.size - ((this.at - this.done) | 0) >= n) return;
      this.tell(); Atomics.store(I, HEAD.FULL, 1); if (Atomics.load(I, HEAD.STATE) === 3) { this.done = this.at; return; } // nobody reads it any more; the page says why
      Atomics.wait(I, HEAD.READ, this.done, 100);
    }
  }
  tell() { // what is written so far can be read
    const I = this.I; this.told = this.at; Atomics.store(I, HEAD.WRITTEN, this.at); if (Atomics.load(I, HEAD.ASLEEP)) Atomics.notify(I, HEAD.WRITTEN);
  }
  say(op, a = 0, b = 0, c = 0) { const p = this.put(op, 3), { I } = this; I[p] = a; I[p + 1] = b; I[p + 2] = c; }

  // ---- things. Each has a number that is used again when it is gone, and the painter keeps its own copy of what it is
  born(name, state, o) {
    const kind = THINGS.indexOf(name); if (kind < 0) return; o.slot = this.free.pop() ?? ++this.slots;
    if (!kind) { const p = this.put(OP.NEW, 8), { I } = this; I[p] = kind; I[p + 1] = o.slot; I[p + 2] = o.id; I[p + 3] = state.size; I[p + 4] = state.usage; I[p + 5] = state.bind; I[p + 6] = state.misc; I[p + 7] = state.stride; return; } // a buffer: there are tens of thousands
    const text = words.encode(JSON.stringify(state, (k, v) => (k === 'resource' ? v.slot : k === 'format' || k === 'bytes' && v instanceof Uint8Array ? undefined : v))), more = state.bytes ?? null, n = Math.ceil(text.length / 4), m = more ? Math.ceil(more.length / 4) : 0;
    const p = this.put(OP.NEW, 5 + n + m), { I, B } = this; I[p] = kind; I[p + 1] = o.slot; I[p + 2] = o.id; I[p + 3] = text.length; I[p + 4] = more ? more.length : 0; B.set(text, (p + 5) * 4); if (more) B.set(more, (p + 5 + n) * 4);
    if (o.bytes) o.bytes = null;
  }
  drop(o) { if (!o.slot) return; this.say(OP.DROP, o.slot); this.free.push(o.slot); o.slot = 0; }
  buffer() {} texture() {} shader() {} // born() has said it

  // ---- what the program writes. It goes into the list as it is now: the program may change it right after
  write(b, at, bytes) {
    if (b.usage === STAGING) { (b.first ??= new Uint8Array(b.size)).set(bytes, at); return; }
    this.send(OP.WRITE, b, 0, at, bytes);
  }
  written(b, bytes, how) { if (b.usage !== STAGING) this.send(OP.WRITTEN, b, how, 0, bytes); }
  send(op, b, how, at, bytes) {
    const most = this.size, all = bytes.length; this.note(b, all); // most: a quarter of the list at once
    for (let from = 0; from < all || !from; from += most) {
      const n = Math.min(most, all - from), p = this.put(op, 5 + Math.ceil(n / 4)), { I } = this; I[p] = b.slot; I[p + 1] = how; I[p + 2] = at + from; I[p + 3] = n; I[p + 4] = from + n >= all ? 1 : 0; this.B.set(all === n ? bytes : bytes.subarray(from, from + n), (p + 5) * 4); if (!all) return;
    }
  }
  note(b, n) { this.stats.sent += n; if (!this.sizes) return; const what = b ? `${b.usage}/${b.bind.toString(16)}/${b.size}` : 'pictures'; this.sizes.set(what, (this.sizes.get(what) ?? 0) + n); } // for finding waste
  renew(b) { if (b.usage !== STAGING) this.say(OP.RENEW, b.slot); }
  fill(r, k, b, bytes, at, line, layer) { // dots of a picture, without the gaps between their rows
    if (r.usage === STAGING || k % r.mips < skipped(r, this.finest)) return; const { block, bytes: each } = r.format, across = Math.ceil(b.width / block) * each, rows = Math.ceil(b.height / block), most = Math.max(1, Math.floor(this.size / across)); at %= 4294967296; if (!across || !rows) return;
    this.note(null, across * rows * b.depth); const whole = rows * b.depth <= most; // or else in parts: some rows of one layer at a time
    for (let z = 0; z < b.depth; z += whole ? b.depth : 1) for (let y = 0; y < rows; y += whole ? rows : most) {
      const h = whole ? rows : Math.min(most, rows - y), d = whole ? b.depth : 1, size = across * h * d, p = this.put(OP.FILL, 9 + Math.ceil(size / 4)), { I, B } = this;
      I[p] = r.slot; I[p + 1] = k; I[p + 2] = b.x; I[p + 3] = b.y + y * block; I[p + 4] = b.z + z; I[p + 5] = b.width; I[p + 6] = y + h >= rows ? b.height - y * block : h * block; I[p + 7] = d; I[p + 8] = across;
      let to = (p + 9) * 4; for (let q = 0; q < d; q++) { const from = at + (z + q) * layer + y * line; if (line === across) { B.set(bytes.subarray(from, from + across * h), to); to += across * h; } else for (let j = 0; j < h; j++, to += across) B.set(bytes.subarray(from + j * line, from + j * line + across), to); }
    }
  }

  // ---- what is set
  aim(set) { // what is drawn on
    const p = this.put(OP.TARGETS, 17), { I } = this; for (let k = 0; k < 8; k++) { I[p + k] = set.targets[k]?.slot ?? 0; I[p + 9 + k] = set.any[k]?.slot ?? 0; } I[p + 8] = set.depth?.slot ?? 0;
  }
  setLayout(o) { this.say(OP.LAYOUT, o?.slot); }
  setShape(n) { this.say(OP.SHAPE, n); }
  setIndex(b, code, offset) { this.say(OP.INDEX, b?.slot, code, offset); }
  setVertices(from, n, l) { const p = this.put(OP.VERTICES, 2 + n * 3), { I } = this; I[p] = from; I[p + 1] = n; for (let k = 0, q = p + 2; k < n; k++, q += 3) { const v = l[from + k]; I[q] = v.buffer?.slot ?? 0; I[q + 1] = v.stride; I[q + 2] = v.offset; } }
  setBlend(o, factor, samples) { const p = this.put(OP.BLEND, 6); this.I[p] = o?.slot ?? 0; this.I[p + 1] = samples; for (let k = 0; k < 4; k++) this.F[p + 2 + k] = factor[k]; }
  setTest(o, ref) { this.say(OP.TEST, o?.slot, ref); }
  setRaster(o) { this.say(OP.RASTER, o?.slot); }
  setViewports(l) { const p = this.put(OP.VIEWPORTS, 1 + l.length * 6); this.I[p] = l.length; l.forEach((v, k) => this.F.set(v, p + 1 + k * 6)); }
  setScissors(l) { const p = this.put(OP.SCISSORS, 1 + l.length * 4); this.I[p] = l.length; l.forEach((v, k) => this.I.set(v, p + 1 + k * 4)); }
  setOutputs(from, n, l) { this.several(OP.OUTPUTS, 0, from, n, l); }
  setShader(stage, o) { this.say(OP.SHADER, STAGES.indexOf(stage), o?.slot); }
  setPlaces(what, stage, from, n, l) { this.several(what === 'buffers' ? OP.BUFFERS : what === 'views' ? OP.VIEWS : OP.SAMPLERS, STAGES.indexOf(stage), from, n, l); }
  several(op, stage, from, n, l) { const p = this.put(op, 3 + n), { I } = this; I[p] = stage; I[p + 1] = from; I[p + 2] = n; for (let k = 0; k < n; k++) I[p + 3 + k] = l[from + k]?.slot ?? 0; }
  setNothing() { this.say(OP.BLANK); }
  count(v, n) { this.say(OP.COUNT, v.slot, n); }

  // ---- drawing
  draw(set, d) { this.stats.draws++; const p = this.put(OP.DRAW, 7), { I } = this; I[p] = d.indexed ? 1 : 0; I[p + 1] = d.count ?? 0; I[p + 2] = d.start ?? 0; I[p + 3] = d.base ?? 0; I[p + 4] = d.instances ?? 0; I[p + 5] = d.indirect ? d.at : d.first; I[p + 6] = d.indirect?.slot ?? 0; }
  compute(set, d) { const p = this.put(OP.COMPUTE, 4), { I } = this; I[p] = d.indirect ? d.at : d.x; I[p + 1] = d.y ?? 0; I[p + 2] = d.z ?? 0; I[p + 3] = d.indirect?.slot ?? 0; }
  clear(v, color) { const p = this.put(OP.CLEAR, 5); this.I[p] = v.slot; for (let k = 0; k < 4; k++) this.F[p + 1 + k] = color[k]; }
  clearDepth(v, depth, stencil) { const p = this.put(OP.DEPTH, 4); this.I[p] = v.slot; this.I[p + 1] = (depth !== null ? 1 : 0) | (stencil !== null ? 2 : 0); this.F[p + 2] = depth ?? 0; this.I[p + 3] = stencil ?? 0; }
  clearAny(v, values, real) { const p = this.put(OP.ANY, 6); this.I[p] = v.slot; this.I[p + 1] = real ? 1 : 0; for (let k = 0; k < 4; k++) (real ? this.F : this.I)[p + 2 + k] = values[k]; }
  smaller(v) { this.say(OP.SMALLER, v.slot); }
  resolve(to, k, from) { if (!to || !from) return; this.say(OP.RESOLVE, to.slot, k, from.slot); this.awaits(to, k); }
  copyCount(b, at, v) { if (b && v) this.say(OP.TALLY, b.slot, at, v.slot); }
  copyAll(to, from) { if (!to || !from) return; if (to.type === BUFFER) { this.copy(to, 0, [0, 0, 0], from, 0, null); return; } for (let k = 0; k < Math.min(to.mips * to.layers, from.mips * from.layers); k++) this.copy(to, k, [0, 0, 0], from, k, null); }
  copy(to, k, [x, y, z], from, k2, box) {
    if (!to || !from) return; const m = from.usage === STAGING ? from.maps?.get(k2) : null;
    if (from.usage === STAGING) { // what the program keeps on its own side goes over now
      if (to.usage === STAGING) return; const { bytes } = this.w.m;
      if (to.type === BUFFER) { const src = m ? bytes.subarray(m.at % 4294967296, (m.at % 4294967296) + from.size) : from.first, at = box ? box[0] : 0; if (src) this.write(to, x, src.subarray(at, box ? box[3] : from.size)); return; }
      const mip = k2 % from.mips, half = (n) => Math.max(1, n >> mip), b = box ? { x: box[0], y: box[1], z: box[2], width: box[3] - box[0], height: box[4] - box[1], depth: box[5] - box[2] } : { x: 0, y: 0, z: 0, width: half(from.width), height: half(from.height), depth: half(from.depth) }, { block, bytes: each } = from.format;
      if (m) this.fill(to, k, { ...b, x, y, z }, bytes, m.at + b.z * m.layer + (b.y / block) * m.line + (b.x / block) * each, m.line, m.layer); return;
    }
    const p = this.put(OP.COPY, 14), { I } = this; [to.slot, k, x, y, z, from.slot, k2, box ? 1 : 0, ...(box ?? [0, 0, 0, 0, 0, 0])].forEach((v, n) => { I[p + n] = v; }); this.awaits(to, k);
  }

  // ---- what the card has to say. Something to wait for is { until }: a function that gives the answer once it is there
  awaits(to, k) { if (to.usage === STAGING) (to.back ??= new Map()).set(k, 0); }
  read(r, k, m, hurry) { // what the card wrote, back in the program's memory
    let t = r.back?.get(k); if (t === undefined) return undefined;
    if (!t) { r.back.set(k, t = ++this.ticket); this.tickets.set(t, { bytes: new Uint8Array(m.size), got: 0, over: false }); this.say(OP.READ, r.slot, k, t); this.tell(); }
    const until = () => { this.collect(); const q = this.tickets.get(t); if (!q.over && Atomics.load(this.I, HEAD.STATE) !== 3) return undefined; if (r.back.get(k) === t) r.back.delete(k); this.tickets.delete(t); return q.bytes.subarray(0, q.got); };
    if (hurry) return until() ?? null; return { until };
  }
  collect() { // takes in the pieces that have come home
    const { I } = this; if (!Atomics.load(I, HEAD.HOME)) return; const q = this.tickets.get(I[HEAD.TICKET]), n = I[HEAD.SIZE];
    if (q) { const take = Math.min(n, q.bytes.length - q.got); q.bytes.set(this.B.subarray(PARCEL * 4, PARCEL * 4 + take), q.got); q.got += take; if (!I[HEAD.LEFT]) q.over = true; } Atomics.store(I, HEAD.HOME, 0); Atomics.notify(I, HEAD.HOME);
  }
  begin(q) { if (q.ask !== 1 && q.ask !== 5) return; q.turn = this.asked = (this.asked + 1) & 0x7fffffff || 1; q.sent = false; q.picture = this.stats.frames; this.say(OP.BEGIN, q.slot, q.turn); }
  end(q) { if (q.ask === 1 || q.ask === 5) this.say(OP.END, q.slot); }
  answer(q, flags) { // did anything of this get drawn?
    if (q.ask !== 1 && q.ask !== 5) return undefined; if (!q.turn) return 1;
    const { I } = this, { turn } = q, at = ANSWERS + (turn % QUESTIONS) * 2, until = () => { const has = Atomics.load(I, at); if (has === turn) return I[at + 1]; return has > turn || Atomics.load(I, HEAD.STATE) === 3 ? 1 : undefined; }, now = until(); // a place that a later question has taken: seen, to be safe
    if (now !== undefined) return now; if (!q.sent && !(flags & 1)) { q.sent = true; this.flush(); } if (flags & 1) return null;
    const from = performance.now(), l = this.late[this.stats.frames - q.picture] ??= [0, 0]; l[0]++; return { until: () => { const v = until(); if (v !== undefined) l[1] += performance.now() - from; return v; } };
  }
  flush() { this.say(OP.FLUSH); this.tell(); }

  // A picture is ready. The next one can be written down while the painter still works on this one, but not the one after that.
  present(back, win, wait) {
    this.say(OP.PRESENT, back?.slot, wait); this.tell(); const { I } = this, before = this.stats.frames++, until = () => (((Atomics.load(I, HEAD.SHOWN) - before) | 0) >= 0 || Atomics.load(I, HEAD.STATE) === 3 ? 0 : undefined);
    return until() === 0 ? undefined : { until };
  }
}

// What is set, when nothing is yet. It is here and not in direct3d.mjs because the painter needs it too: its worker then loads nothing of
// the translator. That is less memory, and the translator waits for the browser once while it loads (jumps.mjs), and a message that
// comes to a worker during that time is lost.
const fresh = () => ({ shader: null, buffers: Array(14).fill(null), views: Array(128).fill(null), samplers: Array(16).fill(null) });
export const blank = () => ({ vs: fresh(), ps: fresh(), gs: fresh(), hs: fresh(), ds: fresh(), cs: fresh(), layout: null, vertices: Array.from({ length: 32 }, () => ({ buffer: null, stride: 0, offset: 0 })), index: { buffer: null, code: 0, offset: 0 }, shape: 0, targets: Array(8).fill(null), depth: null, any: Array(8).fill(null), csAny: Array(8).fill(null), blend: null, factor: [1, 1, 1, 1], samples: 0xffffffff, test: null, ref: 0, raster: null, viewports: [], scissors: [] });

// What a format can be used for, as Direct3D says it.
export function can(code) { const f = format(code); if (!f) return 0; if (!f.name) return 0x3; return f.kind === 'depth' ? 0x10b30 | 0x630000 : f.block > 1 ? 0x8213f0 : 0x7ffffff & ~0x10000 & ~(f.kind === 'float' ? 0 : 0x82200); }

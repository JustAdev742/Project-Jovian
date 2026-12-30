// The other side of brush.mjs: reads the list that the program writes and draws it with the graphics card (gpu.mjs). It has
// its own copy of every thing the program made, by number, and of what is set.
import { ANSWERS, BUFFER, HEAD, LIST, OP, PARCEL, PIECE, QUESTIONS, STAGES, STAGING, THINGS, blank } from './brush.mjs';
import { depthOf, format } from './formats.mjs';

const DEPTH = 0x40, AIR = 6, LOOKS = 0.05; // milliseconds after which the browser gets a moment; and for how long it looks for more before it sleeps
const words = new TextDecoder();

class Buffer { // what the program made, and what the card keeps about it (gpu.mjs). All of it at once, so that every one is alike and small
  constructor(id, size, usage, bind, misc, stride) { this.id = id; this.size = size; this.usage = usage; this.bind = bind; this.misc = misc; this.stride = stride; this.often = false; this.version = 1; this.copy = null; this.gpu = null; this.at = 0; this.used = 0; this.turn = 0; this.found = null; this.place = null; this.heavy = 0; }
}
Buffer.prototype.type = BUFFER; Buffer.prototype.sort = 'buffers';

const SCOUTED = new Set([OP.NEW, OP.DROP, OP.SHADER, OP.LAYOUT, OP.SHAPE, OP.INDEX, OP.VERTICES, OP.BLEND, OP.TEST, OP.RASTER, OP.TARGETS, OP.VIEWS, OP.SAMPLERS, OP.BLANK, OP.DRAW]);

export class Painter {
  // bell: [numbers, which of them]: what the core that draws sleeps at. breathe(): lets the browser do its part.
  constructor(card, shared, bell, breathe) {
    Object.assign(this, { card, bell, breathe, shared, early: new Map(), scout: null, I: new Int32Array(shared), F: new Float32Array(shared), B: new Uint8Array(shared), at: 0, told: 0, things: [null], set: blank(), idled: 0, waited: 0, parcels: Promise.resolve(), rings: false }); this.mask = this.I.length - LIST - 1;
  }
  ring() { const [cells, at] = this.bell; Atomics.add(cells, at, 1); Atomics.notify(cells, at); }
  soon() { if (this.rings) return; this.rings = true; queueMicrotask(() => { this.rings = false; this.ring(); }); } // many answers come at once: it is woken once
  tell() { const { I } = this; this.told = this.at; Atomics.store(I, HEAD.READ, this.at); if (Atomics.exchange(I, HEAD.FULL, 0)) Atomics.notify(I, HEAD.READ); }

  async run() {
    const { I, mask } = this; let aired = performance.now();
    for (;;) {
      const end = Atomics.load(I, HEAD.WRITTEN);
      while (this.at !== end) {
        const p = LIST + (this.at & mask), c = I[p], wait = this.one(c & 255, p + 1, (c >>> 8) - 1); this.at = (this.at + (c >>> 8)) | 0;
        if (wait) { this.tell(); const from = performance.now(); if ((c & 255) === OP.DRAW || (c & 255) === OP.COMPUTE) await this.meanwhile(wait); else await wait; aired = performance.now(); this.waited += aired - from; } else if (((this.at - this.told) | 0) > mask >> 4) this.tell();
      }
      if (this.scout && ((this.scout.at - this.at) | 0) <= 0) this.scout = null; this.tell(); const now = performance.now(); if (now - aired > AIR) { await this.breathe(); aired = performance.now(); continue; }
      for (; performance.now() - now < LOOKS && Atomics.load(I, HEAD.WRITTEN) === end;) Atomics.pause?.();
      Atomics.store(I, HEAD.ASLEEP, 1); if (Atomics.load(I, HEAD.WRITTEN) === end) { const r = Atomics.waitAsync(I, HEAD.WRITTEN, end, 200); if (r.async) await r.value; }
      Atomics.store(I, HEAD.ASLEEP, 0); aired = performance.now(); this.idled += aired - now;
    }
  }

  // One command. Gives a promise when the ones after it have to wait.
  one(op, p, n) {
    const { I, F, B, card, set, things } = this;
    switch (op) {
      case OP.SKIP: return;
      case OP.DRAW: { const more = I[p + 6], d = more ? { indexed: !!I[p], indirect: things[more], at: I[p + 5] } : { indexed: !!I[p], count: I[p + 1] >>> 0, start: I[p + 2] >>> 0, base: I[p + 3], instances: I[p + 4] >>> 0, first: I[p + 5] >>> 0 }; return card.draw(set, d); }
      case OP.BUFFERS: case OP.VIEWS: case OP.SAMPLERS: { const s = set[STAGES[I[p]]], to = op === OP.BUFFERS ? s.buffers : op === OP.VIEWS ? s.views : s.samplers, from = I[p + 1], many = I[p + 2]; for (let k = 0; k < many; k++) to[from + k] = things[I[p + 3 + k]]; return; }
      case OP.SHADER: set[STAGES[I[p]]].shader = things[I[p + 1]]; return;
      case OP.VERTICES: for (let k = 0, q = p + 2, from = I[p]; k < I[p + 1]; k++, q += 3) { const v = set.vertices[from + k]; v.buffer = things[I[q]]; v.stride = I[q + 1] >>> 0; v.offset = I[q + 2] >>> 0; } return;
      case OP.INDEX: { const i = set.index; i.buffer = things[I[p]]; i.code = I[p + 1]; i.offset = I[p + 2] >>> 0; return; }
      case OP.LAYOUT: set.layout = things[I[p]]; return;
      case OP.SHAPE: set.shape = I[p]; return;
      case OP.TARGETS: for (let k = 0; k < 8; k++) { set.targets[k] = things[I[p + k]]; set.any[k] = things[I[p + 9 + k]]; } set.depth = things[I[p + 8]]; card.aim(set); return;
      case OP.BLEND: set.blend = things[I[p]]; set.samples = I[p + 1] >>> 0; set.factor = [F[p + 2], F[p + 3], F[p + 4], F[p + 5]]; return;
      case OP.TEST: set.test = things[I[p]]; set.ref = I[p + 1]; return;
      case OP.RASTER: set.raster = things[I[p]]; return;
      case OP.VIEWPORTS: set.viewports = Array.from({ length: I[p] }, (_, k) => [...F.subarray(p + 1 + k * 6, p + 7 + k * 6)]); return;
      case OP.SCISSORS: set.scissors = Array.from({ length: I[p] }, (_, k) => [...I.subarray(p + 1 + k * 4, p + 5 + k * 4)]); return;
      case OP.OUTPUTS: for (let k = 0; k < I[p + 2]; k++) set.csAny[I[p + 1] + k] = things[I[p + 3 + k]]; return;
      case OP.BLANK: this.set = blank(); card.aim(this.set); return;
      case OP.WRITTEN: { const b = things[I[p]], at = I[p + 2], bytes = B.subarray((p + 5) * 4, (p + 5) * 4 + I[p + 3]); if (b) card.arrived(b, bytes, at, I[p + 1], !!I[p + 4]); return; }
      case OP.WRITE: { const b = things[I[p]], from = (p + 5) * 4; if (b) card.write(b, I[p + 2], B.subarray(from, from + I[p + 3])); return; }
      case OP.RENEW: { const b = things[I[p]]; if (b) card.renew(b); return; }
      case OP.FILL: { const r = things[I[p]], line = I[p + 8], height = I[p + 6]; if (r) card.fill(r, I[p + 1], { x: I[p + 2], y: I[p + 3], z: I[p + 4], width: I[p + 5], height, depth: I[p + 7] }, B, (p + 9) * 4, line, line * Math.ceil(height / r.format.block)); return; }
      case OP.COMPUTE: return card.compute(set, I[p + 3] ? { indirect: things[I[p + 3]], at: I[p] } : { x: I[p], y: I[p + 1], z: I[p + 2] });
      case OP.CLEAR: { const v = things[I[p]]; if (v) card.clear(v, [F[p + 1], F[p + 2], F[p + 3], F[p + 4]]); return; }
      case OP.DEPTH: { const v = things[I[p]]; if (v) card.clearDepth(v, I[p + 1] & 1 ? F[p + 2] : null, I[p + 1] & 2 ? I[p + 3] : null); return; }
      case OP.ANY: { const v = things[I[p]], real = !!I[p + 1], q = p + 2; if (v) card.clearAny(v, real ? [F[q], F[q + 1], F[q + 2], F[q + 3]] : [I[q] >>> 0, I[q + 1] >>> 0, I[q + 2] >>> 0, I[q + 3] >>> 0], real); return; }
      case OP.SMALLER: { const v = things[I[p]]; if (v) card.smaller(v); return; }
      case OP.COPY: card.copy(things[I[p]], I[p + 1], [I[p + 2], I[p + 3], I[p + 4]], things[I[p + 5]], I[p + 6], I[p + 7] ? [...I.subarray(p + 8, p + 14)] : null); return;
      case OP.RESOLVE: card.resolve(things[I[p]], I[p + 1], things[I[p + 2]]); return;
      case OP.COUNT: card.count?.(things[I[p]], I[p + 1] >>> 0); return;
      case OP.TALLY: card.copyCount?.(things[I[p]], I[p + 1], things[I[p + 2]]); return;
      case OP.BEGIN: { const q = things[I[p]], turn = I[p + 1]; card.begin(q); q.last.tell = (seen) => { const at = ANSWERS + (turn % QUESTIONS) * 2; I[at + 1] = Math.min(seen, 0x7fffffff); Atomics.store(I, at, turn); this.soon(); }; return; }
      case OP.END: { const q = things[I[p]]; if (q) card.end(q); return; }
      case OP.FLUSH: card.flush(); return;
      case OP.PRESENT: return card.present(things[I[p]], null, I[p + 1]).then(() => { Atomics.add(I, HEAD.SHOWN, 1); this.ring(); });
      case OP.READ: this.home(things[I[p]], I[p + 1], I[p + 2]); return;
      case OP.NEW: this.make(p); return;
      case OP.DROP: { const o = things[I[p]]; things[I[p]] = null; if (o && !o.resource) card.drop(o); return; }
      default: throw new Error('the drawing list is damaged');
    }
  }
  // A draw waits for its graphics program, which takes 10 to 400 ms, and the list goes on for a while already. A scout reads on in it, so
  // that the programs which come next are made at the same time.
  async meanwhile(wait) {
    let done = false; const end = wait.then(() => { done = true; }, () => { done = true; });
    while (!done) { let more = false; try { if (!this.scout || ((this.scout.at - this.at) | 0) <= 0) this.scout = new Scout(this); more = this.scout.look(); } catch { this.scout = null; await end; } if (!done) await (more ? this.breathe() : Promise.race([end, new Promise((r) => { setTimeout(r, 8); })])); }
    return wait;
  }
  make(p) {
    const { card } = this, o = this.early.get(p) ?? this.read(p), kind = this.I[p]; this.early.delete(p); this.things[this.I[p + 1]] = o; if (!kind) card.buffer(o); else if (kind < 4) { o.early = false; card.texture(o); } else if (o.bytes) card.shader(o);
  }
  read(p) { // what a new thing is
    const { I, B, things } = this; if (!I[p]) return new Buffer(I[p + 2], I[p + 3] >>> 0, I[p + 4], I[p + 5], I[p + 6], I[p + 7] >>> 0);
    const name = THINGS[I[p]], n = I[p + 3], at = (p + 5) * 4, o = JSON.parse(words.decode(B.slice(at, at + n))); o.id = I[p + 2];
    if (name.startsWith('Texture')) o.format = o.bind & DEPTH ? depthOf(o.code) : format(o.code);
    else if (name.endsWith('View')) { o.resource = things[o.resource]; if (o.use === 'depth') o.format = depthOf(o.code); else if (o.shape !== 'buffer') o.format = format(o.code); }
    else if (name.endsWith('Shader')) { const from = at + Math.ceil(n / 4) * 4; o.bytes = B.slice(from, from + I[p + 4]); }
    return o;
  }
  // Brings home what the card wrote, piece by piece, while drawing goes on.
  home(r, k, ticket) {
    const { I, B } = this, got = r && r.usage === STAGING ? this.card.read(r, k, { size: Infinity }, false) : undefined;
    this.parcels = this.parcels.then(() => got).then(async (bytes) => {
      const all = bytes?.length ?? 0; for (let at = 0; at < all || !at; at += PIECE) {
        while (Atomics.load(I, HEAD.HOME)) { const r = Atomics.waitAsync(I, HEAD.HOME, 1, 100); if (r.async) await r.value; }
        const n = Math.max(0, Math.min(PIECE, all - at)); if (n) B.set(bytes.subarray(at, at + n), PARCEL * 4); I[HEAD.TICKET] = ticket; I[HEAD.SIZE] = n; I[HEAD.LEFT] = all - at - n; Atomics.store(I, HEAD.HOME, 1); this.ring();
      }
    }).catch(() => {}); // the card is gone, and the page says so
  }
}

// Reads the list ahead of the painter, with a copy of what is set and of which things there are, and draws nothing. What it finds
// about new things is kept for the painter (early), so they are read once.
class Scout extends Painter {
  constructor(painter) {
    const { card } = painter; super({ draw: (set, d) => { card.foresee(set, d); }, aim: (set) => card.aim(set), drop() {} }, painter.shared); this.painter = painter; this.real = card; this.early = painter.early; this.at = painter.at; this.things = painter.things.slice();
    const { set } = painter, place = (s) => ({ shader: s.shader, buffers: [], views: [...s.views], samplers: [...s.samplers] }); Object.assign(this.set, set, { index: { ...set.index }, vertices: set.vertices.map((v) => ({ ...v })), targets: [...set.targets], any: [...set.any] }); for (const s of STAGES) this.set[s] = place(set[s]);
  }
  look() { // reads on for a few milliseconds -> is there more?
    const { I, mask, painter, real } = this, end = Atomics.load(I, HEAD.WRITTEN), from = performance.now(); if (this.at === end) return false; real.aim(this.set);
    try { for (let n = 1; this.at !== end && (n & 31 || performance.now() - from < 4); n++) { const p = LIST + (this.at & mask), c = I[p]; if (SCOUTED.has(c & 255)) this.one(c & 255, p + 1, (c >>> 8) - 1); this.at = (this.at + (c >>> 8)) | 0; } } finally { real.aim(painter.set); } return this.at !== end;
  }
  make(p) { let o = this.early.get(p); if (!o) { o = this.read(p); if (this.I[p] > 0 && this.I[p] < 4) o.early = true; this.early.set(p, o); } this.things[this.I[p + 1]] = o; }
}

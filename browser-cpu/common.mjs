// What every core has to know, kept in the program's memory: which places are in use, what threads can wait for, the threads
// themselves, and calls from one core to another. With a single core all of it works the same way, only nobody else looks.
//
// Numbers that two cores may change at the same time are changed with Atomics. Something that takes several steps holds
// a lock, for a moment and never while a thread of the program runs.
import { CELL, CORE, COUNT, MANY, MOST } from './core.mjs';
import { Space, whole } from './space.mjs';

const PAGE = 65536, GB4 = 4294967296, SPIN = 0.05;

// Sleeps until the number at `at` is no longer `bell`, or that many milliseconds have passed. What is waited for often comes
// at once, and going to sleep and waking up takes longer than that: so it looks for a moment first.
export function doze(cells, at, bell, ms) {
  for (const until = performance.now() + Math.min(ms, SPIN); MANY && performance.now() < until; Atomics.pause?.()) if (Atomics.load(cells, at) !== bell) return;
  Atomics.wait(cells, at, bell, ms);
}
const sleepers = new TextEncoder(), text = new TextDecoder();

// ---- places in memory, in pieces of 64 KB. Two numbers for each: what it is, which core gave it out and the piece it
// begins with; and for the first piece how much was asked for.
export const USE = { OWN: 0, FREE: 1, REGION: 2, FILE: 3, SMALL: 4 }; // OWN: the layer's, or nothing
const HEAD = 16, MARK = 0x4e4f5641, CHUNK = 1 << 20; // a small block has 16 bytes before it: how much was asked for, its room and core, a mark

// ---- things to wait for: 8 numbers each. A handle is FIRST and four times the number of the thing.
export const KIND = { NONE: 0, EVENT: 1, AUTO: 2, SEMAPHORE: 3, MUTEX: 4, THREAD: 5, SAME: 6 }; // AUTO: an event that lets one through. SAME: another handle for a thing
const VALUE = 1, TOP = 2, OWNER = 3, DEPTH = 4, USES = 5, OF = 6, CODE = 7, THINGS = 16384, FIRST = 0x100;
export const THING = { VALUE, TOP, OWNER, DEPTH, CODE }; // of a thread: over, how often it was held, its number in the list of threads, -, what it ended with
export const LATER = 0x100000; // handles for everything else begin here

// ---- threads: 16 numbers each
export const LIFE = { ID: 0, CORE: 1, LIST: 2, LOW: 3, STACK: 4, SLEEPS: 5, STATE: 6, WINDOWS: 7, START: 8, VALUE: 10, WORK: 12 }, LIVES = 256; // START and VALUE take two
const AWAKE = 0, ASLEEP = 1, WOKEN = 2;

// ---- calls to another core: 4 KB each, 64 for each core
export const CALL = { STATE: 0, FROM: 1, WHAT: 2, ID: 3, LIFE: 4, ERROR: 5, REGS: 0x100, OWN: 0x800 }, CALLS = 64;
const EACH = 4096;

export class Common {
  // bells: for each core, [numbers, which of them] it sleeps at. The first core of several may have one of its own.
  constructor(machine, bells = []) {
    this.m = machine; this.pools = new Map(); this.fresh = 0; this.limit = -1; this.heard = 0; this.lines = Array.from({ length: CALLS }, (_, k) => CORE * CALLS + k);
    this.space = new Space((size) => machine.reserve(size)); machine.left = (at, size) => { this.mark(at, size, USE.FREE); this.space.put(at, size); };
    this.bells = Array.from({ length: COUNT }, (_, k) => bells[k] ?? null);
    const c = machine.cells;
    if (!c[CELL.PAGES]) {
      const n = [[CELL.PAGES, 65536 * 8], [CELL.HANDLES, THINGS * 32], [CELL.THREADS, LIVES * 64], [CELL.NAMES, 16384 * 4], [CELL.CALLS, MANY ? COUNT * CALLS * EACH : 0]], at = machine.reserve(n.reduce((a, [, b]) => a + b, 0));
      n.reduce((p, [cell, size]) => { machine.cells[cell] = p / 4; return p + size; }, at); machine.cells[CELL.SLOTS] = 1;
    }
    this.pages = machine.cells[CELL.PAGES]; this.things = machine.cells[CELL.HANDLES]; this.lives = machine.cells[CELL.THREADS]; this.names = machine.cells[CELL.NAMES]; this.calls = machine.cells[CELL.CALLS];
  }
  get c() { return this.m.cells; }
  lock(cell = CELL.LOCK) { while (Atomics.compareExchange(this.c, cell, 0, 1)) Atomics.pause?.(); }
  unlock(cell = CELL.LOCK) { Atomics.store(this.c, cell, 0); }

  // ---- telling a core that something has happened. One that is about to sleep says so, looks once more and then sleeps,
  // so either it sees what happened or whoever did it sees that it sleeps.
  bell(k) { return this.bells[k] ?? [this.c, CELL.BELL + k]; }
  ring(k) { const [cells, at] = this.bell(k); Atomics.add(cells, at, 1); Atomics.notify(cells, at); }
  stir() { if (!MANY) return; const idle = Atomics.load(this.c, CELL.IDLE) & ~(1 << CORE); if (idle) for (let k = 0; k < COUNT; k++) if ((idle >> k) & 1) this.ring(k); }
  quiet() { Atomics.or(this.c, CELL.IDLE, 1 << CORE); const [cells, at] = this.bell(CORE); return Atomics.load(cells, at); }
  busy() { Atomics.and(this.c, CELL.IDLE, ~(1 << CORE)); }

  // ---- memory
  mark(at, size, use, asked = 0) {
    const c = this.c, first = at / PAGE, n = Math.ceil(size / PAGE), v = (use << 20) | (CORE << 16) | first;
    for (let k = this.pages + first * 2, end = k + n * 2; k < end; k += 2) c[k] = v;
    c[this.pages + first * 2 + 1] = asked;
  }
  use(p) { return p > 0 && p < GB4 ? this.c[this.pages + (p >>> 16) * 2] : 0; }
  roomy(n) { if (n <= 1024) return Math.max(16, (n + 15) & ~15); const step = 2 ** (Math.floor(Math.log2(n - 1)) - 2); return Math.ceil(n / step) * step; } // so that a freed block fits the next one of about its size
  region(n) { // a large block of its own -> { at, used }: `used` when it is not all zero
    this.settle(); const s = this.space.take(n); this.mark(s.at, whole(Math.max(n, 1)), USE.REGION, n); return s;
  }
  allocate(n, clear) {
    this.settle(); const size = this.roomy(n);
    if (size > PAGE) { const { at, used } = this.region(size); this.c[this.pages + (at / PAGE) * 2 + 1] = n; if (clear && used) this.m.bytes.fill(0, at, at + size); return at; }
    let p = this.pools.get(size)?.pop();
    if (p === undefined) {
      if (!(this.fresh + size + HEAD <= this.limit)) { this.fresh = this.m.reserve(CHUNK); this.limit = this.fresh + CHUNK; this.mark(this.fresh, CHUNK, USE.SMALL); }
      p = this.fresh + HEAD; this.fresh += size + HEAD;
    } else if (clear) this.m.bytes.fill(0, p, p + size);
    const w = this.m.words, h = (p - HEAD) >>> 2; w[h] = n; w[h + 1] = size | CORE; w[h + 2] = MARK; return p;
  }
  size(p) { // -> [how much was asked for, how much there is], or null
    const u = this.use(p), kind = u >>> 20, w = this.m.words;
    if (kind === USE.SMALL) { const h = (p - HEAD) >>> 2; return w[h + 2] === MARK ? [w[h], w[h + 1] & ~15] : null; }
    if (kind !== USE.REGION || (u & 0xffff) * PAGE !== p) return null;
    const n = this.c[this.pages + (p >>> 16) * 2 + 1] >>> 0; return [n, whole(Math.max(this.roomy(n), 1))];
  }
  release(p) { // a block goes back to the core it is from
    const u = this.use(p), kind = u >>> 20, w = this.m.words;
    if (kind === USE.SMALL) {
      const h = (p - HEAD) >>> 2; if (w[h + 2] !== MARK) return false; const core = w[h + 1] & 15; w[h + 2] = 0;
      if (core === CORE) this.pool(p, w[h + 1] & ~15); else this.back(p, core); return true;
    }
    if (kind !== USE.REGION || (u & 0xffff) * PAGE !== p) return false;
    const core = (u >>> 16) & 15; if (core === CORE) this.drop(p); else { this.mark(p, whole(Math.max(this.c[this.pages + (p >>> 16) * 2 + 1] >>> 0, 1)), USE.OWN); this.back(p, core); } return true;
  }
  resize(p, n, clear, here) { // HeapReAlloc. here: only where it is
    const [old, room] = this.size(p) ?? [0, 0], w = this.m.words;
    if (n <= room && (n > PAGE) === (room > PAGE)) {
      if (clear && n > old) this.m.bytes.fill(0, p + old, p + n);
      if (this.use(p) >>> 20 === USE.SMALL) w[(p - HEAD) >>> 2] = n; else this.c[this.pages + (p >>> 16) * 2 + 1] = n; return p;
    }
    if (here) return 0;
    const q = this.allocate(n, clear); this.m.bytes.copyWithin(q, p, p + Math.min(old, n)); this.release(p); return q;
  }
  pool(p, size) { const l = this.pools.get(size); if (l) l.push(p); else this.pools.set(size, [p]); }
  drop(p) { const n = this.space.size(p); if (!n) return; this.mark(p, n, USE.FREE); this.space.give(p); }
  back(p, core) { const w = this.m.words, c = this.c, at = CELL.FREED + core; for (let was = Atomics.load(c, at); ;) { w[p >>> 2] = was; const now = Atomics.compareExchange(c, at, was, p | 0); if (now === was) return; was = now; } }
  settle() { // takes in what other cores gave back
    if (!MANY || !this.c[CELL.FREED + CORE]) return;
    for (let p = Atomics.exchange(this.c, CELL.FREED + CORE, 0) >>> 0; p;) { const w = this.m.words, next = w[p >>> 2]; if (this.use(p) >>> 20 === USE.SMALL) this.pool(p, w[(p - HEAD + 4) >>> 2] & ~15); else this.drop(p); p = next; }
  }
  // Where the piece of memory around p begins and ends, and what it is.
  around(p) {
    const c = this.c, k = p >>> 16, top = c[CELL.TOP], what = (n) => (n === 0 ? USE.FREE : n >= top ? this.fixed(n) : c[this.pages + n * 2] >>> 20), first = (n) => c[this.pages + n * 2] & 0xffff;
    const kind = what(k); let from = k, to = k + 1;
    if (kind === USE.REGION || kind === USE.FILE) { from = first(k); while (to < 65535 && what(to) === kind && first(to) === from) to++; } else { while (from > 0 && what(from - 1) === kind) from--; while (to < 65535 && what(to) === kind) to++; }
    return [from * PAGE, to * PAGE, kind];
  }
  fixed(n) { const f = this.m.fixed; return f && n >= f.from / PAGE && n < f.to / PAGE ? USE.OWN : USE.FREE; }

  // ---- things to wait for
  make(kind, value = 0, top = 0, owner = 0, depth = 0) { // -> its handle
    const c = this.c; this.lock(); let k = c[CELL.UNUSED]; if (k) c[CELL.UNUSED] = c[this.things + k * 8 + OF]; else { k = ++c[CELL.HANDLE]; if (k >= THINGS) { this.unlock(); throw new Error('the program has more to wait for than the layer has room for'); } }
    this.unlock(); const p = this.things + k * 8; c[p + VALUE] = value; c[p + TOP] = top; c[p + OWNER] = owner; c[p + DEPTH] = depth; c[p + USES] = 1; c[p + OF] = 0; c[p + CODE] = 0; Atomics.store(c, p, kind); return FIRST + k * 4;
  }
  is(h) { return h >= FIRST && h < FIRST + THINGS * 4; }
  own(h) { return this.things + ((h - FIRST) >>> 2) * 8; }
  at(h) { // where a thing is, or 0 when there is none
    if (!this.is(h)) return 0; const c = this.c; let p = this.own(h); if (c[p] === KIND.SAME) p = this.things + c[p + OF] * 8; return c[p] ? p : 0;
  }
  again(h) { const p = this.at(h); if (!p) return 0; Atomics.add(this.c, p + USES, 1); const n = this.make(KIND.SAME); this.c[this.own(n) + OF] = (p - this.things) / 8; return n; } // another handle for the same
  stay(p) { Atomics.add(this.c, p + USES, 1); } // is needed for as long as leave() has not been called
  number(p) { return FIRST + ((p - this.things) / 8) * 4; } // the first handle of a thing
  close(h) { const c = this.c, p = this.is(h) ? this.own(h) : 0, kind = p && c[p]; if (!kind) return false; if (kind === KIND.SAME) { const of = this.things + c[p + OF] * 8; this.lose(p); this.leave(of); } else this.leave(p); return true; }
  leave(p) { if (Atomics.sub(this.c, p + USES, 1) === 1) this.lose(p); }
  lose(p) { const c = this.c; Atomics.store(c, p, 0); this.lock(); c[p + OF] = c[CELL.UNUSED]; c[CELL.UNUSED] = (p - this.things) / 8; this.unlock(); }

  could(p, id) { // can thread `id` have it now?
    const c = this.c, v = Atomics.load(c, p + VALUE); if (c[p] === KIND.MUTEX) { const o = Atomics.load(c, p + OWNER); return !o || o === id; } return v > 0;
  }
  take(p, id) { // has it, if it can be had
    const c = this.c;
    switch (c[p]) {
      case KIND.AUTO: return Atomics.compareExchange(c, p + VALUE, 1, 0) === 1;
      case KIND.SEMAPHORE: for (let n; (n = Atomics.load(c, p + VALUE)) > 0;) if (Atomics.compareExchange(c, p + VALUE, n, n - 1) === n) return true; return false;
      case KIND.MUTEX: { const o = Atomics.compareExchange(c, p + OWNER, 0, id); if (o && o !== id) return false; c[p + DEPTH]++; return true; }
      default: return Atomics.load(c, p + VALUE) > 0;
    }
  }
  untake(p) { const c = this.c; switch (c[p]) { case KIND.AUTO: Atomics.store(c, p + VALUE, 1); break; case KIND.SEMAPHORE: Atomics.add(c, p + VALUE, 1); break; case KIND.MUTEX: if (!--c[p + DEPTH]) Atomics.store(c, p + OWNER, 0); break; default: } }
  takeAll(list, id) { // all of them or none
    if (!list.every((p) => this.could(p, id))) return false;
    for (let k = 0; k < list.length; k++) if (!this.take(list[k], id)) { while (k--) this.untake(list[k]); this.stir(); return false; }
    return true;
  }
  set(h, on = 1) { const p = this.at(h); if (!p) return false; Atomics.store(this.c, p + VALUE, on); if (on) this.stir(); return true; }

  // ---- threads
  born(id, core) { // -> its place in the list
    const c = this.c; this.lock(); let k = 0; while (k < LIVES && c[this.lives + k * 16]) k++; if (k === LIVES) { this.unlock(); throw new Error('the program has more threads than the layer has room for'); }
    const p = this.lives + k * 16; c.fill(0, p, p + 16); c[p] = id; c[p + LIFE.CORE] = core; if (k >= c[CELL.PLACES]) c[CELL.PLACES] = k + 1; this.unlock(); return k;
  }
  life(k) { return this.lives + k * 16; }
  *living() { const c = this.c; for (let k = 0; k < c[CELL.PLACES]; k++) if (c[this.life(k)]) yield this.life(k); }
  died(k) { Atomics.store(this.c, this.life(k), 0); }
  // Waiting at an address until somebody wakes who waits there. asleep() comes before giving up what guards it.
  asleep(k, address) { const p = this.life(k); this.c[p + LIFE.SLEEPS] = address | 0; Atomics.store(this.c, p + LIFE.STATE, ASLEEP); }
  woken(k) { return Atomics.load(this.c, this.life(k) + LIFE.STATE) === WOKEN; }
  awake(k) { return Atomics.exchange(this.c, this.life(k) + LIFE.STATE, AWAKE) === WOKEN; } // -> was it woken?
  wake(address, all) {
    const c = this.c, n = c[CELL.PLACES]; let some = false; Atomics.add(c, CELL.FENCE, 1);
    for (let k = 0; k < n; k++) { const p = this.life(k); if (c[p + LIFE.STATE] === ASLEEP && c[p + LIFE.SLEEPS] === (address | 0) && Atomics.compareExchange(c, p + LIFE.STATE, ASLEEP, WOKEN) === ASLEEP) { some = true; if (!all) break; } }
    if (some) this.stir();
  }

  // ---- texts for the other cores
  keep(s) { const b = sleepers.encode(s), p = this.allocate(b.length + 8); this.c[p / 4 + 1] = b.length; this.m.bytes.set(b, p + 8); return p; }
  read(p) { return text.decode(this.m.bytes.slice(p + 8, p + 8 + this.c[p / 4 + 1])); }
  name(index, o) { this.c[this.names + index] = this.keep(JSON.stringify(o)); }
  named(index) { this.m.look(); const p = this.c[this.names + index] >>> 0; return p ? JSON.parse(this.read(p)) : null; }
  // What every core must know, such as that a DLL was loaded. They look at the latest number of it before they go on.
  tell(o) {
    if (!MANY) return; const p = this.keep(JSON.stringify({ ...o, core: CORE })); this.lock(); this.m.look(); const c = this.c; c[p / 4] = 0; // the one before it may lie in memory that another core has just added
    if (c[CELL.LAST]) c[c[CELL.LAST] >>> 2] = p; else c[CELL.FIRST] = p; c[CELL.LAST] = p; Atomics.add(c, CELL.NEWS, 1); this.unlock();
  }
  hear(what) { // calls what(o) for everything that is new and from another core
    if (!MANY || this.c[CELL.NEWS] === this.heard) return; this.m.look();
    for (const n = Atomics.load(this.c, CELL.NEWS); this.heard < n; this.heard++) { this.story = this.story ? this.c[this.story >>> 2] >>> 0 : this.c[CELL.FIRST] >>> 0; const o = JSON.parse(this.read(this.story)); if (o.core !== CORE) what(o); }
  }

  // ---- calls to other cores
  post(core, value) { // value: the number of a call, or below 0: -1 - the number of a thread to begin
    const c = this.c, slot = CELL.RING + core * 256 + (Atomics.add(c, CELL.TAIL + core, 1) & 255); while (Atomics.compareExchange(c, slot, 0, value < 0 ? value : value + 1)) Atomics.pause?.();
    if ((Atomics.load(c, CELL.IDLE) >> core) & 1) this.ring(core);
  }
  waiting() { const c = this.c; return c[CELL.RING + CORE * 256 + (c[CELL.HEAD + CORE] & 255)] !== 0; }
  next() { const c = this.c, slot = CELL.RING + CORE * 256 + (c[CELL.HEAD + CORE] & 255), v = Atomics.load(c, slot); if (!v) return null; Atomics.store(c, slot, 0); c[CELL.HEAD + CORE]++; return v < 0 ? v : v - 1; }
  line(n) { return this.calls * 4 + n * EACH; }

  // ---- how large a window is, for whoever draws in it
  window(id, width, height) { const c = this.c, at = CELL.VIEWS; let k = 0; while (k < 8 && c[at + k * 3] !== id) k++; if (k === 8) { k = 0; while (k < 7 && c[at + k * 3]) k++; } c[at + k * 3 + 1] = width; c[at + k * 3 + 2] = height; Atomics.store(c, at + k * 3, width ? id : 0); }
  view(id) { const c = this.c, at = CELL.VIEWS; for (let k = 0; k < 8; k++) if (id && Atomics.load(c, at + k * 3) === id) return { id, width: c[at + k * 3 + 1], height: c[at + k * 3 + 2] }; return undefined; }
}
export { FIRST, MOST, THINGS };

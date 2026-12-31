// Remembers translated code, so that a program starts quickly the next time. What is kept belongs to the player's own
// copy of the program: it is made on their device, stays there, and is only used where the program's code is still
// exactly the same. New code is added at the end of the file, and is read back when it is needed: none of it stays in memory.
//
// box: { size(), read(at, n) -> bytes, write(at, bytes), cut(size) }
// The file is a row of pieces: its length, the length of the description, the description, the code, its length again.
// A piece that was not written to its end (the tab was closed) is where the file ends.
import { Column } from './ledger.mjs';
import { free } from './tidy.mjs';
import { move } from './wasm.mjs';

// The parts of the program a function was made from (from, to, from, to ...: one flat list, there are 100,000 of them), and a
// number that says what was in them.
function parts(f) {
  const l = f.blocks.filter((b) => b.list.length).map((b) => [b.pc, Math.max(...b.list.map((i) => (i.next > b.pc && i.next < b.pc + 100000 ? i.next : b.pc)))]).sort((a, b) => a[0] - b[0]), out = [];
  for (const [from, to] of l) { if (out.length && from <= out.at(-1)) out[out.length - 1] = Math.max(out.at(-1), to); else out.push(from, to); }
  return out;
}
function sum(bytes, a, list, k, last) { // list[k] to list[last - 1]: parts, counted from the address a
  let x = 0x811c9dc5, y = 0x1b873593;
  for (; k < last; k += 2) for (let p = (a + list[k]) % 4294967296, end = p + list[k + 1] - list[k]; p < end; p++) { x = Math.imul(x ^ bytes[p], 16777619); y = Math.imul(y + bytes[p], 0x2c1b3c6d) ^ (y >>> 13); }
  return (x >>> 0) * 1048576 + ((y >>> 0) & 0xfffff);
}

// The functions of one module, as plain numbers: in memory they look the same as in the file, about 50 bytes for each.
// How many functions, places (Machine.places), numbers in `parts` and letters of `map`; then for each function its address and the sum;
// the places; for each function what it reads, what it changes, how it ends and its group, and where in `parts` it begins; `parts`: how
// many numbers its parts take, those, counted from its address, and where in its code it names others of its group (see move() in
// wasm.mjs); and map, which says where the table of functions was.
class About {
  constructor(bytes) {
    const [n, cells, parts, letters] = new Uint32Array(bytes.buffer, 0, 4); let at = 16; const part = (Kind, many) => { const p = new Kind(bytes.buffer, at, many); at += many * Kind.BYTES_PER_ELEMENT; return p; };
    this.count = n; this.sums = part(Float64Array, n * 2); this.cells = part(Float64Array, cells * 2); this.facts = part(Int32Array, n * 4); this.parts = part(Int32Array, parts); this.map = String.fromCharCode(...part(Uint8Array, letters));
    this.first = this.code = this.older = this.ends = undefined; this.here = this.bad = false; this.asked = 0;
  }
  static make(list, cells, map) { // list: what Saved.about() made of each function
    const many = list.reduce((n, f) => n + 1 + f.parts.length + f.moves.length, 0), size = 16 + list.length * 32 + cells.length * 16 + many * 4 + map.length, bytes = new Uint8Array(Math.ceil(size / 8) * 8), head = new Uint32Array(bytes.buffer, 0, 4), o = (head.set([list.length, cells.length, many, map.length]), new About(bytes));
    bytes.set(Array.from(map, (c) => c.charCodeAt(0)), size - map.length); o.map = map; cells.forEach((c, k) => o.cells.set(c, k * 2)); let p = 0;
    list.forEach((f, n) => { o.sums[n * 2] = f.address; o.sums[n * 2 + 1] = f.sum; o.facts.set([f.facts.reads, f.facts.writes, (f.facts.open ? (f.facts.ruled ? 2 : 1) : 0) | (f.group << 2), p], n * 4); o.parts[p++] = f.parts.length; for (const x of f.parts) o.parts[p++] = x - f.address; for (const x of f.moves) o.parts[p++] = x; });
    return [o, bytes];
  }
  address(n) { return this.sums[n * 2]; }
  group(n) { return this.facts[n * 4 + 2] >> 2; }
  range(n) { const from = this.facts[n * 4 + 3] + 1; return [from, from + this.parts[from - 1]]; } // where its parts are
  moves(n) { return [...this.parts.subarray(this.range(n)[1], n + 1 < this.count ? this.facts[n * 4 + 7] : this.parts.length)]; }
  fact(n) { const f = this.facts, how = f[n * 4 + 2] & 3; return { reads: f[n * 4] >>> 0, writes: f[n * 4 + 1] >>> 0, open: how > 0, ruled: how === 2 }; }
  fits(bytes, n) { return sum(bytes, this.address(n), this.parts, ...this.range(n)) === this.sums[n * 2 + 1]; }
}
class Bundle { // a module of groups that come from several others
  constructor(list, groups, size) { this.code = [0, size]; this.count = list.length; this.addresses = Float64Array.from(list, (f) => f.address); this.groups = Uint16Array.from(groups.flatMap((g, k) => g.map(() => k))); }
  address(n) { return this.addresses[n]; }
  group(n) { return this.groups[n]; }
}
const number = (b, p) => { let v = 0, s = 0, x; do { x = b[p++]; v |= (x & 127) << s; s += 7; } while (x & 128); return [v, p]; }; // -> a number as WebAssembly writes it, and where the next thing begins
const kin = (o, n) => { const g = o.group(n); let from = n, to = n; while (from && o.group(from - 1) === g) from--; while (to + 1 < o.count && o.group(to + 1) === g) to++; return [from, to]; }; // the first and the last of its group

const LONG = 600000, EACH = 65536, MOST = 3, MERGE = 128, WHOLE = 12, LOT = 512, COMES = 8; // milliseconds; the most functions one module can have; milliseconds that round() may take modules apart; how many functions that came back by themselves are put together; see find(); see bundle(); see bring()
export class Saved {
  constructor(machine, box = null) {
    this.m = machine; this.box = box; this.end = 0; this.cells = 0; this.pieces = 0; this.used = 0; machine.saved = this;
    this.all = [null]; this.at = new Column(machine.ledger, Uint32Array); // address -> module and place in it, of the newest that has this function
    this.units = [null]; this.owner = new Uint16Array(1024); this.outs = 0; this.next = 0; this.wait = 5000; this.picked = []; this.stats = { left: 0, parted: 0, again: 0, picked: 0 }; // see round()
    if (box) try { this.read(); } catch { this.at.clear(); this.all.length = 1; this.end = 0; this.pieces = 0; box.cut(0); }
  }
  get same() { const m = this.m.map, f = this.m.farList; if (m !== this.sameMap || f !== this.sameFar) { this.sameMap = m; this.sameFar = f; this.sameText = m ? [m.start, m.low, m.count, m.at].join() + f : ''; } return this.sameText; }

  // ---- while the program runs
  about(f, facts, moves) { const p = parts(f); return { address: f.address, parts: p, sum: sum(this.m.bytes, 0, p, 0, p.length), facts, moves, group: 0 }; }
  keep(list, code, first) { // list: what about() made of each function, in the order they have in the code. Those of one group call each other directly
    if (this.all.length >= EACH) return; // as many modules as there are numbers for: this one is not remembered
    const cells = this.box ? [...this.m.places].slice(this.cells) : [], [o, about] = About.make(list, cells, this.same); this.cells += cells.length; o.first = first; o.here = true; this.put(o);
    if (!this.box) return;
    const n = 12 + about.length + code.length, head = Uint32Array.of(n, about.length), tail = Uint32Array.of(n);
    try { let p = this.end; for (const b of [head, about, code, tail]) { this.box.write(p, new Uint8Array(b.buffer, b.byteOffset, b.byteLength)); p += b.byteLength; } o.code = [this.end + 8 + about.length, code.length]; this.end = p; this.pieces++; this.start(o, first); } catch { this.box = null; } // no room: it works without
  }
  put(o) {
    const id = this.all.push(o) - 1;
    for (let n = 0; n < o.count; n++) { const a = o.address(n), old = this.at.get(a); if (old) (o.older ??= new Uint32Array(o.count))[n] = old; this.at.set(a, id * EACH + n); }
  }
  fitting(a) { // -> [module, first and last of its group], if this function is known and the program's code is there what it was
    for (let r = this.at.get(a), o; r; r = o.older?.[r % EACH]) {
      o = this.all[Math.floor(r / EACH)]; const n = r % EACH, { bytes } = this.m; if (o.bad || o.map !== this.same || (o.first === undefined && !o.code) || !o.fits(bytes, n)) continue;
      const [from, to] = kin(o, n); let k = from; while (k <= to && (k === n || o.fits(bytes, k))) k++; if (k > to) return [o, from, to];
    }
    return null;
  }
  find(a) {
    for (let found; (found = this.fitting(a));) {
      const [o, from, to] = found, { m } = this; if (!o.here) { if (o.first !== undefined && ++o.asked < WHOLE ? !this.pick(o, from, to) : !this.bring(o)) { o.bad = true; continue; } }
      for (let n = from; n <= to; n++) {
        const x = o.address(n), s = o.first + n; this.used++; if (m.slots.has(x)) continue; this.note(o, n); // what callers are told is about the version that they reach
        m.slots.set(x, s); m.aim(x, s); const u = this.units[this.owner[s]]; if (u?.out) u.used[n] = 1;
      }
      return true;
    }
    return false;
  }
  note(o, n) { const { m } = this, a = o.address(n), [from, to] = o.range(n); m.facts.set(a, o.fact(n)); m.called.add(a); m.span(a, a + o.parts[from], a + o.parts[to - 1]); }
  knows(a) { // the same without its code, for whoever is about to translate it
    if (!this.at.has(a)) return false; const found = this.fitting(a); if (!found) return false; const [o, from, to] = found;
    for (let n = from; n <= to; n++) if (o.address(n) === a && !this.m.high.has(a)) this.note(o, n); return true;
  }
  code(o) { // from the file. ends: where in it each of its functions begins, behind the helpers that every module has, and where the last one ends
    try {
      const b = this.box?.read(...o.code); if (!b || o.ends) return b ?? null; let p = 8, size, many; for (;;) { const id = b[p]; [size, p] = number(b, p + 1); if (id === 10) break; p += size; }
      [many, p] = number(b, p); for (let k = o.count; k < many; k++) { [size, p] = number(b, p); p += size; } const ends = new Uint32Array(o.count + 1); for (let n = 0; n <= o.count; n++) { ends[n] = p; if (n < o.count) { [size, p] = number(b, p); p += size; } } o.ends = ends; return b;
    } catch { return null; }
  }
  bring(o) { // the whole module comes from the file
    const { m } = this, code = this.code(o); if (!code) return false;
    if (o.first === undefined) { o.first = m.slot(); for (let k = 1; k < o.count; k++) m.slot(); } else this.stats.again++; o.asked = 0;
    m.instantiate(code, o.first, { length: o.count, map: (f) => Array.from({ length: o.count }, (_, n) => f({ address: o.address(n) }, n)) }); free(code); m.stats.modules++; o.here = true; this.start(o, o.first); m.litter?.(o.code[1] * COMES); return true; // a start from the file translates nothing, so nothing else would ask Safari to clean up while it loads
  }

  // ---- code that has not run for a while. A program needs most of its functions only while it starts: of the 98,000 that 1.10 has used
  // when its menu is there, the menu calls 3,000, and each function costs the browser about 5 KB. Counting calls would make every one of
  // them slower. Instead a module's functions are taken out of the list callers look in, after a while: whoever calls one asks for it
  // again (wake), which puts it back and says that it is in use. After as long again the module goes, and those that were in use move
  // into a new one together. Whatever goes can come back from the file. A module that is in use as a whole stays, and is asked half as often.
  get held() { return this.units.reduce((n, u) => n + (u ? u.o.code[1] : 0), 0); } // bytes of code in the modules that are here
  start(o, first, wait = this.wait) {
    const n = o.count, { m } = this; let id = 1; while (this.units[id]) id++; if (id >= EACH) return; if (this.owner.length < m.table.length) { const old = this.owner; this.owner = new Uint16Array(m.table.length); this.owner.set(old); free(old); }
    this.units[id] = { o, first, wait, due: performance.now() + wait, out: false, used: null }; this.owner.fill(id, first, first + n);
  }
  *of(u) { const { slots } = this.m; for (let n = 0; n < u.o.count; n++) { const a = u.o.address(n); if (slots.get(a) === u.first + n) yield [a, n]; } } // its functions, without those that are somewhere else by now
  round() {
    const now = performance.now(), { m } = this; if (now < this.next || !this.box) return; let out = false, left = 0; this.went = 0; const hot = [], parted = [];
    let id = 1; for (; id < this.units.length && !(parted.length && performance.now() - now > MOST); id++) {
      const u = this.units[id]; if (!u || now < u.due) continue;
      if (!u.out) { for (const [a] of this.of(u)) m.aim(a, 0); u.out = out = true; u.used = new Uint8Array(u.o.count); u.due = now + u.wait; this.outs++; continue; }
      let all = 0, some = 0; for (const [, n] of this.of(u)) { all++; some += u.used[n]; }
      if (!some) { this.leave(id); left++; continue; }
      if (some < all * 0.6) { const groups = this.moving(u); if (groups) { hot.push(...groups); parted.push(id); continue; } }
      this.back(u, u.wait * 2);
    }
    this.next = now + Math.min(id < this.units.length ? 100 : 1000, this.wait / 4); // the rest a little later: a game shows a picture every 16 milliseconds
    const loose = this.picked.reduce((n, g) => n + g.length, 0); if (loose >= MERGE || (loose && hot.length)) { hot.push(...this.picked); m.stats.modules -= this.picked.length; this.picked = []; }
    if (hot.length) { const wait = Math.max(this.wait, ...parted.map((id) => this.units[id].wait)) * 2; if (this.bundle(hot, wait)) for (const id of parted) this.leave(id); else for (const id of parted) this.back(this.units[id], wait); this.stats.parted += parted.length; }
    if (out) m.unlink(); this.stats.left += left; if (this.went) m.litter?.(this.went * 4); // Safari keeps what has gone until it cleans up
  }
  back(u, wait) { for (const [a, n] of this.of(u)) if (!u.used[n]) this.m.aim(a, u.first + n); u.out = false; u.used = null; u.wait = Math.min(LONG, wait); u.due = performance.now() + u.wait; this.outs--; }
  leave(id) { const { m } = this, u = this.units[id]; this.went += u.o.code[1]; for (const [a] of this.of(u)) { m.slots.delete(a); m.aim(a, 0); } m.empty(u.first, u.o.count); m.stats.modules--; if (u.o.first === u.first) u.o.here = false; if (u.out) this.outs--; this.units[id] = null; }
  wake(slot) { // somebody asked for this function
    const u = this.units[this.owner[slot]]; if (!u?.out || u.used[slot - u.first]) return; const [from, to] = kin(u.o, slot - u.first), { m } = this;
    for (let n = from; n <= to; n++) { u.used[n] = 1; const a = u.o.address(n); if (m.slots.get(a) === u.first + n) m.aim(a, u.first + n); }
  }
  // The groups of a module that were in use, from the file, as join() in machine.mjs wants them.
  moving(u) {
    const groups = [], code = u.o.sums ? this.code(u.o) : null; let fine = !u.o.sums || !!code;
    for (let n = 0, to; fine && n < u.o.count; n = to + 1) {
      [, to] = kin(u.o, n); let some = false; for (let k = n; k <= to; k++) some ||= u.used[k] > 0; if (!some) continue;
      const [o, from, last] = u.o.sums ? [u.o, n, to] : this.fitting(u.o.address(n)) ?? []; fine = !!o && last - from === to - n; for (let k = n; fine && k <= to; k++) fine = o.address(from + k - n) === u.o.address(k); if (!fine) break;
      const g = this.group(o, from, last, u.first + n, code); if (g) groups.push(g); else fine = false;
    }
    free(code); return fine ? groups : null;
  }
  group(o, from, to, slot, all = null) { // slot: where the first of them is now, or 0. all: the code of the whole module, if somebody has it: otherwise only these are read
    if (!o.ends) free(this.code(o)); const { ends } = o, list = []; let b = all; if (ends && !b) try { b = this.box.read(o.code[0] + ends[from], ends[to + 1] - ends[from]); } catch { /* the same as nothing */ } if (!b) return null;
    const at = all ? 0 : ends[from]; for (let n = from; n <= to; n++) { const f = { type: 0, address: o.address(n), slot: slot && slot + n - from, bytes: b.slice(ends[n] - at, ends[n + 1] - at), moves: o.moves(n) }; move(f, -from); list.push(f); } if (!all) free(b); return list;
  }
  bundle(groups, wait) { // in modules of at most LOT functions, so that taking one of them apart again is quick
    for (let k = 0; k < groups.length;) {
      const from = k, lot = []; for (let n = 0; k < groups.length && (!n || n + groups[k].length <= LOT);) { n += groups[k].length; lot.push(groups[k++]); }
      const made = this.m.join(lot); if (!made) return from > 0; this.start(new Bundle(made.list, lot, made.code.length), made.first, wait); free(made.code); // no room for the rest: those come back from the file
    }
    return true;
  }
  // One group of a module that has gone. When many of its functions are asked for again, it comes back as a whole.
  pick(o, from, to) {
    const g = this.group(o, from, to, 0), made = g && this.m.join([g]); if (!made) return false; free(made.code); this.stats.picked++; this.picked.push(g); return true;
  }

  // ---- when it starts: only the descriptions are read
  read() {
    const { box } = this, size = box.size(), number = (at) => new Uint32Array(box.read(at, 4).buffer)[0];
    let p = 0;
    while (p + 12 <= size && this.all.length < EACH) {
      const [n, h] = new Uint32Array(box.read(p, 8).buffer); if (n < 12 + h || p + n > size || number(p + n - 4) !== n) break;
      const o = new About(box.read(p + 8, h)); for (let k = 0; k < o.cells.length; k += 2) this.m.places.set(o.cells[k], o.cells[k + 1]); // the code knows these places in memory
      o.code = [p + 8 + h, n - 12 - h]; this.put(o); p += n; this.pieces++;
    }
    this.end = p; this.cells = this.m.places.size; if (p < size) box.cut(p);
  }
}

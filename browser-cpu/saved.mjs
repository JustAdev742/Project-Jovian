// Remembers translated code, so that a program starts quickly the next time. What is kept belongs to the player's own
// copy of the program: it is made on their device, stays there, and is only used where the program's code is still
// exactly the same. New code is added at the end of the file, and is read back when it is needed: none of it stays in memory.
//
// box: { size(), read(at, n) -> bytes, write(at, bytes), cut(size) }
// The file is a row of pieces: its length, the length of the description, the description, the code, its length again.
// A piece that was not written to its end (the tab was closed) is where the file ends.
import { Column } from './ledger.mjs';
import { free } from './tidy.mjs';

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
// How many functions, places (Machine.places), numbers of parts, letters of `map`; then for each function its address and the sum;
// the places; for each function what it reads, what it changes, how it ends and its group, and where its parts begin; the parts,
// counted from its address; and map, which says where the table of functions was.
class About {
  constructor(bytes) {
    const [n, cells, parts, letters] = new Uint32Array(bytes.buffer, 0, 4); let at = 16; const part = (Kind, many) => { const p = new Kind(bytes.buffer, at, many); at += many * Kind.BYTES_PER_ELEMENT; return p; };
    this.count = n; this.sums = part(Float64Array, n * 2); this.cells = part(Float64Array, cells * 2); this.facts = part(Int32Array, n * 4); this.parts = part(Int32Array, parts); this.map = String.fromCharCode(...part(Uint8Array, letters));
    this.first = this.code = undefined; this.here = this.out = this.bad = false; this.wait = this.due = 0; this.older = null;
  }
  static make(list, cells, map) { // list: what Saved.about() made of each function
    const many = list.reduce((n, f) => n + f.parts.length, 0), size = 16 + list.length * 32 + cells.length * 16 + many * 4 + map.length, bytes = new Uint8Array(Math.ceil(size / 8) * 8), head = new Uint32Array(bytes.buffer, 0, 4), o = (head.set([list.length, cells.length, many, map.length]), new About(bytes));
    bytes.set(Array.from(map, (c) => c.charCodeAt(0)), size - map.length); o.map = map; cells.forEach((c, k) => o.cells.set(c, k * 2)); let p = 0;
    list.forEach((f, n) => { o.sums[n * 2] = f.address; o.sums[n * 2 + 1] = f.sum; o.facts.set([f.facts.reads, f.facts.writes, (f.facts.open ? (f.facts.ruled ? 2 : 1) : 0) | (f.group << 2), p], n * 4); for (const x of f.parts) o.parts[p++] = x - f.address; });
    return [o, bytes];
  }
  address(n) { return this.sums[n * 2]; }
  group(n) { return this.facts[n * 4 + 2] >> 2; }
  from(n) { return n < this.count ? this.facts[n * 4 + 3] : this.parts.length; } // where its parts begin, and those of the one before end
  fact(n) { const f = this.facts, how = f[n * 4 + 2] & 3; return { reads: f[n * 4] >>> 0, writes: f[n * 4 + 1] >>> 0, open: how > 0, ruled: how === 2 }; }
  fits(bytes, n) { return sum(bytes, this.address(n), this.parts, this.from(n), this.from(n + 1)) === this.sums[n * 2 + 1]; }
}

const LONG = 600000, EACH = 65536; // milliseconds; and the most functions one module can have
export class Saved {
  constructor(machine, box = null) {
    this.m = machine; this.box = box; this.end = 0; this.cells = 0; this.pieces = 0; this.used = 0; machine.saved = this;
    this.all = [null]; this.at = new Column(machine.ledger, Uint32Array); // address -> module and place in it, of the newest that has this function
    this.live = []; this.outs = 0; this.next = 0; this.left = this.again = 0; this.wait = 5000; // see round()
    if (box) try { this.read(); } catch { this.at.clear(); this.all.length = 1; this.end = 0; this.pieces = 0; box.cut(0); }
  }
  get same() { const m = this.m.map, f = this.m.farList; if (m !== this.sameMap || f !== this.sameFar) { this.sameMap = m; this.sameFar = f; this.sameText = m ? [m.start, m.low, m.count, m.at].join() + f : ''; } return this.sameText; }

  // ---- while the program runs
  about(f, facts) { const p = parts(f); return { address: f.address, parts: p, sum: sum(this.m.bytes, 0, p, 0, p.length), facts, group: 0 }; }
  keep(list, code, first) { // list: what about() made of each function, in the order they have in the code. Those of one group call each other directly
    const cells = this.box ? [...this.m.places].slice(this.cells) : [], [o, about] = About.make(list, cells, this.same); this.cells += cells.length; o.first = first; o.here = true; this.put(o); this.start(o);
    if (!this.box) return;
    const n = 12 + about.length + code.length, head = Uint32Array.of(n, about.length), tail = Uint32Array.of(n);
    try { let p = this.end; for (const b of [head, about, code, tail]) { this.box.write(p, new Uint8Array(b.buffer, b.byteOffset, b.byteLength)); p += b.byteLength; } o.code = [this.end + 8 + about.length, code.length]; this.end = p; this.pieces++; } catch { this.box = null; } // no room: it works without
  }
  put(o) {
    const id = this.all.push(o) - 1; if (id >= EACH) throw new Error('more modules than the layer has numbers for');
    for (let n = 0; n < o.count; n++) { const a = o.address(n), old = this.at.get(a); if (old) (o.older ??= new Uint32Array(o.count))[n] = old; this.at.set(a, id * EACH + n); }
  }
  *having(a) { for (let r = this.at.get(a); r;) { const o = this.all[Math.floor(r / EACH)], n = r % EACH; yield [o, n]; r = o.older?.[n]; } } // every module with a function from this address, the newest first
  fitting(a) { // -> [module, first and last of its group], if this function is known and the program's code is there what it was
    for (const [o, n] of this.having(a)) {
      const { bytes } = this.m; if (o.bad || o.map !== this.same || (o.first === undefined && !o.code) || !o.fits(bytes, n)) continue;
      const g = o.group(n); let from = n, to = n; while (from && o.group(from - 1) === g) from--; while (to + 1 < o.count && o.group(to + 1) === g) to++;
      let k = from; while (k <= to && (k === n || o.fits(bytes, k))) k++; if (k > to) return [o, from, to];
    }
    return null;
  }
  find(a) {
    for (let found; (found = this.fitting(a));) {
      const [o, from, to] = found, { m } = this; if (!o.here && !this.bring(o)) continue;
      for (let n = from; n <= to; n++) {
        const x = o.address(n); if (m.slots.has(x)) continue;
        m.slots.set(x, o.first + n); this.note(o, n); m.aim(x, o.first + n); this.used++;
      }
      return true;
    }
    return false;
  }
  note(o, n) { const { m } = this, a = o.address(n); m.facts.set(a, o.fact(n)); m.called.add(a); m.span(a, a + o.parts[o.from(n)], a + o.parts[o.from(n + 1) - 1]); }
  knows(a) { // the same without its code, for whoever is about to translate it
    if (!this.at.has(a)) return false; const found = this.fitting(a); if (!found) return false; const [o, from, to] = found;
    for (let n = from; n <= to; n++) if (o.address(n) === a && !this.m.high.has(a)) this.note(o, n); return true;
  }
  bring(o) { // its code comes from the file
    const { m } = this; let code; try { code = this.box?.read(...o.code); } catch { /* bad */ } if (!code) { o.bad = true; return false; }
    if (o.first === undefined) { o.first = m.slot(); for (let k = 1; k < o.count; k++) m.slot(); } else this.again++;
    m.instantiate(code, o.first, { length: o.count, map: (f) => Array.from({ length: o.count }, (_, n) => f({ address: o.address(n) }, n)) }); free(code); m.stats.modules++; o.here = true; this.start(o); return true;
  }

  // ---- code that has not run for a while. A program needs most of its functions only while it starts, and each one costs the browser
  // about 5 KB. Counting calls would make every one of them slower. Instead a module's functions are taken out of the list callers
  // look in, after a while: whoever calls one asks for it again, which puts them all back and says that this module is in use.
  // When nobody has asked for as long again, the module goes, and comes back from the file should somebody want it after all.
  // One that was still needed gets twice as long the next time, so that what runs all the time is soon left alone.
  start(o) { if (!this.box) return; o.wait ||= this.wait; o.due = performance.now() + o.wait; o.out = false; this.live.push(o); }
  round() {
    const now = performance.now(), { m } = this; if (now < this.next) return; this.next = now + this.wait / 2; if (!this.box) return; let out = false, went = 0;
    this.live = this.live.filter((o) => {
      if (now < o.due) return true; const here = (what) => { for (let n = 0; n < o.count; n++) { const a = o.address(n), s = o.first + n; if (m.slots.get(a) === s) what(a, s); } };
      if (!o.out) { here((a) => m.aim(a, 0)); o.out = out = true; o.due = now + o.wait; this.outs++; return true; }
      here((a) => m.slots.delete(a)); m.empty(o.first, o.count); o.here = o.out = false; o.wait = Math.min(LONG, o.wait * 4); this.outs--; this.left++; m.stats.modules--; went += o.code[1]; return false;
    });
    if (out) m.unlink(); if (went) m.litter?.(went * 4);
  }
  wake(a, slot) { // somebody asked for this function
    for (const [o, n] of this.having(a)) if (o.first + n === slot) {
      if (!o.out) return; const { m } = this; o.out = false; this.outs--; o.wait = Math.min(LONG, o.wait * 2); o.due = performance.now() + o.wait;
      for (let k = 0; k < o.count; k++) { const x = o.address(k); if (m.slots.get(x) === o.first + k) m.aim(x, o.first + k); } return;
    }
  }

  // ---- when it starts: only the descriptions are read
  read() {
    const { box } = this, size = box.size(), number = (at) => new Uint32Array(box.read(at, 4).buffer)[0];
    let p = 0;
    while (p + 12 <= size) {
      const [n, h] = new Uint32Array(box.read(p, 8).buffer); if (n < 12 + h || p + n > size || number(p + n - 4) !== n) break;
      const o = new About(box.read(p + 8, h)); for (let k = 0; k < o.cells.length; k += 2) this.m.places.set(o.cells[k], o.cells[k + 1]); // the code knows these places in memory
      o.code = [p + 8 + h, n - 12 - h]; this.put(o); p += n; this.pieces++;
    }
    this.end = p; this.cells = this.m.places.size; if (p < size) box.cut(p);
  }
}

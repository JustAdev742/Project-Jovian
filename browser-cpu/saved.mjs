// Remembers translated code, so that a program starts quickly the next time. What is kept belongs to the player's own
// copy of the program: it is made on their device, stays there, and is only used where the program's code is still
// exactly the same.
import { pack } from './machine.mjs';

const VERSION = 1, MANY = 1500; // small functions that were translated alone go together into modules of so many

// The parts of the program a function was made from, and a number that says what was in them.
function parts(f) {
  const l = f.blocks.filter((b) => b.list.length).map((b) => [b.pc, Math.max(...b.list.map((i) => (i.next > b.pc && i.next < b.pc + 100000 ? i.next : b.pc)))]).sort((a, b) => a[0] - b[0]), out = [];
  for (const [from, to] of l) { const last = out.at(-1); if (last && from <= last[1]) last[1] = Math.max(last[1], to); else out.push([from, to]); }
  return out;
}
function sum(bytes, list) {
  let a = 0x811c9dc5, b = 0x1b873593;
  for (const [from, to] of list) for (let p = from % 4294967296, end = p + to - from; p < end; p++) { a = Math.imul(a ^ bytes[p], 16777619); b = Math.imul(b + bytes[p], 0x2c1b3c6d) ^ (b >>> 13); }
  return (a >>> 0) * 1048576 + ((b >>> 0) & 0xfffff);
}

export class Saved {
  constructor(machine, file = null) {
    this.m = machine; this.modules = []; this.at = new Map(); this.loose = []; this.fresh = 0; this.used = 0; machine.saved = this;
    if (file) this.read(file);
  }
  get same() { const m = this.m.map; return m ? [m.start, m.low, m.count, m.at].join() : ''; }

  // ---- while the program runs
  keep(plans, bodies, code, wary, facts, first) {
    const list = plans.map((f, n) => { const p = parts(f); return { address: f.address, parts: p, sum: sum(this.m.bytes, p), facts: facts.get(f.address), n }; });
    this.fresh += plans.length;
    if (wary) { this.loose.push({ f: list[0], body: bodies[0].body }); this.put({ alone: true, list, first, map: this.same }); return; }
    const o = { code, list, first, map: this.same }; this.modules.push(o); this.put(o);
  }
  put(o) { for (const f of o.list) { f.of = o; const l = this.at.get(f.address); if (l) l.push(f); else this.at.set(f.address, [f]); } }
  find(a) { // is this one known, and is the program's code there what it was?
    for (const f of this.at.get(a) ?? []) {
      const o = f.of, m = this.m;
      if (o.bad || (o.map !== undefined && o.map !== this.same) || sum(m.bytes, f.parts) !== f.sum) continue;
      if (!o.alone && o.first === undefined && o.list.some((g) => sum(m.bytes, g.parts) !== g.sum)) { o.bad = true; continue; } // these call each other directly
      if (o.first === undefined) { o.first = m.slot(); for (let k = 1; k < o.list.length; k++) m.slot(); m.instantiate(o.code, o.first, o.list); }
      for (const g of o.alone ? [f] : o.list) if (!m.slots.has(g.address)) {
        m.slots.set(g.address, o.first + g.n); m.facts.set(g.address, g.facts); m.called.add(g.address);
        m.spans.set(g.address, [g.parts[0][0], g.parts.at(-1)[1]]);
        const cell = m.cell(g.address); if (cell) m.view.setUint32(cell, o.first + g.n, true);
        this.used++;
      }
      return true;
    }
    return false;
  }

  // ---- as one file: a description, then the code
  write() {
    const all = this.modules.filter((o) => !o.bad && o.code);
    for (let k = 0; k < this.loose.length; k += MANY) { const some = this.loose.slice(k, k + MANY); all.push({ alone: true, map: this.same, code: pack(some.map((x) => ({ type: 0, body: x.body }))), list: some.map((x, n) => ({ ...x.f, n })) }); }
    const head = new TextEncoder().encode(JSON.stringify({ version: VERSION, cells: [...this.m.cells], modules: all.map((o) => ({ size: o.code.length, alone: o.alone, map: o.map, list: o.list.map((f) => [f.address, f.parts.flatMap(([a, b]) => [a - f.address, b - a]), f.sum, f.facts?.reads, f.facts?.writes, f.facts?.open ? 1 : 0]) })) }));
    const out = new Uint8Array(4 + head.length + all.reduce((n, o) => n + o.code.length, 0)); new DataView(out.buffer).setUint32(0, head.length, true); out.set(head, 4);
    let p = 4 + head.length; for (const o of all) { out.set(o.code, p); p += o.code.length; }
    return out;
  }
  read(file) {
    const n = new DataView(file.buffer, file.byteOffset).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(file.subarray(4, 4 + n))); if (head.version !== VERSION) return;
    let p = 4 + n;
    for (const [a, at] of head.cells) this.m.cells.set(a, at); // the code knows these places in memory
    for (const o of head.modules) {
      const list = o.list.map(([address, parts, total, reads, writes, open], k) => { const l = []; for (let j = 0; j < parts.length; j += 2) l.push([address + parts[j], address + parts[j] + parts[j + 1]]); return { address, parts: l, sum: total, facts: { reads, writes, open: !!open }, n: k }; });
      const kept = { alone: o.alone, map: o.map, code: file.subarray(p, p + o.size), list }; p += o.size; this.modules.push(kept); this.put(kept);
    }
  }
}

// Remembers translated code, so that a program starts quickly the next time. What is kept belongs to the player's own
// copy of the program: it is made on their device, stays there, and is only used where the program's code is still
// exactly the same. New code is added at the end of the file, and is read back when it is needed: none of it stays in memory.
//
// box: { size(), read(at, n) -> bytes, write(at, bytes), cut(size) }
// The file is a row of pieces: its length, the length of the description, the description, the code, its length again.
// A piece that was not written to its end (the tab was closed) is where the file ends.

// The parts of the program a function was made from (from, to, from, to ...: one flat list, there are 100,000 of them), and a
// number that says what was in them.
function parts(f) {
  const l = f.blocks.filter((b) => b.list.length).map((b) => [b.pc, Math.max(...b.list.map((i) => (i.next > b.pc && i.next < b.pc + 100000 ? i.next : b.pc)))]).sort((a, b) => a[0] - b[0]), out = [];
  for (const [from, to] of l) { if (out.length && from <= out.at(-1)) out[out.length - 1] = Math.max(out.at(-1), to); else out.push(from, to); }
  return out;
}
function sum(bytes, list) {
  let a = 0x811c9dc5, b = 0x1b873593;
  for (let k = 0; k < list.length; k += 2) for (let p = list[k] % 4294967296, end = p + list[k + 1] - list[k]; p < end; p++) { a = Math.imul(a ^ bytes[p], 16777619); b = Math.imul(b + bytes[p], 0x2c1b3c6d) ^ (b >>> 13); }
  return (a >>> 0) * 1048576 + ((b >>> 0) & 0xfffff);
}

// What a caller must know about a function: most functions share one of a few hundred answers, so each answer is kept once.
const answers = new Map();
export const shared = (f) => { if (!f) return f; const id = `${f.reads},${f.writes},${f.open ? 1 : 0},${f.ruled ? 1 : 0},${Object.keys(f).length}`, old = answers.get(id); if (old) return old; answers.set(id, f); return f; };

export class Saved {
  constructor(machine, box = null) {
    this.m = machine; this.box = box; this.end = 0; this.cells = 0; this.at = new Map(); this.pieces = 0; this.used = 0; machine.saved = this;
    if (box) try { this.read(); } catch { this.at.clear(); this.end = 0; this.pieces = 0; box.cut(0); }
  }
  get same() { const m = this.m.map; return m ? [m.start, m.low, m.count, m.at].join() : ''; }

  // ---- while the program runs
  about(f, facts) { const p = parts(f); return { address: f.address, parts: p, sum: sum(this.m.bytes, p), facts, group: 0 }; }
  keep(list, code, first) { // list: what about() made of each function, in the order they have in the code. Those of one group call each other directly
    const o = { list, first, map: this.same }; this.put(o);
    if (!this.box) return;
    const cells = [...this.m.places].slice(this.cells); this.cells += cells.length;
    const head = new TextEncoder().encode(JSON.stringify({ cells, map: o.map, list: list.map((f) => [f.address, f.parts.map((x, k) => x - (k & 1 ? f.parts[k - 1] : f.address)), f.sum, f.facts?.reads, f.facts?.writes, f.facts?.open ? (f.facts.ruled ? 2 : 1) : 0, f.group]) }));
    const n = 12 + head.length + code.length, out = new Uint8Array(n), v = new DataView(out.buffer);
    v.setUint32(0, n, true); v.setUint32(4, head.length, true); out.set(head, 8); out.set(code, 8 + head.length); v.setUint32(n - 4, n, true);
    try { this.box.write(this.end, out); this.end += n; this.pieces++; } catch { this.box = null; } // no room: it works without
  }
  put(o) { o.list.forEach((f, n) => { f.n = n; f.of = o; const l = this.at.get(f.address); if (l) l.push(f); else this.at.set(f.address, [f]); }); }
  find(a) { // is this one known, and is the program's code there what it was?
    for (const f of this.at.get(a) ?? []) {
      const o = f.of, m = this.m;
      if (o.bad || (o.map !== undefined && o.map !== this.same) || sum(m.bytes, f.parts) !== f.sum) continue;
      const kin = o.list.filter((g) => g.group === f.group); if (kin.some((g) => g !== f && sum(m.bytes, g.parts) !== g.sum)) continue;
      if (o.first === undefined) {
        const code = this.box?.read(...o.code); if (!code) { o.bad = true; continue; }
        o.first = m.slot(); for (let k = 1; k < o.list.length; k++) m.slot(); m.instantiate(code, o.first, o.list); m.stats.modules++;
      }
      for (const g of kin) if (!m.slots.has(g.address)) {
        m.slots.set(g.address, o.first + g.n); m.facts.set(g.address, g.facts); m.called.add(g.address);
        m.spans.set(g.address, [g.parts[0], g.parts.at(-1)]);
        const cell = m.cell(g.address); if (cell) m.view.setUint32(cell, o.first + g.n, true);
        this.used++;
      }
      return true;
    }
    return false;
  }

  // ---- when it starts: only the descriptions are read
  read() {
    const { box } = this, size = box.size(), number = (at) => { const b = box.read(at, 4); return new DataView(b.buffer, b.byteOffset).getUint32(0, true); };
    let p = 0;
    while (p + 12 <= size) {
      const n = number(p), h = number(p + 4); if (n < 12 + h || p + n > size || number(p + n - 4) !== n) break;
      const o = JSON.parse(new TextDecoder().decode(box.read(p + 8, h)));
      for (const [a, at] of o.cells) this.m.places.set(a, at); // the code knows these places in memory
      const list = o.list.map(([address, parts, total, reads, writes, open, group]) => { const l = []; for (let j = 0; j < parts.length; j += 2) l.push(address + parts[j], address + parts[j] + parts[j + 1]); return { address, parts: l, sum: total, facts: shared({ reads, writes, open: !!open }), group }; });
      this.put({ map: o.map, list, code: [p + 8 + h, n - 12 - h] }); p += n; this.pieces++;
    }
    this.end = p; this.cells = this.m.places.size; if (p < size) box.cut(p);
  }
}

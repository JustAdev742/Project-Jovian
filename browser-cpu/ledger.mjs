// What is known about the program's functions: a line for each, and a few long lists of plain numbers with one place for every
// line. The real 1.10 has 100,000 of them. Kept as maps and small objects, Safari needed more than 1 KB for each; this way it is
// less than 50 bytes.
import { free } from './tidy.mjs';

export class Ledger {
  constructor() { this.size = 0; this.addresses = new Float64Array(1024); this.places = new Int32Array(2048); this.shift = 21; this.columns = []; } // places: where the line of an address is found, 1 more than its number
  find(a) { // -> the number of its line, or -1
    const { places, addresses } = this, mask = places.length - 1;
    for (let k = Math.imul(a, 0x9e3779b1) >>> this.shift; ; k = (k + 1) & mask) { const n = places[k]; if (!n) return -1; if (addresses[n - 1] === a) return n - 1; }
  }
  put(n) { const { places } = this, mask = places.length - 1; let k = Math.imul(this.addresses[n], 0x9e3779b1) >>> this.shift; while (places[k]) k = (k + 1) & mask; places[k] = n + 1; }
  line(a) { // the same, and makes one if there is none
    const n = this.find(a); if (n >= 0) return n;
    if (this.size === this.addresses.length) {
      const longer = (old) => { const l = new old.constructor(old.length * 2); l.set(old); free(old); return l; };
      this.addresses = longer(this.addresses); for (const c of this.columns) c.data = longer(c.data);
      free(this.places); this.places = new Int32Array(this.addresses.length * 2); this.shift--; for (let k = 0; k < this.size; k++) this.put(k);
    }
    this.addresses[this.size] = a; this.put(this.size); return this.size++;
  }
}

// One of those lists, used like a Map. It holds whole numbers, 0 for nothing: `to` and `from` turn a value into one and back.
const same = (v) => v;
export class Column {
  constructor(ledger, Kind, to = same, from = same) { this.ledger = ledger; this.data = new Kind(ledger.addresses.length); this.to = to; this.from = from; ledger.columns.push(this); }
  has(a) { const n = this.ledger.find(a); return n >= 0 && this.data[n] !== 0; }
  get(a) { const n = this.ledger.find(a), v = n < 0 ? 0 : this.data[n]; return v ? this.from(v) : undefined; }
  set(a, v) { const n = this.ledger.line(a); this.data[n] = this.to(v); return this; }
  add(a) { return this.set(a, 1); }
  delete(a) { const n = this.ledger.find(a); if (n >= 0) this.data[n] = 0; }
  clear() { this.data.fill(0); }
  *keys() { for (let n = 0; n < this.ledger.size; n++) if (this.data[n]) yield this.ledger.addresses[n]; }
  get size() { let all = 0; for (let n = 0; n < this.ledger.size; n++) if (this.data[n]) all++; return all; }
}

// What a caller must know about a function: most functions share one of a few hundred answers, so each answer is kept once.
const answers = [], numbers = new Map();
export const answer = (n) => answers[n - 1];
export function shared({ reads, writes, open, ruled }) { // -> its number
  const id = `${reads},${writes},${open ? 1 : 0},${ruled ? 1 : 0}`; let n = numbers.get(id);
  if (!n) { n = answers.push(ruled ? { reads, writes, open: true, ruled: true } : { reads, writes, open: !!open }); numbers.set(id, n); } return n;
}

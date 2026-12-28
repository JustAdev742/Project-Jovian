// Large blocks of the program's memory. A tab can only ever ask for more memory, never give some back, so what a program
// returns has to be used again as well as possible: neighbours that are both free become one, and a request takes the
// smallest place it fits in and leaves the rest free.
const PAGE = 65536;
export const whole = (n) => Math.ceil(n / PAGE) * PAGE;

export class Space {
  constructor(more) { // more(size) -> address of new memory, which is always zero
    this.more = more; this.used = new Map(); this.starts = new Map(); this.ends = new Map(); this.sizes = []; this.of = new Map(); this.free = 0; this.held = 0; this.most = 0; this.changes = 0;
  }
  rank(size) { let a = 0, b = this.sizes.length; while (a < b) { const k = (a + b) >> 1; if (this.sizes[k] < size) a = k + 1; else b = k; } return a; }
  put(at, size) {
    this.changes++;
    this.starts.set(at, size); this.ends.set(at + size, at); this.free += size;
    let l = this.of.get(size); if (!l) { this.of.set(size, l = new Set()); this.sizes.splice(this.rank(size), 0, size); } l.add(at);
  }
  pull(at, size) {
    this.starts.delete(at); this.ends.delete(at + size); this.free -= size;
    const l = this.of.get(size); l.delete(at); if (!l.size) { this.of.delete(size); this.sizes.splice(this.rank(size), 1); }
  }
  take(n) { // -> { at, used }: `used` when something else was there before, so that it may have to be cleared
    const size = whole(Math.max(n, 1)), k = this.rank(size); let at, used = false;
    if (k < this.sizes.length) {
      const found = this.sizes[k]; at = this.of.get(found).values().next().value; this.pull(at, found); used = true;
      if (found > size) this.put(at + size, found - size);
    } else at = this.more(size);
    this.changes++; this.used.set(at, size); this.held += size; if (this.held > this.most) this.most = this.held;
    return { at, used };
  }
  has(at) { return this.used.has(at); }
  size(at) { return this.used.get(at) ?? 0; }
  give(at) {
    let size = this.used.get(at); if (size === undefined) return false;
    this.used.delete(at); this.held -= size;
    const after = this.starts.get(at + size); if (after !== undefined) { this.pull(at + size, after); size += after; }
    const before = this.ends.get(at); if (before !== undefined) { const n = this.starts.get(before); this.pull(before, n); at = before; size += n; }
    this.put(at, size); return true;
  }
}

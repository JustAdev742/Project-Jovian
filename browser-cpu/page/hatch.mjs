// Between the worker that runs the program and the one that has the game's files (unpack.mjs, or stream.mjs while the game still arrives).
// Pieces are unpacked into memory that both see, in one of a few places, and copied from there straight to where the program wants
// them: no buffer is made, sent or thrown away. Only one worker has to have the files, which is all that Safari allows, and the program's
// worker never unpacks anything itself. The memory: what unpacking needs (inflate.mjs), a number for each place, then the places.
import { PIECE } from '../pack.mjs';
import { SPARE, TABLES, unpacker } from '../inflate.mjs';

const IN = TABLES, STATE = IN + PIECE + SPARE, MOST = 1024, EACH = PIECE + SPARE, COMES = 0, HERE = 1, ASKED = 2; // a place's number: COMES, ASKED: it comes and a thread wants to hear of it, HERE, or below 0: it went wrong, and so many letters in the place say why
const place = (k) => STATE + MOST * 4 + k * EACH, AHEAD = 6; // AHEAD: of a long part, so many more pieces are asked for while the first ones are copied

// ---- the side of the files. port: where the questions come from. fill(n, size, room, at): brings a piece to that place, now or later
// It only answers when a thread asked for that: while the program's worker sleeps it hears nothing, and hundreds of answers would pile up.
export function serve(port, fill) {
  let room = null; port.onmessage = async ({ data: q }) => {
    if (q.memory) { room = { bytes: new Uint8Array(q.memory.buffer), run: unpacker(q.memory), state: new Int32Array(q.memory.buffer, STATE, MOST) }; return; }
    let done = HERE; try { await fill(q.n, q.size, room, place(q.k)); } catch (e) { const why = new TextEncoder().encode(e.message.slice(0, 300) || 'wrong'); room.bytes.set(why, place(q.k)); done = -why.length; }
    const was = Atomics.exchange(room.state, q.k, done); Atomics.notify(room.state, q.k); if (was === ASKED) port.postMessage({ n: q.n, k: q.k });
  };
}
export function unpack(room, { bytes, raw }, at, size) { // a piece as it is kept, to its place
  room.bytes.set(bytes, raw ? at : IN); if (raw ? bytes.length !== size : room.run(IN, bytes.length, at, size) !== size) throw new Error('the saved copy of the game is damaged');
}

// ---- the program's side. A file is { path, size, first }, with the number of its first piece. A thread that can wait asks with soon(), and read() has the bytes then.
export class Hatch {
  constructor(port, places, { patience = Infinity, noted = () => {} } = {}) { // patience: how long read() waits for a piece. noted(bytes): hears of each piece that is asked for
    const pages = Math.ceil(place(places) / 65536), memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true }); this.bytes = new Uint8Array(memory.buffer); this.state = new Int32Array(memory.buffer, STATE, MOST);
    this.port = port; this.places = places; this.patience = patience; this.noted = noted; this.gone = ''; this.slept = 0; this.used = 0;
    this.at = new Map(); this.held = new Uint8Array(places); this.bells = new Map(); // at: piece -> its place, last the one that was wanted last. held: how many still want what is there. bells: place -> who waits for it
    port.postMessage({ memory });
  }
  get size() { return this.at.size; }
  ring(k) { const b = this.bells.get(k); if (b) { this.bells.delete(k); b.yes(); } }
  heard({ n, k }) { if (this.at.get(n) === k) this.ring(k); } // the other side has filled a place. Not if that was for the piece before
  lost(why) { this.gone = why; for (const b of this.bells.values()) b.yes(); this.bells.clear(); } // the other side is no more
  come(k) { const s = Atomics.load(this.state, k); return s !== COMES && s !== ASKED; }
  ask(f, n, now = false) { // -> the place where the piece is or will be, or -1 when there is none for it. now: then it takes one that somebody still wants, who asks again
    const key = f.first + n; let k = this.at.get(key); if (k !== undefined) { this.at.delete(key); if (this.state[k] >= 0) { this.at.set(key, k); return k; } }
    else if (this.used < this.places) k = this.used++; else for (const all of now ? [false, true] : [false]) if (k === undefined) for (const [old, j] of this.at) if ((all || !this.held[j]) && this.come(j)) { k = j; this.at.delete(old); break; }
    if (k === undefined) return -1; this.ring(k); const size = Math.min(PIECE, f.size - n * PIECE); this.at.set(key, k); Atomics.store(this.state, k, COMES); this.noted(size); this.port.postMessage({ n: key, size, k }); return k;
  }
  take(k, n, from, to, out) { const p = place(k) - n * PIECE; out.set(this.bytes.subarray(p + from, p + to)); } // from, to: in the file
  sleep(k) { // a tab that the device put aside for a while finds its time over the moment it is back, so only the second time counts
    let late = 0; const t = performance.now(); while (!this.come(k)) if (Atomics.wait(this.state, k, this.state[k] === ASKED ? ASKED : COMES, this.patience) === 'timed-out' && late++) { this.gone ||= 'the files of the game don’t answer any more'; break; } this.slept += performance.now() - t;
  }
  wait(k) {
    const s = Atomics.compareExchange(this.state, k, COMES, ASKED); if (s !== COMES && s !== ASKED) return Promise.resolve(); // it came just now
    let b = this.bells.get(k); if (!b) { b = {}; b.all = new Promise((yes) => { b.yes = yes; }); this.bells.set(k, b); } return b.all;
  }

  read(f, from, out) { // -> how many bytes. This worker sleeps until they are here
    const end = Math.min(f.size, from + out.length); if (end <= from) return 0;
    for (let at = from; at < end;) {
      if (this.gone) throw new Error(this.gone); const n = Math.floor(at / PIECE), k = this.ask(f, n, true), to = Math.min(end, (n + 1) * PIECE); if (k < 0) { this.sleep(this.at.values().next().value); continue; } // then all of them are on their way
      this.ahead(k, f, n, end); if (!this.come(k)) this.sleep(k); if (this.gone) throw new Error(this.gone);
      if (this.state[k] < 0) throw new Error(new TextDecoder().decode(this.bytes.slice(place(k), place(k) - this.state[k]))); this.take(k, n, at, to, out.subarray(at - from)); at = to;
    }
    return end - from;
  }
  ahead(k, f, n, end) { this.held[k]++; for (let j = n + 1; j * PIECE < end && j <= n + AHEAD && this.ask(f, j) >= 0;) j++; this.held[k]--; }
  // -> null when read() has it at hand, or a promise: of nothing, and read() has it then. next: what comes after it is worth having, too. Of a
  // long part it is only the beginning, and read() waits for the rest: however much is read at the same time, the places are all the memory
  // it takes. An iPhone's browser closed the tab while hundreds of MB were read in a few seconds, so reading must not need more the more is read.
  soon(f, from, size, next = false) {
    const first = Math.floor(from / PIECE), last = Math.min(Math.floor((from + size - 1) / PIECE), first + (this.places >> 2) - 1), wait = [], held = [];
    for (let n = first; n <= last; n++) { const k = this.ask(f, n); if (k < 0) break; this.held[k]++; held.push(k); if (!this.come(k)) wait.push(this.wait(k)); } // without a place, read() waits for it
    if (next && (last + 1) * PIECE < f.size) this.ask(f, last + 1); const over = () => { for (const k of held) this.held[k]--; return null; }; return wait.length ? Promise.all(wait).then(over) : over();
  }
  async all(f, r) { // one piece after the other into r.out. r.at: how far it is
    const end = r.out.length;
    while (r.at < end) {
      const n = Math.floor(r.at / PIECE), to = Math.min(end, (n + 1) * PIECE), k = this.ask(f, n); if (k >= 0) { this.ahead(k, f, n, end); if (!this.come(k)) { this.held[k]++; await this.wait(k); this.held[k]--; } } if (r.over) return;
      this.read(f, r.at, r.out.subarray(r.at, to)); r.at = to;
    }
  }
  begin(f) { const r = { out: new Uint8Array(f.size), at: 0 }; this.all(f, r).catch(() => {}); return () => { r.over = true; if (r.at < f.size) this.read(f, r.at, r.out.subarray(r.at)); return r.out; }; } // a whole file while something else goes on. What it gives back waits for the rest
}

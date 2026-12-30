// node test/slim.mjs [seed] : a saved copy is made smaller where it lies (page/slim.mjs), and is broken off at every step of it: the tab is closed,
// and of what was written since the last flush some is there, some isn't, and some only in part. Or the disk is full from some moment on.
// Whatever happens, the copy can be read right after that, every byte of it, and the next time goes on and gets to the same end.
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { CHUNK, MOVE, PIECE, Pack, RAW, WORTH, count, empties, last, plan, redo } from '../pack.mjs';
import { part } from '../inflate.mjs';
import { slim } from '../page/slim.mjs';

let seed = +(process.argv[2] ?? 3); const random = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
MOVE.BYTES = 700000; // smaller steps, so that there are more of them to break off
class Closed extends Error {}
let left = Infinity, full = Infinity; // how many more writes there are before the tab is closed, or the disk is full
class File { // what is in it now, and what of that is safely on the disk
  constructor(b = new Uint8Array(0)) { this.now = Uint8Array.from(b); this.safe = this.now.slice(); this.late = []; }
  getSize() { return this.now.length; }
  read(to, { at }) { const p = this.now.subarray(at, at + to.length); to.set(p); return p.length; }
  write(b, { at }) { if (left-- <= 0) { this.late.push([Uint8Array.from(b), at]); throw new Closed(); } if (at + b.length > this.now.length && full-- <= 0) return b.length >> 1; this.late.push([Uint8Array.from(b), at]); this.now = this.with(this.now, b, at); return b.length; }
  with(x, b, at) { if (at + b.length > x.length) { const y = new Uint8Array(at + b.length); y.set(x); x = y; } x.set(b, at); return x; }
  flush() { if (left-- <= 0) throw new Closed(); this.safe = this.now.slice(); this.late = []; }
  truncate(n) { if (left-- <= 0) throw new Closed(); this.now = this.now.slice(0, n); this.safe = this.now.slice(); this.late = []; }
  crash() { let x = this.safe.slice(); for (const [b, at] of this.late) { const k = random(3); if (k) x = this.with(x, k === 1 ? b : b.subarray(0, random(b.length + 1)), at); } this.now = x; this.safe = x.slice(); this.late = []; }
}
const files = []; const add = (path, n, soft) => { const b = new Uint8Array(n); for (let k = 0; k < n; k++) b[k] = soft ? 97 + random(soft) : random(256); files.push({ path, size: n, bytes: b }); };
add('Game/Game.exe', PIECE + 999, 9); add('Game/Paks/one.pak', PIECE * 34 + CHUNK * 2 + 77, 40); add('Game/Paks/two.pak', PIECE * 6, 0); add('Game/none.txt', 0, 1); add('Game/z.txt', 200, 5);
for (const f of files.slice(1, 3)) for (let k = 0; k < 12; k++) { const at = random(f.size - 90000); f.bytes.fill(7, at, at + random(90000)); } // some of it packs well
const runs = (n, any) => { const r = []; for (let k = 0; k < n;) { const m = Math.min(n - k, 1 + random(5)); r.push(any(), m); k += m; } return r; };
const pieces = { piece: PIECE, paks: {} }, chunks = { chunk: CHUNK, paks: {} };
for (const f of files.filter((x) => x.path.endsWith('.pak'))) { const name = f.path.split('/').pop(); pieces.paks[name] = { size: f.size, runs: runs(count(f.size), () => [1, 1, 1, 1, 1, 0, 2][random(7)]) }; chunks.paks[name] = { size: f.size, runs: runs(Math.ceil(f.size / CHUNK), () => [1, 1, 0, 2][random(4)]) }; }
const list = plan(files, { name: 'Test', program: 'Game/Game.exe' }, pieces, 1), bits = empties(list, chunks), of = new Map(files.map((f) => [f.path, f.bytes])), DAMAGED = 0; let some = 0; for (const b of bits) if (b) some++; assert.ok(some > 5);

function copy(mixed) { // as keeper.mjs saves it, or as stream.mjs does: in any order, with a piece that is there twice and one that no match needs
  const all = []; for (const f of list.files) { let n = 0; const w = f.runs && []; for (let k = 0; w && k < f.runs.length; k += 2) for (let j = 0; j < f.runs[k + 1]; j++) w.push(f.runs[k] === 1); for (; n < count(f.size); n++) { const b = of.get(f.path).subarray(n * PIECE, (n + 1) * PIECE), z = zlib.deflateRawSync(b), raw = z.length > b.length * WORTH; all.push(w && !w[n] ? { n: f.first + n, b: new Uint8Array(0), s: 0 } : { n: f.first + n, b: raw ? b : z, s: raw ? b.length + RAW : z.length }); } }
  let log = all; if (mixed) { log = all.filter((x) => x.s); for (let k = log.length - 1; k > 0; k--) { const j = random(k + 1); [log[k], log[j]] = [log[j], log[k]]; } log.splice(4, 0, { ...log[9], b: log[9].b.map((v) => v ^ 1) }); }
  const u32 = (a) => new Uint8Array(Uint32Array.from(a).buffer); return { data: new File(Buffer.concat(log.map((x) => x.b))), sizes: new File(u32(log.map((x) => x.s))), order: mixed ? new File(u32(log.map((x) => x.n))) : null, move: new File() };
}
function look(c, what) { // reads all of it, as the game would after a new start -> how many parts are empty
  const move = last(c.move); if (move) redo(move, c); const pack = new Pack(c.data, c.sizes, c.order, move); let empty = 0;
  for (const f of list.files) for (let n = 0; n < count(f.size); n++) {
    const from = n * PIECE, to = Math.min(f.size, from + PIECE), p = f.first + n; if (!pack.sizes[p]) { assert.ok(f.runs, `${what}: ${f.path} ${n} is there`); continue; }
    const got = part(pack, f, from, to), want = of.get(f.path).slice(from, to); if (Buffer.compare(got, want) === 0) continue; for (let k = 0; bits[p] >> k; k++) if (bits[p] >> k & 1) { want.fill(0, k * CHUNK, (k + 1) * CHUNK); empty++; } assert.ok(Buffer.compare(got, want) === 0, `${what}: ${f.path} ${n}`);
  }
  return empty;
}
const clone = (c) => Object.fromEntries(Object.entries(c).map(([k, f]) => [k, f && new File(f.now)])), size = (c) => c.data.now.length; let broken = 0, filled = 0;
for (const mixed of [false, true]) {
  const first = copy(mixed), name = mixed ? 'in any order' : 'in order'; look(first, name); const good = clone(first), r = await slim(good, list, chunks), parts = look(good, name); assert.ok(r.over && r.packed > 3 && !r.damaged); assert.equal(size(first) - size(good), r.less); assert.ok(r.less > 100000);
  { const old = new Pack(good.data, good.sizes, good.order); for (const f of list.files) for (let n = 0; n < count(f.size); n++) assert.equal(old.starts[f.first + n] + old.sizes[f.first + n] % RAW <= size(good), true); } // an ordinary copy again, without any record
  { const again = clone(good); again.move = new File(); const x = await slim(again, list, chunks); assert.equal(x.less, 0); assert.equal(x.packed, 0); assert.ok(Buffer.compare(again.data.now, good.data.now) === 0); } // nothing is left to do
  left = 1e9; await slim(clone(first), list, chunks); const steps = 1e9 - left; left = Infinity;
  for (let k = 0; k < steps; k++) { // the tab is closed at each of its writes, and now and then once more while it goes on
    const c = clone(first); let at = k, times = 0; for (;;) { left = at; try { const x = await slim(c, list, chunks); assert.ok(x.over); left = Infinity; break; } catch (e) { left = Infinity; if (!(e instanceof Closed)) throw e; for (const f of Object.values(c)) f?.crash(); broken++; if (times < 4 || random(4) === 0) look(c, `${name}, broken off at ${k}`); at = random(3) || times > 6 ? Infinity : random(steps); times++; } }
    assert.equal(look(c, `${name}, broken off at ${k}, then finished`), parts); assert.equal(size(c), size(good));
  }
  for (let k = 0; k < 4; k++) { const c = clone(first); full = k; await assert.rejects(slim(c, list, chunks), { name: 'QuotaExceededError' }).catch((e) => { if (k < 1) throw e; }); full = Infinity; look(c, `${name}, the disk is full`); filled++; await slim(c, list, chunks); assert.equal(look(c, `${name}, and then it isn't`), parts); assert.equal(size(c), size(good)); }
  { let turns = 0; const c = clone(first); for (;;) { let n = 0; const x = await slim(c, list, chunks, () => n++ < 1); look(c, `${name}, stopped`); if (x.over) break; turns++; } assert.ok(turns > 2); assert.equal(size(c), size(good)); assert.equal(look(c, name), parts); } // a few MB at a time
  { // a damaged piece stays what it is, and the others are fine
    const c = clone(first), pack = new Pack(c.data, c.sizes, c.order); let n = 0; while (!(bits[n] && pack.sizes[n] && pack.sizes[n] < RAW)) n++; c.data.now.fill(0xff, pack.starts[n] + 9, pack.starts[n] + 400); const x = await slim(c, list, chunks); assert.equal(x.damaged, 1);
    const after = new Pack(c.data, c.sizes, c.order), f = list.files.findLast((y) => y.first <= n && y.size); assert.throws(() => part(after, f, (n - f.first) * PIECE, (n - f.first) * PIECE + 10), /damaged/); let fine = 0; for (const g of list.files) for (let k = 0; k < count(g.size); k++) if (g.first + k !== n && after.sizes[g.first + k]) { part(after, g, k * PIECE, Math.min(g.size, (k + 1) * PIECE)); fine++; } assert.ok(fine > 15);
  }
  console.log(`${name}: ${size(first)} -> ${size(good)} bytes, broken off at each of ${steps} writes`);
}
console.log(`all right: ${broken} times broken off, ${filled} times a full disk`);

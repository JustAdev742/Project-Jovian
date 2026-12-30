// Makes a saved copy smaller where it lies, without saving it again: what no match needs of its pieces is emptied (see empties() in pack.mjs),
// those are packed again, and all that follows moves forward to close the gap. The pictures the game shows are the same. It runs while
// nobody plays (thin.mjs starts and stops it), can stop after any few MB, and goes on from there the next time, also when the tab was just
// closed. Until a step is safely on the disk the bytes from before it are still there, and the copy can be played at any point in between.
import { MOVE, PIECE, RAW, WORTH, clear, empties, last, mark, moving, place, record, redo, saved } from '../pack.mjs';
import { inflate } from '../inflate.mjs';

const TELL = 250, slurp = async (dir, name) => (await (await dir.getFileHandle(name)).getFile()).text(), breath = () => new Promise((r) => setTimeout(r, 0));
const same = (a, b) => { for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return false; return true; }; // the first a.length of them
const squeeze = async (b) => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());

// files: { data, sizes, order, move }, as the browser gives them to a worker. go() -> whether to go on. say({ at, of, less }): how far it is, in bytes, and how much smaller the copy is so far
export async function slim(files, list, chunks, go = () => true, say = () => {}) {
  const read = (f) => { const b = new Uint8Array(Math.floor(f.getSize() / 4) * 4); f.read(b, { at: 0 }); return new Uint32Array(b.buffer); };
  let r = last(files.move); if (r) redo(r, files); const sizes = read(files.sizes), order = files.order && read(files.order), many = order ? Math.min(order.length, sizes.length) : sizes.length, bits = empties(list, chunks);
  const long = new Uint32Array(list.pieces); for (const f of list.files) for (let k = 0, left = f.size; left > 0; k++, left -= PIECE) long[f.first + k] = Math.min(PIECE, left);
  const latest = new Int32Array(list.pieces).fill(-1); for (let k = 0; k < many; k++) { const n = order ? order[k] : k; if (n < list.pieces && sizes[k]) latest[n] = k; } // in a copy that came in any order a piece can be there twice, and the last one counts
  let turn = r?.turn ?? 0, k = r?.at ?? 0, from = r?.from ?? 0, to = r?.to ?? 0, of = from, told = 0; for (let j = k; j < many; j++) of += sizes[j] % RAW;
  const out = new Uint8Array(PIECE), back = new Uint8Array(PIECE), all = new Uint8Array(MOVE.BYTES), again = new Uint8Array(MOVE.BYTES); let packed = 0, damaged = 0; const bad = () => new Error('the saved copy of the game is damaged');

  // A piece with less in it, or null: it stays as it is. A damaged one does, too: whoever reads it is told.
  const less = async (n, bytes, raw) => {
    const b = out.subarray(0, long[n]); if (raw ? bytes.length !== b.length : inflate(bytes, b) !== b.length) { damaged++; return null; } if (raw) b.set(bytes);
    if (!clear(b, bits[n])) return null; const small = await squeeze(b); if (small.length >= bytes.length || small.length > b.length * WORTH) return null;
    if (inflate(small, back.subarray(0, b.length)) !== b.length || !same(b, back)) return null; packed++; return small; // what the browser packed is looked at before the only other copy goes
  };
  while (k < many) {
    if (!go()) return { over: false, less: from - to, damaged };
    const batch = [], late = performance.now() + 200; let room = 0, next = k, end = from, first = true; // the next few MB, the way they will be
    for (; next < many && batch.length < MOVE.MOST && (first || performance.now() < late); next++) {
      const s = sizes[next], size = s % RAW, n = order ? order[next] : next, still = from === to && !room; first = false; if (size > PIECE) throw bad(); if (room + size > MOVE.BYTES) break; // still: so far everything is where it was
      if (!size) { batch.push(s); continue; } if (n < list.pieces && latest[n] !== next) { batch.push(0); end += size; continue; }
      const has = n < list.pieces && bits[n], part = all.subarray(room, room + size); if ((has || !still) && files.data.read(part, { at: end }) !== size) throw bad(); end += size; const l = has ? await less(n, part, s >= RAW) : null;
      if (!l && still) { to = from = end; k = next + 1; batch.length = 0; continue; }
      if (l) all.set(l, room); batch.push(l ? l.length : s); room += l ? l.length : size;
    }
    if (next > k) {
      const bytes = all.subarray(0, room), fits = to + room <= from; // whether it goes where nothing is needed any more
      if (fits && room) { if (files.data.write(bytes, { at: to }) !== room) throw new DOMException('no room', 'QuotaExceededError'); files.data.flush(); if (files.data.read(again.subarray(0, room), { at: to }) !== room || !same(bytes, again)) throw new Error('the storage gave back something else than was written'); }
      r = { turn: ++turn, at: next, from: end, to: to + room, sizes: Uint32Array.from(batch), bytes: fits ? bytes.subarray(0, 0) : bytes }; record(files.move, r); redo(r, files); k = next; from = end; to += room;
    }
    if (performance.now() - told > TELL) { told = performance.now(); say({ at: from, of, less: from - to }); } await breath();
  }
  const gain = of - to; record(files.move, { turn: ++turn, at: many, from: to, to, sizes: [] }); files.data.truncate(to); files.data.flush(); say({ at: of, of, less: gain }); return { over: true, less: gain, packed, damaged }; // the last record: whatever comes to the copy after this follows right behind
}

if (globalThis.name === 'slim') {
  let on = true; self.onmessage = ({ data }) => { if (data.stop) on = false; };
  void (async () => {
    const all = []; try {
      const s = await saved(); if (!s?.complete) { postMessage({ over: true, less: 0 }); return; } const dir = await place(), { list } = s, text = await (await fetch('./chunks-1.10.json')).text(), id = mark(text), chunks = JSON.parse(text), going = await moving(dir);
      if (!list.level || (!going && (await slurp(dir, 'slim').catch(() => '')) === id)) { postMessage({ over: true, less: 0 }); return; }
      const open = async (n, create = false) => { const f = await (await dir.getFileHandle(n, { create })).createSyncAccessHandle(); all.push(f); return f; }, files = { data: await open('data'), sizes: await open('sizes'), order: await open('order').catch((e) => { if (e.name !== 'NotFoundError') throw e; return null; }), move: await open('move', true) };
      const r = await slim(files, list, chunks, () => on, (m) => postMessage(m)); for (const f of all.splice(0)) f.close();
      if (r.over) { const f = await (await dir.getFileHandle('slim', { create: true })).createSyncAccessHandle(); f.truncate(0); f.write(new TextEncoder().encode(id), { at: 0 }); f.flush(); f.close(); await dir.removeEntry('move'); } postMessage(r);
    } catch (e) { for (const f of all) try { f.close(); } catch { /* closed already */ } postMessage({ over: false, wrong: e.name === 'QuotaExceededError' ? 'room' : e.message, less: 0 }); }
  })();
}

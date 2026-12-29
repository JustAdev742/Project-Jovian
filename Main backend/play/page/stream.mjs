// The game arrives while it is already running. What the program asks for comes first, then what games like it asked for
// next in the past (order-1.10.json: a list of numbers), then the rest. Each piece is kept, so it comes only once, and the
// next time the game starts from here alone. The pieces come from the player's own computer (lend.mjs), or from the copy
// in their own Google Drive (vault.mjs), never from Nova.
//
// The program's side is worker.mjs. It asks in two ways: a thread that can wait gets a message back, and where nothing
// can go on without the bytes, the worker sleeps until they lie in shared memory.
import { PIECE, RAW, Pack, inflate, kept, place, reading, sound, whole } from '../pack.mjs';

const MANY = 40, CALM = 5, SAFE = 8 << 20, LIST = 0xffffffff, HEAD = 12; // MANY, CALM: how many pieces are asked for ahead, and during a match. SAFE: after so many bytes they are safely on the disk
const slurp = async (dir, name) => (await (await dir.getFileHandle(name)).getFile()).text();
let list = null, pack = null, files = null, keeps = null, total = 0, here = 0, end = 0, safe = 0, fresh = [], full = false; // files: { data, sizes, order }; fresh: what isn't written down yet
let many = MANY, group = 1; // how far ahead, and how many at least with one question: more of both where every question takes long
let likely = new Uint32Array(0), next = 0, rest = 0, linked = false, playing = false, told = 0, program = ''; // likely: the order in which the game reads
const asked = new Map(), waits = new Map(), near = new Map(); // piece -> whether it was asked for at once; piece -> who waits; pieces for which there was no room on the disk
const send = (what) => { if (linked) postMessage({ send: what }); }, has = (n) => !!pack.sizes[n];

async function open(text) {
  const l = sound(text, program); if (!l) throw new Error('that isn’t a copy of the game that Nova made'); if (list) { if (JSON.stringify(list) !== JSON.stringify(l)) throw new Error('your computer has another copy of the game now. Reload this page'); return; }
  const dir = await place(true), old = await slurp(dir, 'list').catch(() => ''), mixed = await dir.getFileHandle('order').then(() => true, () => false);
  if (old !== text) for (const n of ['order', 'sizes', 'list', 'data']) await dir.removeEntry(n).catch(() => {});
  const get = async (n) => (await dir.getFileHandle(n, { create: true })).createSyncAccessHandle(), f = { data: await get('data'), sizes: await get('sizes'), order: await get('order') };
  if (old === text && !mixed) { const n = Math.floor(f.sizes.getSize() / 4); f.order.write(new Uint8Array(Uint32Array.from({ length: n }, (_, k) => k).buffer), { at: 0 }); } // a part that came in order, from before
  if (old !== text) { const w = await get('list'); w.write(new TextEncoder().encode(text), { at: 0 }); w.flush(); w.close(); }
  // What is here, up to the last piece that is there as a whole.
  let n = Math.min(Math.floor(f.sizes.getSize() / 4), Math.floor(f.order.getSize() / 4)); const s = new Uint32Array(n), roomy = f.data.getSize(); f.sizes.read(new Uint8Array(s.buffer), { at: 0 });
  for (let k = 0; k < n; k++) { if (end + s[k] % RAW > roomy) { n = k; break; } end += s[k] % RAW; }
  f.sizes.truncate(n * 4); f.order.truncate(n * 4); f.data.truncate(end); safe = end; f.written = n;
  pack = new Pack(f.data, f.sizes, f.order); const sizes = new Uint32Array(l.pieces), starts = new Float64Array(l.pieces + 1); sizes.set(pack.sizes.subarray(0, l.pieces)); starts.set(pack.starts.subarray(0, l.pieces)); pack.sizes = sizes; pack.starts = starts;
  keeps = kept(l);
  total = whole(l); for (let k = 0; k < l.pieces; k++) if (keeps[k] && sizes[k]) here++; files = f; list = l;
  likely = reading(l, await fetch('./order-1.10.json').then((r) => (r.ok ? r.json() : null), () => null));
}

// ---- keeping
function keep() { // what came is written down: first the pieces, then that they are there
  if (!fresh.length || !files) return; files.data.flush(); const at = files.written * 4;
  files.order.write(new Uint8Array(Uint32Array.from(fresh).buffer), { at }); files.order.flush(); files.sizes.write(new Uint8Array(Uint32Array.from(fresh, (n) => pack.sizes[n]).buffer), { at }); files.sizes.flush(); files.written += fresh.length; fresh = []; safe = end;
}
function put(n, bytes, raw) {
  if (!full) try { if (files.data.write(bytes, { at: end }) !== bytes.length) throw new Error('no room'); pack.starts[n] = end; pack.sizes[n] = raw ? bytes.length + RAW : bytes.length; end += bytes.length; fresh.push(n); if (end - safe >= SAFE) keep(); return; } catch { full = true; pack.sizes[n] = 0; postMessage({ full: true }); }
  near.set(n, { bytes, raw }); if (near.size > 300) near.delete(near.keys().next().value); // about 40 MB, and what is gone comes again
}
setInterval(() => { try { keep(); } catch { full = true; } }, 3000);

// ---- asking
function after() { // the piece that is worth having next, or -1
  while (next < likely.length) { const n = likely[next++]; if (keeps[n] && !has(n) && !asked.has(n)) return n; }
  if (full) return -1; // nothing more in stock when there is no place for it
  while (rest < list.pieces) { const n = rest++; if (keeps[n] && !has(n) && !asked.has(n)) return n; } return -1;
}
function fill() {
  if (!linked || !list) return; const most = playing && next >= likely.length ? CALM : many, need = []; if (asked.size > most - Math.min(group, most)) return;
  while (asked.size < most) { const n = after(); if (n < 0) break; asked.set(n, false); need.push(n); } if (need.length) send({ need });
}
const want = (n) => new Promise((yes, no) => {
  const l = waits.get(n); if (l) l.push({ yes, no }); else waits.set(n, [{ yes, no }]);
  if (!linked) { postMessage({ needs: true }); return; } if (!asked.get(n)) { asked.set(n, true); send({ need: [n], first: true }); }
});
function tell(now) { if (!now && performance.now() - told < 300) return; told = performance.now(); const part = total ? here / total : 1; postMessage({ part, ready: next / (likely.length || 1) }); send({ got: part }); }

// ---- what comes over the connection: the list, then pieces, each in parts of "piece, where, how long, bytes"
let coming = null;
async function heard(b) {
  const v = new DataView(b), n = v.getUint32(0, true), at = v.getUint32(4, true), long = v.getUint32(8, true), part = new Uint8Array(b, HEAD), size = n === LIST ? long : long % RAW;
  if (size > (n === LIST ? 4e6 : PIECE) || (n !== LIST && !asked.has(n))) return;
  if (!at) coming = { n, bytes: new Uint8Array(size), got: 0 }; if (coming?.n !== n || coming.got !== at || at + part.length > size) { coming = null; return; }
  coming.bytes.set(part, at); coming.got += part.length; if (coming.got < size) return; const { bytes } = coming; coming = null;
  if (n === LIST) { await open(new TextDecoder().decode(bytes)); linked = true; postMessage({ game: { files: list.files, name: list.name, level: list.level } }); for (const w of waits.keys()) asked.set(w, true); if (waits.size) send({ need: [...waits.keys()], first: true }); tell(true); fill(); if (here >= total) finished(); return; }
  asked.delete(n); if (size && !has(n)) { put(n, bytes, long >= RAW); if (keeps[n] && has(n)) here++; }
  const l = waits.get(n); waits.delete(n); for (const w of l ?? []) w.yes(); tell(); fill(); if (here >= total) finished();
}
let done = false; function finished() { if (done) return; done = true; keep(); tell(true); send({ done: true }); postMessage({ complete: true }); }

// ---- the program's side
const gap = []; // pieces that a match doesn't need, asked for when there was no computer to ask: empty pictures, as in a small copy
async function read({ file, from, to }) {
  const first = file.first + Math.floor(from / PIECE), last = file.first + Math.floor((to - 1) / PIECE), held = new Map();
  await Promise.all(Array.from({ length: Math.max(0, last - first + 1) }, async (_, k) => { const n = first + k; if (has(n)) return; if (!near.has(n) && (keeps[n] || linked)) await want(n); if (near.has(n)) held.set(n, near.get(n)); else if (!has(n)) gap.push(n); }));
  if (!held.size) { const b = pack.read(file, from, to); pack.gaps.length = 0; return b; }
  const out = new Uint8Array(to - from), one = new Uint8Array(PIECE);
  for (let n = first; n <= last; n++) { // some of it is only in memory
    const at = (n - file.first) * PIECE, size = Math.min(PIECE, file.size - at), h = held.get(n), low = Math.max(from, at), high = Math.min(to, at + size);
    if (h) unpacked(h, one.subarray(0, size)); else pack.piece(n, size, one); out.set(one.subarray(low - at, high - at), low - from);
  }
  pack.gaps.length = 0; return out;
}
function unpacked({ bytes, raw }, out) { if (raw) out.set(bytes); else if (inflate(bytes, out) !== out.length) throw new Error('a piece of the game arrived damaged'); }
function serve(port, tray) {
  const cells = new Int32Array(tray, 0, 4), room = new Uint8Array(tray, 16);
  port.onmessage = async ({ data: q }) => {
    let bytes = null, wrong = ''; try { bytes = await read(q); } catch (e) { wrong = e.message; } const gaps = gap.splice(0);
    if (!q.sync) { port.postMessage({ id: q.id, bytes, wrong, gaps }, bytes ? [bytes.buffer] : []); return; }
    if (bytes) room.set(bytes); if (gaps.length) port.postMessage({ gaps }); Atomics.store(cells, 0, bytes ? 1 : 2); Atomics.notify(cells, 0);
  };
}

let row = Promise.resolve(); const failed = (e) => { linked = false; postMessage({ failed: e.name === 'QuotaExceededError' ? 'room' : /access|lock|modif/i.test(`${e.name} ${e.message}`) ? 'the saved game is open in another tab' : e.message }); };
self.onmessage = ({ data: m }) => {
  if (m.port) { serve(m.port, m.tray); return; } if (m.playing !== undefined) { playing = m.playing; return; } if (m.program) { program = m.program; many = m.ahead ?? MANY; group = m.group ?? 1; return; }
  if (m instanceof ArrayBuffer) { row = row.then(() => heard(m)).catch(failed); return; }
  if (m.none) { for (const n of m.none) { asked.delete(n); const l = waits.get(n); waits.delete(n); for (const w of l ?? []) w.yes(); } fill(); return; } // the other side doesn't have these either: they stay empty
  if (m.lost) { linked = false; asked.clear(); coming = null; next = rest = 0; try { keep(); } catch { full = true; } if (waits.size) postMessage({ needs: true }); return; }
  if (m.leave) row = row.then(() => { try { keep(); } catch { /* no room for that either */ } for (const f of files ? [files.data, files.sizes, files.order] : []) try { f.close(); } catch { /* closed already */ } postMessage({ left: true }); });
};

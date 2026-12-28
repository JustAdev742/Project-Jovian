// Carries a small copy of the game from the player's computer to their own phone, as one row of bytes. It goes straight
// over their own network (share.mjs), or through a file. This worker packs it on one side and unpacks it on the other.
//
//   "NOVAGAME", format, length of the list, first piece     8 letters and three numbers of 32 bits
//   the list, the sizes from that piece on, and the pieces  as in pack.mjs
//
// The pieces are already compressed, so nothing is done to them: the ones a phone doesn't need are only left out.
import { PIECE, RAW, VERSION, Pack, count, place, wanted, weight } from '../pack.mjs';

const MARK = new TextEncoder().encode('NOVAGAME'), FORMAT = 1, HEAD = 20, CHUNK = 1 << 20, SAFE = 8 << 20; // SAFE: after so many bytes they are safely on the disk, and count
const sum = async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((n) => n.toString(16).padStart(2, '0')).join('');
const slurp = async (dir, name) => (await (await dir.getFileHandle(name)).getFile()).text();

// ---- giving
let give = null;
async function open(level) {
  const dir = await place(), pack = await Pack.open(), list = JSON.parse(await slurp(dir, 'list')), low = list.level ? Math.min(list.level, level) : 0;
  const small = { ...list, carried: true, ...(low && { level: low }), bytes: list.files.reduce((n, f) => n + weight(f, low), 0) }, sizes = pack.sizes.slice();
  if (sizes.length !== list.pieces) throw new Error('the saved copy isn’t complete');
  for (const f of low ? list.files : []) { const w = wanted(f, low); if (w) for (let k = 0; k < w.length; k++) if (!w[k]) sizes[f.first + k] = 0; }
  const text = JSON.stringify(small); give = { pack, sizes, text }; let total = 0; for (const n of sizes) total += n % RAW;
  postMessage({ opened: { mark: await sum(text), total } });
}
function begin(from) {
  const { sizes, text } = give, list = new TextEncoder().encode(text), rest = new Uint8Array(sizes.slice(from).buffer), b = new Uint8Array(HEAD + list.length + rest.length), v = new DataView(b.buffer);
  b.set(MARK); v.setUint32(8, FORMAT, true); v.setUint32(12, list.length, true); v.setUint32(16, from, true); b.set(list, HEAD); b.set(rest, HEAD + list.length);
  let before = 0; for (let n = 0; n < from; n++) before += sizes[n] % RAW; Object.assign(give, { front: b, at: 0, next: from, before }); more();
}
function more() { // the next part, up to CHUNK
  const { pack, sizes, front } = give;
  if (give.at < front.length) { const b = front.slice(give.at, give.at + CHUNK); give.at += b.length; postMessage({ part: b, data: 0 }, [b.buffer]); return; }
  let n = give.next, all = 0; while (n < sizes.length && all + sizes[n] % RAW <= CHUNK) all += sizes[n++] % RAW;
  if (n === give.next) { postMessage({ end: true }); return; }
  const b = new Uint8Array(all); for (let at = 0, k = give.next; k < n; k++) { const long = sizes[k] % RAW; if (long && pack.data.read(b.subarray(at, at + long), { at: pack.starts[k] }) !== long) throw new Error('the saved copy of the game is damaged'); at += long; }
  give.next = n; if (all) postMessage({ part: b, data: all }, [b.buffer]); else more();
}

// ---- taking
function sound(text, program) { // the list comes from somewhere else, so it is looked at before anything is done with it
  const l = JSON.parse(text), whole = (n) => Number.isSafeInteger(n) && n >= 0; let first = 0;
  if (l.version !== VERSION || l.piece !== PIECE || l.program !== program || typeof l.name !== 'string' || !Array.isArray(l.files) || l.files.length > 5000 || !whole(l.bytes)) return null;
  for (const f of l.files) { if (typeof f.path !== 'string' || /(^|\/)\.\.(\/|$)|[\\:]/.test(f.path) || !whole(f.size) || f.first !== first || (f.runs && (!Array.isArray(f.runs) || !f.runs.every(whole) || !wanted(f, l.level)))) return null; first += count(f.size); }
  return first === l.pieces && first < 1e6 && l.files.some((f) => f.path === program) ? l : null;
}
const FOREIGN = 'That isn’t a copy of the game that Nova made.';
let take = null;
async function hello() { // what is here already, so that carrying goes on from there
  let mark = null, done = 0; try { const dir = await place(); mark = await sum(await slurp(dir, 'list')); done = Math.floor((await (await dir.getFileHandle('sizes')).getFile()).size / 4); } catch { /* nothing */ }
  postMessage({ here: { mark, done } });
}
async function start(front, program) { // -> how much of front was used, or 0: there has to be more of it first
  if (front.length < HEAD) return 0; const v = new DataView(front.buffer, front.byteOffset, front.length); if (MARK.some((c, k) => front[k] !== c) || v.getUint32(8, true) !== FORMAT) throw new Error(FOREIGN);
  const long = v.getUint32(12, true), from = v.getUint32(16, true); if (long > 4e6) throw new Error(FOREIGN); if (front.length < HEAD + long) return 0;
  const text = new TextDecoder().decode(front.slice(HEAD, HEAD + long)); let list = null; try { list = sound(text, program); } catch { /* not a list */ } if (!list || from > list.pieces) throw new Error(FOREIGN);
  const end = HEAD + long + (list.pieces - from) * 4; if (front.length < end) return 0;
  const dir = await place(true), old = await slurp(dir, 'list').catch(() => ''); if (old !== text) for (const n of ['sizes', 'list', 'data']) await dir.removeEntry(n).catch(() => {});
  const file = async (n) => (await dir.getFileHandle(n, { create: true })).createSyncAccessHandle(), data = await file('data'), sizes = await file('sizes'); take = { list, data, sizes };
  const had = Math.min(list.pieces, Math.floor(sizes.getSize() / 4)), all = new Uint32Array(list.pieces); sizes.read(new Uint8Array(all.buffer, 0, had * 4), { at: 0 }); all.set(new Uint32Array(front.slice(HEAD + long, end).buffer), from);
  if (from > had) throw new Error('the copy here has changed. Try again');
  let done = 0, at = 0; const starts = new Float64Array(list.pieces + 1), room = data.getSize(); for (let n = 0; n < list.pieces; n++) { if (all[n] % RAW > PIECE) throw new Error(FOREIGN); starts[n + 1] = starts[n] + all[n] % RAW; }
  while (done < had && starts[done + 1] <= room) done++; at = starts[done]; data.truncate(at); sizes.truncate(done * 4);
  if (old !== text) { const l = await file('list'); l.write(new TextEncoder().encode(text), { at: 0 }); l.flush(); l.close(); }
  Object.assign(take, { all, starts, done, at, kept: done, safe: at, skip: at - starts[from], total: starts[list.pieces] }); return end;
}
function keep() { const { data, sizes, all, done, kept } = take; data.flush(); if (done > kept) sizes.write(new Uint8Array(all.buffer, kept * 4, (done - kept) * 4), { at: kept * 4 }); sizes.flush(); take.kept = done; take.safe = take.at; }
let front = new Uint8Array(0), told = 0;
async function put(b, program) {
  if (!take?.all) { const all = new Uint8Array(front.length + b.length); all.set(front); all.set(b, front.length); front = all; const used = await start(front, program); if (!used) return; b = front.slice(used); front = new Uint8Array(0); }
  const t = take; if (t.skip) { const n = Math.min(t.skip, b.length); t.skip -= n; b = b.subarray(n); }
  if (t.at + b.length > t.total) throw new Error(FOREIGN); if (b.length && t.data.write(b, { at: t.at }) !== b.length) throw new DOMException('no room', 'QuotaExceededError');
  t.at += b.length; while (t.done < t.list.pieces && t.starts[t.done + 1] <= t.at) t.done++; if (t.at - t.safe >= SAFE) keep();
  if (t.done === t.list.pieces) { keep(); shut(); postMessage({ got: t.at, total: t.total }); postMessage({ saved: true }); } else if (performance.now() - told > 200) { told = performance.now(); postMessage({ got: t.at, total: t.total }); }
}
function shut() { for (const f of [take?.data, take?.sizes]) try { f?.close(); } catch { /* closed already */ } }

let row = Promise.resolve(); // one after another, in the order they come
const failed = (e) => { try { if (take?.all) keep(); } catch { /* no room for that either */ } shut(); take = null; postMessage({ failed: e.name === 'QuotaExceededError' ? 'room' : e.message }); };
self.onmessage = ({ data: m }) => {
  row = row.then(async () => {
    if (m.open) await open(m.open.level); else if (m.begin !== undefined) begin(m.begin); else if (m.more) more();
    else if (m.hello) await hello(); else if (m.bytes) await put(new Uint8Array(m.bytes), m.program);
    else if (m.file) { for (let at = 0; at < m.file.size; at += CHUNK) await put(new Uint8Array(await m.file.slice(at, at + CHUNK).arrayBuffer()), m.program); if (take && take.done < take.list.pieces) throw new Error('That file isn’t complete. Copy it to this device again.'); if (!take) throw new Error(FOREIGN); }
    else if (m.leave) { if (take?.all && take.done < take.list.pieces) keep(); shut(); postMessage({ left: true }); }
  }).catch(failed);
};

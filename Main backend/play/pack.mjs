// A game's files, compressed, in the browser's own storage. The player chooses the folder of their own copy once; from then
// on the game starts from here. Nova never has the files. They only leave this device when the
// player says so: to another device of theirs (page/share.mjs), or to their own Google Drive (page/drive.mjs).
//
// A program jumps around in files of gigabytes, so every 256 KB is compressed by itself and can be read alone. Three files:
//   list   what there is, as JSON: { version, piece, name, build, program, files: [{ path, size, first }], pieces, bytes }
//   sizes  for each piece how many bytes it takes up, 32 bits each. The highest bit says: not compressed, it would not get smaller.
//          0: left out, because no match needs it
//   data   the pieces, one after another
//   order  only for a copy that arrives while the game is already running (page/stream.mjs), where the pieces come as they are
//          needed: which piece each size belongs to, 32 bits each. Without this file they are in order, from the first to the last.
//   slim   says that the parts of its pieces that no match needs are empty already, and by which list
//   move   only while a whole copy is being made smaller where it lies (page/slim.mjs), see settle()
// A piece counts from the moment its size is written, so saving can stop at any point and go on from there later.
export const PIECE = 1 << 18, RAW = 0x80000000, WORTH = 0.94; // WORTH: compressed only if it gets at least this small
export const VERSION = 1; const PLACE = 'game';

export const able = () => !!globalThis.navigator?.storage?.getDirectory && 'CompressionStream' in globalThis;
export const place = async (create = false) => (await navigator.storage.getDirectory()).getDirectoryHandle(PLACE, { create });
export const count = (size) => Math.ceil(size / PIECE);

// What a tab cannot use anyway: anti-cheat drivers, films (there is no player for them here), crash files, installers, and
// what Google Drive's own program puts into a folder while it uploads it.
export const NOT_NEEDED = /(^|\/)(EasyAntiCheat|BattlEye|NVaftermath|\.egstore|\.tmp\.drive(up|down)load|_?CommonRedist|Redist|Content\/Movies)\/|\.(dmp|pdb|tmp)$/i;

// Which pieces a match can need is the same for everyone who has this version of the game, so it is a list that comes with
// the layer (page/pieces-1.10.json, made by tools/pick-pieces.mjs): per pak its size and runs of [level, how many pieces].
// level: how much a device keeps. 1: pictures of the world up to 512 dots wide, 2: up to 1024, 3: all that a match can use.
export const SIDES = [0, 512, 1024, Infinity];
export function wanted({ runs, size }, level) { // -> per piece whether it is kept, or null: all of them
  if (!runs || !level) return null; const all = new Uint8Array(count(size)); let n = 0; for (let k = 0; k < runs.length; k += 2) { all.fill(runs[k] && runs[k] <= level ? 1 : 0, n, n + runs[k + 1]); n += runs[k + 1]; }
  return n === all.length ? all : null;
}
export function plan(files, about, pieces = null, level = 0) { // files: [{ path, size }] in any order. pieces: that list
  let first = 0, bytes = 0, all = 0, known = false; const part = (f) => (level && pieces?.piece === PIECE ? pieces.paks[f.path.split('/').pop().replace(/\.sig$/i, '.pak')] : null);
  const nothing = (f) => { const p = part(f); return !!p && !p.runs.some((v, k) => !(k & 1) && v && v <= level); }; // a pak that is only other languages, and its .sig
  const list = files.filter((f) => !NOT_NEEDED.test(f.path) && !nothing(f)).map(({ path, size }) => ({ path, size })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const f of list) {
    const p = /\.pak$/i.test(f.path) ? part(f) : null; if (p?.size === f.size) { f.runs = p.runs; if (!wanted(f, level)) delete f.runs; else known = true; }
    f.first = first; first += count(f.size); all += f.size; bytes += weight(f, level);
  }
  return { version: VERSION, piece: PIECE, ...about, ...(known && { level }), files: list, pieces: first, bytes, all };
}
// A piece is kept for the sake of any small part of it. The rest of it, in steps of 64 KB (which is how the game reads and checks its
// paks), can be empty, and then the piece packs smaller. chunks: page/chunks-1.10.json, like the list of pieces. -> per piece one bit for
// each part that is empty. A piece that would be empty altogether is on its list for a reason that isn't known here, and stays whole.
export const CHUNK = 1 << 16;
// Not in use yet. The list is proven to name nothing but the dots of picture sizes that the device doesn't show (test/parts.mjs), but no
// game has run on such a copy. Until one has played a match, new copies are saved whole, and nothing starts slim.mjs, for what it takes
// out of a copy can't be put back.
export const SLIM = false;
export function empties(list, chunks) {
  const all = new Uint8Array(list.pieces); if (!list.level || chunks?.chunk !== CHUNK) return all;
  for (const f of list.files) {
    const c = f.runs && chunks.paks[f.path.split('/').pop()]; if (c?.size !== f.size) continue; const parts = Math.ceil(f.size / CHUNK), of = PIECE / CHUNK; let n = 0;
    for (let k = 0; k < c.runs.length; k += 2) { const end = Math.min(parts, n + c.runs[k + 1]); if (c.runs[k] && c.runs[k] <= list.level) n = end; else for (; n < end; n++) all[f.first + Math.floor(n / of)] |= 1 << (n % of); }
    for (let p = f.first, left = parts; left > 0; p++, left -= of) if (all[p] === (1 << Math.min(of, left)) - 1) all[p] = 0;
  }
  return all;
}
export const mark = (text) => { let h = 0; for (let k = 0; k < text.length; k++) h = Math.imul(h ^ text.charCodeAt(k), 0x01000193) >>> 0; return `${text.length} ${h.toString(16)}`; }; // which list of empty parts a copy was made with
export function clear(bytes, bits) { let changed = false; for (let k = 0; bits >> k; k++) if (bits >> k & 1) { const part = bytes.subarray(k * CHUNK, (k + 1) * CHUNK); if (part.some(Boolean)) { part.fill(0); changed = true; } } return changed; } // -> whether there was anything in it
// How many bytes of a file's first `most` pieces are kept.
export function weight(f, level, most = Infinity) {
  const w = wanted(f, level); if (!w) return Math.min(f.size, most * PIECE); let sum = 0; for (let n = 0; n < w.length && n < most; n++) if (w[n]) sum += Math.min(PIECE, f.size - n * PIECE); return sum;
}

// How many pieces a copy has when nothing is missing.
export const whole = (list) => list.files.reduce((n, f) => n + (wanted(f, list.level)?.reduce((a, b) => a + b, 0) ?? count(f.size)), 0);

// The order in which a game reads its pieces, from way (page/order-1.10.json, only numbers): what is worth having first.
export function reading(list, way) {
  const first = new Map(list.files.map((x) => [x.path.split('/').pop(), x])), out = [];
  for (let k = 0; k < (way?.runs.length ?? 0); k += 3) { const x = first.get(way.files[way.runs[k]]); if (x) for (let j = 0; j < way.runs[k + 2]; j++) { const m = way.runs[k + 1] + j; if (m < count(x.size)) out.push(x.first + m); } }
  return Uint32Array.from(out);
}
export function kept(list) { const all = new Uint8Array(list.pieces).fill(1); for (const f of list.files) { const w = wanted(f, list.level); if (w) all.set(w, f.first); } return all; } // per piece whether a copy has it

// A list that comes from another device is looked at before anything is done with it.
export function sound(text, program) {
  const l = JSON.parse(text), number = (n) => Number.isSafeInteger(n) && n >= 0; let first = 0;
  if (l.version !== VERSION || l.piece !== PIECE || l.program !== program || typeof l.name !== 'string' || !Array.isArray(l.files) || l.files.length > 5000 || !number(l.bytes)) return null;
  for (const f of l.files) { if (typeof f.path !== 'string' || /(^|\/)\.\.(\/|$)|[\\:]/.test(f.path) || !number(f.size) || f.first !== first || (f.runs && (!Array.isArray(f.runs) || !f.runs.every(number) || !wanted(f, l.level)))) return null; first += count(f.size); }
  return first === l.pieces && first < 1e6 && l.files.some((f) => f.path === program) ? l : null;
}

const numbers = async (dir, name) => { const b = await (await (await dir.getFileHandle(name)).getFile()).arrayBuffer(); return new Uint32Array(b.slice(0, b.byteLength - b.byteLength % 4)); };
export const wipe = async (dir) => { for (const n of ['list', 'order', 'sizes', 'data', 'slim', 'move']) await dir.removeEntry(n).catch(() => {}); }; // the list first: without it, what is left is nothing, wherever this is broken off
// For the page: what is saved here, or null. done: how many pieces of it. mixed: they came in any order.
export async function saved() {
  try {
    const dir = await place(), list = JSON.parse(await (await (await dir.getFileHandle('list')).getFile()).text()); if (list.version !== VERSION || list.piece !== PIECE) return null;
    const room = (await (await dir.getFileHandle('data')).getFile()).size, order = await numbers(dir, 'order').catch(() => null);
    if (order) { const sizes = await numbers(dir, 'sizes'), here = new Set(); for (let k = 0; k < Math.min(order.length, sizes.length); k++) if (sizes[k]) here.add(order[k]); return { list, done: here.size, room, mixed: true, complete: here.size >= whole(list) }; }
    const done = Math.floor((await (await dir.getFileHandle('sizes')).getFile()).size / 4);
    return { list, done, room, complete: done === list.pieces };
  } catch { return null; }
}
export async function remove() { // -> whether nothing is left. A worker that was ended just now holds its files a moment longer (12 ms in Chrome), and until then nothing can be deleted
  const root = await navigator.storage?.getDirectory?.().catch(() => null); if (!root) return true;
  for (let k = 0; k < 40; k++) try { await root.removeEntry(PLACE, { recursive: true }); return true; } catch (e) { if (e.name === 'NotFoundError') return true; await new Promise((r) => setTimeout(r, 50)); }
  return false;
}

// ---- a copy that is being made smaller where it lies (page/slim.mjs). Its pieces move forward in `data`, some of them smaller than before,
// a few MB at a time. The file `move` says how far that is: the entries of `sizes` before `at` are done and end at `to`, the others still
// begin at `from`. It has two places for such a record, used in turns, so that the last one is never written over. A record holds the
// new sizes, and the bytes, too, where they go over something that is still needed. So it doesn't matter when it is broken off: what the
// last whole record says is simply done again.
const HEAD = 48; export const MOVE = { MOST: 4096, BYTES: 4 << 20 }, EACH = HEAD + MOVE.MOST * 4 + MOVE.BYTES; // MOST: entries in one record
const check = (b) => { let h = b.length ^ 0x9e3779b9; const w = new Uint32Array(b.buffer, b.byteOffset, b.length >> 2); for (let k = 0; k < w.length; k++) h = Math.imul((h << 7 | h >>> 25) ^ w[k], 0x9e3779b1); for (let k = w.length * 4; k < b.length; k++) h = Math.imul(h ^ b[k], 0x9e3779b1); return h >>> 0; };
export function record(file, { turn, at, from, to, sizes, bytes = new Uint8Array(0) }) { // writes one down -> its size. Before this returns it is on the disk
  const b = new Uint8Array(HEAD + sizes.length * 4 + bytes.length), v = new DataView(b.buffer); [turn, at, sizes.length, bytes.length].forEach((n, k) => v.setUint32(4 + k * 4, n, true)); v.setFloat64(24, from, true); v.setFloat64(32, to, true);
  b.set(new Uint8Array(Uint32Array.from(sizes).buffer), HEAD); b.set(bytes, HEAD + sizes.length * 4); v.setUint32(0, check(b.subarray(4)), true); if (file.write(b, { at: turn % 2 * EACH }) !== b.length) throw new DOMException('no room', 'QuotaExceededError'); file.flush(); return b.length;
}
export function last(file) { // -> the last whole record, or null
  let best = null; for (const k of [0, 1]) {
    const h = new Uint8Array(HEAD), v = new DataView(h.buffer); if (file.read(h, { at: k * EACH }) !== HEAD) continue; const [turn, at, many, long] = [1, 2, 3, 4].map((n) => v.getUint32(n * 4, true)); if (many > MOVE.MOST || long > MOVE.BYTES || turn % 2 !== k || turn <= (best?.turn ?? 0)) continue;
    const b = new Uint8Array(HEAD + many * 4 + long); if (file.read(b, { at: k * EACH }) !== b.length || check(b.subarray(4)) !== v.getUint32(0, true)) continue;
    best = { turn, at, from: v.getFloat64(24, true), to: v.getFloat64(32, true), sizes: new Uint32Array(b.slice(HEAD, HEAD + many * 4).buffer), bytes: b.subarray(HEAD + many * 4) };
  }
  return best;
}
export function redo({ at, to, sizes, bytes }, files) { // what a record says is done
  if (bytes.length) { if (files.data.write(bytes, { at: to - bytes.length }) !== bytes.length) throw new DOMException('no room', 'QuotaExceededError'); files.data.flush(); }
  files.sizes.write(new Uint8Array(sizes.buffer, sizes.byteOffset, sizes.length * 4), { at: (at - sizes.length) * 4 }); files.sizes.flush();
}
export const moving = async (dir) => dir.getFileHandle('move').then(() => true, () => false);
export async function settle(dir) { // before a copy is opened -> the last record of one that is being made smaller, or null
  if (!(await moving(dir))) return null; const open = async (n) => (await dir.getFileHandle(n)).createSyncAccessHandle(), all = []; let r = null;
  try { for (const n of ['move', 'data', 'sizes']) all.push(await open(n)); const [move, data, sizes] = all; r = last(move); if (r) redo(r, { data, sizes }); } finally { for (const f of all) f.close(); }
  if (!r) await dir.removeEntry('move'); return r; // it was broken off before the first record, and nothing had been moved yet
}

// Finds single pieces, as they lie there: page/hatch.mjs and inflate.mjs unpack them. data and sizes: { read(bytes, { at }), getSize() }, as the browser gives them to a worker.
export class Pack {
  static async open() { // several workers may read at the same time, where the browser lets them
    const dir = await place(), move = await settle(dir), get = async (n) => (await dir.getFileHandle(n)).createSyncAccessHandle({ mode: 'read-only' });
    const sizes = await get('sizes'), order = await get('order').catch(() => null), data = await get('data').catch((e) => { sizes.close(); order?.close(); throw e; }); try { return new Pack(data, sizes, order, move); } finally { sizes.close(); order?.close(); }
  }
  constructor(data, sizes, order = null, move = null) {
    const read = (f) => { const n = Math.floor(f.getSize() / 4), b = new Uint8Array(n * 4); f.read(b, { at: 0 }); return new Uint32Array(b.buffer); };
    this.data = data; this.gaps = []; this.packed = new Uint8Array(PIECE); const s = read(sizes); // gaps: pieces that were asked for although they were left out
    let at = 0; const where = (k) => (k === move?.at ? (at = move.from) : at); if (!order) { this.sizes = s; this.starts = new Float64Array(s.length + 1); for (let k = 0; k < s.length; k++) { this.starts[k] = where(k); at += s[k] % RAW; } this.starts[s.length] = at; return; }
    const which = read(order), n = Math.min(which.length, s.length); let most = 0; for (let k = 0; k < n; k++) most = Math.max(most, which[k] + 1); if (most > 1e6) throw new Error('the saved copy of the game is damaged');
    this.sizes = new Uint32Array(most); this.starts = new Float64Array(most + 1); for (let k = 0; k < n; k++) { where(k); if (s[k]) { this.sizes[which[k]] = s[k]; this.starts[which[k]] = at; } at += s[k] % RAW; }
  }
  part(n, size) { // -> a piece as it lies there: { bytes, raw }, until the next one is read, or null when it was left out
    if (!(n < this.sizes.length)) throw new Error('the saved copy of the game is not complete'); const s = this.sizes[n], bytes = this.packed.subarray(0, s % RAW); if (!s) { this.gaps.push(n); return null; }
    if (s % RAW > PIECE || (s >= RAW && bytes.length !== size) || this.data.read(bytes, { at: this.starts[n] }) !== bytes.length) throw new Error('the saved copy of the game is damaged'); return { bytes, raw: s >= RAW };
  }
}

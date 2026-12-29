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
export async function remove() { try { await (await navigator.storage.getDirectory()).removeEntry(PLACE, { recursive: true }); } catch { /* there was nothing */ } }

// Reads single pieces. data and sizes: { read(bytes, { at }), getSize() }, as the browser gives them to a worker.
export class Pack {
  static async open() { // several workers may read at the same time, where the browser lets them
    const dir = await place(), get = async (n) => (await dir.getFileHandle(n)).createSyncAccessHandle({ mode: 'read-only' });
    const sizes = await get('sizes'), order = await get('order').catch(() => null), data = await get('data').catch((e) => { sizes.close(); order?.close(); throw e; }); try { return new Pack(data, sizes, order); } finally { sizes.close(); order?.close(); }
  }
  constructor(data, sizes, order = null) {
    const read = (f) => { const n = Math.floor(f.getSize() / 4), b = new Uint8Array(n * 4); f.read(b, { at: 0 }); return new Uint32Array(b.buffer); };
    this.data = data; this.gaps = []; this.packed = new Uint8Array(PIECE); const s = read(sizes); // gaps: pieces that were asked for although they were left out
    if (!order) { this.sizes = s; this.starts = new Float64Array(s.length + 1); for (let k = 0; k < s.length; k++) this.starts[k + 1] = this.starts[k] + s[k] % RAW; return; }
    const which = read(order), n = Math.min(which.length, s.length); let most = 0, at = 0; for (let k = 0; k < n; k++) most = Math.max(most, which[k] + 1); if (most > 1e6) throw new Error('the saved copy of the game is damaged');
    this.sizes = new Uint32Array(most); this.starts = new Float64Array(most + 1); for (let k = 0; k < n; k++) { if (s[k]) { this.sizes[which[k]] = s[k]; this.starts[which[k]] = at; } at += s[k] % RAW; }
  }
  piece(n, size, out = new Uint8Array(size)) { // -> its `size` bytes
    if (!(n < this.sizes.length)) throw new Error('the saved copy of the game is not complete');
    if (!this.sizes[n]) { this.gaps.push(n); return out.fill(0, 0, size); }
    const s = this.sizes[n], raw = s >= RAW, length = s % RAW, to = raw ? out.subarray(0, size) : this.packed.subarray(0, length);
    if ((raw && length !== size) || this.data.read(to, { at: this.starts[n] }) !== length || (!raw && inflate(to, out) !== size)) throw new Error('the saved copy of the game is damaged');
    return out;
  }
  read({ first, size }, from, to) { // any part of one file
    const out = new Uint8Array(to - from);
    for (let n = Math.floor(from / PIECE); n * PIECE < to; n++) {
      const at = n * PIECE, all = Math.min(PIECE, size - at), low = Math.max(from, at), high = Math.min(to, at + all);
      if (low === at && high === at + all) this.piece(first + n, all, out.subarray(at - from, at - from + all)); else out.set(this.piece(first + n, all).subarray(low - at, high - at), low - from);
    }
    return out;
  }
}

// ---- unpacking ("deflate", RFC 1951). The browser's own is only there as a promise, and a program that reads a file wants
// the bytes before it goes on. Most codes are found in one step from their first ten bits, the few longer ones bit by bit.
const LENGTH = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258], LENGTH_MORE = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const BACK = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577], BACK_MORE = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15], FAST = 10, MASK = (1 << FAST) - 1;
const codes = (n) => ({ fast: new Uint16Array(1 << FAST), count: new Uint16Array(16), symbols: new Uint16Array(n), next: new Uint16Array(16) });
const words = codes(288), backs = codes(32), short = codes(19), fixedWords = codes(288), fixedBacks = codes(32), lengths = new Uint8Array(320);
function build(c, from, n) { // from the length of each code
  const { fast, count, symbols, next } = c; fast.fill(0); count.fill(0); for (let k = 0; k < n; k++) count[lengths[from + k]]++; count[0] = 0;
  next[1] = 0; for (let k = 1; k < 15; k++) next[k + 1] = next[k] + count[k]; for (let k = 0; k < n; k++) { const l = lengths[from + k]; if (l) symbols[next[l]++] = k; }
  let code = 0, at = 0; for (let l = 1; l <= FAST; l++, code <<= 1) for (let k = count[l]; k; k--, code++, at++) { let r = 0; for (let b = 0; b < l; b++) if (code & (1 << b)) r |= 1 << (l - 1 - b); const e = (symbols[at] << 4) | l; for (; r <= MASK; r += 1 << l) fast[r] = e; }
  return c;
}
lengths.fill(8, 0, 144).fill(9, 144, 256).fill(7, 256, 280).fill(8, 280, 288); build(fixedWords, 0, 288); lengths.fill(5, 0, 30); build(fixedBacks, 0, 30);

export function inflate(b, out) { // -> how many bytes it was, or -1 when this is not such data or does not fit
  let p = 0, hold = 0, have = 0, at = 0, last = 0; const end = out.length;
  const fill = () => { while (have <= 24) { hold |= b[p++] << have; have += 8; } }, bits = (n) => { if (have < n) fill(); const v = hold & ((1 << n) - 1); hold >>>= n; have -= n; return v; };
  const slow = ({ count, symbols }) => { let code = 0, first = 0, k = 0; for (let l = 1; l < 16; l++) { code |= (hold >>> (l - 1)) & 1; const n = count[l]; if (code - n < first) { hold >>>= l; have -= l; return symbols[k + code - first]; } k += n; first = (first + n) << 1; code <<= 1; } return -1; };
  const symbol = (c) => { fill(); const e = c.fast[hold & MASK]; if (!e) return slow(c); hold >>>= e & 15; have -= e & 15; return e >> 4; };
  while (!last) {
    last = bits(1); const kind = bits(2); let w = fixedWords, d = fixedBacks;
    if (kind === 0) {
      p -= have >> 3; hold = have = 0; const n = b[p] | (b[p + 1] << 8); if (n !== (~(b[p + 2] | (b[p + 3] << 8)) & 65535) || p + 4 + n > b.length || at + n > end) return -1; out.set(b.subarray(p + 4, p + 4 + n), at); p += 4 + n; at += n; continue;
    }
    if (kind === 3) return -1;
    if (kind === 2) {
      const n = bits(5) + 257, m = bits(5) + 1, k = bits(4) + 4; lengths.fill(0, 0, 19); for (let j = 0; j < k; j++) lengths[ORDER[j]] = bits(3); build(short, 0, 19);
      for (let j = 0; j < n + m;) { const s = symbol(short); if (s < 0) return -1; if (s < 16) lengths[j++] = s; else { if (s === 16 && !j) return -1; const v = s === 16 ? lengths[j - 1] : 0; let r = s === 16 ? 3 + bits(2) : s === 17 ? 3 + bits(3) : 11 + bits(7); if (j + r > n + m) return -1; while (r--) lengths[j++] = v; } }
      w = build(words, 0, n); d = build(backs, n, m);
    }
    for (;;) {
      const s = symbol(w); if (s < 256) { if (s < 0 || at >= end) return -1; out[at++] = s; continue; } if (s === 256) break; if (s > 285) return -1;
      const n = LENGTH[s - 257] + bits(LENGTH_MORE[s - 257]), q = symbol(d); if (q < 0 || q > 29) return -1; const far = BACK[q] + bits(BACK_MORE[q]); if (far > at || at + n > end) return -1;
      if (far >= n && n > 24) { out.copyWithin(at, at - far, at - far + n); at += n; } else for (const stop = at + n; at < stop; at++) out[at] = out[at - far];
    }
    if (p - (have >> 3) > b.length) return -1; // it went on after its end
  }
  return at;
}

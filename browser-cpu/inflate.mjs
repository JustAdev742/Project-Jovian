// Unpacks the pieces of the saved game ("deflate", RFC 1951), at once and without a new buffer for each. The browser's own way is only there
// as a promise, hands a piece over in several buffers, and is slower than this. The loops are WebAssembly (see forge.mjs).
//
// Codes are looked up by their next 11 bits (distances: 8), the few longer ones with a second look. What a table says, from the lowest bit:
//   8 bits: how many bits it takes, with the extra ones that follow. 4 bits: without them. 16 bits, the highest: the length or the distance.
//   A byte that stands for itself has bit 31. END: the end of a block. MORE: it goes on in a second table, and this is where that one is.
import { forge } from './forge.mjs';
import { PIECE } from './pack.mjs';

const WORDS = 0, BACKS = 0x7000, SHORT = 0xb800, KINDS = 0xc000, LENGTHS = 0xd000, SORTED = 0xd200, COUNT = 0xd500, NEXT = 0xd580, ORDER = 0xd600, MORE = 0x8000, END = 0x4000; // where the tables lie, and the two marks
export const TABLES = 0x10000, SPARE = 64; // the tables take so many bytes from the start of the memory, and unpacking reads and writes up to SPARE past the end
const LOOPS = `
  func build(from, many, kinds, table, bits, most) { // a table from the length of each code. bits: of the first look, most: the longest there may be
    let k, l, code, at, s, e, r, i, sub, step, free = 1, top, to; fill(COUNT, 0, 64); for (k = 0; k < many; k += 1) u32[COUNT + u8[LENGTHS + from + k] * 4] += 1;
    u32[COUNT] = 0; for (l = 1; l <= 15; l += 1) { free = free * 2 - u32[COUNT + l * 4]; if (free < 0) return 1; if (u32[COUNT + l * 4]) top = l; }
    if (free && top && (top > 1 || most == 7)) return 1; // more codes than there can be, or fewer than there have to be. A single one is fine
    u32[NEXT + 4] = 0; for (l = 1; l < 15; l += 1) u32[NEXT + l * 4 + 4] = u32[NEXT + l * 4] + u32[COUNT + l * 4];
    for (k = 0; k < many; k += 1) { l = u8[LENGTHS + from + k]; if (l) { i = u32[NEXT + l * 4]; u16[SORTED + i * 2] = k; u32[NEXT + l * 4] = i + 1; } }
    fill(table, 0, 4 << bits); sub = 1 << bits;
    for (l = 1; l <= 15; l += 1) {
      code = code << 1;
      for (k = u32[COUNT + l * 4]; k; k -= 1) {
        s = u16[SORTED + at * 2]; at += 1; e = u32[kinds + s * 4] + l * 257; r = 0; for (i = 0; i < l; i += 1) r |= ((code >>> i) & 1) << (l - 1 - i); code += 1; // they come with their first bit last
        if (l <= bits) { step = 4 << l; for (i = table + r * 4; i < table + (4 << bits); i += step) u32[i] = e; continue; }
        i = table + (r & ((1 << bits) - 1)) * 4; if (!u32[i]) { u32[i] = (sub << 16) | MORE | bits; fill(table + sub * 4, 0, 4 << (most - bits)); sub += 1 << (most - bits); }
        to = table + (u32[i] >>> 16) * 4; e -= bits * 257; step = 4 << (l - bits); for (i = to + (r >>> bits) * 4; i < to + (4 << (most - bits)); i += step) u32[i] = e;
      }
    }
    return 0;
  }
  func inflate(p, size, at, room) { // -> how many bytes it was, or -1 when this is not such data or does not fit
    long hold; let have, last, kind, n, m, k, s, e, far, d, v, stop = p + size, begin = at, end = at + room; u64[stop] = 0; u64[stop + 8] = 0;
    while (!last) {
      hold |= u64[p] << have; p += (63 - have) >>> 3; have |= 56; last = hold & 1; kind = (hold >>> 1) & 3; hold = hold >>> 3; have -= 3; // now there are at least 56 bits, before it took these
      if (kind == 0) { p -= have >>> 3; hold = 0; have = 0; if (p + 4 > stop) return -1; n = u16[p]; if ((n ^ u16[p + 2]) != 65535 || p + 4 + n > stop || at + n > end) return -1; copy(at, p + 4, n); p += 4 + n; at += n; continue; }
      if (kind == 3) return -1;
      if (kind == 1) { fill(LENGTHS, 8, 144); fill(LENGTHS + 144, 9, 112); fill(LENGTHS + 256, 7, 24); fill(LENGTHS + 280, 8, 8); fill(LENGTHS + 288, 5, 32); n = 288; m = 32; }
      else {
        n = low(hold & 31) + 257; m = low((hold >>> 5) & 31) + 1; k = low((hold >>> 10) & 15) + 4; hold = hold >>> 14; have -= 14; if (n > 286 || m > 30) return -1; fill(LENGTHS, 0, 19);
        for (s = 0; s < k; s += 1) { if (have < 3) { hold |= u64[p] << have; p += (63 - have) >>> 3; have |= 56; } u8[LENGTHS + u8[ORDER + s]] = low(hold) & 7; hold = hold >>> 3; have -= 3; }
        if (build(0, 19, KINDS + 0x600, SHORT, 7, 7)) return -1;
        for (s = 0; s < n + m;) {
          hold |= u64[p] << have; p += (63 - have) >>> 3; have |= 56; e = u32[SHORT + (low(hold) & 127) * 4]; if (!e || p > stop + 8) return -1; hold = hold >>> e; have -= e & 63; e = e >>> 16;
          if (e < 16) { u8[LENGTHS + s] = e; s += 1; continue; } v = 0; if (e == 16) { if (!s) return -1; v = u8[LENGTHS + s - 1]; k = 3 + (low(hold) & 3); d = 2; } else if (e == 17) { k = 3 + (low(hold) & 7); d = 3; } else { k = 11 + (low(hold) & 127); d = 7; }
          hold = hold >>> d; have -= d; if (s + k > n + m) return -1; fill(LENGTHS + s, v, k); s += k;
        }
        if (!u8[LENGTHS + 256]) return -1; // it would never end
      }
      if (build(0, n, KINDS, WORDS, 11, 15) || build(n, m, KINDS + 0x500, BACKS, 8, 15)) return -1;
      while (1) {
        hold |= u64[p] << have; p += (63 - have) >>> 3; have |= 56; if (p > stop + 8) return -1; // it goes on after its end
        e = u32[WORDS + (low(hold) & 2047) * 4];
        if (e < 0) { // up to three bytes that stand for themselves, before it has to look for more bits
          if (at >= end) return -1; u8[at] = e >>> 16; at += 1; hold = hold >>> e; have -= e & 63; e = u32[WORDS + (low(hold) & 2047) * 4];
          if (e < 0) { if (at >= end) return -1; u8[at] = e >>> 16; at += 1; hold = hold >>> e; have -= e & 63; e = u32[WORDS + (low(hold) & 2047) * 4]; if (e < 0) { if (at >= end) return -1; u8[at] = e >>> 16; at += 1; hold = hold >>> e; have -= e & 63; continue; } }
        }
        if (e & (MORE | END)) {
          if (e & MORE) { hold = hold >>> 11; have -= 11; e = u32[WORDS + ((e >>> 16) + (low(hold) & 15)) * 4]; if (e < 0) { if (at >= end) return -1; u8[at] = e >>> 16; at += 1; hold = hold >>> e; have -= e & 63; continue; } }
          if (e & END) { hold = hold >>> e; have -= e & 63; break; }
        }
        n = (e >>> 16) + ((low(hold) & ((1 << e) - 1)) >>> ((e >>> 8) & 15)); if (!n) return -1; hold = hold >>> e; have -= e & 63; // the bits of the code and the extra ones in one go
        hold |= u64[p] << have; p += (63 - have) >>> 3; have |= 56; e = u32[BACKS + (low(hold) & 255) * 4]; if (e & MORE) { hold = hold >>> 8; have -= 8; e = u32[BACKS + ((e >>> 16) + (low(hold) & 127)) * 4]; }
        far = (e >>> 16) + ((low(hold) & ((1 << e) - 1)) >>> ((e >>> 8) & 15)); if (!far || far > at - begin || at + n > end) return -1; hold = hold >>> e; have -= e & 63;
        m = at + n; d = far; if (far < 16) { if (far == 1) { fill(at, u8[at - 1], n); at = m; continue; } while (d < 16) d += far; s = at + d - far; while (at < s) { u8[at] = u8[at - far]; at += 1; } } // what repeats every few bytes repeats after 16 or more, too
        while (at < m) { copy16(at, at - d); at += 16; } at = m;
      }
    }
    return p - (have >>> 3) > stop ? -1 : at - begin;
  }`;
const LENGTH = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258], LENGTH_MORE = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const FAR = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577], FAR_MORE = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

// What unpacks inside this memory: inflate(from, how many bytes, to, how many there is room for).
const made = []; export function unpacker(memory) {
  const shared = !(memory.buffer instanceof ArrayBuffer), code = made[+shared] ??= new WebAssembly.Module(forge(LOOPS, { WORDS, BACKS, SHORT, KINDS, LENGTHS, SORTED, COUNT, NEXT, ORDER, MORE, END, memory: { min: 2, max: shared ? 65536 : 0, shared } }));
  const v = new DataView(memory.buffer), set = (at, n) => v.setUint32(KINDS + at * 4, n >>> 0, true); for (let k = 0; k < 256; k++) set(k, 0x80000000 + k * 65536); set(256, END); LENGTH.forEach((n, k) => set(257 + k, n * 65536 + LENGTH_MORE[k])); FAR.forEach((n, k) => set(0x140 + k, n * 65536 + FAR_MORE[k])); for (let k = 0; k < 19; k++) set(0x180 + k, k * 65536);
  new Uint8Array(memory.buffer, ORDER, 19).set([16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]); return new WebAssembly.Instance(code, { m: { memory } }).exports.inflate;
}

// For who has the bytes somewhere else: they are copied in and out.
let own = null, run = null;
export function inflate(bytes, out) { // -> how many bytes it was, or -1
  own ??= new WebAssembly.Memory({ initial: 10 }); run ??= unpacker(own); const to = TABLES + bytes.length + SPARE, all = to + out.length + SPARE, lacks = Math.ceil((all - own.buffer.byteLength) / 65536); if (lacks > 0) own.grow(lacks);
  const m = new Uint8Array(own.buffer); m.set(bytes, TABLES); const n = run(TABLES, bytes.length, to, out.length); if (n > 0) out.set(m.subarray(to, to + n)); return n;
}
export function part(pack, { first, size }, from, to) { // any part of one file of a saved copy (pack.mjs), for who needs only a little: the program gets its files through page/hatch.mjs
  const out = new Uint8Array(to - from), one = new Uint8Array(PIECE);
  for (let n = Math.floor(from / PIECE); n * PIECE < to; n++) {
    const at = n * PIECE, all = Math.min(PIECE, size - at), p = pack.part(first + n, all); if (!p) one.fill(0); else if (p.raw) one.set(p.bytes); else if (inflate(p.bytes, one.subarray(0, all)) !== all) throw new Error('the saved copy of the game is damaged');
    out.set(one.subarray(Math.max(0, from - at), Math.min(all, to - at)), Math.max(0, at - from));
  }
  return out;
}

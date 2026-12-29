// A QR code for a short text (ISO/IEC 18004: bytes, error correction M, up to 213 of them), so that a phone's camera can
// open what this computer shows. qr(text) -> rows of true (dark) and false. drawn(text) -> the same as the path of an SVG.
const FIX = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26], BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5]; // for versions 1 to 10: repair bytes in a block, and how many blocks
const EXP = new Uint8Array(510), LOG = new Uint8Array(256); for (let k = 0, x = 1; k < 255; k++) { EXP[k] = EXP[k + 255] = x; LOG[x] = k; x = (x << 1) ^ (x > 127 ? 0x11d : 0); }
const times = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function room(v) { // bits that a code of this version has for data and repair
  let n = (16 * v + 128) * v + 64; if (v > 1) { const a = Math.floor(v / 7) + 2; n -= (25 * a - 10) * a - 55; if (v > 6) n -= 36; } return n;
}
function repair(data, n) { // what a reader needs to put a damaged block right again
  const by = new Uint8Array(n); by[n - 1] = 1; // the polynomial with the roots 1, 2, 4, …
  for (let k = 0, root = 1; k < n; k++, root = times(root, 2)) for (let j = 0; j < n; j++) by[j] = times(by[j], root) ^ (by[j + 1] ?? 0);
  const left = new Uint8Array(n); for (const b of data) { const f = b ^ left[0]; left.copyWithin(0, 1); left[n - 1] = 0; for (let j = 0; j < n; j++) left[j] ^= times(by[j], f); } return left;
}
function bytes(text) { // -> the version, and everything the code holds, in the order in which it is drawn
  const said = new TextEncoder().encode(text); let v = 1; const fits = () => (room(v) >> 3) - FIX[v - 1] * BLOCKS[v - 1];
  while (v <= 10 && said.length + (v > 9 ? 3 : 2) > fits()) v++; if (v > 10) throw new Error('too long for a QR code');
  const bits = [], put = (x, n) => { for (let k = n - 1; k >= 0; k--) bits.push((x >> k) & 1); };
  put(4, 4); put(said.length, v > 9 ? 16 : 8); for (const b of said) put(b, 8); put(0, Math.min(4, fits() * 8 - bits.length)); while (bits.length % 8) bits.push(0);
  const data = []; for (let k = 0; k < bits.length; k += 8) data.push(parseInt(bits.slice(k, k + 8).join(''), 2)); for (let pad = 0xec; data.length < fits(); pad ^= 0xec ^ 0x11) data.push(pad);
  const many = BLOCKS[v - 1], fix = FIX[v - 1], all = room(v) >> 3, short = Math.floor(all / many) - fix, long = all % many, parts = [], fixes = [];
  for (let k = 0, at = 0; k < many; k++) { const n = short + (k >= many - long ? 1 : 0), part = data.slice(at, at + n); at += n; parts.push(part); fixes.push(repair(part, fix)); }
  const out = []; for (let k = 0; k <= short; k++) for (const p of parts) if (k < p.length) out.push(p[k]); for (let k = 0; k < fix; k++) for (const f of fixes) out.push(f[k]);
  return [v, out];
}

const MASKS = [(x, y) => (x + y) % 2, (x, y) => y % 2, (x) => x % 3, (x, y) => (x + y) % 3, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2, (x, y) => ((x * y) % 2) + ((x * y) % 3), (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2];
export function qr(text) {
  const [v, all] = bytes(text), n = v * 4 + 17, dark = Array.from({ length: n }, () => Array(n).fill(false)), fixed = Array.from({ length: n }, () => Array(n).fill(false));
  const set = (x, y, on) => { dark[y][x] = !!on; fixed[y][x] = true; };
  for (let k = 0; k < n; k++) { set(6, k, k % 2 === 0); set(k, 6, k % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) for (let y = -4; y < 5; y++) for (let x = -4; x < 5; x++) { const d = Math.max(Math.abs(x), Math.abs(y)); if (dark[cy + y]?.[cx + x] !== undefined) set(cx + x, cy + y, d !== 2 && d !== 4); } // the three corners
  const a = v > 1 ? Math.floor(v / 7) + 2 : 0, step = Math.ceil((v * 4 + 4) / (a * 2 - 2)) * 2, at = a ? [6, ...Array.from({ length: a - 1 }, (_, k) => n - 7 - (a - 2 - k) * step)] : [];
  for (const [i, cy] of at.entries()) for (const [j, cx] of at.entries()) if (!((!i && !j) || (!i && j === a - 1) || (i === a - 1 && !j))) for (let y = -2; y < 3; y++) for (let x = -2; x < 3; x++) set(cx + x, cy + y, Math.max(Math.abs(x), Math.abs(y)) !== 1);
  if (v > 6) { let r = v; for (let k = 0; k < 12; k++) r = (r << 1) ^ ((r >> 11) * 0x1f25); const b = (v << 12) | r; for (let k = 0; k < 18; k++) { const p = n - 11 + (k % 3), q = Math.floor(k / 3), on = (b >> k) & 1; set(p, q, on); set(q, p, on); } }
  const kind = (mask) => { // which mask it has, twice, and the one module that is always dark
    let r = mask; for (let k = 0; k < 10; k++) r = (r << 1) ^ ((r >> 9) * 0x537); const b = ((mask << 10) | r) ^ 0x5412, bit = (k) => (b >> k) & 1; // the two bits before the mask say M: 00
    for (let k = 0; k < 6; k++) set(8, k, bit(k)); set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8)); for (let k = 9; k < 15; k++) set(14 - k, 8, bit(k));
    for (let k = 0; k < 8; k++) set(n - 1 - k, 8, bit(k)); for (let k = 8; k < 15; k++) set(8, n - 15 + k, bit(k)); set(8, n - 8, 1);
  };
  kind(0); let k = 0;
  for (let right = n - 1; right > 0; right -= 2) { if (right === 6) right = 5; for (let row = 0; row < n; row++) for (const x of [right, right - 1]) { const y = ((right + 1) & 2) === 0 ? n - 1 - row : row; if (!fixed[y][x] && k < all.length * 8) { dark[y][x] = !!((all[k >> 3] >> (7 - (k & 7))) & 1); k++; } } }
  const flip = (m) => { for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!fixed[y][x] && !MASKS[m](x, y)) dark[y][x] = !dark[y][x]; };
  let best = 0, least = Infinity; for (let m = 0; m < 8; m++) { kind(m); flip(m); const w = hard(dark, n); flip(m); if (w < least) { least = w; best = m; } } // the mask that is easiest to read
  kind(best); flip(best); return dark;
}
function hard(d, n) { // how hard a code is to read: long runs, blocks, what looks like a corner, and too much of one kind
  let w = 0, sum = 0; const line = (get) => { let run = 1, s = get(0) ? '1' : '0'; for (let k = 1; k <= n; k++) { if (k < n) s += get(k) ? '1' : '0'; if (k < n && get(k) === get(k - 1)) run++; else { if (run > 4) w += run - 2; run = 1; } } for (const p of ['10111010000', '00001011101']) for (let at = s.indexOf(p); at >= 0; at = s.indexOf(p, at + 1)) w += 40; };
  for (let k = 0; k < n; k++) { line((x) => d[k][x]); line((y) => d[y][k]); for (let x = 0; x < n; x++) { sum += d[k][x]; if (k && x && d[k][x] === d[k - 1][x] && d[k][x] === d[k][x - 1] && d[k][x] === d[k - 1][x - 1]) w += 3; } }
  return w + Math.floor(Math.abs(sum * 20 - n * n * 10) / (n * n)) * 10;
}
export function drawn(text) { // with the empty edge that a camera needs. -> { size, path }
  const d = qr(text); return { size: d.length + 8, path: d.map((row, y) => row.map((on, x) => (on ? `M${x + 4} ${y + 4}h1v1h-1z` : '')).join('')).join('') };
}

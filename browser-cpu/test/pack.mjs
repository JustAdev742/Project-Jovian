// node test/pack.mjs : the saved copy of a game gives back exactly what went in, and says so when it is damaged.
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { inflate, part } from '../inflate.mjs';
import { Pack, PIECE, RAW, WORTH, count, plan } from '../pack.mjs';

let seed = 7; const random = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
const kinds = [
  (n) => new Uint8Array(n), (n) => Uint8Array.from({ length: n }, () => random(256)), (n) => Uint8Array.from({ length: n }, () => 97 + random(4)),
  (n) => { const w = Array.from({ length: 300 }, () => Array.from({ length: 2 + random(9) }, () => 97 + random(26))), b = new Uint8Array(n); for (let at = 0; at < n;) for (const c of w[Math.min(random(300), random(300))]) if (at < n) b[at++] = c; return b; },
  (n) => { const b = new Uint8Array(n); for (let k = 0; k < n; k++) b[k] = k < 40000 ? random(256) : random(50) ? b[k - 32000 - random(700)] : random(256); return b; }, // far back
];
for (const make of kinds) for (const n of [0, 1, 2, 300, 70000]) for (const options of [{ level: 1 }, { level: 6 }, { level: 9 }, { strategy: zlib.constants.Z_FIXED }, { strategy: zlib.constants.Z_HUFFMAN_ONLY }, { level: 0 }]) {
  const b = make(n), out = new Uint8Array(n); assert.equal(inflate(zlib.deflateRawSync(b, options), out), n); assert.ok(Buffer.from(out).equals(b));
}
{ // what is not whole, or does not fit, is noticed
  const b = kinds[3](5000), z = zlib.deflateRawSync(b); assert.equal(inflate(z, new Uint8Array(4999)), -1); assert.equal(inflate(z.subarray(0, z.length >> 1), new Uint8Array(5000)), -1); assert.equal(inflate(Uint8Array.of(7), new Uint8Array(10)), -1);
}
{ // however damaged it is: it either says so, or gives what zlib gives, and never writes past the end
  let same = 0, refused = 0; for (let k = 0; k < 4000; k++) {
    const b = kinds[k % kinds.length](1 + random(3000)), z = Uint8Array.from(zlib.deflateRawSync(b, k % 3 ? { level: 1 + random(9) } : { strategy: zlib.constants.Z_FIXED })); for (let j = random(3); j >= 0; j--) z[random(z.length)] ^= 1 << random(8);
    const out = new Uint8Array(b.length), n = inflate(z, out); let right = null; try { right = zlib.inflateRawSync(z, { maxOutputLength: b.length }); } catch { /* zlib refuses it, too, or it is too long */ }
    if (right) { assert.equal(n, right.length); assert.ok(right.equals(out.subarray(0, n))); same++; } else { assert.equal(n, -1); refused++; }
  }
  assert.ok(same > 100 && refused > 1000);
}
const files = [['b/two.pak', kinds[3](PIECE * 2 + 1234)], ['a/one.exe', kinds[1](PIECE + 5)], ['c/none', kinds[0](0)], ['b/exact', kinds[2](PIECE)], ['x/Content/Movies/film.mp4', kinds[0](10)], ['crash.dmp', kinds[0](10)], ['.tmp.driveupload/12', kinds[0](10)], ['1.10/.tmp.drivedownload/3', kinds[0](10)]];
const list = plan(files.map(([path, b]) => ({ path, size: b.length })), { name: 'Test' }), sizes = [], data = [];
assert.deepEqual(list.files.map((f) => [f.path, f.first]), [['a/one.exe', 0], ['b/exact', 2], ['b/two.pak', 3], ['c/none', 6]]); assert.equal(list.pieces, 6);
for (const f of list.files) for (let k = 0; k < count(f.size); k++) { const b = files.find(([p]) => p === f.path)[1].subarray(k * PIECE, (k + 1) * PIECE), z = zlib.deflateRawSync(b), raw = z.length > b.length * WORTH; data.push(raw ? b : z); sizes.push(raw ? b.length + RAW : z.length); }
assert.ok(sizes[0] >= RAW && sizes[3] < RAW);
const file = (b) => ({ getSize: () => b.length, read: (to, { at }) => { const part = b.subarray(at, at + to.length); to.set(part); return part.length; } });
const all = Buffer.concat(data), one = Buffer.from(Uint32Array.from(sizes).buffer), pack = new Pack(file(all), file(one));
for (const f of list.files) for (const [from, to] of [[0, f.size], [1, Math.min(f.size, 100)], [Math.max(0, f.size - 50), f.size], [Math.min(f.size, PIECE - 3), Math.min(f.size, PIECE + 3)]]) if (to >= from) assert.ok(Buffer.from(part(pack, f, from, to)).equals(files.find(([p]) => p === f.path)[1].subarray(from, to)), `${f.path} ${from} ${to}`);
assert.throws(() => new Pack(file(all.subarray(0, 100)), file(one)).part(3, PIECE), /damaged/); assert.throws(() => pack.part(6, 1), /not complete/);
{ const b = kinds[3](PIECE), z = zlib.deflateRawSync(b), out = new Uint8Array(PIECE); let t = 0; for (let k = 0; k < 40; k++) { const from = performance.now(); inflate(z, out); if (k >= 20) t += performance.now() - from; } console.log(`all the same; ${Math.round(20 * PIECE / 2 ** 20 / t * 1000)} MB of text a second`); }

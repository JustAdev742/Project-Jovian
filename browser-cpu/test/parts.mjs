// node --max-old-space-size=900 test/parts.mjs <folder of the paks of 1.10> : the parts that a small copy leaves empty (page/chunks-1.10.json)
// are nothing but the dots of pictures in sizes that the device doesn't show. It goes through every entry in the index of every pak. How a
// pak and a picture are read is written here a second time, so that a mistake in tools/pick-pieces.mjs, which makes the list, is no excuse.
import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path'; import { execFileSync } from 'node:child_process';
import { CHUNK, PIECE, SIDES, empties, plan, wanted } from '../pack.mjs';

const dir = process.argv[2]; if (!dir) { console.error('NOT RUN: it needs the folder of the paks'); process.exit(2); }
const here = import.meta.dirname, file = (f) => fs.readFileSync(path.join(here, f), 'utf8'), pieces = JSON.parse(file('../page/pieces-1.10.json')), chunks = JSON.parse(file('../page/chunks-1.10.json')), read = JSON.parse(file('../../tools/read-1.10.json'));
{ // the list is what the tool makes, each time
  const make = () => execFileSync(process.execPath, ['--max-old-space-size=800', path.join(here, '../../tools/pick-pieces.mjs'), dir, '--parts', path.join(here, '../page/pieces-1.10.json'), path.join(here, '../../tools/read-1.10.json')], { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] });
  for (let k = 0; k < 2; k++) assert.ok(make() === file('../page/chunks-1.10.json').replaceAll('\r', ''), 'the list is not what tools/pick-pieces.mjs makes of the paks');
}
const shown = new Set([.../WORLD = \[([^\]]+)\]/.exec(file('../page/index.html'))[1].matchAll(/'(\w+)'/g)].map((m) => `TEXTUREGROUP_${m[1]}`)); assert.ok(shown.size > 10); // the groups of pictures that the page really tells the game to show smaller

const HEAD = 53, paks = fs.readdirSync(dir).filter((f) => f.endsWith('.pak')).sort().map((name) => {
  const fd = fs.openSync(path.join(dir, name)), { size } = fs.fstatSync(fd), get = (at, n) => { const b = Buffer.alloc(n); assert.equal(fs.readSync(fd, b, 0, n, at), n); return b; };
  const foot = get(size - 44, 44); assert.equal(foot.readUInt32LE(0), 0x5a6f12e1); assert.equal(foot.readUInt32LE(4), 4); const index = Number(foot.readBigUInt64LE(8)), b = get(index, Number(foot.readBigUInt64LE(16))); let p = 0;
  const words = () => { const n = b.readInt32LE(p); p += 4; const s = n < 0 ? b.toString('utf16le', p, p - 2 * n - 2) : b.toString('latin1', p, p + n - 1); p += Math.abs(n) * (n < 0 ? 2 : 1); return s; }; words(); const all = Array(b.readUInt32LE(p)); p += 4;
  for (let k = 0; k < all.length; k++) { const s = words(), e = { name: s, at: Number(b.readBigUInt64LE(p)), long: Number(b.readBigUInt64LE(p + 8)), plain: Number(b.readBigUInt64LE(p + 16)), way: b.readUInt32LE(p + 24), secret: 0 }; p += 48; if (e.way) p += 4 + 16 * b.readUInt32LE(p); e.secret = b[p]; p += 5; all[k] = e; }
  assert.equal(p, b.length, 'every byte of the index is understood'); all.sort((x, y) => x.at - y.at); let end = 0; for (const e of all) { assert.ok(e.at >= end); end = e.at + HEAD + e.long; } assert.ok(end <= index); return { name, size, index, get, all, by: new Map(all.map((e) => [e.name, e])) };
});

const known = new Map(); // a picture -> its sizes: { from, to, side } in the .ubulk, or why it isn't one that can be shown smaller
function picture(q, u) {
  const key = `${q.name} ${u.name}`; if (known.has(key)) return known.get(key); const look = () => {
    const name = u.name.slice(0, -6), x = q.by.get(name + '.uexp'), a = q.by.get(name + '.uasset'); if (!u.name.endsWith('.ubulk')) return 'not the dots of a picture'; if (!x || !a) return 'nothing says what it is'; if ([u, x, a].some((e) => e.way || e.secret || e.long !== e.plain)) return 'packed';
    const head = q.get(a.at + HEAD, a.long); if (head.readUInt32LE(0) !== 0x9e2a83c1) return 'no asset'; const all = head.toString('latin1'), groups = [...all.matchAll(/TEXTUREGROUP_\w+/g)].map((m) => m[0]); if (!/Texture2D\0/.test(all)) return 'no picture'; for (const g of groups) if (!shown.has(g)) return `shown in full: ${g}`;
    const t = q.get(x.at + HEAD, x.long), rows = []; // a row: flags, bytes, bytes, where (64 bits), width, height
    for (let p = 0; p + 28 <= t.length; p++) { const n = t.readInt32LE(p + 4), w = t.readInt32LE(p + 20), h = t.readInt32LE(p + 24); if (n < 1 || n !== t.readInt32LE(p + 8) || !(t[p] & 1) || t.readUInt32LE(p) > 0xffff || w < 1 || h < 1 || w > 8192 || h > 8192) continue; if (t[p] & 2) return 'packed sizes'; const blocks = Math.ceil(w / 4) * Math.ceil(h / 4); if (n !== blocks * 8 && n !== blocks * 16 && ![1, 2, 4, 8].includes(n / w / h)) return 'an unknown kind of dots'; rows.push({ from: Number(t.readBigInt64LE(p + 12)), n, side: Math.max(w, h) }); p += 27; }
    if (!rows.length) return 'no sizes'; rows.sort((x, y) => x.from - y.from); let at = rows[0].from; const zero = at; for (const r of rows) { if (r.from !== at) return 'a hole between its sizes'; at += r.n; r.to = at - zero; r.from -= zero; } return at - zero === u.long ? rows : 'its sizes are not all of it';
  }, r = look(); known.set(key, r); return r;
}

// What is wrong with a list, at a level. It asks empties(), as the copy does.
function look(list, level, most = Infinity) {
  const wrong = [], l = plan([...paks.map((q) => ({ path: `G/${q.name}`, size: q.size })), { path: 'G/a.exe', size: 5 }], { name: '', program: 'G/a.exe' }, pieces, level), bits = empties(l, list), n = { entries: 0, untouched: 0, pictures: 0, parts: 0, pieces: 0 };
  for (const f of l.files) {
    const q = paks.find((q) => f.path === `G/${q.name}`), w = q && wanted(f, level); if (!q) { assert.equal(bits[f.first], 0); continue; } const was = []; { const { runs } = read.paks[q.name]; for (let k = 0; k < runs.length; k += 2) for (let j = 0; j < runs[k + 1]; j++) was.push(runs[k]); }
    const empty = []; for (let p = 0; p < w.length; p++) { const v = bits[f.first + p]; if (!v || !w[p]) continue; n.pieces++; if (was[p]) wrong.push(`${q.name}: a match read piece ${p}`); for (let k = 0; k < 4; k++) if (v >> k & 1) empty.push(p * PIECE + k * CHUNK); }
    n.parts += empty.length; let k = 0; for (const at of empty) if (at + CHUNK > q.index) wrong.push(`${q.name}: the index`);
    let inside = 0; for (const e of q.all) { // every entry there is
      const from = e.at, to = from + HEAD + e.long; n.entries++; while (k < empty.length && empty[k] + CHUNK <= from) k++; let j = k, hit = false; for (; j < empty.length && empty[j] < to; j++) {
        hit = true; const a = empty[j] - from - HEAD, z = a + CHUNK, r = picture(q, e); inside += Math.min(to, empty[j] + CHUNK) - Math.max(from, empty[j]); if (typeof r === 'string') wrong.push(`${q.name}: ${r}`); else if (a < 0 || z > e.long) wrong.push(`${q.name}: more than the dots of one picture`); else if (r.some((s) => s.from < z && s.to > a && s.side <= SIDES[level])) wrong.push(`${q.name}: a size that is shown`); if (wrong.length > most) return { wrong, n };
      }
      if (hit) n.pictures++; else n.untouched++;
    }
    if (inside !== empty.length * CHUNK) wrong.push(`${q.name}: something that no entry has`);
  }
  return { wrong, n };
}
for (const level of [1, 2, 3]) {
  const { wrong, n } = look(chunks, level); assert.deepEqual([...new Set(wrong)], []); assert.equal(n.entries, paks.reduce((s, q) => s + q.all.length, 0)); assert.equal(n.untouched + n.pictures, n.entries); if (level === 3) assert.equal(n.parts, 0);
  console.log(`level ${level}: of ${n.entries} entries ${n.untouched} have no empty part, and ${n.pictures} pictures lack only dots of sizes over ${SIDES[level]} (${n.parts} parts in ${n.pieces} pieces)`);
}
// Would it notice? Lists that are wrong in one place, or everywhere.
const change = (f) => { const c = structuredClone(chunks); for (const [name, p] of Object.entries(c.paks)) { const all = []; for (let k = 0; k < p.runs.length; k += 2) for (let j = 0; j < p.runs[k + 1]; j++) all.push(p.runs[k]); f(all, paks.find((q) => q.name === name)); p.runs = []; for (const v of all) if (p.runs.at(-2) === v) p.runs[p.runs.length - 1]++; else p.runs.push(v, 1); } return c; };
const one = (find) => { let done = false; return change((all, q) => { if (done) return; const kept = []; { const { runs } = pieces.paks[q.name]; for (let k = 0; k < runs.length; k += 2) for (let j = 0; j < runs[k + 1]; j++) kept.push(runs[k]); } const e = q.all.find((e) => kept[Math.floor(e.at / PIECE)] === 1 && find(e, q)); if (e) { all[Math.floor(e.at / CHUNK)] = 3; done = true; } }); };
const cases = { 'one part too early': change((all) => { all.shift(); all.push(1); }), 'one part too late': change((all) => { all.unshift(1); all.pop(); }), 'the start of an asset': one((e) => e.name.endsWith('.uasset')), 'the start of a picture': one((e, q) => e.name.endsWith('.ubulk') && Array.isArray(picture(q, e))), 'something that is no asset': one((e) => !/\.(uasset|umap|uexp|ubulk|ufont)$/.test(e.name)), 'the index': change((all, q) => { all[Math.floor(q.index / CHUNK) + 1] = 3; }), 'a piece that was read': change((all, q) => { const { runs } = read.paks[q.name]; let n = 0; for (let k = 0; k < runs.length; k += 2) { if (runs[k]) all[n * 4] = 3; n += runs[k + 1]; } }) };
for (const [what, list] of Object.entries(cases)) { const { wrong } = look(list, 1, 50); assert.ok(wrong.length, `not noticed: ${what}`); }
console.log(`all right. It notices ${Object.keys(cases).length} kinds of wrong lists`);

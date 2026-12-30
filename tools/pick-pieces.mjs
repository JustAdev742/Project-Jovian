// Works out which parts of a game's pak files a Battle Royale match can need, so that a phone keeps only those of the
// player's own copy. The result is a list of numbers, with nothing of the game in it.
//
//   node tools/pick-pieces.mjs <folder of the paks> [seen.json ...] > browser-cpu/page/pieces-1.10.json
//
// How: everything under Athena, all files that aren't assets, and the assets of `seen` are wanted. Each asset names the
// others it uses, and those are wanted too, and so on. Of a picture of the world only the sizes a device shows are kept.
//
// The result, per pak: its size, and runs of [level, how many pieces] as one list of numbers. Levels: 0 nothing needs it,
// 1 always needed, 2 only for pictures larger than 512, 3 only for pictures larger than 1024.
// seen.json: ["path|piece", "path@where", ...], what real matches read (the tab writes it down when it is told to watch).
// "path@where" says exactly which asset it was, so what that one names is followed too: a lobby shows another outfit each time.
//
// A second list says which parts (64 KB) of the pieces that are kept can be empty, so that these pack smaller (empties() in pack.mjs):
//
//   node tools/pick-pieces.mjs <folder of the paks> --read <seen.json or read.json ...> > tools/read-1.10.json
//   node tools/pick-pieces.mjs <folder of the paks> --parts browser-cpu/page/pieces-1.10.json tools/read-1.10.json > browser-cpu/page/chunks-1.10.json
//
// It is stricter than the first. A part can only be empty when all of it is the dots of a picture in a size that the device doesn't
// show, and when no real match read anything of its piece. All else stays, also what nothing here names: without it a game may not
// look worse but stop. read-1.10.json: the pieces that real matches read. test/parts.mjs proves the list over all of the paks.
import fs from 'node:fs'; import path from 'node:path';
import { CHUNK, PIECE } from '../browser-cpu/pack.mjs';

const [dir, ...seen] = process.argv.slice(2), HEAD = 53, MAGIC = Buffer.from([0xe1, 0x12, 0x6f, 0x5a]); // HEAD: in front of each file in a pak that is stored as it is
const ROOTS = /^fortnitegame\/content\/athena\//, ASSET = /^\.(uasset|umap|uexp|ubulk|ufont)$/, OTHER = /\/l10n\/(?!en\/)[^/]+\//;
const WORLD = /^TEXTUREGROUP_(World|Character|Weapon|Vehicle|Cinematic|Effects|Skybox|HierarchicalLOD)/; // the groups that the page limits (LEAN in page/index.html)
const DEEP = Number(process.env.DEEP ?? 2); // see below
const packs = [], files = new Map(), plugins = new Map(), say = (...t) => console.error(...t), mb = (n) => `${Math.round(n / 1e6)} MB`;

const text = (b, at) => { const n = b.readInt32LE(at.p); at.p += 4; const wide = n < 0, s = wide ? b.toString('utf16le', at.p, at.p - n * 2 - 2) : b.toString('latin1', at.p, at.p + n - 1); at.p += wide ? -n * 2 : n; return s; };
for (const name of fs.readdirSync(dir).filter((x) => x.endsWith('.pak')).sort()) {
  const fd = fs.openSync(path.join(dir, name)), size = fs.fstatSync(fd).size, read = (from, n) => { const b = Buffer.alloc(n); return b.subarray(0, fs.readSync(fd, b, 0, n, from)); };
  const tail = read(size - 256, 256), m = tail.lastIndexOf(MAGIC), index = Number(tail.readBigUInt64LE(m + 8)), b = read(index, Number(tail.readBigUInt64LE(m + 16))), at = { p: 0 };
  const pack = { name, size, index, read, need: new Uint8Array(Math.ceil(size / PIECE)) }; packs.push(pack);
  const mount = text(b, at).replace('../../../', ''), count = b.readUInt32LE(at.p); at.p += 4;
  for (let k = 0; k < count; k++) {
    const s = mount + text(b, at), from = Number(b.readBigUInt64LE(at.p)), long = Number(b.readBigUInt64LE(at.p + 8)), packed = b.readUInt32LE(at.p + 24); at.p += 48; if (packed) at.p += 4 + b.readUInt32LE(at.p) * 16; const secret = b[at.p]; at.p += 5;
    const dot = s.lastIndexOf('.'), key = s.slice(0, dot).toLowerCase(), list = files.get(key) ?? []; list.push({ pack, from, long, packed, secret, end: s.slice(dot) }); files.set(key, list);
  }
}
for (const k of files.keys()) { const m = /plugins\/(?:.*\/)?([^/]+)\/content\/(.+)$/.exec(k); if (m) plugins.set(`/${m[1]}/${m[2]}`, k); }

// The names an asset mentions: paths of others, and the group of a picture.
function names(e) {
  const b = e.pack.read(e.from + HEAD, Math.min(e.long, 1 << 22)); if (b.readUInt32LE(0) !== 0x9e2a83c1) return [];
  let p = 4; const legacy = b.readInt32LE(p); p += legacy === -4 ? 4 : 8; p += 8; p += 4 + b.readInt32LE(p) * 20 + 4; const at = { p }; text(b, at); p = at.p + 4;
  const count = b.readInt32LE(p), all = []; at.p = b.readInt32LE(p + 4); for (let k = 0; k < count && at.p + 4 < b.length; k++) { const s = text(b, at); at.p += 4; if (s[0] === '/' || s.startsWith('TEXTUREGROUP_')) all.push(s); } return all;
}
const place = (n) => { n = n.toLowerCase(); const dot = n.indexOf('.', n.lastIndexOf('/')); if (dot > 0) n = n.slice(0, dot); const m = /^\/(game|engine)\/(.+)$/.exec(n); return m ? `${m[1] === 'game' ? 'fortnitegame' : 'engine'}/content/${m[2]}` : plugins.get(n); };

const runs = (all) => { const l = []; for (const v of all) if (l.at(-2) === v) l[l.length - 1]++; else l.push(v, 1); return l; }, spread = (l, n) => { const all = new Uint8Array(n); let at = 0; for (let k = 0; k < l.length; k += 2) all.fill(l[k], at, at += l[k + 1]); if (at !== n) throw new Error('that list is for other paks'); return all; };
const give = (o) => { const b = Buffer.from(JSON.stringify(o) + '\n'); for (let at = 0; at < b.length;) at += fs.writeSync(1, b, at); process.exit(); }, load = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
if (seen[0] === '--read') {
  for (const l of seen.slice(1).map(load)) for (const q of packs) if (l.paks) spread(l.paks[q.name].runs, q.need.length).forEach((v, n) => { q.need[n] |= v; }); else for (const s of l) { const m = /([^/\\]+)\|(\d+)$/.exec(s); if (m?.[1] === q.name) q.need[+m[2]] = 1; }
  say(`${packs.reduce((n, q) => n + q.need.reduce((a, b) => a + b, 0), 0)} pieces were read`); give({ piece: PIECE, paks: Object.fromEntries(packs.map((q) => [q.name, { size: q.size, runs: runs(q.need) }])) });
}
if (seen[0] === '--parts') {
  const [kept, was] = seen.slice(1, 3).map(load), of = PIECE / CHUNK, out = {}; let pictures = 0; const sum = [0, 0, 0];
  for (const q of packs) { q.need = spread(kept.paks[q.name].runs, q.need.length); q.seen = spread(was.paks[q.name].runs, q.need.length); q.parts = new Uint8Array(Math.ceil(q.size / CHUNK)).fill(1); }
  for (const l of files.values()) for (const u of l) {
    if (u.end !== '.ubulk' || u.long < CHUNK) continue; const own = (end) => l.find((f) => f.end === end && f.pack === u.pack), x = own('.uexp'), e = own('.uasset'); if ([u, x, e].some((f) => !f || f.packed || f.secret)) continue;
    const n = names(e); if (!n.some((s) => s[0] === '/') || n.some((s) => s[0] === 'T' && !WORLD.test(s))) continue; // every asset names something, so without a name it wasn't understood
    const all = sizes(u, x); if (!all || !all.every((s) => s[3])) continue; pictures++;
    for (const [side, level] of [[512, 2], [1024, 3]]) { const l = all.filter((s) => s[2] > side); if (!l.length || l[0][0] || l.some((s, n) => n && s[0] !== l[n - 1][1])) continue; for (let n = Math.ceil((u.from + HEAD) / CHUNK); (n + 1) * CHUNK <= u.from + HEAD + l.at(-1)[1]; n++) u.pack.parts[n] = level; }
  }
  for (const q of packs) {
    for (let p = 0; p < q.need.length; p++) { const l = q.parts.subarray(p * of, (p + 1) * of), v = q.need[p]; if (!v || q.seen[p] || l.every((x) => x > v)) l.fill(1); else for (let n = 0; n < l.length; n++) if (l[n] <= v) l[n] = 1; for (const x of l) for (const side of [1, 2]) if (v && v <= side && x > side) sum[side]++; } // a piece that would be empty altogether is kept for a reason that isn't known here
    out[q.name] = { size: q.size, runs: runs(q.parts) };
  }
  say(`${pictures} pictures. Parts that can be empty: ${sum[1]} where pictures are shown up to 512, ${sum[2]} up to 1024`); give({ chunk: CHUNK, paks: out });
}

const want = new Map(), todo = [], add = (k) => { if (k && !want.has(k) && files.has(k)) { want.set(k, []); todo.push(k); } };
for (const [k, l] of files) if (!OTHER.test(k) && (ROOTS.test(k) || l.some((e) => !ASSET.test(e.end)))) add(k);
const roots = want.size, all = seen.flatMap((f) => JSON.parse(fs.readFileSync(f, 'utf8'))), extra = all.filter((s) => s.includes('|')).map((s) => { const [f, n] = s.split('|'); return [f.split(/[\\/]/).pop(), Number(n)]; }), used = new Map(packs.map((q) => [q.name, new Set()]));
for (const [f, n] of extra) used.get(f)?.add(n);
const main = (k) => files.get(k).find((x) => x.end === '.uasset' || x.end === '.umap');
const step = () => { const k = todo.pop(), e = main(k); if (!e || e.packed) return; const l = names(e); want.set(k, l.filter((n) => n[0] === 'T')); for (const n of l) if (n[0] === '/') add(place(n)); }, follow = () => { while (todo.length) step(); };
follow(); const named = want.size;
{ // the assets that were read, by where they lie
  const by = new Map(packs.map((q) => [q.name, []])); for (const [k, l] of files) for (const e of l) by.get(e.pack.name).push([e.from, e.from + HEAD + e.long, k]); for (const l of by.values()) l.sort((a, b) => a[0] - b[0]);
  for (const s of all) { const m = /([^/\\]+)@(\d+)$/.exec(s), l = m && by.get(m[1]); if (!l) continue; const at = +m[2]; let a = 0, z = l.length - 1; while (a < z) { const c = (a + z + 1) >> 1; if (l[c][0] <= at) a = c; else z = c - 1; } if (l[a] && at >= l[a][0] && at < l[a][1]) add(l[a][2]); }
}
const read = want.size - named;
// What the lobby reads of the other game mode names nearly all of that mode in the end, so those names are only followed
// a few steps (DEEP): that finds the parts of an outfit, and not every map.
for (let k = 0; k < DEEP; k++) { const now = todo.splice(0); for (const x of now) { todo.push(x); step(); } }
for (const k of todo.splice(0)) { const e = main(k); if (e && !e.packed) want.set(k, names(e).filter((n) => n[0] === 'T')); } // only which kind of picture it is
const mark = (pack, from, to, level) => { for (let n = Math.floor(from / PIECE); n * PIECE < to; n++) if (!pack.need[n] || pack.need[n] > level) pack.need[n] = level; };
// Where each size of a picture lies in its .ubulk: [from, to, longest side], or null when this isn't such a picture.
function sizes(u, e) {
  const b = e.pack.read(e.from + HEAD, Math.min(e.long, 1 << 20)), rows = [];
  for (let p = 0; p + 28 <= b.length; p++) { const flags = b.readUInt32LE(p); if (!(flags & 1) || flags > 0xffff) continue; const n = b.readInt32LE(p + 4); if (n <= 0 || n > u.long || n !== b.readInt32LE(p + 8)) continue; const w = b.readInt32LE(p + 20), h = b.readInt32LE(p + 24); if (w < 1 || h < 1 || w > 8192 || h > 8192) continue; rows.push([Number(b.readBigInt64LE(p + 12)), n, Math.max(w, h), !(flags & 2) && dots(w, h).includes(n)]); p += 27; }
  if (!rows.length || rows.reduce((n, r) => n + r[1], 0) !== u.long) return null; rows.sort((x, y) => x[0] - y[0]); const zero = rows[0][0]; let end = 0;
  for (const r of rows) { if (r[0] - zero !== end) return null; end += r[1]; } return rows.map(([at, n, side, plain]) => [at - zero, at - zero + n, side, plain]);
}
function dots(w, h) { const blocks = Math.ceil(w / 4) * Math.ceil(h / 4); return [blocks * 8, blocks * 16, w * h, w * h * 2, w * h * 4, w * h * 8]; } // how many bytes such a picture can have: 4x4 blocks, or dots of 1 to 8 bytes
let whole = 0, cut = 0;
for (const [k, groups] of want) {
  const l = files.get(k), e = l.find((x) => x.end === '.uexp');
  for (const f of l) {
    const end = f.from + HEAD + f.long; if (f.end !== '.ubulk' || !e || e.packed || groups.some((g) => !WORLD.test(g))) { mark(f.pack, f.from, end, 1); continue; }
    const parts = sizes(f, e); if (!parts) { whole++; mark(f.pack, f.from, end, 1); continue; }
    cut++; mark(f.pack, f.from, f.from + HEAD, 1); for (const [a, z, side] of parts) mark(f.pack, f.from + HEAD + a, f.from + HEAD + z, side > 1024 ? 3 : side > 512 ? 2 : 1);
  }
}
// What real matches read stays, whatever it is: the lobby loads things of the other game mode that nothing here names. A pak
// with nothing in it but other languages isn't kept at all, and then the game doesn't open it either.
let lost = 0; for (const q of packs) { if (!q.need.some(Boolean)) continue; mark(q, q.index, q.size, 1); for (const n of used.get(q.name)) if (!q.need[n]) { lost++; q.need[n] = 1; } }

const out = {}; for (const q of packs) { const runs = []; for (const v of q.need) if (runs.at(-2) === v) runs[runs.length - 1]++; else runs.push(v, 1); out[q.name] = { size: q.size, runs }; }
process.stdout.write(JSON.stringify({ piece: PIECE, paks: out }) + '\n');
const sum = (most) => packs.reduce((n, q) => n + q.need.reduce((m, v) => m + (v && v <= most ? 1 : 0), 0), 0) * PIECE;
say(`${files.size} files, ${roots} wanted from the start, ${named} reached by name, ${read} more were read, and those name ${want.size - named - read}. Pictures cut: ${cut}, kept whole: ${whole}. Only known from real matches: ${lost} pieces.`);
say(`Of ${mb(packs.reduce((n, q) => n + q.size, 0))}: up to 512 ${mb(sum(1))}, up to 1024 ${mb(sum(2))}, everything a match can use ${mb(sum(3))}`);

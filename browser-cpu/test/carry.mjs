// In a browser, from a page of serve.mjs: a game that is saved, made small and carried over is, piece by piece, what a phone
// needs of it. Everything goes through a file in memory here; between two devices the same bytes go over the network.
//   new Worker('../test/carry.mjs', { type: 'module' }).onmessage = (m) => console.log(m.data)
import { PIECE, Pack, count, place, plan, remove, saved, wanted } from '../pack.mjs';
import { part } from '../inflate.mjs';

const wrong = []; let seen = 0; const is = (what, a, b = true) => { seen++; const [x, y] = [JSON.stringify(a), JSON.stringify(b)]; if (x !== y) wrong.push(`${what}: ${x?.slice(0, 200)} instead of ${y?.slice(0, 200)}`); };
const PROGRAM = 'Game/Game.exe'; let seed = 11; const random = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
const make = (n, soft) => { const b = new Uint8Array(n); for (let k = 0; k < n; k++) b[k] = soft ? 97 + random(5) : random(256); return b; };
const files = [[PROGRAM, make(PIECE + 77, true)], ['Game/Paks/one.pak', make(PIECE * 40 + 1000, true)], ['Game/Paks/two.pak', make(PIECE * 9, false)], ['Game/Paks/other.pak', make(PIECE * 3, true)], ['Game/Paks/other.sig', make(50, true)], ['Game/none.txt', new Uint8Array(0)]];
const pieces = { piece: PIECE, paks: { 'one.pak': { size: files[1][1].length, runs: [1, 3, 2, 10, 0, 7, 1, 12, 3, 8, 1, 1] }, 'two.pak': { size: files[2][1].length, runs: [0, 8, 2, 1] }, 'other.pak': { size: files[3][1].length, runs: [0, 3] } } };
const talk = (file, first, on) => new Promise((yes, no) => { const w = new Worker(`../page/${file}.mjs`, { type: 'module' }); w.onerror = (e) => no(new Error(e.message)); w.onmessage = ({ data }) => { const r = on(data, w); if (r) { w.terminate(); yes(r); } }; w.postMessage(first); });

async function look(level, what) { // what is saved is the game, and only as much of it as it should be
  const s = await saved(), pack = await Pack.open(); is(`${what}: whole`, s?.complete); is(`${what}: level`, s.list.level, level); let left = 0;
  for (const f of s.list.files) { const b = files.find(([p]) => p === f.path)[1], w = wanted(f, level); for (let n = 0; n < count(f.size); n++) { const from = n * PIECE, to = Math.min(f.size, from + PIECE), got = part(pack, f, from, to); if (w && !w[n]) { left++; if (got.some(Boolean)) is(`${what}: ${f.path} ${n} is left out`, false); } else if (got.some((v, k) => v !== b[from + k])) is(`${what}: ${f.path} ${n}`, false); seen++; } }
  is(`${what}: what was asked for in vain`, pack.gaps.length, left); pack.data.close(); return { s, left };
}
const give = (level, from = 0) => { const all = []; return talk('carry', { open: { level } }, (m, w) => { if (m.failed) throw new Error(m.failed); if (m.opened) w.postMessage({ begin: from }); else if (m.end) return all; else { all.push(m.part); w.postMessage({ more: true }); } return null; }); };

async function test() {
  await remove(); const list = plan(files.map(([path, b]) => ({ path, size: b.length })), { name: 'Test', program: PROGRAM }, pieces, 3); is('the pak of other languages is not kept', list.files.map((f) => f.path), ['Game/Game.exe', 'Game/Paks/one.pak', 'Game/Paks/two.pak', 'Game/none.txt']);
  is('what is kept', list.bytes, files[0][1].length + PIECE * 33 + 1000 + PIECE);
  const given = files.map(([path, b]) => ({ path, size: b.length, file: new File([b], path) })), keeper = { files: given, about: { name: 'Test', program: PROGRAM }, pieces, level: 3 };
  await talk('keeper', keeper, (m) => { if (m.failed) throw new Error(m.failed); return m.saved; }); await look(3, 'saved');
  await talk('keeper', keeper, (m) => { if (m.failed) throw new Error(m.failed); return m.saved; }); await look(3, 'saved again'); // nothing to do
  const parts = await give(1), whole = new Blob(parts); is('the small one is smaller', whole.size < (await saved()).room); const half = await give(1, 5);
  { const held = await (await (await place()).getFileHandle('data')).createSyncAccessHandle(); setTimeout(() => held.close(), 200); is('it can be deleted', await remove()); is('nothing is left', await saved(), null); } // although a worker still had it for a moment
  // half of the file, and then all of it: it goes on from where it was
  const into = (file) => talk('carry', { file, program: PROGRAM }, (m) => (m.failed ? { failed: m.failed } : m.saved ? { saved: true } : null));
  is('half a file', (await into(whole.slice(0, whole.size * 0.6))).failed, 'That file isn’t complete. Copy it to this device again.'); const some = await saved(); is('a part of it counts', some.done > 0 && !some.complete);
  is('then the whole one', await into(whole), { saved: true }); const { s } = await look(1, 'carried'); is('it says where it came from', s.list.carried);
  // over the network it goes on in the middle
  const mark = await talk('carry', { hello: true }, (m) => m.here); is('what is here', mark.done, s.list.pieces);
  const sizes = await (await (await place()).getFileHandle('sizes')).createSyncAccessHandle(); sizes.truncate(7 * 4); sizes.close(); is('seven pieces', (await saved()).done, 7);
  is('on from the fifth', await into(new Blob(half)), { saved: true }); await look(1, 'went on');
  // what isn't ours, or is broken
  is('another file', (await into(new Blob([make(5000, false)]))).failed, 'That isn’t a copy of the game that Nova made.'); is('a tiny file', (await into(new Blob(['NOVA']))).failed, 'That isn’t a copy of the game that Nova made.');
  const text = new TextDecoder(), head = new Uint8Array(await whole.slice(0, 20).arrayBuffer()), long = new DataView(head.buffer).getUint32(12, true), l = JSON.parse(text.decode(await whole.slice(20, 20 + long).arrayBuffer()));
  for (const [what, change] of [['another program', (x) => { x.program = 'Other.exe'; }], ['a path that leads out', (x) => { x.files[1].path = '../x'; }], ['pieces that don’t fit', (x) => { x.files[1].first = 9; }], ['a size that is no size', (x) => { x.files[1].size = -1; }], ['too few runs', (x) => { x.files[1].runs.pop(); }]]) {
    const x = structuredClone(l); change(x); const t = new TextEncoder().encode(JSON.stringify(x)), h = head.slice(); new DataView(h.buffer).setUint32(12, t.length, true); is(what, (await into(new Blob([h, t, whole.slice(20 + long)]))).failed, 'That isn’t a copy of the game that Nova made.');
  }
  await look(1, 'and what was here is still here'); await remove();
}
self.onmessage = async ({ data }) => { if (data.keep !== undefined) return; try { if ((await saved()) && !data.sure) throw new Error('there is a game saved here, and this test would delete it'); await test(); } catch (e) { wrong.push(`${e.message} ${e.stack?.split('\n')[1] ?? ''}`); } postMessage({ done: true, seen, wrong }); };

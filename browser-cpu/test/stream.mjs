// In a browser, from a page of serve.mjs: a game that is played while it still arrives. The computer's side (page/lend.mjs) and
// the phone's (page/stream.mjs) are the real ones; what lies between them here is this test instead of a network, so that it
// can break off, come back, and count what is asked for first. All files are made up here.
//   new Worker('../test/stream.mjs', { type: 'module' }).onmessage = (m) => console.log(m.data)
import { PIECE, Pack, count, remove, saved, wanted, whole } from '../pack.mjs';

const wrong = []; let seen = 0; const is = (what, a, b = true) => { seen++; const [x, y] = [JSON.stringify(a), JSON.stringify(b)]; if (x !== y) wrong.push(`${what}: ${x?.slice(0, 200)} instead of ${y?.slice(0, 200)}`); };
const PROGRAM = 'Game/Game.exe', LIST = 0xffffffff, PART = 60000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)); let seed = 5; const random = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
const make = (n, soft) => { const b = new Uint8Array(n); for (let k = 0; k < n; k++) b[k] = soft ? 97 + random(5) : random(256); return b; };
const files = [[PROGRAM, make(PIECE + 77, true)], ['Game/Paks/one.pak', make(PIECE * 60 + 1000, true)], ['Game/Paks/two.pak', make(PIECE * 9, false)], ['Game/none.txt', new Uint8Array(0)]];
const pieces = { piece: PIECE, paks: { 'one.pak': { size: files[1][1].length, runs: [1, 3, 2, 10, 0, 7, 1, 12, 3, 8, 1, 21] }, 'two.pak': { size: files[2][1].length, runs: [0, 7, 1, 2] } } };
const given = files.map(([path, b]) => ({ path, size: b.length, file: new File([b], path) })), about = { name: 'Test', program: PROGRAM };

function pair(what, { slow = 0 } = {}) { // the two workers and the way between them
  const pc = new Worker('../page/lend.mjs', { type: 'module' }), phone = new Worker('../page/stream.mjs', { type: 'module' }), port = new MessageChannel(), tray = new SharedArrayBuffer(16 + (1 << 22)), asked = new Map(), cells = new Int32Array(tray, 0, 4);
  const p = { pc, phone, up: true, sent: 0, first: [], said: [], order: [], list: null, game: null, complete: false, gaps: 0 }; let id = 0;
  const give = (n, bytes, long) => { let at = 0; do { const part = bytes.subarray(at, at + PART), b = new Uint8Array(12 + part.length), v = new DataView(b.buffer); v.setUint32(0, n, true); v.setUint32(4, at, true); v.setUint32(8, long, true); b.set(part, 12); if (p.up) phone.postMessage(b.buffer, [b.buffer]); at += PART; } while (at < bytes.length); };
  p.join = () => { p.up = true; pc.postMessage({ fresh: 10 }); give(LIST, p.list, p.list.length); }; p.cut = () => { p.up = false; phone.postMessage({ lost: true }); };
  pc.onmessage = async ({ data: m }) => { if (m.failed) p.said.push(`computer: ${m.failed}`); else if (m.list) { p.list = new TextEncoder().encode(m.list); p.join(); } else if (m.bytes) { if (slow) await sleep(slow); if (!p.up) return; p.order.push(m.n); p.sent += m.bytes.length; give(m.n, m.bytes, m.raw ? m.bytes.length + 0x80000000 : m.bytes.length); pc.postMessage({ room: 1 }); } };
  phone.onmessage = ({ data: m }) => { if (m.send?.need && p.up) { if (m.send.first) p.first.push(...m.send.need); pc.postMessage({ need: m.send.need, first: !!m.send.first }); } else if (m.game) p.game = m.game; else if (m.failed) p.said.push(`phone: ${m.failed}`); else if (m.needs) p.needs = true; else if (m.complete) p.complete = true; };
  for (const w of [pc, phone]) w.onerror = (e) => p.said.push(e.message);
  port.port1.onmessage = ({ data: { id, bytes, wrong, gaps } }) => { p.gaps += gaps?.length ?? 0; const q = asked.get(id); if (!q) return; asked.delete(id); if (bytes) q.yes(bytes); else q.no(new Error(wrong)); };
  p.read = (f, from, to) => new Promise((yes, no) => { asked.set(++id, { yes, no }); port.port1.postMessage({ id, file: { first: f.first, size: f.size }, from, to }); });
  p.now = (f, from, to) => { Atomics.store(cells, 0, 0); port.port1.postMessage({ sync: true, file: { first: f.first, size: f.size }, from, to }); if (Atomics.wait(cells, 0, 0, 10000) === 'timed-out') throw new Error('no answer'); return cells[0] === 1 ? new Uint8Array(tray, 16, to - from).slice() : null; };
  p.close = async () => { const left = new Promise((r) => { phone.onmessage = ({ data }) => { if (data.left) r(); }; }); phone.postMessage({ leave: true }); await Promise.race([left, sleep(4000)]); phone.terminate(); pc.terminate(); };
  phone.postMessage({ program: PROGRAM }); phone.postMessage({ port: port.port2, tray }, [port.port2]); pc.postMessage({ open: what }); return p;
}
const until = async (what, f, ms = 15000) => { for (const t = performance.now(); !f(); await sleep(10)) if (performance.now() - t > ms) { is(what, 'did not happen'); return false; } return true; };
const same = (f, from, to, got) => { const b = files.find(([p]) => p === f.path)[1]; return !!got && got.length === to - from && got.every((v, k) => v === b[from + k]); };

async function test() {
  await remove(); const what = { files: given, about, pieces, level: 1 };
  // It plays at once: what is asked for comes before everything else, although hardly anything is here yet.
  let p = pair(what, { slow: 200 }); if (!(await until('the game is known', () => p.game))) { wrong.push(...p.said); return; } const at = (path) => p.game.files.find((f) => f.path === path);
  const one = at('Game/Paks/one.pak'), exe = at(PROGRAM), end = one.size; is('nothing is complete yet', p.complete, false);
  is('the end of a file', same(one, end - 900, end, await p.read(one, end - 900, end))); is('that was asked for at once', p.first.includes(one.first + 60)); is('and came early', p.order.indexOf(one.first + 60) < 25);
  is('across two pieces', same(one, PIECE * 30 - 5, PIECE * 30 + 5, await p.read(one, PIECE * 30 - 5, PIECE * 30 + 5))); is('without waiting for messages', same(exe, 3, PIECE + 70, p.now(exe, 3, PIECE + 70)));
  is('what a phone doesn’t need comes when it is asked for', wanted(one, 1)[33] === 0 && same(one, PIECE * 33, PIECE * 33 + 9, await p.read(one, PIECE * 33, PIECE * 33 + 9)));
  // The connection breaks: what is here still works, the rest waits, and goes on from there.
  p.cut(); is('what is here is still here', same(exe, 0, 100, await p.read(exe, 0, 100))); const two = at('Game/Paks/two.pak'), late = p.read(two, PIECE * 8, PIECE * 8 + 50); await until('it says that it waits', () => p.needs); const before = p.order.length; await sleep(150); is('nothing comes', p.order.length, before);
  p.join(); is('it comes after all', same(two, PIECE * 8, PIECE * 8 + 50, await late)); await p.close(); const part = await saved(); is('a part is kept', part.mixed && part.done > 0 && !part.complete); const { done } = part;
  // Another day: only the rest comes. This time the computer has only its saved copy, which is the same game.
  p = pair(what); await until('everything is here', () => p.complete); is('only the rest came', p.order.length <= whole(part.list) - done + 1); is('nothing twice', new Set(p.order).size, p.order.length); is('no complaints', p.said, []); await p.close();
  const s = await saved(); is('it is whole', s.complete); is('as many as it should be', s.done >= whole(s.list));
  const pack = await Pack.open(); for (const f of s.list.files) { const w = wanted(f, 1); for (let n = 0; n < count(f.size); n++) if (!w || w[n]) { const from = n * PIECE, to = Math.min(f.size, from + PIECE); if (!same(f, from, to, pack.read(f, from, to))) is(`${f.path} ${n}`, false); } } pack.data.close();
  // Now it needs no computer at all.
  p = pair(what); await until('it is all there', () => p.complete); is('nothing comes any more', p.order.length, 0); await p.close();
  // What was half written when the device went off counts only as far as it is whole.
  { const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('game'), d = await (await dir.getFileHandle('data')).createSyncAccessHandle(); d.truncate(d.getSize() - 10); d.close(); }
  p = pair(what); await until('the lost piece comes again', () => p.complete); is('only that one', p.order.length, 1); await p.close(); is('whole again', (await saved()).complete);
  // A list that isn't one is refused.
  const phone = new Worker('../page/stream.mjs', { type: 'module' }), said = new Promise((r) => { phone.onmessage = ({ data: m }) => { if (m.failed) r(m.failed); }; }); phone.postMessage({ program: PROGRAM }); const l = structuredClone(s.list); l.files[1].path = '../out'; const t = new TextEncoder().encode(JSON.stringify(l)), b = new Uint8Array(12 + t.length); new DataView(b.buffer).setUint32(0, LIST, true); new DataView(b.buffer).setUint32(8, t.length, true); b.set(t, 12); phone.postMessage(b.buffer, [b.buffer]);
  is('a path that leads out', await Promise.race([said, sleep(3000)]), 'that isn’t a copy of the game that Nova made'); phone.terminate(); is('and what was here is still here', (await saved()).complete); await remove();
}
self.onmessage = async ({ data }) => { if (data.keep !== undefined) return; try { if ((await saved()) && !data.sure) throw new Error('there is a game saved here, and this test would delete it'); await test(); } catch (e) { wrong.push(`${e.message} ${e.stack?.split('\n')[1] ?? ''}`); } postMessage({ done: true, seen, wrong }); };

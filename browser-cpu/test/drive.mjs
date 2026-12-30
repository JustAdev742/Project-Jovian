// In a browser, from a page of serve.mjs: a copy that is saved in Google Drive and played from there. page/drive.mjs and
// page/vault.mjs and their workers are the real ones; Google's server is a stand-in here (fake-drive.mjs). All files are made up here.
//   new Worker('../test/drive.mjs', { type: 'module' }).onmessage = (m) => console.log(m.data)
import { PIECE, Pack, count, kept, remove, saved, wanted } from '../pack.mjs';
import { drive } from '../page/drive.mjs'; import { draw, store } from '../page/vault.mjs'; import { FakeDrive } from './fake-drive.mjs';

const wrong = []; let seen = 0; const is = (what, a, b = true) => { seen++; const [x, y] = [JSON.stringify(a), JSON.stringify(b)]; if (x !== y) wrong.push(`${what}: ${x?.slice(0, 200)} instead of ${y?.slice(0, 200)}`); };
const PROGRAM = 'Game/Game.exe', sleep = (ms) => new Promise((r) => setTimeout(r, ms)); let seed = 9; const random = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
const make = (n, soft) => { const b = new Uint8Array(n); for (let k = 0; k < n; k++) b[k] = soft ? 97 + random(5) : random(256); return b; };
const files = [[PROGRAM, make(PIECE + 77, true)], ['Game/Paks/one.pak', make(PIECE * 60 + 1000, true)], ['Game/Paks/two.pak', make(PIECE * 9, false)], ['Game/none.txt', new Uint8Array(0)]];
const pieces = { piece: PIECE, paks: { 'one.pak': { size: files[1][1].length, runs: [1, 3, 2, 10, 0, 7, 1, 12, 3, 8, 1, 21] }, 'two.pak': { size: files[2][1].length, runs: [0, 7, 1, 2] } } };
const what = () => ({ files: files.map(([path, b]) => ({ path, size: b.length, file: new File([b], path) })), about: { name: 'Test', program: PROGRAM }, pieces, level: 1 });
const until = async (name, f, ms = 15000) => { for (const t = performance.now(); !f(); await sleep(10)) if (performance.now() - t > ms) { is(name, 'did not happen'); return false; } return true; };
const real = fetch; let google; globalThis.fetch = (url, options) => (String(url).startsWith('https://www.googleapis.com/') ? google.fetch(url, options) : real(url, options));
const place = (batch = 4) => Object.assign(drive(google.token), { most: batch }); // small packs, so that there are several
const save = (to, replace, more) => new Promise((yes) => { const all = [], s = store(to, what(), (m) => { all.push(m); more?.(m, s); if (m.done || m.wrong || m.closed || m.other) yes({ ...m, all }); }, replace); setTimeout(() => yes({ late: true, all }), 25000); });
function play(from) { // the other device
  const p = { said: [], game: null, complete: false }, s = draw(from, PROGRAM, (m) => { if (m.game) p.game = m.game; else if (m.complete) p.complete = true; else if (m.away) p.away = true; else if (m.back) p.back = true; else if (m.wrong) p.said.push(m.wrong); else if (m.closed) p.closed = true; });
  const port = new MessageChannel(), asked = new Map(); let id = 0; port.port1.onmessage = ({ data: m }) => { const q = asked.get(m.id); asked.delete(m.id); if (m.bytes) q?.yes(m.bytes); else q?.no(new Error(m.wrong)); }; s.worker.postMessage({ port: port.port2, tray: new SharedArrayBuffer(16 + (1 << 22)) }, [port.port2]);
  p.read = (f, a, z) => new Promise((yes, no) => { asked.set(++id, { yes, no }); port.port1.postMessage({ id, file: { first: f.first, size: f.size }, from: a, to: z }); }); p.stop = async () => { s.stop(); await sleep(700); }; return p;
}
const same = (f, from, to, got) => { const b = files.find(([p]) => p === f.path)[1]; return !!got && got.length === to - from && got.every((v, k) => v === b[from + k]); };
async function whole(name) { const s = await saved(); is(`${name}: whole`, !!s?.complete); if (!s?.complete) return; const pack = await Pack.open(); let bad = 0; for (const f of s.list.files) { const w = wanted(f, 1); for (let n = 0; n < count(f.size); n++) if (!w || w[n]) { const a = n * PIECE, z = Math.min(f.size, a + PIECE); if (!same(f, a, z, pack.read(f, a, z))) bad++; } } pack.data.close(); is(`${name}: every byte`, bad, 0); }
const names = () => [...google.all.values()].map((f) => f.name.split(' ')[0]).sort().join(' ').replace(/(pack )+pack/, 'packs');

async function test() {
  await remove();
  for (const hides of [false, true]) { // both ways to upload
    const way = hides ? 'without the address' : 'with the address'; google = new FakeDrive({ hides }); is('nothing there yet', (await place().look()).list, null);
    const s = await save(place()); is(`saved ${way}`, !!s.done); if (!s.done) { wrong.push(JSON.stringify(s).slice(0, 300)); return; } is(`one folder ${way}`, names(), 'Project index list packs');
    const p = play(place()); if (await until(`the game is known ${way}`, () => p.game)) await until(`it is all here ${way}`, () => p.complete); is(`no complaints ${way}`, p.said, []); await p.stop(); await whole(way); await remove();
  }
  // What is asked for comes before the rest, and pieces side by side come with one question.
  google.asked.length = 0; let p = play(place()); await until('known', () => p.game); const one = p.game.files.find((f) => f.path.endsWith('one.pak')); is('the end of a file at once', same(one, one.size - 900, one.size, await p.read(one, one.size - 900, one.size)));
  is('what isn’t in the copy stays empty', (await p.read(one, PIECE * 15, PIECE * 15 + 9)).length, 9); await until('all', () => p.complete); const asks = google.asked.filter((a) => a.range).length, all = kept(JSON.parse((await place().look()).list)).reduce((a, b) => a + b, 0); is('fewer questions than pieces', asks < all); await p.stop(); await remove();
  // Stopped halfway and gone on: nothing is saved twice.
  google = new FakeDrive(); let half = await save(place(), false, (m, s) => { if (m.part > 0.3) s.stop(); }); is('stopped', !!half.closed); const before = google.asked.length, packs = [...google.all.values()].filter((f) => f.name.startsWith('pack')).length; is('some of it is there', packs > 0);
  p = play(place()); is('it can be played already', await until('known', () => p.game)); const rest = await save(place()); is('gone on', !!rest.done); is('it did not begin again', rest.all.find((m) => m.part >= 0).part > 0.2); await until('and the other device gets the rest', () => p.complete, 20000); is('no complaints', p.said, []); await p.stop(); await whole('while it was still being saved');
  { const i = JSON.parse(new TextDecoder().decode([...google.all.values()].find((f) => f.name === 'index').bytes)), n = i.packs.flatMap((x) => x.n); is('nothing twice', new Set(n).size, n.length); is('everything once', n.length, all); } await remove();
  // Saving the same again has nothing to do; another game asks first.
  is('the same again', !!(await save(place())).done); { const l = [...google.all.values()].find((f) => f.name === 'list'); l.bytes = new TextEncoder().encode(new TextDecoder().decode(l.bytes).replace('"Test"', '"Else"')); }
  is('another copy is there', !!(await save(place())).other); // and below: the same game, listed differently, is no other copy
  is('replaced', !!(await save(place(), true)).done); is('still one folder', names(), 'Project index list packs');
  // A half copy of the same game, with one file more in front (as when another program had put one there): what is there stays, with new numbers.
  { google = new FakeDrive(); const extra = ['Game/A temporary one', make(PIECE * 5 + 9, false)]; files.unshift(extra); await save(place(), false, (m, s) => { if (m.part > 0.5) s.stop(); }); files.shift(); await sleep(300); const index = () => JSON.parse(new TextDecoder().decode([...google.all.values()].find((f) => f.name === 'index').bytes));
    const ids = index().packs.map((x) => x.id), had = [...google.all.values()].filter((f) => f.name.startsWith('pack')).length; is('half of it is there', ids.length > 2); google.fails.push({ when: (u, o) => o.method === 'PATCH', status: 500 }, { when: (u, o) => o.method === 'PATCH', status: 503, after: true }); const more = await save(place());
    is('it goes on with the new list', !!more.done); is('not from the start', more.all.find((m) => m.part >= 0)?.part > 0.1); is('nothing that was there is sent again', ids.every((id) => index().packs.some((x) => x.id === id))); is('and new packs came', [...google.all.values()].filter((f) => f.name.startsWith('pack')).length > had);
    const n = index().packs.flatMap((x) => x.n).filter((k) => k >= 0); is('no piece twice', new Set(n).size, n.length); p = play(place()); await until('played from it', () => p.complete, 20000); is('no complaints', p.said, []); await p.stop(); await whole('with new numbers'); await remove(); }
  // Refused once or twice is not refused for good, and for good is said.
  google = new FakeDrive(); google.fails.push({ when: (u, o) => o.method === 'PUT', status: 404, reason: 'notFound' }, { when: (u, o) => o.method === 'PUT', status: 410 }); is('refused twice, and saved', !!(await save(place())).done); google = new FakeDrive(); google.fails.push(...Array.from({ length: 40 }, () => ({ when: (u, o) => o.method === 'PUT', status: 400, reason: 'badRequest' }))); is('refused for good', /refused the copy \(400 badRequest\)/.test((await save(place())).wrong ?? ''));
  // Google is busy for a moment, or the answer gets lost after the work was done.
  google = new FakeDrive(); google.fails.push({ status: 403, reason: 'userRateLimitExceeded' }, { when: (u, o) => o.method === 'PATCH', status: 500 }, { when: (u, o) => o.method === 'PATCH', status: 503, after: true }); const busy = await save(place()); is('it tries again', !!busy.done && busy.all.some((m) => m.away)); is('and saves nothing twice', [...google.all.values()].filter((f) => f.name.startsWith('pack')).length, new Set([...google.all.values()].filter((f) => f.name.startsWith('pack')).map((f) => f.name)).size);
  google.fails.push(...Array.from({ length: 3 }, () => ({ when: (u, o) => o.range, status: 500 }))); p = play(place()); await until('it goes on after a break', () => p.complete, 25000); is('it said so', !!p.away && !!p.back); await p.stop(); await whole('after a break'); await remove();
  // Full, signed out, deleted: said in words.
  google = new FakeDrive(); google.fails.push({ when: (u, o) => o.method === 'PUT', status: 403, reason: 'storageQuotaExceeded' }); is('full', (await save(place())).wrong, 'Your Google Drive is full. Free up some space there, then go on.');
  google = new FakeDrive(); await save(place()); const old = place(); google.token = 'newer'; is('the login ran out', (await save(old)).wrong?.startsWith('Your Google sign-in has run out.')); p = play(old); await until('said to who plays, too', () => p.said.length); is('in words', p.said[0]?.startsWith('Your Google sign-in has run out.')); await sleep(600); is('a stranger gets nothing', (await old.look()).offered, false);
  const own = place(); is('deleted', await own.forget()); is('all of it', google.all.size, 0); is('and nothing is there', (await own.look()).list, null); is('nor for who had looked before', (await place().look()).list, null);
  { const a = place(); await save(a); await a.look(); await place().forget(); is('deleted from another device', (await a.look()).list, null); is('and saved anew', !!(await save(a)).done); } await remove();
}
self.onmessage = async ({ data }) => { if (data.keep !== undefined) return; try { if ((await saved()) && !data.sure) throw new Error('there is a game saved here, and this test would delete it'); await test(); } catch (e) { wrong.push(`${e.message} ${e.stack?.split('\n')[1] ?? ''}`); } postMessage({ done: true, seen, wrong }); };

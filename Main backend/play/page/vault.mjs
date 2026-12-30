// A copy of the player's own game in a place of theirs that every device of theirs can reach (drive.mjs). The computer puts it
// there once, and any other device plays from it at once, while the pieces still arrive (stream.mjs).
// place: { look() -> { offered, list, has(n) } or null, read(need) -> [{ n, long, bytes }], begin(list, replace) -> { other } or { has(n) }, add(batch), forget() }
// and how it likes to be asked: lines (at the same time), some (pieces with one question), batch and most (bytes and pieces to save at once).
import { RAW, kept, reading } from '../pack.mjs';

const LIST = 0xffffffff, OUT = 'Your Google sign-in has run out. Connect Google Drive again, and it goes on from where it was.', FULL = 'Your Google Drive is full. Free up some space there, then go on.';
const QUICK = 6; // so many questions at the same time for what the game waits for
const pause = (ms) => new Promise((r) => setTimeout(r, ms)), order = () => fetch(new URL('./order-1.10.json', import.meta.url)).then((r) => (r.ok ? r.json() : null), () => null);

// Plays from there. say: { game }, { part, ready }, { away }, { back }, { needs }, { complete }, { wrong }, { closed }, as from share.mjs.
export function draw(place, program, say) {
  const worker = new Worker(new URL('./stream.mjs', import.meta.url), { type: 'module' }), first = [], later = []; let over = false, linked = false, met = false, busy = 0, soon = 0, turn = 0, keeps = null; worker.postMessage({ program, ahead: place.lines * place.some + place.some, group: place.some });
  const end = (wrong) => { if (over) return; over = true; worker.onmessage = ({ data: m }) => { if (m.left) worker.terminate(); }; worker.postMessage({ leave: true }); setTimeout(() => worker.terminate(), 5000); say(wrong ? { wrong } : { closed: true }); };
  const part = (n, long, bytes) => { const b = new Uint8Array(12 + bytes.length), v = new DataView(b.buffer); v.setUint32(0, n, true); v.setUint32(8, long, true); b.set(bytes, 12); worker.postMessage(b.buffer, [b.buffer]); };
  async function link() {
    for (let wait = 1000; !over; wait = Math.min(wait * 2, 15000)) {
      const s = await place.look(); if (over) return;
      if (s && !s.offered) { end(OUT); return; } if (s && !s.list) { end('Your copy isn’t in your Google Drive any more.'); return; }
      if (s) { keeps = kept(JSON.parse(s.list)); turn++; first.length = later.length = 0; linked = true; if (met) say({ back: true }); met = true; const text = new TextEncoder().encode(s.list); part(LIST, text.length, text); return; }
      say({ away: true }); await pause(wait);
    }
  }
  function pump() { // what the game waits for has lines of its own: it never stands behind what is only fetched ahead
    while (linked && !over && soon < QUICK && first.length) void some(first.splice(0, 8), turn, true); while (linked && !over && busy < place.lines && later.length) void some(later.splice(0, place.some), turn, false);
  }
  async function some(need, now, quick) {
    if (quick) soon++; else busy++; const left = new Set(need);
    try {
      await place.read(need, ({ n, long, bytes }) => { if (over || now !== turn) return; left.delete(n); part(n, long, bytes); }); if (over || now !== turn) return;
      if (left.size) setTimeout(() => { if (now === turn && !over) { first.push(...left); pump(); } }, 3000); // it is still being saved from the computer
    } catch { if (!over && now === turn && linked) { linked = false; turn++; worker.postMessage({ lost: true }); say({ away: true }); setTimeout(() => void link(), 1000); } } finally { if (quick) soon--; else busy--; pump(); }
  }
  worker.onerror = (e) => end(`Something went wrong: ${e.message}`);
  worker.onmessage = ({ data: m }) => {
    if (over) return; const q = m.send;
    if (q) { if (!q.need) return; const none = q.need.filter((n) => !keeps[n]), need = q.need.filter((n) => keeps[n]); if (none.length) worker.postMessage({ none }); if (q.first) { for (const n of need) { const k = later.indexOf(n); if (k >= 0) later.splice(k, 1); } first.push(...need); } else later.push(...need); pump(); return; }
    if (m.failed) { end(m.failed === 'room' ? 'There isn’t enough free space on this device. Free some up, then go on.' : `The game couldn’t be read: ${m.failed}.`); return; } say(m);
  };
  void link(); return { worker, stop: () => end() };
}

// Puts the copy there, from the folder or from what is saved in this browser. It goes on where it stopped, and what the
// game reads first goes first, so another device can play while the rest is still on its way.
// say: { part }, { away }, { other } (another copy is there: call again with replace), { done }, { wrong }, { closed }
export function store(place, what, say, replace = false) {
  const worker = new Worker(new URL('./lend.mjs', import.meta.url), { type: 'module' }); let over = false, todo = [], at = 0, all = 1, there = 0, out = 0, batch = [], weight = 0; const lines = new Set();
  const end = (news) => { if (over) return; over = true; worker.terminate(); say(news); }, wrong = (text) => end({ wrong: text });
  worker.onerror = (e) => wrong(`Something went wrong: ${e.message}`);
  const more = () => { if (at < todo.length && out < 500) { const need = todo.slice(at, at + 500); at += need.length; out += need.length; worker.postMessage({ need }); } };
  async function begin(text) {
    const r = await patient(() => place.begin(text, replace)); if (over) return; if (r.other) { end({ other: true }); return; }
    const list = JSON.parse(text), left = kept(list); all = left.reduce((a, b) => a + b, 0); for (let n = 0; n < left.length; n++) if (left[n] && r.has(n)) { left[n] = 0; there++; }
    for (const n of reading(list, await order())) if (left[n]) { left[n] = 0; todo.push(n); } for (let n = 0; n < left.length; n++) if (left[n]) todo.push(n);
    say({ part: there / all }); if (!todo.length) { end({ done: true }); return; } worker.postMessage({ fresh: place.most * 3 }); more();
  }
  async function patient(what) { // until it works, or there is no point in trying again
    let refused = 0; for (let wait = 1000; ; wait = Math.min(wait * 2, 15000)) { try { return await what(); } catch (e) { if (over) return null; if (e.over) { wrong(OUT); return null; } if (e.full) { wrong(FULL); return null; } if ([400, 404, 410].includes(e.status) && ++refused > 3) { wrong(`Google Drive refused the copy (${e.message.trim()}). Press Go on. If that doesn’t help, delete the copy there first.`); return null; } } say({ away: true }); await pause(wait); if (over) return null; }
  }
  async function ship() { const now = batch, n = now.length; batch = []; weight = 0; await patient(() => place.add(now)); if (over) return; there += n; say({ part: there / all }); worker.postMessage({ room: n }); if (there >= all) end({ done: true }); }
  worker.onmessage = ({ data: m }) => {
    if (over) return; if (m.failed) { wrong(`The game couldn’t be read: ${m.failed}.`); return; } if (m.list) { void begin(m.list).catch((e) => wrong(`Something went wrong: ${e.message}`)); return; } if (!m.bytes) return;
    out--; batch.push(m); weight += m.bytes.length; more(); if (weight >= place.batch || batch.length >= place.most || (!out && at >= todo.length)) { const l = ship().catch((e) => wrong(`Something went wrong: ${e.message}`)).finally(() => lines.delete(l)); lines.add(l); }
  };
  worker.postMessage({ open: what }); return { stop: () => end({ closed: true }) };
}

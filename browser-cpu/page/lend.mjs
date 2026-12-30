// On the player's computer: hands single pieces of their own game to their phone, which plays it meanwhile (stream.mjs).
// The pieces come from the folder the player chose, compressed the moment they are asked for, or from the copy that is
// saved in this browser. The phone says what it needs, and what it needs at once goes first.
import { PIECE, RAW, Pack, count, place, plan, wanted, weight } from '../pack.mjs';

let list = null, read = null; const queue = [], busy = new Set(); let room = 0, over = false; // busy: pieces that are being read right now. room: how many may be on their way out
const wrong = (e) => { if (over) return; over = true; postMessage({ failed: e.message }); };

// From the folder: a few helpers read and compress (keeper.mjs has them already).
function folder(files) {
  const from = new Map(files.map((f) => [f.path, f.file])), first = Uint32Array.from(list.files, (f) => f.first), asked = new Map(), idle = [], jobs = [];
  const crew = Array.from({ length: Math.max(1, Math.min(4, (navigator.hardwareConcurrency ?? 4) - 2)) }, () => new Worker('./keeper.mjs', { type: 'module', name: 'press' }));
  const go = () => { while (jobs.length && idle.length) { const w = idle.pop(), j = jobs.shift(); w.postMessage(j); } };
  for (const w of crew) { idle.push(w); w.onerror = (e) => wrong(new Error(e.message)); w.onmessage = ({ data: m }) => { idle.push(w); const q = asked.get(m.n); asked.delete(m.n); if (m.wrong && ++q.tries < 5) { asked.set(m.n, q); setTimeout(() => { jobs.push(q.job); go(); }, 1000 * q.tries); } else if (m.wrong) q.no(new Error(m.wrong)); else q.yes(m); go(); }; } // another program may have a file open for a moment
  return (n) => new Promise((yes, no) => {
    let a = 0, z = first.length - 1; while (a < z) { const c = (a + z + 1) >> 1; if (first[c] <= n) a = c; else z = c - 1; } // the last file that begins at n or before; an empty one has no pieces
    const f = list.files[a], at = (n - f.first) * PIECE; const job = { n, file: from.get(f.path), from: at, to: Math.min(f.size, at + PIECE) }; asked.set(n, { yes, no, job, tries: 0 }); jobs.push(job); go();
  });
}
async function saved(level) {
  const pack = await Pack.open(), l = JSON.parse(await (await (await (await place()).getFileHandle('list')).getFile()).text()), low = l.level ? Math.min(l.level, level) : 0;
  list = { ...l, ...(low && { level: low }), bytes: l.files.reduce((n, f) => n + weight(f, low), 0) };
  return async (n) => { const s = pack.sizes[n] ?? 0, bytes = new Uint8Array(s % RAW); if (s && pack.data.read(bytes, { at: pack.starts[n] }) !== bytes.length) throw new Error('the saved copy of the game is damaged'); return { bytes, raw: s >= RAW }; };
}
async function open({ files, about, pieces, level }) {
  if (files) { list = plan(files, about, pieces, level); read = folder(files); } else read = await saved(level);
  postMessage({ list: JSON.stringify({ ...list, carried: true }) });
}
function pump() {
  while (room > 0 && queue.length && !over) { const n = queue.shift(); room--; busy.add(n); read(n).then(({ bytes, raw }) => { busy.delete(n); if (!over) postMessage({ n, bytes, raw }, [bytes.buffer]); }).catch(wrong); }
}
self.onmessage = ({ data: m }) => {
  if (m.open) open(m.open).catch(wrong); else if (m.fresh) { queue.length = 0; room = m.fresh; } else if (m.room) { room += m.room; pump(); }
  else if (m.need) {
    const good = m.need.filter((n) => Number.isSafeInteger(n) && n >= 0 && n < list.pieces && !busy.has(n)); // what is being read comes anyway
    if (m.first) { for (const n of good) { const k = queue.indexOf(n); if (k >= 0) queue.splice(k, 1); } queue.unshift(...good); } else queue.push(...good.slice(0, 1000).filter((n) => !queue.includes(n))); pump();
  } else if (m.leave) { over = true; postMessage({ left: true }); }
};

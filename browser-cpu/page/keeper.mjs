// Saves a game in the browser's storage, compressed (see pack.mjs). One worker writes, and a few more of the same kind read
// the player's files and compress them, each a piece at a time, so it needs little memory however large the game is.
import { PIECE, RAW, SLIM, WORTH, clear, count, empties, mark, place, plan, settle, wanted, weight, wipe } from '../pack.mjs';

const MOST = 6, TELL = 250, STEP = 128; // STEP: after so many pieces they are safely on the disk, and count
const squeeze = async (blob) => new Uint8Array(await new Response(blob.stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());

async function press({ n, file, from, to, bits = 0 }) { // bits: which parts of it no match needs (empties() in pack.mjs)
  try {
    let part = file.slice(from, to); if (bits) { const b = new Uint8Array(await part.arrayBuffer()); clear(b, bits); part = new Blob([b]); } const small = await squeeze(part), raw = small.length > (to - from) * WORTH, bytes = raw ? new Uint8Array(await part.arrayBuffer()) : small;
    if (raw && bytes.length !== to - from) throw new Error('the file is shorter than it was');
    postMessage({ n, bytes, raw, size: to - from }, [bytes.buffer]);
  } catch (e) { postMessage({ n, wrong: `${file.name}: ${e.message}` }); }
}

async function save({ files, about, pieces, level }) {
  const dir = await place(true), list = plan(files, about, pieces, level), text = JSON.stringify(list), from = new Map(files.map((f) => [f.path, f.file]));
  const mixed = await dir.getFileHandle('order').then(() => true, () => false), old = await dir.getFileHandle('list').then((h) => h.getFile()).then((f) => f.text()).catch(() => ''), same = old === text && !mixed;
  if (!same) await wipe(dir); const move = await settle(dir), empty = SLIM && list.level ? await fetch('./chunks-1.10.json').then((r) => (r.ok ? r.text() : null), () => null) : null, bits = empties(list, empty && JSON.parse(empty));
  const open = async (n) => (await dir.getFileHandle(n, { create: true })).createSyncAccessHandle(), data = await open('data'), sizes = await open('sizes');
  if (!same) { const l = await open('list'); l.write(new TextEncoder().encode(text), { at: 0 }); l.flush(); l.close(); }

  // What is there already, up to the last piece that is there as a whole.
  let done = Math.min(list.pieces, Math.floor(sizes.getSize() / 4)), end = 0; const known = new Uint32Array(done); sizes.read(new Uint8Array(known.buffer), { at: 0 });
  for (let k = 0, room = data.getSize(); k < done; k++) { if (k === move?.at) end = move.from; const n = known[k] % RAW; if (end + n > room) { done = k; break; } end += n; }
  data.truncate(end); sizes.truncate(done * 4); const fresh = !done;

  // Pieces in order: which file each belongs to.
  let next = done, at = 0, busy = 0; const keeps = new Uint8Array(list.pieces).fill(1); for (const f of list.files) { const w = wanted(f, list.level); if (w) keeps.set(w, f.first); }
  const job = () => {
    while (next < list.pieces && !keeps[next]) next++; if (next >= list.pieces) return null; while (list.files[at].first + count(list.files[at].size) <= next) at++;
    const f = list.files[at], k = (next - f.first) * PIECE; busy++; return { bits: bits[next], n: next++, file: from.get(f.path), from: k, to: Math.min(f.size, k + PIECE) };
  };
  let read = list.files.reduce((sum, f) => sum + weight(f, list.level, Math.max(0, done - f.first)), 0), told = 0, waiting = [], safe = done; const ready = new Map(), begun = read;
  const tell = (now) => { if (!now && performance.now() - told < TELL) return; told = performance.now(); postMessage({ done, of: list.pieces, read, begun, bytes: list.bytes, room: end }); };
  const keep = () => { if (!waiting.length) return; data.flush(); sizes.write(new Uint8Array(Uint32Array.from(waiting).buffer), { at: safe * 4 }); sizes.flush(); safe += waiting.length; waiting = []; };
  const store = () => { // writes down what is ready, in order
    for (;; done++) {
      if (done < list.pieces && !keeps[done]) { waiting.push(0); if (waiting.length >= STEP) keep(); continue; }
      const r = ready.get(done); if (!r) return;
      ready.delete(done); busy--; if (data.write(r.bytes, { at: end }) !== r.bytes.length) throw new DOMException('no room', 'QuotaExceededError');
      end += r.bytes.length; waiting.push(r.raw ? r.bytes.length + RAW : r.bytes.length); read += r.size; if (waiting.length >= STEP) keep();
    }
  };
  tell(true); store();
  await new Promise((yes, no) => {
    if (done === list.pieces) { keep(); yes(); return; }
    const crew = Array.from({ length: Math.max(1, Math.min(MOST, (navigator.hardwareConcurrency ?? 4) - 2)) }, () => new Worker('./keeper.mjs', { type: 'module', name: 'press' }));
    const over = (e) => { for (const w of crew) w.terminate(); try { keep(); } catch { /* no room for that either */ } if (e) no(e); else yes(); };
    const give = (w) => { const j = busy < crew.length * 6 ? job() : null; if (j) w.postMessage(j); else w.idle = true; };
    for (const w of crew) {
      w.onerror = (e) => over(new Error(e.message));
      w.onmessage = ({ data: m }) => {
        if (m.wrong) { over(new Error(m.wrong)); return; }
        try { ready.set(m.n, m); store(); } catch (e) { over(e); return; }
        tell(); if (done === list.pieces) { over(); return; } give(w); for (const o of crew) if (o.idle) { o.idle = false; give(o); }
      };
      give(w); give(w); // one to work on, and one that is waiting for it
    }
  }).finally(() => { data.close(); sizes.close(); });
  if (fresh && empty) { const f = await open('slim'); f.write(new TextEncoder().encode(mark(empty)), { at: 0 }); f.flush(); f.close(); } // nothing is left for slim.mjs to do
  tell(true); postMessage({ saved: true });
}

self.onmessage = ({ data }) => { if (self.name === 'press') void press(data); else save(data).catch((e) => postMessage({ failed: e.name === 'QuotaExceededError' ? 'room' : e.message })); };

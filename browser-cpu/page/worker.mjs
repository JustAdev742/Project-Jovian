// Runs one Windows program, away from the page so that the page never freezes. A Windows program expects to wait inside
// a function until something happens, and only a worker may do that. Input comes through shared memory; pictures go back as messages.
import { PROBLEM } from '../report.mjs';
import { Machine } from '../machine.mjs';
import { Saved } from '../saved.mjs';
import { Disk, Windows } from '../windows.mjs';
import { Card } from '../gpu.mjs';
import { WRITTEN, READ, SHOWN, BELL, FIRST, EACH, PLACES } from './ring.mjs';

const KINDS = ['key', 'move', 'button', 'wheel', 'focus', 'size', 'close'];

function events(ring, heard) {
  return (wait) => {
    const bell = heard(); let at = Atomics.load(ring, READ);
    if (at === Atomics.load(ring, WRITTEN)) { if (!(wait > 0)) return null; Atomics.wait(ring, BELL, bell, wait); if (at === Atomics.load(ring, WRITTEN)) return null; }
    const p = FIRST + ((at >>> 0) % PLACES) * EACH, [kind, a, b, c, d] = ring.subarray(p, p + EACH);
    Atomics.store(ring, READ, (at + 1) | 0);
    switch (KINDS[kind]) {
      case 'key': return { kind: 'key', code: a, scan: b, press: !!c, char: d };
      case 'move': return { kind: 'move', x: a, y: b, dx: c, dy: d };
      case 'button': return { kind: 'button', button: a, press: !!b, x: c, y: d };
      case 'wheel': return { kind: 'wheel', by: a, x: b, y: c };
      case 'focus': return { kind: 'focus', on: !!a };
      case 'size': return { kind: 'size', width: a, height: b };
      default: return { kind: 'close' };
    }
  };
}

// ---- files: the ones the player chose, or a folder that the server on this PC reads. Only the pieces a program asks for.
const PIECE = 1 << 18, MANY = 256; // pieces of 256 KB, and how many stay in memory
const nears = [], reads = { times: 0, mb: 0, ms: 0 }; // how much was read from the player's files, and how long that took
function reader(fetch) { // fetch(file, from, to) -> bytes
  const get = (f, from, to) => { const t = performance.now(), b = fetch(f, from, to); reads.times++; reads.mb += (to - from) / 2 ** 20; reads.ms += performance.now() - t; return b; };
  const near = new Map(); nears.push(near);
  return (f, id) => (from, out) => {
    const end = Math.min(f.size, from + out.length); let at = from;
    if (out.length >= PIECE * 4) { if (end > from) out.set(get(f, from, end)); return Math.max(0, end - from); }
    while (at < end) {
      const n = Math.floor(at / PIECE), key = id * 1e7 + n; let b = near.get(key);
      if (b) near.delete(key); else { b = get(f, n * PIECE, Math.min(f.size, (n + 1) * PIECE)); if (near.size >= MANY) near.delete(near.keys().next().value); }
      near.set(key, b); const part = b.subarray(at - n * PIECE, end - n * PIECE); out.set(part, at - from); at += part.length;
    }
    return Math.max(0, end - from);
  };
}
const slices = new FileReaderSync(), chosen = reader((f, from, to) => new Uint8Array(slices.readAsArrayBuffer(f.slice(from, to))));
const served = reader((f, from, to) => {
  const q = new XMLHttpRequest(); q.open('GET', f.url, false); q.responseType = 'arraybuffer'; q.setRequestHeader('range', `bytes=${from}-${to - 1}`); q.send();
  if (q.status !== 206 || q.response.byteLength !== to - from) throw new Error('a file of the program could not be read: ' + f.path);
  return new Uint8Array(q.response);
});

// ---- translated code stays in this browser, so that a program starts faster the next time. It is only used by the same
// version of this layer, and only where the program's own code is still the same (see saved.mjs).
async function shelf(program, size) {
  try {
    const parts = await Promise.all(['decode', 'flow', 'translate', 'wasm', 'machine', 'windows', 'saved'].map(async (n) => (await fetch(`../${n}.mjs`)).text()));
    const sum = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts.join('\n'))))].slice(0, 8).map((n) => n.toString(16).padStart(2, '0')).join('');
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('code', { create: true }), start = `${program.toLowerCase()}-${size}-`, name = start + sum;
    for await (const old of folder.keys()) if (old.startsWith(start) && old !== name) await folder.removeEntry(old).catch(() => {});
    return await (await folder.getFileHandle(name, { create: true })).createSyncAccessHandle();
  } catch { return null; } // private windows, a full disk, or the same program in another tab: it works without
}
const box = (file) => ({
  size: () => file.getSize(), cut: (n) => { file.truncate(n); file.flush(); },
  read(at, n) { const b = new Uint8Array(n); if (file.read(b, { at }) !== n) throw new Error('the saved code ends too early'); return b; },
  write(at, b) { if (file.write(b, { at }) !== b.length) throw new Error('no room to save code'); },
});

// ---- letters for programs that draw text themselves: how much of each dot they cover
const pen = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
function letters(text, { size, weight, name = '' }) {
  const font = `${weight} ${size}px "${name.replace(/["\\]/g, '')}", "Segoe UI", sans-serif`; pen.font = font;
  const m = pen.measureText(text), width = Math.max(1, Math.ceil(m.width)), up = Math.ceil(m.fontBoundingBoxAscent), height = Math.max(1, up + Math.ceil(m.fontBoundingBoxDescent));
  pen.canvas.width = width; pen.canvas.height = height; pen.font = font; pen.fillText(text, 0, up);
  const d = pen.getImageData(0, 0, width, height).data; return { width, height, alpha: Uint8Array.from({ length: width * height }, (_, k) => d[k * 4 + 3]) };
}

// For finding waste: where the memory of the tab goes, in MB.
function weigh(windows, machine) {
  const mb = (n) => Math.round(n / 2 ** 20), { space, sizes, pools, gpu } = windows, small = [...pools].reduce((n, [size, l]) => n + size * l.length, 0);
  const cards = {}; for (const [k, v] of Object.entries(gpu?.weight ?? {})) cards[k] = k === 'count' ? v : mb(v);
  return { all: mb(machine.memory.buffer.byteLength), blocks: mb(space.held), most: mb(space.most), free: mb(space.free), places: space.starts.size, small: sizes.size, smallFree: mb(small), files: nears.reduce((n, m) => n + m.size, 0) / 4, modules: machine.stats.modules, functions: machine.stats.functions, code: mb(machine.stats.bytes), loose: machine.many, kept: mb(machine.saved?.end ?? 0), card: cards, reads: { times: reads.times, mb: Math.round(reads.mb), ms: Math.round(reads.ms) }, idle: Math.round(windows.threads.idled), translated: Math.round(machine.stats.ms), now: Math.round(performance.now()) };
}
// files: [{ path, size, file } or { path, size, url }] ; program: the path of the one to run
// For finding faults: every few seconds, how often each thread had its turn, what it waits for, and where in the program it is.
function watchThreads(windows, machine) {
  const threads = windows.threads, before = threads.turn, turns = new Map(); let next = performance.now() + 5000;
  const where = (t) => {
    const { view, bytes } = machine, { base, size } = windows.exe, out = [], from = t === threads.now ? Number(machine.regs[4]) : Number(new DataView(t.saved[0].buffer).getBigUint64(32, true));
    for (let p = from - (from % 8); p < Math.min(from + 0x4000, t.stack ?? 0) && out.length < 16; p += 8) {
      const a = Number(view.getBigUint64(p, true)); if (a <= base + 0x1000 || a >= base + size) continue;
      if (bytes[a - 5] === 0xe8 || bytes[a - 6] === 0xff || (bytes[a - 2] === 0xff && (bytes[a - 1] & 0x38) === 0x10) || (bytes[a - 3] === 0xff && (bytes[a - 2] & 0x38) === 0x10)) out.push((a - base).toString(16));
    }
    return out.join(' ');
  };
  threads.turn = () => {
    before?.call(threads); const id = threads.now.id, now = performance.now(); turns.set(id, (turns.get(id) ?? 0) + 1);
    if (now < next) return; next = now + 5000; postMessage({ memory: weigh(windows, machine) });
    postMessage({ threads: threads.all.filter((t) => !t.over).map((t) => ({ id: t.id, turns: turns.get(t.id) ?? 0, why: t.held > 0 ? 'not started' : t.why, at: where(t) })) }); turns.clear();
  };
}
self.onmessage = async ({ data: { files, program, args = '', megabytes = 64, shared, canvas, watch, reports, wire, nova, settings } }) => {
  const ring = new Int32Array(shared), heard = () => windows?.net?.heard ?? Atomics.load(ring, BELL), disk = new Disk();
  files.forEach((f, id) => disk.add('C:\\nova\\' + f.path.replaceAll('/', '\\'), f.size, f.url ? served(f, id) : chosen(f.file, id)));
  // The program's settings files: the page keeps them, so that what the player chose is still there the next time.
  const changed = new Set(), words = new TextDecoder(), plain = (f) => { const b = f.data.subarray(0, f.size); return b[0] === 0xff && b[1] === 0xfe ? new TextDecoder('utf-16le').decode(b) : words.decode(b); };
  for (const [path, text] of Object.entries(settings ?? {})) disk.keep(path, new TextEncoder().encode(text));
  const make = disk.keep; disk.keep = (path, data) => {
    const f = make.call(disk, path, data), write = f.write;
    if (/\\config\\windows[^\\]*\\.*\.ini$/i.test(path)) f.write = (from, bytes) => { write(from, bytes); changed.add(f); };
    else if ((watch || reports) && /\.log$/i.test(path)) f.write = (from, bytes) => { // what the program writes to its log: all of it for finding faults, or only the problems, for the live reports
      write(from, bytes); const text = words.decode(bytes.slice()); if (watch || PROBLEM.test(text)) postMessage({ log: text });
    };
    return f;
  };
  const own = files.find((f) => f.path === program), name = program.split('/').pop(), folder = program.split('/').slice(0, -1);
  let windows, sent = 0, machine, file = null;
  const remember = (all) => { for (const f of changed) postMessage({ settings: { [f.path]: plain(f) } }); changed.clear(); if (file) { if (all || machine.many >= 64) machine.gather(); file.flush(); } };
  try {
    file = await shelf(name, own.size);
    machine = new Machine({ megabytes }); new Saved(machine, file && box(file));
    // 3D pictures go from the card straight to their own canvas. Without WebGPU, a program is told that there is no card.
    const card = canvas && await Card.open(canvas, { log: (s) => postMessage({ note: s }), shown: (width, height) => { sent = (sent + 1) | 0; if (sent % 600 === 1) remember(); if (width) postMessage({ drawn: sent, width, height }); } }).catch((e) => { postMessage({ note: e.message }); return null; });
    const host = {
      disk, letters, gpu: card ?? null, print: (text) => postMessage({ print: text }), wait: (ms) => { Atomics.wait(ring, BELL, heard(), ms); },
      wire: wire && { ...wire, bell: { cells: ring, at: BELL } }, nova, note: (s) => postMessage({ note: s }),
      screen: {
        open: (title, width, height, bare) => postMessage({ open: { title, width, height, bare } }), title: (title) => postMessage({ title }), hold: (on) => postMessage({ hold: on }), next: events(ring, heard),
        frame(pixels, width, height) {
          postMessage({ frame: pixels.buffer, width, height }, [pixels.buffer]);
          sent = (sent + 1) | 0; if (sent === 1) remember();
          const shown = Atomics.load(ring, SHOWN); // one picture may wait to be shown, not a queue of them
          if (((sent - shown) | 0) > 1) Atomics.wait(ring, SHOWN, shown, 100);
        },
      },
    };
    windows = new Windows(machine, host); windows.home = ['C:', 'nova', ...folder].join('\\');
    if (watch) watchThreads(windows, machine);
    const bytes = new Uint8Array(own.size); disk.files.get(`${windows.home}\\${name}`.toLowerCase()).read(0, bytes);
    const code = await windows.run(bytes, { name, args });
    remember(true); postMessage({ ended: code, stats: machine.stats });
  } catch (e) { try { remember(true); } catch { /* what stopped it matters more */ } postMessage({ stopped: e.message, where: String(e.stack), stats: machine?.stats }); }
  file?.close();
};

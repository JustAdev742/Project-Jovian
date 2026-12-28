// Runs one Windows program, away from the page so that the page never freezes. A Windows program expects to wait inside
// a function until something happens, and only a worker may do that. Input comes through shared memory; pictures go back as messages.
//
// With several processor cores there is one of these workers for each (core.mjs): the first has the program's main thread,
// its files and windows, the second draws, and the others do what the program gives to threads of its own.
import { PROBLEM } from '../report.mjs';
import { doze } from '../common.mjs';
import { CORE, COUNT, MANY } from '../core.mjs';
import { Machine } from '../machine.mjs';
import { Saved } from '../saved.mjs';
import { Disk, Windows } from '../windows.mjs';
import { Card } from '../gpu.mjs';
import { Pack } from '../pack.mjs';
import { WRITTEN, READ, SHOWN, BELL, FIRST, EACH, PLACES } from './ring.mjs';

// Lets the browser do its own work for a moment: finish a picture, bring an answer of the graphics card.
const door = new MessageChannel(), through = []; door.port1.onmessage = () => through.shift()(); const breathe = () => new Promise((r) => { through.push(r); door.port2.postMessage(0); });

const KINDS = ['key', 'move', 'button', 'wheel', 'focus', 'size', 'close'];

function events(ring, heard) {
  return (wait, seen) => {
    const bell = seen ?? heard(); let at = Atomics.load(ring, READ);
    if (at === Atomics.load(ring, WRITTEN)) { if (!(wait > 0)) return null; doze(ring, BELL, bell, wait); if (at === Atomics.load(ring, WRITTEN)) return null; }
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

// ---- files: the copy that is saved in this browser (pack.mjs), the ones the player chose, or a folder that the server on this PC reads. Only the pieces a program asks for.
const PIECE = 1 << 18; let most = 256; // pieces of 256 KB, and how many stay in memory
const nears = [], reads = { times: 0, mb: 0, ms: 0 }; // how much was read from the player's files, and how long that took
// fetch(file, from, to) -> bytes, now; and bring(file, from, to) -> a promise of them. What a thread asks for with ReadFile is
// brought while the others go on, and when a file is read from front to back, the next piece is on its way already.
function reader(fetch, bring) {
  const noted = (from, to, t) => { reads.times++; reads.mb += (to - from) / 2 ** 20; reads.ms += performance.now() - t; };
  const get = (f, from, to) => { const t = performance.now(), b = fetch(f, from, to); noted(from, to, t); return b; }, later = async (f, from, to) => { const t = performance.now(), b = await bring(f, from, to); noted(from, to, t); return b; };
  const near = new Map(), coming = new Map(); nears.push(near);
  const put = (key, b) => { near.delete(key); if (near.size >= most) near.delete(near.keys().next().value); near.set(key, b); };
  return (f, id) => {
    let last = -1; const piece = (n) => {
      const key = id * 1e7 + n; if (near.has(key) || n * PIECE >= f.size) return null; let p = coming.get(key);
      if (!p) { p = later(f, n * PIECE, Math.min(f.size, (n + 1) * PIECE)).then((b) => { put(key, b); }).finally(() => coming.delete(key)); p.catch(() => {}); coming.set(key, p); } return p; // one that fails is read again by read()
    };
    return {
      read(from, out) {
        const end = Math.min(f.size, from + out.length); let at = from;
        if (out.length >= PIECE * 4) { if (end > from) out.set(get(f, from, end)); return Math.max(0, end - from); }
        while (at < end) {
          const n = Math.floor(at / PIECE), key = id * 1e7 + n, b = near.get(key) ?? get(f, n * PIECE, Math.min(f.size, (n + 1) * PIECE)); put(key, b);
          const part = b.subarray(at - n * PIECE, end - n * PIECE); out.set(part, at - from); at += part.length;
        }
        return Math.max(0, end - from);
      },
      soon(from, size) {
        if (size >= PIECE * 4) return later(f, from, Math.min(f.size, from + size));
        const first = Math.floor(from / PIECE), end = Math.floor((from + size - 1) / PIECE), all = []; for (let n = first; n <= end; n++) { const p = piece(n); if (p) all.push(p); }
        if (first === last || first === last + 1) piece(end + 1); last = end;
        return all.length ? Promise.allSettled(all).then(() => null) : null;
      },
    };
  };
}
const slices = new FileReaderSync(), chosen = reader((f, from, to) => new Uint8Array(slices.readAsArrayBuffer(f.slice(from, to))), async (f, from, to) => new Uint8Array(await f.slice(from, to).arrayBuffer()));
const whole = (b, f, from, to) => { if (b?.byteLength !== to - from) throw new Error('a file of the program could not be read: ' + f.path); return new Uint8Array(b); }, part = (from, to) => `bytes=${from}-${to - 1}`;
const served = reader((f, from, to) => {
  const q = new XMLHttpRequest(); q.open('GET', f.url, false); q.responseType = 'arraybuffer'; q.setRequestHeader('range', part(from, to)); q.send();
  return whole(q.status === 206 ? q.response : null, f, from, to);
}, async (f, from, to) => { const r = await fetch(f.url, { headers: { range: part(from, to) } }); return whole(r.status === 206 ? await r.arrayBuffer() : null, f, from, to); });

// The saved copy. What a thread can wait for is unpacked by a worker beside this one. Where the browser lets only one of
// them have the files, this one does it all.
let pack = null, helper = null; const asked = new Map();
async function unpack() {
  pack = await Pack.open(); const w = new Worker('./unpack.mjs', { type: 'module' }), off = () => { helper = null; for (const { no } of asked.values()) no(new Error('the helper that unpacks has ended')); asked.clear(); };
  w.onerror = off; w.onmessage = ({ data: { ready, id, bytes, wrong } }) => { if (ready !== undefined) { if (ready) helper = w; else w.terminate(); return; } const q = asked.get(id); asked.delete(id); if (bytes) q?.yes(bytes); else q?.no(new Error(wrong)); };
}
let question = 0;
const packed = reader((f, from, to) => pack.read(f, from, to), (f, from, to) => (helper ? new Promise((yes, no) => { const id = ++question; asked.set(id, { yes, no }); helper.postMessage({ id, file: { first: f.first, size: f.size }, from, to }); }) : Promise.resolve(pack.read(f, from, to))));

// ---- translated code stays in this browser, so that a program starts faster the next time. It is only used by the same
// version of this layer, and only where the program's own code is still the same (see saved.mjs).
async function shelf(program, size, kind = 'code', files = ['core', 'decode', 'rare', 'flow', 'translate', 'wasm', 'machine', 'windows', 'saved']) {
  try {
    const parts = await Promise.all(files.map(async (n) => (await fetch(`../${n}.mjs`)).text()));
    const sum = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts.join('\n'))))].slice(0, 8).map((n) => n.toString(16).padStart(2, '0')).join('');
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(kind, { create: true }), start = `${program.toLowerCase()}-${size}-${MANY ? `${CORE}of${COUNT}-` : ''}`, name = start + sum;
    for await (const old of folder.keys()) if (old.startsWith(start) && old !== name && (MANY || !/\dof\d-/.test(old))) await folder.removeEntry(old).catch(() => {});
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
  const mb = (n) => Math.round(n / 2 ** 20), { gpu } = windows, { space, pools } = windows.common, small = [...pools].reduce((n, [size, l]) => n + size * l.length, 0);
  const cards = {}; for (const [k, v] of Object.entries(gpu?.weight ?? {})) cards[k] = k === 'count' ? v : mb(v);
  return { core: CORE, all: mb(machine.memory.buffer.byteLength), blocks: mb(space.held), most: mb(space.most), free: mb(space.free), places: space.starts.size, smallFree: mb(small), files: nears.reduce((n, m) => n + m.size, 0) / 4, modules: machine.stats.modules, functions: machine.stats.functions, code: mb(machine.stats.bytes), loose: machine.many, kept: mb(machine.saved?.end ?? 0), card: cards, reads: { times: reads.times, mb: Math.round(reads.mb), ms: Math.round(reads.ms) }, idle: Math.round(windows.threads.idled), translated: Math.round(machine.stats.ms), now: Math.round(performance.now()) };
}
// files: [{ path, size, file } or { path, size, url }] ; program: the path of the one to run
// For finding faults: every few seconds, how often each thread had its turn, what it waits for, and where in the program it is.
function watchThreads(windows, machine) {
  const threads = windows.threads, before = threads.turn, turns = new Map(), ran = new Map(); let next = performance.now() + 5000, who = null, since = performance.now(), idled = 0, was = {}, stuck = 0;
  // Where the time of the last five seconds went, in milliseconds: calls of Windows functions by name, the card, new code.
  const spent = () => {
    const { gpu } = windows;
    const now = { idle: threads.idled, code: machine.stats.ms, pipes: gpu?.stats.ms ?? 0, pipelines: gpu?.stats.pipelines ?? 0, draws: gpu?.stats.draws ?? 0, passes: gpu?.stats.passes ?? 0, frames: gpu?.stats.frames ?? 0, sets: gpu?.stats.sets ?? 0, fresh: gpu?.stats.fresh ?? 0, functions: machine.stats.functions, sent: gpu?.stats.sent ?? 0, ...Object.fromEntries([...threads.waited].map(([k, v]) => [k, v])) }, calls = {}, out = { of: Math.round(performance.now() - (was.at ?? 0)) };
    for (const [n, c] of windows.used) calls[n] = [c.calls, c.ms ?? 0]; for (const k in now) out[k] = Math.round(now[k] - (was.now?.[k] ?? 0));
    const l = Object.entries(calls).map(([n, [a, b]]) => [n, a - (was.calls?.[n]?.[0] ?? 0), Math.round((b - (was.calls?.[n]?.[1] ?? 0)) * 10) / 10]); out.windows = Math.round(l.reduce((n, x) => n + x[2], 0)); out.calls = l.reduce((n, x) => n + x[1], 0);
    if (gpu) { out.sizes = [...(gpu.sizes ?? [])].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${k} ${Math.round(v / 1024)} kB`); gpu.sizes = new Map(); }
    out.top = l.sort((a, b) => b[2] - a[2]).slice(0, 24).map((x) => x.join(' ')); out.often = l.sort((a, b) => b[1] - a[1]).slice(0, 16).map((x) => x.join(' ')); was = { at: performance.now(), now, calls }; return out;
  };
  setInterval(() => { const n = threads.turns; if (n === stuck && !CORE) postMessage({ note: `nothing has run for a while: thread ${threads.now?.id} ${threads.now?.why || 'waits for something of the browser'}` }); stuck = n; }, 5000);
  const where = (t) => {
    const { view, bytes } = machine, { base, size } = windows.exe ?? { base: 0, size: 0 }, out = [], from = t === threads.now ? Number(machine.regs[4]) : Number(new DataView(t.saved[0].buffer).getBigUint64(32, true));
    for (let p = from - (from % 8); p < Math.min(from + 0x4000, t.stack ?? 0) && out.length < 16; p += 8) {
      const a = Number(view.getBigUint64(p, true)); if (a <= base + 0x1000 || a >= base + size) continue;
      if (bytes[a - 5] === 0xe8 || bytes[a - 6] === 0xff || (bytes[a - 2] === 0xff && (bytes[a - 1] & 0x38) === 0x10) || (bytes[a - 3] === 0xff && (bytes[a - 2] & 0x38) === 0x10)) out.push((a - base).toString(16));
    }
    return out.join(' ');
  };
  threads.turn = () => {
    before?.call(threads); const id = threads.now.id, now = performance.now(); turns.set(id, (turns.get(id) ?? 0) + 1); if (who !== null) ran.set(who, (ran.get(who) ?? 0) + now - since - (threads.idled - idled)); who = id; since = now; idled = threads.idled;
    if (now < next) return; next = now + 5000; postMessage({ memory: { ...weigh(windows, machine), spent: spent(), ran: [...ran].map(([k, v]) => [k, Math.round(v)]).filter((x) => x[1]).sort((a, b) => b[1] - a[1]).slice(0, 12) } }); ran.clear();
    postMessage({ core: CORE, threads: threads.all.filter((t) => !t.over).map((t) => ({ id: t.id, turns: turns.get(t.id) ?? 0, why: t.held() > 0 ? 'not started' : t.why, at: where(t) })) }); turns.clear();
  };
}
// What the first core says once the program's memory is there, and the page passes on to the others.
let team = null; const together = () => new Promise((go) => { team = go; });
self.onmessage = ({ data }) => { if (data.ready) team?.(); else void (CORE ? help(data) : run(data)); };

// What this layer lacks or gets wrong does not end the program (see windows.mjs): the page is told, and Nova's server hears of it.
const missing = (kind, text, more) => postMessage({ missing: { kind, text, more } });
const short = () => { most = Math.min(most, 32); for (const near of nears) for (const key of near.keys()) { if (near.size <= most) break; near.delete(key); } }; // the device has no memory left: files can be read again
// The browser's words for what a program did wrong, in ours.
const words = (e) => { const s = e.message; if (!(e instanceof WebAssembly.RuntimeError)) return s; return /out of bounds/.test(s) && /memory/.test(s) ? 'the program used memory that it does not have' : /divide|remainder/.test(s) ? 'the program divided by zero' : /null|signature|table/.test(s) ? 'the program called a function that is not there' : `the program went wrong: ${s}`; };
const failed = (e, machine) => postMessage({ stopped: words(e), where: `core ${CORE}: ${e.message}\n${e.stack}`, stats: machine?.stats });

const small = (memory) => memory < 4 || navigator.hardwareConcurrency <= 4; // an old laptop or a phone
// Saves what there is to remember, now and then while the program runs.
function keep(windows, remember) { const { threads } = windows, before = threads.turn; let last = performance.now(); threads.turn = () => { before?.call(threads); const now = performance.now(); if (now - last > 15000) { last = now; remember(); } }; }
// 3D pictures go from the card straight to their own canvas. Without WebGPU, a program is told that there is no card.
async function graphics(canvas, name, size) {
  let sent = 0; const card = canvas && await Card.open(canvas, { log: (s) => postMessage({ note: s }), shown: (width, height) => { sent = (sent + 1) | 0; if (width) postMessage({ drawn: sent, width, height }); }, lost: (why) => postMessage({ stopped: why, where: '' }) }).catch((e) => { postMessage({ note: e.message }); return null; });
  const file = card && await shelf(name, size, 'pictures', ['shaders', 'gpu', 'formats']); if (file) card.remember(box(file)); // the graphics programs of earlier visits
  return { card: card ?? null, drawn: file };
}
const named = (machine, windows) => { machine.naming = (a) => { const l = [windows.exe, ...windows.libraries.values()].find((x) => x && a >= x.base && a < x.base + x.size); return l ? `${l === windows.exe ? 'exe' : l.path.split('\\').pop()}+${(a - l.base).toString(16)}` : a.toString(16); }; }; // for profiles: functions by their place in the program

// A core that helps: it has no program of its own to start, only the threads that it is given.
async function help({ memory: given, shared, canvas, name, size, watch, device }) {
  let file = null, drawn = null, machine;
  try {
    file = await shelf(name, size); machine = new Machine({ memory: given }); new Saved(machine, file && box(file));
    const g = await graphics(canvas, name, size); drawn = g.drawn;
    const windows = new Windows(machine, { memory: device, size: small(device) ? [1280, 720] : null, gpu: g.card, breathe, missing, short, note: (s) => postMessage({ note: s }), bells: [[new Int32Array(shared), BELL]] }); windows.meter = !!watch;
    keep(windows, () => { if (file) { if (machine.many >= 64) machine.gather(); file.flush(); } drawn?.flush(); });
    if (watch) watchThreads(windows, machine); if (watch === 'names') named(machine, windows);
    postMessage({ ready: CORE }); await windows.help();
  } catch (e) { failed(e, machine); }
}

async function run({ files, program, args = '', megabytes = 64, shared, canvas, watch, reports, wire, nova, settings, memory = navigator.deviceMemory ?? 4 }) {
  if (memory < 4) most = 64;
  const ring = new Int32Array(shared), heard = () => windows?.net?.heard ?? Atomics.load(ring, BELL), disk = new Disk();
  if (files.some((f) => f.first !== undefined)) try { await unpack(); } catch (e) { postMessage({ stopped: /access|lock|modif/i.test(`${e.name} ${e.message}`) ? 'the saved game is open in another tab' : e.message, where: e.stack }); return; }
  files.forEach((f, id) => { const { read, soon } = f.url ? served(f, id) : f.first !== undefined ? packed(f, id) : chosen(f.file, id); disk.add('C:\\nova\\' + f.path.replaceAll('/', '\\'), f.size, read, soon); });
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
  let windows, sent = 0, machine, file = null, drawn = null;
  const remember = (all) => { for (const f of changed) postMessage({ settings: { [f.path]: plain(f) } }); changed.clear(); if (file) { if (all || machine.many >= 64) machine.gather(); file.flush(); } drawn?.flush(); };
  try {
    file = await shelf(name, own.size);
    machine = new Machine({ megabytes }); new Saved(machine, file && box(file));
    if (MANY) { const all = together(); postMessage({ team: { memory: machine.memory, shared, name, size: own.size, watch, device: memory }, canvas }, canvas ? [canvas] : []); await all; canvas = null; }
    const g = await graphics(canvas, name, own.size), { card } = g; drawn = g.drawn;
    const host = {
      disk, letters, memory, size: small(memory) ? [1280, 720] : null, gpu: card, bells: [[ring, BELL]], print: (text) => postMessage({ print: text }), wait: (ms, bell) => { doze(ring, BELL, bell ?? heard(), ms); }, breathe,
      rest: (ms, bell) => { const r = Atomics.waitAsync(ring, BELL, bell ?? heard(), ms); return r.async ? r.value : null; },
      missing, short, wire: wire && { ...wire, bell: { cells: ring, at: BELL } }, nova, note: (s) => postMessage({ note: s }),
      screen: {
        open: (title, width, height, bare) => postMessage({ open: { title, width, height, bare } }), title: (title) => postMessage({ title }), hold: (on) => postMessage({ hold: on }), next: events(ring, heard),
        frame(pixels, width, height) {
          postMessage({ frame: pixels.buffer, width, height }, [pixels.buffer]);
          sent = (sent + 1) | 0;
          const shown = Atomics.load(ring, SHOWN); // one picture may wait to be shown, not a queue of them
          if (((sent - shown) | 0) > 1) Atomics.wait(ring, SHOWN, shown, 100);
        },
      },
    };
    windows = new Windows(machine, host); windows.home = ['C:', 'nova', ...folder].join('\\'); windows.meter = !!watch;
    keep(windows, remember);
    if (watch) watchThreads(windows, machine); if (watch === 'names') named(machine, windows);
    const bytes = new Uint8Array(own.size); disk.files.get(`${windows.home}\\${name}`.toLowerCase()).read(0, bytes);
    const code = await windows.run(bytes, { name, args });
    remember(true); postMessage({ ended: code, stats: machine.stats });
  } catch (e) { try { remember(true); } catch { /* what stopped it matters more */ } failed(e, machine); }
  file?.close(); drawn?.close();
}

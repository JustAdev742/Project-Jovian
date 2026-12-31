// Runs one Windows program, away from the page so that the page never freezes. A Windows program expects to wait inside
// a function until something happens, and only a worker may do that. Input comes through shared memory; pictures go back as messages.
//
// With several processor cores there is one of these workers for each (core.mjs): the first has the program's main thread,
// its files and windows, the second draws, and the others do what the program gives to threads of its own.
import { JUMPS, pauses } from '../jumps.mjs';
import { PROBLEM } from '../report.mjs';
const CHOICE = /(?:panel activated complete|Adding (pop) for panel): (SubgameSelectScreen|AthenaNewsModal)/g; // 1.10 asks which game it should be, or shows its news; pop: it is over
import { Brush, HEAD } from '../brush.mjs';
import { doze } from '../common.mjs';
import { CORE, COUNT, MANY } from '../core.mjs';
import { Machine } from '../machine.mjs';
import { Saved } from '../saved.mjs';
import { Disk, Windows } from '../windows.mjs';
import { frugal, open } from './easel.mjs';
import { Hatch } from './hatch.mjs';
import { WRITTEN, READ, SHOWN, BELL, PULSE, FIRST, EACH, PLACES } from './ring.mjs';
import { box, shelf } from './shelf.mjs';
import { free, tidied } from '../tidy.mjs';

// Lets the browser do its own work for a moment: finish a picture, bring an answer of the graphics card.
const door = new MessageChannel(), through = []; door.port1.onmessage = () => through.shift()(); const breathe = () => new Promise((r) => { through.push(r); door.port2.postMessage(0); });

const KINDS = ['key', 'move', 'button', 'wheel', 'focus', 'size', 'close', 'match'];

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
      case 'match': return { kind: 'match' };
      default: return { kind: 'close' };
    }
  };
}

// ---- files: the copy that is saved in this browser (pack.mjs), the ones the player chose, or a folder that the server on this PC reads. Only the pieces a program asks for.
const PIECE = 1 << 18; let most = 256; // pieces of 256 KB, and how many stay in memory
const nears = [], reads = { times: 0, mb: 0, ms: 0 }; // how much was read from the player's files, and how long that took
let trace = null; // for finding out which pieces of its files a game really uses: a set of 'path|piece' and 'path@where it began'
const used = (f, from, to) => { for (let n = Math.floor(from / PIECE); n * PIECE < to; n++) trace.add(`${f.path}|${n}`); trace.add(`${f.path}@${from}`); };
// What a thread asks for with ReadFile is brought while the others go on, and when a file is read from front to back, the next piece is
// on its way already. For files that lie as they are: fetch(file, from, to) -> bytes, now; and bring(file, from, to) -> a promise of them.
function reader(fetch, bring) {
  const noted = (from, to, t) => { reads.times++; reads.mb += (to - from) / 2 ** 20; reads.ms += performance.now() - t; };
  const get = (f, from, to) => { const t = performance.now(), b = fetch(f, from, to); noted(from, to, t); return b; }, later = async (f, from, to) => { const t = performance.now(), b = await bring(f, from, to); noted(from, to, t); return b; };
  const near = new Map(), coming = new Map(); nears.push(near);
  const put = (key, b) => { near.delete(key); if (near.size >= most) { const [old, bytes] = near.entries().next().value; near.delete(old); free(bytes); } near.set(key, b); };
  return (f, id) => {
    let last = -1; const piece = (n) => {
      const key = id * 1e7 + n; if (near.has(key) || n * PIECE >= f.size) return null; let p = coming.get(key);
      if (!p) { p = later(f, n * PIECE, Math.min(f.size, (n + 1) * PIECE)).then((b) => { put(key, b); }).finally(() => coming.delete(key)); p.catch(() => {}); coming.set(key, p); } return p; // one that fails is read again by read()
    };
    return {
      read(from, out) {
        const end = Math.min(f.size, from + out.length); let at = from; if (trace) used(f, from, end);
        if (out.length >= PIECE * 4) { if (end > from) { const b = get(f, from, end); out.set(b); free(b); } return Math.max(0, end - from); }
        while (at < end) {
          const n = Math.floor(at / PIECE), key = id * 1e7 + n, b = near.get(key) ?? get(f, n * PIECE, Math.min(f.size, (n + 1) * PIECE)); put(key, b);
          const part = b.subarray(at - n * PIECE, end - n * PIECE); out.set(part, at - from); at += part.length;
        }
        return Math.max(0, end - from);
      },
      soon(from, size) {
        if (size >= PIECE * 4) { if (trace) used(f, from, Math.min(f.size, from + size)); return later(f, from, Math.min(f.size, from + size)); }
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

// The saved copy, which a worker beside this one reads and unpacks (unpack.mjs), or the game that is still arriving (stream.mjs). A phone
// keeps few pieces: in real matches, a game that reads 9,700 times has to unpack 6,400 pieces with 256 places, 6,900 with 64 and 7,200 with 24.
let hatch = null; const LINES = 30000; // LINES: a saved copy answers at once. If it hasn't after so long, its worker is gone
const take = (port, few, patience) => { const h = hatch = new Hatch(port, few ? 24 : 64, { patience, noted: (bytes) => { reads.times++; reads.mb += bytes / 2 ** 20; } }); nears.push(h); return h; };
const unpack = (few) => new Promise((yes, no) => {
  const w = new Worker('./unpack.mjs', { type: 'module' }), h = take(w, few, LINES);
  w.onerror = (e) => { const wrong = `what unpacks the game has stopped: ${e.message}`; h.lost(wrong); no(new Error(wrong)); }; w.onmessage = ({ data: m }) => { if (m.gaps) missed(m.gaps); else if (m.empty) h.empty = m.empty; else if (m.ready === undefined) h.heard(m); else if (m.ready) yes(); else no(new Error(m.busy ? 'the saved game is open in another tab' : m.wrong)); };
});
const flowing = ({ port }, few) => { const h = take(port, few, Infinity); port.onmessage = ({ data: m }) => { if (m.gaps) missed(m.gaps); else h.heard(m); }; };
// A small copy leaves out what no match needs (see pack.mjs). If the game asks for some of it anyway, it gets empty pictures
// instead of an end, and the report says which pieces, so that the list can be put right.
let absent = 0; const missed = (all) => { if ((absent += all.length) - all.length < 200) postMessage({ note: `the small copy lacks ${all.length} piece${all.length === 1 ? '' : 's'} the game asked for: ${all.slice(0, 20).join(' ')}` }); };
const CHUNK = 1 << 16, bare = new Set(); // the parts of a piece that were emptied because no match needs them (empties() in pack.mjs), and that this game asked for after all
const look = (f, from, to) => { const { empty } = hatch; if (empty) for (let c = Math.floor(from / CHUNK); c * CHUNK < to; c++) if (empty[f.first + (c >> 2)] >> (c & 3) & 1 && bare.size < 200 && !bare.has(f.first * 4 + c)) { bare.add(f.first * 4 + c); postMessage({ note: `the small copy is empty where the game reads: ${f.path.split('/').pop()} at ${c} times 64 KB` }); } };
function packed(f) { // the same two questions as from reader()
  let last = -1; return {
    read(from, out) { if (trace) used(f, from, Math.min(f.size, from + out.length)); look(f, from, Math.min(f.size, from + out.length)); return hatch.read(f, from, out); },
    soon(from, size) { look(f, from, Math.min(f.size, from + size)); const first = Math.floor(from / PIECE), next = first === last || first === last + 1; last = Math.floor((from + size - 1) / PIECE); return hatch.soon(f, from, size, next); },
  };
}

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
  const frames = gpu?.stats.frames ?? 0, passes = gpu?.tally ? [...gpu.tally].map(([k, v]) => [k, ...v]).sort((x, y) => y[2] - x[2]) : []; if (gpu) { gpu.tally = new Map(); gpu.now_ = [0, 0, 0]; } const over = frames - (weigh.was ?? 0); weigh.was = frames; // per picture: [what is drawn on, passes, draws, draws that only ask whether something can be seen]
  const cards = {}; for (const [k, v] of Object.entries(gpu?.weight ?? {})) cards[k] = k === 'count' ? v : mb(v);
  return { passes: over ? passes.slice(0, 40).map(([k, ...v]) => [k, ...v.map((x) => +(x / over).toFixed(1))]) : [], core: CORE, all: mb(machine.memory.buffer.byteLength), blocks: mb(space.held), most: mb(space.most), free: mb(space.free), places: space.starts.size, smallFree: mb(small), files: nears.reduce((n, m) => n + m.size, 0) / 4, modules: machine.stats.modules, functions: machine.stats.functions, code: mb(machine.stats.bytes), loose: machine.many, kept: mb(machine.saved?.end ?? 0), card: cards, forms: gpu ? Object.fromEntries([...gpu.forms].filter((x) => x[1][0]).map(([k, [n, b]]) => [k, [n, mb(b)]])) : null, packed: gpu?.repack?.blocks, reads: { times: reads.times, mb: Math.round(reads.mb), ms: Math.round(reads.ms + (hatch?.slept ?? 0)) }, idle: Math.round(windows.threads.idled), translated: Math.round(machine.stats.ms), now: Math.round(performance.now()) };
}
// files: [{ path, size, file } or { path, size, url }] ; program: the path of the one to run
// Where in the program a thread is: the places its call stack says it goes back to, the nearest first, counted from where the program begins.
const wayBack = (machine, windows, t, many = 16) => {
  const { view, bytes } = machine, { base, size } = windows.exe ?? { base: 0, size: 0 }, out = [], from = windows.threads.top(t);
  for (let p = from - (from % 8); p < Math.min(from + 0x4000, t.stack ?? 0) && out.length < many; p += 8) {
    const a = Number(view.getBigUint64(p, true)); if (a <= base + 0x1000 || a >= base + size) continue;
    if (bytes[a - 5] === 0xe8 || bytes[a - 6] === 0xff || (bytes[a - 2] === 0xff && (bytes[a - 1] & 0x38) === 0x10) || (bytes[a - 3] === 0xff && (bytes[a - 2] & 0x38) === 0x10)) out.push((a - base).toString(16));
  }
  return out.join(' ');
};
// What a stop is noted with, so that a fault on a device nobody can look into can be found: the thread, its way back, and its stack just there.
const scene = (machine, windows) => {
  try {
    const t = windows.threads.now, top = windows.threads.top(t), at = top - (top % 8), l = wayBack(machine, windows, t, 40).split(' '), out = [`thread ${t.id}, stack at ${top.toString(16)} of ${(t.stack ?? 0).toString(16)}, the program at ${windows.exe.base.toString(16)}`];
    for (let k = 0; k < l.length; k += 16) out.push(`back to ${l.slice(k, k + 16).join(' ')}`);
    for (let k = -8; k < 8; k += 8) out.push(`${k < 0 ? 'below' : 'above'} ${Array.from({ length: 8 }, (_, n) => machine.view.getBigUint64(at + (k + n) * 8, true).toString(16)).join(' ')}`);
    return out;
  } catch { return []; }
};
// For finding faults: every few seconds, how often each thread had its turn, what it waits for, and where in the program it is.
function watchThreads(windows, machine) {
  const threads = windows.threads, before = threads.turn, turns = new Map(), ran = new Map(), told = new Set(); let next = performance.now() + 5000, who = null, since = performance.now(), idled = 0, was = {}, stuck = 0;
  // Where the time of the last five seconds went, in milliseconds: calls of Windows functions by name, the card, new code.
  const spent = () => {
    const { gpu } = windows;
    const now = { idle: threads.idled, code: machine.stats.ms, pipes: gpu?.stats.ms ?? 0, pipelines: gpu?.stats.pipelines ?? 0, draws: gpu?.stats.draws ?? 0, passes: gpu?.stats.passes ?? 0, frames: gpu?.stats.frames ?? 0, sets: gpu?.stats.sets ?? 0, fresh: gpu?.stats.fresh ?? 0, functions: machine.stats.functions, sent: gpu?.stats.sent ?? 0, ...Object.fromEntries([...threads.waited].map(([k, v]) => [k, v])) }, calls = {}, out = { of: Math.round(performance.now() - (was.at ?? 0)) };
    for (const [n, c] of windows.used) calls[n] = [c.calls, c.ms ?? 0]; for (const k in now) out[k] = Math.round(now[k] - (was.now?.[k] ?? 0));
    const l = Object.entries(calls).map(([n, [a, b]]) => [n, a - (was.calls?.[n]?.[0] ?? 0), Math.round((b - (was.calls?.[n]?.[1] ?? 0)) * 10) / 10]); out.windows = Math.round(l.reduce((n, x) => n + x[2], 0)); out.calls = l.reduce((n, x) => n + x[1], 0);
    if (gpu) { out.sizes = [...(gpu.sizes ?? [])].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${k} ${Math.round(v / 1024)} kB`); gpu.sizes = new Map(); if (gpu.late) { out.late = gpu.late; gpu.late = {}; } }
    out.top = l.sort((a, b) => b[2] - a[2]).slice(0, 24).map((x) => x.join(' ')); out.often = l.sort((a, b) => b[1] - a[1]).slice(0, 16).map((x) => x.join(' ')); was = { at: performance.now(), now, calls }; return out;
  };
  setInterval(() => { const n = threads.turns; if (n === stuck && !CORE) postMessage({ note: `nothing has run for a while: thread ${threads.now?.id} ${threads.now?.why || 'waits for something of the browser'}` }); stuck = n; }, 5000);
  const where = (t) => wayBack(machine, windows, t);
  threads.turn = () => {
    before?.call(threads); const id = threads.now.id, now = performance.now(); turns.set(id, (turns.get(id) ?? 0) + 1); if (who !== null) ran.set(who, (ran.get(who) ?? 0) + now - since - (threads.idled - idled)); who = id; since = now; idled = threads.idled;
    if (now < next) return; next = now + 5000; if (trace?.size) { postMessage({ touched: [...trace].filter((x) => !told.has(x) && told.add(x)) }); trace.clear(); } postMessage({ memory: { ...weigh(windows, machine), spent: spent(), ran: [...ran].map(([k, v]) => [k, Math.round(v)]).filter((x) => x[1]).sort((a, b) => b[1] - a[1]).slice(0, 12) } }); ran.clear();
    postMessage({ core: CORE, threads: threads.all.filter((t) => !t.over).map((t) => ({ id: t.id, turns: turns.get(t.id) ?? 0, why: t.held() > 0 ? 'not started' : t.why, at: where(t) })) }); turns.clear();
  };
}
// What the first core says once the program's memory is there, and the page passes on to the others.
let team = null; const together = () => new Promise((go) => { team = go; });
self.onmessage = ({ data }) => { if (data.ready) team?.(); else void (CORE ? help(data) : run(data)); };

// What this layer lacks or gets wrong does not end the program (see windows.mjs): the page is told, and Nova's server hears of it.
const missing = (kind, text, more) => postMessage({ missing: { kind, text, more } });
const short = () => { most = Math.min(most, 32); for (const near of nears) if (near !== hatch) for (const [key, b] of near) { if (near.size <= most) break; near.delete(key); free(b); } }; // the device has no memory left: files can be read again
// The browser's words for what a program did wrong, in ours.
const words = (e) => { const s = e.message; if (!(e instanceof WebAssembly.RuntimeError)) return s; return /out of bounds/.test(s) && /memory/.test(s) ? 'the program used memory that it does not have' : /divide|remainder/.test(s) ? 'the program divided by zero' : /null|signature|table/.test(s) ? 'the program called a function that is not there' : `the program went wrong: ${s}`; };
const failed = (e, machine, windows) => postMessage({ stopped: words(e), where: `core ${CORE}: ${e.message}\n${e.stack}`, scene: machine && windows ? scene(machine, windows) : [], stats: machine?.stats });

const small = (memory) => memory < 4 || navigator.hardwareConcurrency <= 4; // an old laptop or a phone
// The screen a program is told about. shape: how much wider than high a phone's is; the game then fills it, without bars.
const screen = (memory, shape) => (shape ? [1280, Math.round(1280 / Math.max(1.6, Math.min(2.3, shape)) / 8) * 8] : small(memory) ? [1280, 720] : null);
// Saves what there is to remember, now and then while the program runs, and lets the page see that it runs.
function keep(windows, shared, remember) { const { threads } = windows, before = threads.turn, ring = new Int32Array(shared); let last = performance.now(); threads.turn = () => { before?.call(threads); ring[PULSE + CORE]++; const now = performance.now(); if (now - last > 15000) { last = now; remember(); } }; }
// Drawing has a worker of its own (painter.mjs), which is told what to do through the memory `brush`; or this core does it
// itself. Without WebGPU, a program is told that there is no card.
async function graphics({ canvas, brush, name, size, memory, phone }) {
  if (!brush) return open({ canvas, name, size, memory, phone, say: postMessage.bind(self) });
  const I = new Int32Array(brush), r = Atomics.waitAsync(I, HEAD.STATE, 0); if (r.async) await r.value;
  return { card: Atomics.load(I, HEAD.STATE) === 1 ? new Brush(brush, frugal(memory, phone)) : null, drawn: null };
}
const fit = (width, height) => postMessage({ fit: [width, height] }); // the window's new size comes back as if the player had changed it
const bells = (shared, brush) => [[new Int32Array(shared), BELL], brush && [new Int32Array(brush), HEAD.BELL]];
const named = (machine, windows) => { machine.naming = (a) => { const l = [windows.exe, ...windows.libraries.values()].find((x) => x && a >= x.base && a < x.base + x.size); return l ? `${l === windows.exe ? 'exe' : l.path.split('\\').pop()}+${(a - l.base).toString(16)}` : a.toString(16); }; }; // for profiles: functions by their place in the program

// A core that helps: it has no program of its own to start, only the threads that it is given.
async function help({ memory: given, shared, sound, canvas, brush, name, size, watch, device, phone, shape }) {
  let file = null, drawn = null, machine, windows;
  try {
    file = await shelf(name, size); machine = new Machine({ memory: given }); new Saved(machine, file && box(file));
    const g = CORE === 1 ? await graphics({ canvas, brush, name, size, memory: device, phone }) : { card: null, drawn: null }; drawn = g.drawn;
    windows = new Windows(machine, { memory: device, size: screen(device, shape), gpu: g.card, breathe, missing, short, note: (s) => postMessage({ note: s }), fit, sound, bells: bells(shared, brush) }); windows.meter = !!watch && watch !== 'quiet';
    keep(windows, shared, () => { if (file) { if (machine.many >= 64) machine.gather(); file.flush(); } drawn?.flush(); });
    if (watch) watchThreads(windows, machine); if (watch === 'names') named(machine, windows);
    postMessage({ ready: CORE }); await windows.help();
  } catch (e) { failed(e, machine, windows); }
}

async function run({ files, program, args = '', megabytes = 64, shared, sound, canvas, brush, watch, reports, wire, nova, match, settings, phone = false, shape = 0, memory = navigator.deviceMemory ?? 4, stream, noted }) {
  const step = noted ? (text) => postMessage({ step: text }) : () => {}; step(`the worker runs, jumps ${JUMPS ? 'as jumps' : 'as calls'}`);
  if (noted && !JUMPS) try { await pauses((text) => { step(text); return new Promise((r) => setTimeout(r, 40)); }); } catch (e) { step(`pausing failed: ${e.message}`); } // each is written down before it is tried
  if (memory < 4) most = 64;
  const ring = new Int32Array(shared), heard = () => windows?.net?.heard ?? Atomics.load(ring, BELL), disk = new Disk();
  if (stream) flowing(stream, memory < 4); else if (files.some((f) => f.first !== undefined)) try { await unpack(memory < 4); } catch (e) { postMessage({ stopped: e.message, where: e.stack }); return; }
  step('its files are open');
  files.forEach((f, id) => { const { read, soon } = f.url ? served(f, id) : f.first !== undefined ? packed(f) : chosen(f.file, id); disk.add('C:\\nova\\' + f.path.replaceAll('/', '\\'), f.size, read, soon); });
  // The program's settings files: the page keeps them, so that what the player chose is still there the next time.
  const changed = new Set(), words = new TextDecoder(), plain = (f) => { const b = f.data.subarray(0, f.size); return b[0] === 0xff && b[1] === 0xfe ? new TextDecoder('utf-16le').decode(b) : words.decode(b); };
  for (const [path, text] of Object.entries(settings ?? {})) disk.keep(path, new TextEncoder().encode(text));
  const make = disk.keep; disk.keep = (path, data) => {
    const f = make.call(disk, path, data), write = f.write;
    if (/\\config\\windows[^\\]*\\.*\.ini$/i.test(path)) f.write = (from, bytes) => { write(from, bytes); changed.add(f); };
    else if ((watch || reports) && /\.log$/i.test(path)) f.write = (from, bytes) => { // what the program writes to its log: all of it for finding faults, or only the problems, for the live reports
      write(from, bytes); const text = words.decode(bytes.slice()); if (watch || PROBLEM.test(text)) postMessage({ log: text }); const asks = [...text.matchAll(CHOICE)].at(-1); if (asks) postMessage({ choose: asks[1] ? '' : asks[2] });
    };
    return f;
  };
  const own = files.find((f) => f.path === program), name = program.split('/').pop(), folder = program.split('/').slice(0, -1), early = own.first !== undefined ? hatch.begin(own) : null; // the program itself is read while everything else is made ready
  let windows, sent = 0, machine, file = null, drawn = null;
  const remember = (all) => { for (const f of changed) postMessage({ settings: { [f.path]: plain(f) } }); changed.clear(); if (file) { if (all || machine.many >= 64) machine.gather(); file.flush(); } drawn?.flush(); };
  try {
    file = await shelf(name, own.size);
    machine = new Machine({ megabytes }); new Saved(machine, file && box(file)); step(`${megabytes} MB to begin with, ${file ? machine.saved.at.size : 'no file, 0'} functions from before`);
    if (noted) { const grown = machine.refresh; let last = 0; machine.refresh = function () { grown.call(this); const mb = this.bytes.length / 2 ** 20; if (mb - last >= 64) { last = mb; step(`the program has ${mb} MB`); } }; }
    if (MANY) { const all = together(); postMessage({ team: { memory: machine.memory, shared, sound, name, size: own.size, brush, watch, device: memory, phone, shape }, canvas }, canvas ? [canvas] : []); await all; canvas = null; }
    const g = MANY ? { card: null, drawn: null } : await graphics({ canvas, brush, name, size: own.size, memory, phone }), { card } = g; drawn = g.drawn;
    step(card ? 'the graphics card is there' : 'no graphics card');
    const host = {
      disk, letters, memory, sound, size: screen(memory, shape), gpu: card, fit, bells: bells(shared, brush), heard: brush && heard, print: (text) => postMessage({ print: text }), wait: (ms, bell) => { doze(ring, BELL, bell ?? heard(), ms); }, breathe,
      rest: (ms, bell) => { const r = Atomics.waitAsync(ring, BELL, bell ?? heard(), ms); return r.async ? r.value : null; },
      missing, short, wire: wire && { ...wire, bell: { cells: ring, at: BELL } }, nova, match: match && 'C:\\nova\\' + match.replaceAll('/', '\\'), brought: (wrong) => postMessage({ brought: wrong }), told: (phase, players) => postMessage({ told: [phase, players] }), note: (s) => postMessage({ note: s }),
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
    windows = new Windows(machine, host); windows.home = ['C:', 'nova', ...folder].join('\\'); windows.meter = !!watch && watch !== 'quiet';
    keep(windows, shared, remember);
    if (watch) { trace = new Set(); watchThreads(windows, machine); } if (watch === 'names') named(machine, windows);
    const whole = () => { let b = early?.(); if (!b) disk.files.get(`${windows.home}\\${name}`.toLowerCase()).read(0, b = new Uint8Array(own.size)); if (trace) used(own, 0, own.size); step('the program is read'); return b; }; // windows.mjs gives the 79 MB of 1.10's back once they are copied to their place
    if (noted) { const before = windows.threads.turn; let last = 0; windows.threads.turn = () => { before?.call(windows.threads); const now = performance.now(); if (now - last > (now < 15000 ? 250 : 2000)) { last = now; step(`runs: ${windows.threads.all.filter((t) => !t.over).length} threads, ${machine.stats.functions} functions translated, ${Math.round(machine.stats.bytes / 2 ** 20)} MB of code, ${reads.times} reads, ${Math.round(reads.mb)} MB read, the game holds ${Math.round(windows.common.space.held / 2 ** 20)} MB, cleaned ${tidied.done} of ${tidied.asked}, refused ${tidied.refused}, ${machine.saved.box ? `${Math.round(machine.saved.end / 2 ** 20)} MB saved` : 'nothing is saved'}`); } }; }
    const code = await windows.run(whole, { name, args });
    remember(true); postMessage({ ended: code, stats: machine.stats });
  } catch (e) { try { remember(true); } catch { /* what stopped it matters more */ } failed(e, machine, windows); }
  file?.close(); drawn?.close();
}

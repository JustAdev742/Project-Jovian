// The sound of a program. Every voice it has lies in memory (the desk) that its threads and the browser's own sound thread
// share: the program writes there what should be heard (sound.mjs), and the sound thread mixes it, 128 frames at a time
// (page/speaker.mjs). So nobody waits for anybody, and a slow picture doesn't make the sound stutter.
//
// If the sound thread stands still, because the browser doesn't allow sound yet or an incoming call took it away, the program
// itself moves the voices on without mixing them. A game that waits for the end of a sound is never stuck.
//
// Windows tells a program in the middle of its mixing that a piece of a sound has ended, and what the program submits right
// then still plays without a gap. Games count on that. This sound thread can't wait for an answer, so it says so AHEAD of
// time. Only the function that is told sees the piece as over; to the rest of the program it still plays, and nobody cuts
// off the end of a sound.
import { Equalizer, Reverb } from './effects.mjs';

export const RATE = 48000, BLOCK = 128, VOICES = 256, CHANNELS = 8, SENDS = 4, EFFECTS = 4, QUEUE = 64, AHEAD = .25;
const PAGE = 4096, EVENTS = 1024, SEND_SIZE = 72, EFFECT_SIZE = 28, BUFFER_SIZE = 12, GOES_ON = 255;

// The desk begins with these numbers (4 bytes each, some of them floats).
export const D = {
  MIXING: 0, // held while a block is mixed
  BLOCKS: 1, BEAT: 2, SILENT: 3, // how many blocks were mixed, when the last one was, and whether the program does it itself
  TOP: 4, MASTER: 5, ON: 6, HEARD: 7, // voices that were ever used, the last one of all (+ 1), whether the engine runs, voices that want to hear what happens
  EVENTS: 8, LOCK: 9, FULL: 10, SOUNDING: 11, LEFT: 12, RIGHT: 13, ENGINES: 14, CALLING: 15, LATE: 16, // what happened, how many times there was no room, voices that sound, how loud it is, engines that a program holds, the voice that a program hears of right now (+ 1), and how many times what comes next came too late
};
// Each voice: what it is, how it plays, where it goes, what changes it, and what waits to be played.
export const V = {
  KIND: 0, MARK: 1, PLAYING: 2, CHANNELS: 3, RATE: 4, RATIO: 5, VOLUME: 6, STAGE: 7, FORM: 8, HEARD: 9, FLUSH: 10, FLUSH_TO: 11, FLUSHED: 12, EXIT: 13, EXITED: 14,
  WRITTEN: 15, READ: 16, WAITING: 17, PLAYED: 18, POSITION: 19, LOOPS: 20, BEGUN: 21, SENDS: 22, MOST: 23, CALL: 24, FILTER: 26, OUT: 30, EFFECTS: 31, VOLUMES: 32,
  SEND: 40, EFFECT: 40 + SENDS * SEND_SIZE, QUEUE: 40 + SENDS * SEND_SIZE + EFFECTS * EFFECT_SIZE, FLAGS: 40 + SENDS * SEND_SIZE + EFFECTS * EFFECT_SIZE + QUEUE * BUFFER_SIZE,
};
export const KIND = { NONE: 0, SOURCE: 1, MIX: 2, MASTER: 3 }; // MARK: changes each time the place is used again
export const S = { TO: 0, MARK: 1, FILTER: 2, FLAGS: 6, LEVELS: 8, SIZE: SEND_SIZE }; // TO: -1 for the master
export const E = { KIND: 0, ON: 1, NEWS: 2, VALUES: 4, SIZE: EFFECT_SIZE }, EFFECT = { OTHER: 0, EQUALIZER: 1, REVERB: 2 };
export const B = { PLACE: 0, PAGES: 1, BEGIN: 2, END: 3, LOOP: 4, LOOP_END: 5, LOOPS: 6, FLAGS: 7, CONTEXT: 8, GONE: 10, TOLD: 11 }; // TOLD: the program already knows that it ends
export const HAPPENED = { STREAM_ENDS: 1, BEGINS: 2, ENDS: 3, LOOPS: 4 };
const EACH = V.FLAGS + 8, HEAD = 64, LAST = 0x40; // LAST: a buffer that ends a stream

const VOICE_AT = HEAD, EVENT_AT = VOICE_AT + VOICES * EACH, MAP_AT = (EVENT_AT + EVENTS * 4) * 4;
export const room = (megabytes) => { const pages = megabytes * 256; return Math.ceil((MAP_AT + pages) / PAGE) * PAGE + pages * PAGE; }; // how large a desk is that holds so much sound

// Which speaker hears how much when a program doesn't say: a list for each speaker, with a number for each channel of the sound.
const FOLD = {
  '4>2': [.4210, 0, .3590, .2200, 0, .4210, .2200, .3590],
  '6>2': [.2945, 0, .2082, .0909, .2518, .1545, 0, .2945, .2082, .0909, .1545, .2518],
  '8>2': [.2119, 0, .1503, .0667, .1811, .1111, .1941, .0859, 0, .2119, .1503, .0667, .1111, .1811, .0859, .1941],
  '6>4': [.5581, 0, .3943, .0476, 0, 0, 0, .5581, .3943, .0476, 0, 0, 0, 0, 0, .0476, .5581, 0, 0, 0, 0, .0476, 0, .5581],
  '8>4': [.4663, 0, .3292, .0345, 0, 0, .1699, 0, 0, .4663, .3292, .0345, 0, 0, 0, .1699, 0, 0, 0, .0345, .4663, 0, .4335, 0, 0, 0, 0, .0345, 0, .4663, 0, .4335],
  '8>6': [.5180, 0, 0, 0, 0, 0, .1890, 0, 0, .5180, 0, 0, 0, 0, 0, .1890, 0, 0, .5180, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, .5180, 0, .4820, 0, 0, 0, 0, 0, 0, .5180, 0, .4820],
};
export function levels(from, to) {
  if (FOLD[`${from}>${to}`]) return FOLD[`${from}>${to}`];
  const l = new Array(from * to).fill(0);
  if (to === 1) return from === 8 ? l.map((_, k) => (k === 3 ? .1250 : .1251)) : l.fill(1 / from);
  if (from === 1) { l[0] = l[1] = 1; return l; }
  for (let k = 0; k < Math.min(from, to); k++) l[(from === 4 && to > 4 && k > 1 ? k + 2 : k) * from + k] = 1; // the two behind stay behind
  return l;
}

export class Desk {
  constructor(memory, bell = null) { // bell: [numbers, which of them] to ring when something happened that a program wants to hear
    this.I = new Int32Array(memory); this.F = new Float32Array(memory); this.bytes = new Uint8Array(memory); this.bell = bell;
    const pages = Math.floor((memory.byteLength - MAP_AT) / (PAGE + 1)); this.pool = memory.byteLength - pages * PAGE; this.pool -= this.pool % PAGE; this.map = new Uint8Array(memory, MAP_AT, pages);
    this.whole = new Int16Array(memory); this.idler = null;
  }
  at(v) { return VOICE_AT + v * EACH; }
  lock() { while (Atomics.compareExchange(this.I, D.LOCK, 0, 1)) Atomics.pause?.(); }
  unlock() { Atomics.store(this.I, D.LOCK, 0); }

  // ---- for the program
  begin() { const { I } = this; if (!I[D.BEAT]) { I[D.SILENT] = 1; Atomics.store(I, D.BEAT, Date.now() | 0); } Atomics.store(I, D.ON, 1); }
  make(channels, rate, stage = 0) { // -> the number of a new voice that nobody hears until open(), or -1
    const { I, F } = this; this.lock(); let v = 0; while (v < VOICES && I[this.at(v)]) v++;
    if (v === VOICES) { this.unlock(); return -1; }
    const at = this.at(v), mark = I[at + V.MARK] + 1; I.fill(0, at, at + EACH); I[at + V.MARK] = mark; I[at] = -1; if (v >= I[D.TOP]) Atomics.store(I, D.TOP, v + 1); this.unlock();
    I[at + V.CHANNELS] = I[at + V.OUT] = channels; I[at + V.RATE] = rate; I[at + V.STAGE] = stage; F[at + V.RATIO] = F[at + V.VOLUME] = F[at + V.FILTER + 2] = F[at + V.FILTER + 3] = 1; F.fill(1, at + V.VOLUMES, at + V.VOLUMES + CHANNELS); return v;
  }
  open(v, kind) { const { I } = this, at = this.at(v); if (I[at + V.HEARD]) Atomics.add(I, D.HEARD, 1); if (kind === KIND.MASTER) Atomics.store(I, D.MASTER, v + 1); Atomics.store(I, at, kind); }
  close(v) {
    const { I } = this, at = this.at(v), was = Atomics.exchange(I, at, -1); if (was <= 0) { if (was) Atomics.store(I, at, 0); return; }
    if (I[D.MASTER] === v + 1) Atomics.store(I, D.MASTER, 0); if (I[at + V.HEARD]) Atomics.sub(I, D.HEARD, 1);
    for (const until = Date.now() + 40; (Atomics.load(I, D.MIXING) || Atomics.load(I, D.CALLING) === v + 1) && Date.now() < until;) Atomics.pause?.(); // the block that may still use it, or what the program is being told
    for (let n = I[at + V.READ]; n !== I[at + V.WRITTEN]; n++) this.free(this.buffer(at, n)); Atomics.store(I, at, 0);
  }
  // Where a voice goes: list of { to, flags }, to: the number of a voice, or -1 for the master.
  sends(v, list) {
    const { I, F } = this, at = this.at(v), from = I[at + V.OUT]; Atomics.store(I, at + V.SENDS, 0);
    list.slice(0, SENDS).forEach(({ to, flags }, k) => {
      const p = at + V.SEND + k * S.SIZE, wide = to < 0 ? (I[D.MASTER] ? I[this.at(I[D.MASTER] - 1) + V.CHANNELS] : 2) : I[this.at(to) + V.CHANNELS];
      I[p + S.TO] = to; I[p + S.MARK] = to < 0 ? 0 : I[this.at(to) + V.MARK]; I[p + S.FLAGS] = flags; I[p + S.FILTER] = I[p + S.FILTER + 1] = 0; F[p + S.FILTER + 2] = F[p + S.FILTER + 3] = 1; F.set(levels(from, wide), p + S.LEVELS);
    });
    Atomics.store(I, at + V.SENDS, Math.min(list.length, SENDS));
  }
  send(v, to) { // the place of what belongs to one of them; to: -1 for the only one
    const { I } = this, at = this.at(v); for (let k = 0; k < I[at + V.SENDS]; k++) { const p = at + V.SEND + k * S.SIZE, t = I[p + S.TO]; if (to < 0 || t === to || (t < 0 && to === I[D.MASTER] - 1)) return p; } return 0;
  }
  buffer(at, n) { return at + V.QUEUE + (n & (QUEUE - 1)) * BUFFER_SIZE; }
  take(bytes) { // -> where in the pool there is room for so much sound, in pages, or -1
    const { map } = this, n = Math.ceil(bytes / PAGE); let run = 0; this.lock();
    for (let k = 0; k < map.length; k++) { if (map[k]) run = 0; else if (++run === n) { map.fill(1, k - n + 1, k + 1); this.unlock(); return k - n + 1; } }
    this.unlock(); return -1;
  }
  free(q) { const { I, map } = this, at = I[q + B.PLACE], n = I[q + B.PAGES]; I[q + B.PAGES] = 0; for (let k = 0; k < n; k++) Atomics.store(map, at + k, 0); }
  // Something to play, copied, because the program may change its own afterwards. Begin and length are in frames, and 0 for
  // both means all of it. Without room in the pool it stays silent, but takes as long as it would have.
  submit(v, data, { begin = 0, length = 0, loop = 0, loopLength = 0, loops = 0, flags = 0, low = 0, high = 0 } = {}) {
    const { I } = this, at = this.at(v), n = I[at + V.WRITTEN]; if (((n - Atomics.load(I, at + V.READ)) | 0) >= QUEUE) return false;
    const q = this.buffer(at, n), all = Math.floor(data.length / (I[at + V.CHANNELS] * I[at + V.FORM])), place = data.length ? this.take(data.length) : -1;
    if (place >= 0) this.bytes.set(data, this.pool + place * PAGE); else if (data.length) I[D.FULL]++;
    begin = Math.min(begin >>> 0, all); const end = length ? Math.min(all, begin + (length >>> 0)) : all; loop = Math.max(begin, Math.min(loop >>> 0, end)); const turn = loopLength ? Math.min(end, loop + (loopLength >>> 0)) : end;
    I[q + B.PLACE] = place; I[q + B.PAGES] = place < 0 ? 0 : Math.ceil(data.length / PAGE); I[q + B.BEGIN] = begin; I[q + B.END] = end; I[q + B.LOOP] = loop; I[q + B.LOOP_END] = turn; I[q + B.LOOPS] = turn > loop ? Math.min(loops, GOES_ON) : 0; I[q + B.FLAGS] = flags; I[q + B.CONTEXT] = low; I[q + B.CONTEXT + 1] = high; I[q + B.GONE] = I[q + B.TOLD] = 0;
    Atomics.add(I, at + V.WAITING, 1); Atomics.store(I, at + V.WRITTEN, (n + 1) | 0); return true;
  }
  flush(v) { const { I } = this, at = this.at(v); Atomics.store(I, at + V.FLUSH_TO, I[at + V.WRITTEN]); Atomics.add(I, at + V.FLUSH, 1); }
  state(v, told = false) { // -> [how many wait or play, how many frames were played, where the first one's context is or 0]. told: as the function sees it that is told what happens
    const { I } = this, at = this.at(v); let c = 0, more = 0, waiting = 0, played = Atomics.load(I, at + V.PLAYED);
    for (let n = Atomics.load(I, at + V.READ); n !== I[at + V.WRITTEN]; n = (n + 1) | 0) { const q = this.buffer(at, n); if (I[q + B.GONE]) continue; if (told && I[q + B.TOLD]) { more = Math.max(0, I[q + B.END] - I[at + V.POSITION]); continue; } waiting++; c ||= q + B.CONTEXT; }
    return [told ? waiting : Atomics.load(I, at + V.WAITING), (played + more) >>> 0, c];
  }
  // Called now and then by the program's threads: moves everything on if the browser's sound thread doesn't.
  tend() {
    const { I } = this, was = Atomics.load(I, D.BEAT), now = Date.now() | 0, late = (now - was) | 0; if (late < (I[D.SILENT] ? 3 : 150) || !I[D.TOP]) return;
    const ms = Math.min(late, 500), blocks = Math.floor(ms * RATE / 1000 / BLOCK); if (Atomics.compareExchange(I, D.BEAT, was, late > 500 ? now : (was + Math.round(blocks * BLOCK * 1000 / RATE)) | 0) !== was) return;
    if (late > 1000) Atomics.store(I, D.MIXING, 0); // whoever held it is gone
    Atomics.store(I, D.SILENT, 1); (this.idler ??= new Mixer(this)).skip(blocks);
  }
  // What happened since `seen`, one after the other: calls tell(voice, mark, what, low, high). -> how far it is now
  events(seen, tell) {
    const { I } = this, now = Atomics.load(I, D.EVENTS); if (((now - seen) | 0) > EVENTS) seen = (now - EVENTS) | 0;
    const all = []; for (let n = seen; n !== now; n = (n + 1) | 0) { const p = EVENT_AT + (n & (EVENTS - 1)) * 4; all.push([I[p] & 0xff, I[p] >> 8 & 0xff, I[p + 1], I[p + 2], I[p + 3]]); } for (const e of all) tell(...e); return now;
  }
}

const cubic = (a, b, c, d, f) => { const m = (c - a) * .5, n = (d - b) * .5, e = b - c; return ((((2 * e + m + n) * f - 3 * e - 2 * m - n) * f) + m) * f + b; }; // through b and c
const KNEE = .8, soft = (x) => (x > KNEE ? KNEE + (1 - KNEE) * Math.tanh((x - KNEE) / (1 - KNEE)) : x < -KNEE ? -KNEE - (1 - KNEE) * Math.tanh((-x - KNEE) / (1 - KNEE)) : x); // too loud becomes a little dull, and doesn't crackle
const lines = (n) => Array.from({ length: n }, () => new Float32Array(BLOCK));
// The filter that Microsoft describes for its voices. s: what it remembers for each channel.
function sift(from, to, kind, f, q, s, c) {
  let low = s[c * 2], band = s[c * 2 + 1];
  for (let i = 0; i < BLOCK; i++) { low += f * band; const high = from[i] - low - q * band; band += f * high; to[i] = kind === 0 ? low : kind === 1 ? band : kind === 2 ? high : low + high; }
  s[c * 2] = Math.abs(low) < 1e-15 ? 0 : low; s[c * 2 + 1] = Math.abs(band) < 1e-15 ? 0 : band;
}

export class Mixer {
  constructor(desk) { this.desk = desk; this.I = desk.I; this.F = desk.F; this.own = []; this.order = new Int32Array(VOICES); this.spare = lines(CHANNELS); this.rang = false; } // own: what only the mixer needs to know of each voice

  // Mixes one block. Without left and right, or while the program moves things on itself, there is silence.
  mix(left, right, from = 0) {
    const { I, F } = this; if (Atomics.compareExchange(I, D.MIXING, 0, 1)) return false;
    Atomics.store(I, D.BEAT, Date.now() | 0); Atomics.store(I, D.SILENT, 0); let loud = false, sounding = 0;
    if (I[D.ON]) {
      const top = Atomics.load(I, D.TOP); let mixes = 0;
      for (let v = 0; v < top; v++) { const at = this.desk.at(v), kind = Atomics.load(I, at); if (kind < KIND.MIX) continue; const l = this.mine(v, at); if (l.loud) { for (const x of l.data) x.fill(0); l.loud = false; } let k = mixes++; for (; k > 0 && this.rank(this.order[k - 1]) > this.rank(v); k--) this.order[k] = this.order[k - 1]; this.order[k] = v; }
      for (let v = 0; v < top; v++) { const at = this.desk.at(v); if (Atomics.load(I, at) === KIND.SOURCE && this.source(at, this.mine(v, at))) sounding++; }
      for (let k = 0; k < mixes; k++) { const v = this.order[k], at = this.desk.at(v); if (I[at] === KIND.MIX) this.pass(at, this.mine(v, at)); else if (I[at] === KIND.MASTER && v === I[D.MASTER] - 1) loud = this.last(at, this.mine(v, at), left, right, from); }
    }
    if (!loud) { left?.fill(0, from, from + BLOCK); right?.fill(0, from, from + BLOCK); F[D.LEFT] *= .9; F[D.RIGHT] *= .9; }
    I[D.SOUNDING] = sounding; Atomics.add(I, D.BLOCKS, 1); this.end(); return true;
  }
  skip(blocks) { // moves every voice on without mixing
    const { I } = this; if (blocks <= 0 || Atomics.compareExchange(I, D.MIXING, 0, 1)) return;
    if (I[D.ON]) for (let v = 0, top = Atomics.load(I, D.TOP); v < top; v++) {
      const at = this.desk.at(v); if (Atomics.load(I, at) !== KIND.SOURCE) continue; const l = this.mine(v, at);
      this.flush(at); if (I[at + V.PLAYING]) { l.rest += blocks * BLOCK * this.speed(at); const n = Math.floor(l.rest); l.rest -= n; this.pull(at, n, null, 0); }
    }
    this.end();
  }
  end() { Atomics.store(this.I, D.MIXING, 0); if (this.rang) { this.rang = false; const b = this.desk.bell; if (b) { Atomics.add(b[0], b[1], 1); Atomics.notify(b[0], b[1]); } } }
  rank(v) { const { I } = this, at = this.desk.at(v); return I[at] === KIND.MASTER ? Infinity : I[at + V.STAGE]; }
  speed(at) { return this.I[at + V.RATE] * this.F[at + V.RATIO] / RATE; }
  mine(v, at) {
    const { I } = this, mark = I[at + V.MARK]; let l = this.own[v]; if (l?.mark === mark) return l;
    const n = I[at + V.CHANNELS], out = Math.max(n, I[at + V.OUT]); l = this.own[v] = { mark, on: false, fresh: true, loud: false, data: l?.data.length === out ? l.data : lines(out), tape: null, have: 3, phase: 0, rest: 0, empty: 4, began: false, sift: new Float32Array(CHANNELS * 2), sends: [], effects: [], number: v }; for (const x of l.data) x.fill(0);
    if (I[at] === KIND.SOURCE) l.tape = Array.from({ length: n }, () => new Float32Array(BLOCK * 3)); return l;
  }
  event(at, what, q) {
    const { I } = this; if (!I[at + V.HEARD]) return; const n = I[D.EVENTS], p = EVENT_AT + (n & (EVENTS - 1)) * 4;
    I[p] = ((at - VOICE_AT) / EACH) | (I[at + V.MARK] & 0xff) << 8; I[p + 1] = what; I[p + 2] = q ? I[q + B.CONTEXT] : 0; I[p + 3] = q ? I[q + B.CONTEXT + 1] : 0; Atomics.store(I, D.EVENTS, (n + 1) | 0); this.rang = true;
  }

  // ---- what waits to be played
  now(at) { // the buffer that plays, or -1
    const { I, desk } = this;
    for (let n = I[at + V.READ]; n !== Atomics.load(I, at + V.WRITTEN); Atomics.store(I, at + V.READ, n = (n + 1) | 0)) {
      const q = desk.buffer(at, n); if (I[q + B.GONE]) continue;
      if (!I[at + V.BEGUN]) { I[at + V.BEGUN] = 1; I[at + V.POSITION] = I[q + B.BEGIN]; I[at + V.LOOPS] = I[q + B.LOOPS]; I[at + V.EXITED] = I[at + V.EXIT]; this.event(at, HAPPENED.BEGINS, q); } return q;
    }
    return -1;
  }
  flush(at) { // throws away what waits, but not what plays
    const { I, desk } = this, asked = Atomics.load(I, at + V.FLUSH); if (asked === I[at + V.FLUSHED]) return; I[at + V.FLUSHED] = asked; const first = I[at + V.READ];
    for (let n = first; ((I[at + V.FLUSH_TO] - n) | 0) > 0; n = (n + 1) | 0) {
      const q = desk.buffer(at, n), plays = n === first && I[at + V.BEGUN]; if (I[q + B.GONE] || (plays && I[at + V.PLAYING])) continue; if (plays) I[at + V.BEGUN] = 0;
      desk.free(q); I[q + B.GONE] = 1; if (!I[q + B.TOLD]) this.event(at, HAPPENED.ENDS, q); Atomics.sub(I, at + V.WAITING, 1);
    }
    for (let n = first; n !== Atomics.load(I, at + V.WRITTEN) && I[desk.buffer(at, n) + B.GONE]; Atomics.store(I, at + V.READ, n = (n + 1) | 0)); // their places are free again
  }
  pull(at, n, tape, to) { // takes n frames, and puts them on the tape if there is one. -> how many there were
    const { I } = this; let got = 0;
    while (got < n) {
      const q = this.now(at); if (q < 0) break;
      if (I[at + V.EXIT] !== I[at + V.EXITED]) { I[at + V.EXITED] = I[at + V.EXIT]; I[at + V.LOOPS] = 0; }
      const p = I[at + V.POSITION], end = I[at + V.LOOPS] ? I[q + B.LOOP_END] : I[q + B.END], run = Math.min(n - got, end - p);
      if (run > 0) { if (tape) this.read(at, q, p, run, tape, to + got); got += run; I[at + V.POSITION] = p + run; I[at + V.PLAYED] += run; }
      if (p + run < end) continue;
      if (I[at + V.LOOPS]) { I[at + V.POSITION] = I[q + B.LOOP]; if (I[at + V.LOOPS] !== GOES_ON) I[at + V.LOOPS]--; this.event(at, HAPPENED.LOOPS, q); continue; }
      this.desk.free(q); if (!I[q + B.TOLD]) this.event(at, HAPPENED.ENDS, q); I[at + V.BEGUN] = 0; if (I[q + B.FLAGS] & LAST) { I[at + V.PLAYED] = 0; this.event(at, HAPPENED.STREAM_ENDS, 0); }
      Atomics.store(I, at + V.READ, (I[at + V.READ] + 1) | 0); Atomics.sub(I, at + V.WAITING, 1);
    }
    return got;
  }
  ahead(at, speed) { // says that a piece ends before it does, except the last one of a stream
    const { I, desk } = this, n = I[at + V.READ]; if (!I[at + V.HEARD] || !I[at + V.BEGUN] || I[at + V.LOOPS] || n === Atomics.load(I, at + V.WRITTEN)) return;
    const q = desk.buffer(at, n); if (I[q + B.TOLD] || I[q + B.FLAGS] & LAST || I[q + B.END] - I[at + V.POSITION] > AHEAD * RATE * speed) return; I[q + B.TOLD] = 1; this.event(at, HAPPENED.ENDS, q);
  }
  read(at, q, p, n, tape, to) {
    const { I, desk } = this, wide = tape.length, form = I[at + V.FORM], place = I[q + B.PLACE]; if (place < 0) { for (const t of tape) t.fill(0, to, to + n); return; }
    const from = desk.pool + place * PAGE + p * wide * form, end = to + n;
    for (let c = 0; c < wide; c++) {
      const t = tape[c]; let k = from / form + c;
      if (form === 2) { const x = desk.whole; for (let i = to; i < end; i++, k += wide) t[i] = x[k] * (1 / 32768); }
      else if (form === 4) { const x = this.F; for (let i = to; i < end; i++, k += wide) t[i] = x[k]; }
      else { const x = desk.bytes; for (let i = to; i < end; i++, k += wide) t[i] = (x[k] - 128) * (1 / 128); }
    }
  }

  // ---- voices. A source reads what it needs onto a tape and takes its frames from there, at its own speed.
  source(at, l) {
    const { I, F } = this, playing = Atomics.load(I, at + V.PLAYING); if (!playing && !l.on) { this.flush(at); return false; }
    if (playing) this.flush(at); if (!l.on) { l.on = l.fresh = true; }
    const speed = this.speed(at), last = Math.floor(l.phase + (BLOCK - 1) * speed), want = Math.max(l.have, last + 4), fetch = want - l.have;
    if (want > l.tape[0].length) l.tape = l.tape.map((t) => { const b = new Float32Array(want + BLOCK); b.set(t.subarray(0, l.have)); return b; });
    const { tape } = l, got = fetch ? this.pull(at, fetch, tape, l.have) : 0; if (got < fetch) for (const t of tape) t.fill(0, l.have + got, want); if (playing) this.ahead(at, speed); if (got) { if (l.began && l.empty && l.empty < RATE / 4 && I[at + V.HEARD]) I[D.LATE]++; l.began = true; } l.empty = got ? 0 : fetch ? l.empty + fetch : l.empty;
    const heard = l.empty < 4 + BLOCK * speed, straight = speed === 1 && l.phase === 0;
    if (heard) for (let c = 0; c < tape.length; c++) {
      const t = tape[c], out = l.data[c]; if (straight) { for (let i = 0; i < BLOCK; i++) out[i] = t[i + 1]; continue; }
      for (let i = 0, p = l.phase; i < BLOCK; i++, p += speed) { const k = p | 0; out[i] = cubic(t[k], t[k + 1], t[k + 2], t[k + 3], p - k); }
    }
    const next = l.phase + BLOCK * speed, shift = Math.min(Math.floor(next), want - 3); for (const t of tape) t.copyWithin(0, shift, want); l.have = want - shift; l.phase = next - shift;
    if (heard) this.onward(at, l, playing ? 1 : 0); if (!playing) { l.on = false; this.flush(at); } return heard; // one that was stopped fades within its last block
  }
  onward(at, l, fade) { // the filter and the effects of a voice, and to where it goes
    const { I, F } = this, n = I[at + V.CHANNELS], f = at + V.FILTER; let x = l.data;
    if (I[f] && !(I[f + 1] === 0 && F[f + 2] >= 1 && F[f + 3] === 1)) for (let c = 0; c < n; c++) sift(x[c], x[c], I[f + 1], F[f + 2], F[f + 3], l.sift, c);
    for (let k = 0; k < I[at + V.EFFECTS]; k++) this.change(at + V.EFFECT + k * E.SIZE, l, k, n, I[at + V.OUT]);
    const out = I[at + V.OUT], loud = F[at + V.VOLUME];
    for (let k = 0, all = Atomics.load(I, at + V.SENDS); k < all; k++) {
      const p = at + V.SEND + k * S.SIZE, to = I[p + S.TO] < 0 ? I[D.MASTER] - 1 : I[p + S.TO]; if (to < 0) continue; const d = this.desk.at(to), t = this.own[to]; if (I[d] < KIND.MIX || !t || (I[p + S.TO] >= 0 && I[p + S.MARK] !== I[d + V.MARK])) continue;
      const own = l.sends[k] ??= { to: -1, levels: new Float32Array(CHANNELS * CHANNELS), sift: new Float32Array(CHANNELS * 2) }, g = p + S.FILTER, fresh = l.fresh || own.to !== to; own.to = to; let from = x;
      if (I[g] && !(I[g + 1] === 0 && F[g + 2] >= 1 && F[g + 3] === 1)) { from = this.spare; for (let c = 0; c < out; c++) sift(x[c], from[c], I[g + 1], F[g + 2], F[g + 3], own.sift, c); }
      for (let to = 0, m = 0, wide = I[d + V.CHANNELS]; to < wide; to++) for (let c = 0; c < out; c++, m++) {
        const want = loud * F[at + V.VOLUMES + c] * F[p + S.LEVELS + m], goal = want * fade, step = ((goal - (fresh ? own.levels[m] = want : own.levels[m])) / BLOCK); let now = own.levels[m]; own.levels[m] = goal; if (now === 0 && goal === 0) continue; // louder and softer within a block, never at once: that would click
        const a = from[c], b = t.data[to]; t.loud = true; if (step === 0) for (let i = 0; i < BLOCK; i++) b[i] += a[i] * now; else for (let i = 0; i < BLOCK; i++) b[i] += a[i] * (now += step);
      }
    }
    l.fresh = false;
  }
  change(p, l, k, n, out) { // one effect
    const { I, F } = this, kind = I[p + E.KIND]; if (!kind) return; let e = l.effects[k]; if (e?.kind !== kind) { e = l.effects[k] = kind === EFFECT.REVERB ? new Reverb(RATE) : new Equalizer(RATE); e.kind = kind; }
    const news = Atomics.load(I, p + E.NEWS); if (e.news !== news) { e.news = news; e.set(F.subarray(p + E.VALUES, p + E.SIZE)); } if (I[p + E.ON]) e.run(l.data, BLOCK, n, out);
  }
  pass(at, l) { // a voice that mixes others. It goes on for a while after they are silent if it has an echo
    let tail = 0; for (const e of l.effects) if (e) tail = Math.max(tail, e.tail); if (l.loud) l.rest = 0; else if ((l.rest += BLOCK) > tail) return; l.loud = true; this.onward(at, l, 1);
  }
  last(at, l, left, right, from) {
    const { I, F } = this, n = I[at + V.CHANNELS], x = l.data; if (!l.loud) return false; for (let k = 0; k < I[at + V.EFFECTS]; k++) this.change(at + V.EFFECT + k * E.SIZE, l, k, n, n);
    const v = F[at + V.VOLUME], was = l.fresh ? v : l.volume, step = (v - was) / BLOCK; l.volume = v; l.fresh = false; if (!left) return true;
    let a = x[0], b = x[1] ?? a; if (n > 2) { const m = levels(n, 2); [a, b] = this.spare; for (const [to, t] of [a, b].entries()) { t.fill(0); for (let c = 0; c < n; c++) { const g = m[to * n + c] ?? 0; if (g) for (let i = 0; i < BLOCK; i++) t[i] += x[c][i] * g; } } }
    let g = was, high = 0, wide = 0; for (let i = 0; i < BLOCK; i++) { g += step; const p = soft(a[i] * g), q = soft(b[i] * g); left[from + i] = p; right[from + i] = q; if (p > high) high = p; else if (-p > high) high = -p; if (q > wide) wide = q; else if (-q > wide) wide = -q; }
    F[D.LEFT] = Math.max(high, F[D.LEFT] * .9); F[D.RIGHT] = Math.max(wide, F[D.RIGHT] * .9); return true;
  }
}

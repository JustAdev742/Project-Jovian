// Threads. Those of one core take turns: a thread runs until it has to wait, then the next one that can go on does. The
// browser keeps the paused ones, in the middle of whatever they were calling ("JavaScript Promise Integration"). A thread
// stays on the core it began on.
//
// Only one thread of a core runs at any moment, so what a core has to itself needs no lock. What a thread has to itself, its
// registers and the block that gs points at, lies at a fixed place in memory and is exchanged when the turn passes on.
import { BASE, CELL, now as time } from './core.mjs';
import { THREAD, OWN, OWNS } from './decode.mjs';
import { FPU, FPU_SIZE } from './rare.mjs';
import { REGS, XMMS } from './translate.mjs';

export const BEGAN = BASE + 0x3c0; // when the running thread got its turn, in milliseconds: for functions in WebAssembly that look at the clock
// Where each of these is in the block that a thread has for them while another one runs, and how large that block is.
export const KEPT = { REGS: 0, THREAD: 0x200, FPU: 0x300, OWN: 0x400 }, BLOCK = KEPT.OWN + OWNS * 8;
const SHIFT = Math.round(time() - performance.now()); // how far the clock of all cores is ahead of this one's
const AIR = 2; // milliseconds after which the browser gets a moment, when it has something to finish for a thread
export const TURN = 8; // milliseconds after which a thread that only looks at the clock or spins must let others go first

const ITS_TURN = () => 0;

export class Ended extends Error { constructor(code) { super('the thread ended with ' + code); this.code = code; } }

export class Threads {
  // idle(milliseconds): called when every thread waits; returns when that time has passed or when something happened.
  // due(): when the program expects something by itself (a timer), as a time of performance.now(), or Infinity.
  // away(milliseconds): the same as a promise, for when the browser itself has something to finish. breathe(): lets it do so.
  // room(bytes) -> address of memory that is all zero, for what a thread keeps while another one runs; drop(address): it is not needed any more.
  constructor(machine, { idle, due = () => Infinity, away = (ms) => new Promise((r) => { setTimeout(r, ms); }), breathe = () => new Promise((r) => { setTimeout(r); }), room = (n) => machine.reserve(n), drop = () => {} }) {
    this.m = machine; this.idle = idle; this.due = due; this.away = away; this.breathe = breathe; this.room = room; this.drop = drop; this.out = 0; this.aired = 0; this.heard = null; this.waited = new Map(); // waited: milliseconds, by reason, that threads waited for the browser
    this.quiet = null; this.busy = () => {}; // with other cores: says that this one is about to sleep, and that it no longer does
    this.guest = () => false; // whether the browser does something beside the program that needs it to breathe
    this.all = []; this.now = null; this.last = -1; this.began = this.seen = 0; this.turns = 0; this.idled = 0; // seen: the clock when a thread was last looked for; idled: milliseconds in which none could go on
  }

  // A new thread. body() -> promise of the number it ends with; it is called on the thread itself.
  add(id, body, held = () => 0) {
    const t = { id, body, held, code: 259, over: false, resume: null, ready: null, until: Infinity, value: undefined, fail: null, error: null, at: this.room(BLOCK), why: '' };
    this.all.push(t); return t;
  }

  // Runs all threads until the first one has ended, and returns what it ended with. A core that only helps goes on for ever.
  async run(helps = false) {
    const first = this.all[0];
    while (helps || !first.over) {
      if ((this.out || this.guest()) && performance.now() - this.aired > AIR) { await this.breathe(); this.aired = performance.now(); }
      this.serve?.();
      const t = this.pick() ?? await this.rest();
      if (!t) continue; this.m.look(); // rest() may have found it just now, after another core made the memory larger
      this.enter(t); this.turn?.(); this.began = this.seen; this.m.view.setFloat64(BEGAN, this.seen + SHIFT, true); this.turns++;
      const paused = new Promise((go) => { this.paused = go; });
      if (t.body) this.begin(t); else { const { resume, fail, value, error } = t; t.resume = t.fail = t.ready = t.error = null; t.value = undefined; if (error) fail(error.what); else resume(value); }
      await paused;
      if (this.error) throw this.error;
    }
    return first.code;
  }
  begin(t) {
    const body = t.body; t.body = null;
    body().then((code) => { t.code = Number(code); }, (e) => { if (e instanceof Ended) t.code = e.code; else { this.error = e; e.thread = t; } })
      .finally(() => { t.over = true; this.drop(t.at); if (!this.error) this.all = this.all.filter((o) => o !== t || o === this.all[0]); this.paused(); });
  }
  enter(t) {
    const was = this.now; if (was === t) return; this.now = t;
    const { bytes, cells } = this.m, own = Math.min(OWNS, cells[CELL.SLOTS]) * 8; let p = was?.at; // no more of its own values than there are numbers for them
    if (was && !was.over) { bytes.copyWithin(p, REGS, XMMS + 256); bytes.copyWithin(p + KEPT.THREAD, THREAD, THREAD + 0x100); bytes.copyWithin(p + KEPT.FPU, FPU, FPU + FPU_SIZE); bytes.copyWithin(p + KEPT.OWN, OWN, OWN + own); }
    p = t.at; bytes.copyWithin(REGS, p, p + KEPT.THREAD); bytes.copyWithin(THREAD, p + KEPT.THREAD, p + KEPT.FPU); bytes.copyWithin(FPU, p + KEPT.FPU, p + KEPT.FPU + FPU_SIZE); bytes.copyWithin(OWN, p + KEPT.OWN, p + KEPT.OWN + own);
  }
  top(t) { this.m.look(); return Number(this.m.view.getBigUint64((t === this.now ? REGS : t.at + KEPT.REGS) + 32, true)); } // where its stack is now, for who wants to tell what it is doing

  // The next thread that can go on, in turn.
  pick() {
    const n = this.all.length, now = this.seen = performance.now();
    for (let k = 1; k <= n; k++) {
      const at = (this.last + k) % n, t = this.all[at];
      if (t.over || t.held() > 0) continue;
      if (t.body) { this.last = at; return t; }
      if (!t.ready) continue;
      let value; try { value = t.ready(); } catch (what) { t.error = { what }; this.last = at; return t; } // that is for the one who waits, and not the end of all the others
      if (value !== undefined) t.value = value; else if (now < t.until) continue; else t.value = undefined;
      this.last = at; return t;
    }
    return null;
  }
  async rest() {
    let seen; if (this.quiet) { // look once more after saying so: then whatever happens from here on wakes this core
      seen = this.quiet(); const t = this.waiting() ? null : this.pick(); if (t || this.waiting()) { this.busy(); return t; }
    }
    let until = this.due();
    for (const t of this.all) if (!t.over && t.held() <= 0) until = Math.min(until, t.until);
    const from = performance.now(), ms = Math.max(0, until - from); let slept;
    if (this.out || this.guest()) { await Promise.race([this.away(ms, seen), new Promise((r) => { this.heard = r; })]); this.aired = performance.now(); } else slept = this.idle(ms, seen);
    this.busy();
    this.idled += performance.now() - from;
    if (slept === false && !this.quiet) throw new Error('every thread waits for another one:\n' + this.all.filter((t) => !t.over).map((t) => `  thread ${t.id}: ${t.held() > 0 ? 'not started' : t.why || 'waiting'}`).join('\n'));
    return null;
  }

  // Makes the running thread wait until ready() gives something other than undefined, or until the time is up. Gives what
  // ready() gave, or undefined. When there is nothing to wait for it answers directly, without a promise, which is much faster.
  wait(ready, ms = Infinity, why = '') {
    const value = ready();
    if (value !== undefined || ms <= 0) return value;
    return this.leave(ready, ms, why);
  }
  leave(ready, ms, why) {
    const t = this.now; t.ready = ready; t.until = ms === Infinity ? Infinity : performance.now() + ms; t.why = why;
    return new Promise((go, fail) => { t.resume = go; t.fail = fail; this.paused(); });
  }
  // For what the browser does by itself, such as the end of a picture: only the thread that asked waits, the others go on.
  outside(promise, why = '') {
    let got; const from = performance.now(); this.out++;
    const done = (v) => { got = v; this.out--; this.waited.set(why, (this.waited.get(why) ?? 0) + performance.now() - from); this.heard?.(); };
    promise.then((value) => done({ value }), (error) => done({ error }));
    return this.leave(() => got, Infinity, why).then((r) => { if (r.error) throw r.error; return r.value; });
  }
  // Lets the others go first, if there are any and this one has had its turn. One that is alone begins a new turn: until then
  // whoever looks at the clock comes here each time, instead of reading it in WebAssembly.
  yield(always = false) {
    if (this.all.length > 1 ? always : false) return this.leave(ITS_TURN, 0, 'its turn');
    const now = performance.now(); if (now - this.began <= TURN) return 0; if (this.all.length > 1) return this.leave(ITS_TURN, 0, 'its turn');
    this.began = now; this.m.view.setFloat64(BEGAN, now + SHIFT, true); return 0;
  }
}

// Calls `then` with the value now, or once it is there.
export const after = (value, then) => (value instanceof Promise ? value.then(then) : then(value));

// How large the game's picture is on this device. A graphics chip that cannot keep up gets fewer dots to fill, one that has
// time left gets them back. Every change makes the game build its pictures anew, which is a short stop, so it is done rarely:
// soon when it is needed, late when it is only nicer, and never back and forth.
//
// It only acts when the chip is what holds the game up, and the game is slower than 45 pictures a second. When the processor is,
// or when it is quick enough, a smaller picture would only look worse.
const STEPS = [1, 0.875, 0.75, 0.625], AIM = 1000 / 45, FULL = 0.85, QUICK = 13, SOON = 5, LATE = 30, FIRST = 25, even = (n) => Math.round(n / 8) * 8;
const FIXED = 0.3; // about this much of the chip's work stays the same however small the picture is

export class Pace {
  constructor(width, height) { Object.assign(this, { width, height, at: 0, low: 0, high: 0, best: 0, rest: FIRST, sum: 0 }); } // at first the game still loads, and the chip gets its programs
  // Once a second: how long the chip needed for a picture, in milliseconds, and which part of the second it was at work.
  // -> the new size, or null when it stays.
  feed(ms, share = 1) {
    if (!(ms > 0)) return null; // nothing was drawn
    if (this.rest > 0) { this.rest--; return null; } // the first seconds after a change say little
    if (ms > AIM && share > FULL) { this.low++; this.sum += ms; } else this.low = this.sum = 0; this.high = ms < QUICK ? this.high + 1 : 0;
    if (this.low >= SOON && this.at < STEPS.length - 1) { this.best = Math.max(this.best, this.at + 1); return this.go(this.fits(this.sum / this.low)); } // this size was too much: it is not tried again
    if (this.high >= LATE && this.at > this.best) return this.go(this.at - 1);
    if (this.high >= LATE * 10 && this.at > 0) { this.best = this.at - 1; return this.go(this.at - 1); } // five minutes with time to spare: things have changed
    return null;
  }
  fits(ms) { // the largest of the smaller sizes that should be quick enough: one stop instead of three
    for (let k = this.at + 1; k < STEPS.length; k++) if (ms * (FIXED + (1 - FIXED) * (STEPS[k] / STEPS[this.at]) ** 2) <= AIM) return k; return STEPS.length - 1;
  }
  // The game's picture has this size now. -> true when that is a size that was asked for here; otherwise the player chose it.
  is(width, height) {
    const at = STEPS.findIndex((s) => even(this.width * s) === width && even(this.height * s) === height || s === 1 && this.width === width && this.height === height); if (at < 0) return false;
    if (at !== this.at) Object.assign(this, { at, low: 0, high: 0, sum: 0, rest: 5 }); return true;
  }
  go(at) { Object.assign(this, { at, low: 0, high: 0, sum: 0, rest: 5 }); return { width: even(this.width * STEPS[at]), height: even(this.height * STEPS[at]) }; }
}

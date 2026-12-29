// What changes the sound of a whole room: an equalizer with four bands, and an echo (reverb) with the settings that Windows'
// own one has. Both work on 48,000 frames a second, in place. The equalizer does what Windows' own does. The echo is a design
// of its own, tuned beside Windows' one: about as loud, as long and as dull, but not the same.
const QUIET = 1e-18; // so small that nobody hears it, but large enough that processors stay fast with it

export class Equalizer {
  constructor(rate) { this.rate = rate; this.tail = 0; this.bands = []; }
  set(v) { // for each band: its middle, how much louder, how wide
    const was = this.bands; this.bands = [];
    for (let k = 0; k < 4; k++) {
      const f = Math.min(Math.max(v[k * 3], 20), 20000), gain = Math.min(Math.max(v[k * 3 + 1], .126), 7.94), wide = Math.min(Math.max(v[k * 3 + 2], .1), 2); if (Math.abs(gain - 1) < 1e-4) continue;
      const w = 2 * Math.PI * f / this.rate, q = wide * Math.sin(w), n = 1 + q;
      this.bands.push({ k, b0: (1 + q * gain) / n, b1: -2 * Math.cos(w) / n, b2: (1 - q * gain) / n, a2: (1 - q) / n, s: was.find((b) => b.k === k)?.s ?? new Float64Array(16) });
    }
  }
  run(x, n, channels) {
    for (const { b0, b1, b2, a2, s } of this.bands) for (let c = 0; c < channels; c++) {
      const t = x[c]; let p = s[c * 2], q = s[c * 2 + 1];
      for (let i = 0; i < n; i++) { const v = t[i] + QUIET, y = b0 * v + p; p = b1 * v - b1 * y + q; q = b2 * v - a2 * y; t[i] = y; }
      s[c * 2] = p; s[c * 2 + 1] = q;
    }
  }
}

// The echo: first a few single ones. Then the sound is smeared by four stages one after the other, and goes through eight
// lines of different length that feed each other, so that ever more and ever softer ones come back. High tones die sooner.
const LENGTHS = [1433, 1601, 1867, 2053, 2251, 2399, 2617, 2797], MIDDLE = 2127, SMEAR = [283, 499, 811, 1187], FIRST = [[0, 211, 487, 773, 1093, 1511], [97, 307, 601, 877, 1249, 1613]], SOFTER = [1, -.84, .71, -.6, .5, -.42];
const loud = (db) => 10 ** (db / 20);
export class Reverb {
  constructor(rate) { this.rate = rate; this.tail = 0; this.before = new Float32Array(32768); this.lines = LENGTHS.map(() => new Float32Array(4096)); this.smear = SMEAR.map(() => new Float32Array(2048)); this.w = 0; this.low = 0; this.deep = 0; this.damp = new Float64Array(8); this.keep = new Float64Array(8); this.dull = new Float64Array(8); this.now = new Float64Array(8); this.size = new Int32Array(8); }
  // The values in Windows' order: how much of it, delays in ms, positions, diffusion, low and high tones, the room's filter, loudness in dB, how long it lasts, density, size.
  set(v) {
    const { rate } = this, ms = rate / 1000, seconds = Math.min(Math.max(v[19], .1), 30), wide = .6 + .4 * Math.min(Math.max(v[21], 0), 100) / 100, lost = (n, a) => 10 ** (-3 * n * a / rate); // what is left after n frames if it loses 60 dB a times a second
    const slow = 1 / seconds, fast = slow + .35 + (8 - Math.min(v[12], 8)) * .3, g = lost(MIDDLE * wide, slow) ** 2;
    this.wet = Math.min(Math.max(v[0], 0), 100) / 100; this.first = Math.round(Math.min(v[1], 299) * ms) + 1; this.later = this.first + Math.round(Math.min(v[2], 84) * ms);
    this.close = 1 - Math.exp(-2 * Math.PI * Math.min(Math.max(v[14], 20), 20000) / 3 / rate); this.sharp = loud(Math.min(v[16], 0)); this.bass = 1 - Math.exp(-2 * Math.PI * 700 / rate); this.all = loud(v[15]); this.near = loud(v[17]) * .32; this.far = loud(v[18] + Math.log2(seconds) * (seconds > 1 ? 1.9 : .6) + (100 - Math.min(Math.max(v[20], 0), 100)) * .028) * .13 * Math.sqrt((1 - g) / g);
    for (let k = 0; k < 8; k++) { const n = this.size[k] = Math.round(LENGTHS[k] * wide), r = lost(n, fast - slow); this.keep[k] = lost(n, slow); this.dull[k] = (1 - r) / (1 + r); }
    this.tail = this.later + rate * (seconds * 1.4 + .6);
  }
  run(x, frames, channels, out) {
    const { before, lines, smear, damp, keep, dull, now, size, first, later, close, sharp, bass, all, near, far, wet } = this, [tl, tr] = FIRST, dry = 1 - wet, a = x[0], b = x[channels > 1 ? 1 : 0]; let { w, low, deep } = this;
    for (let i = 0; i < frames; i++, w++) {
      const m = (a[i] + b[i]) * .5; low += close * (m - low); before[w & 32767] = all * (low + sharp * (m - low)) + QUIET;
      let l = 0, r = 0, sum = 0, e = before[(w - later) & 32767]; const at = w - first; deep += bass * (e - deep); e += deep * .8; // the low tones of a room are stronger
      for (let k = 0; k < 6; k++) { l += SOFTER[k] * before[(at - tl[k]) & 32767]; r += SOFTER[k] * before[(at - tr[k]) & 32767]; }
      l *= near; r *= near;
      for (let k = 0; k < 4; k++) { const t = smear[k], y = t[(w - SMEAR[k]) & 2047], v = e + .6 * y; t[w & 2047] = v; e = y - .6 * v; }
      for (let k = 0; k < 8; k++) { const v = lines[k][(w - size[k]) & 4095], d = damp[k] = v + dull[k] * (damp[k] - v); sum += now[k] = d * keep[k]; }
      sum *= .25; for (let k = 0; k < 8; k++) lines[k][w & 4095] = now[k] - sum + (k & 2 ? -e : e);
      l += far * (now[0] - now[2] + now[4] - now[6]); r += far * (now[1] - now[3] + now[5] - now[7]);
      if (out === 1) a[i] = a[i] * dry + (l + r) * .5 * wet; else { const p = a[i], q = b[i]; a[i] = p * dry + l * wet; x[1][i] = q * dry + r * wet; if (out > 4) { x[2][i] = x[3][i] = 0; x[4][i] = l * wet; x[5][i] = r * wet; } }
    }
    this.w = w & 0x3fffffff; this.low = low; this.deep = deep;
  }
}

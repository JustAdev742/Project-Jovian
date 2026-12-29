// node test/sound.mjs : the mixer without a program. Is a tone as high, as loud and as clean as it should be, does nothing
// click, does no memory get lost, and does it hold when the program and the sound thread work on the same voices at once?
import { Worker, isMainThread, workerData } from 'node:worker_threads';
import { BLOCK, D, Desk, E, EFFECT, HAPPENED, KIND, Mixer, RATE, S, V, room } from '../mixer.mjs';

if (!isMainThread) { // the sound thread of the last test
  const desk = new Desk(workerData.memory), mixer = new Mixer(desk), stop = new Int32Array(workerData.stop), left = new Float32Array(BLOCK), right = new Float32Array(BLOCK); let bad = 0, blocks = 0;
  try { while (!Atomics.load(stop, 0)) { if (mixer.mix(left, right)) blocks++; for (let k = 0; k < BLOCK; k += 16) if (!(Math.abs(left[k]) <= 1) || !(Math.abs(right[k]) <= 1)) bad++; } } catch (e) { console.log('the sound thread stopped:', e.stack); bad = 1e6; }
  Atomics.store(stop, 1, bad); Atomics.store(stop, 2, blocks); Atomics.store(stop, 3, 1); Atomics.notify(stop, 3); process.exit(0);
}

let wrong = 0; const say = (good, what, got) => { if (!good) wrong++; console.log(`${good ? 'ok   ' : 'WRONG'} ${what}: ${got}`); };
const fresh = (mb = 8) => { const desk = new Desk(new SharedArrayBuffer(room(mb))), mixer = new Mixer(desk); desk.begin(); const master = desk.make(2, RATE); desk.open(master, KIND.MASTER); return { desk, mixer, master, I: desk.I, F: desk.F }; };
const play = ({ mixer }, blocks, each) => { const left = new Float32Array(blocks * BLOCK), right = new Float32Array(blocks * BLOCK); for (let k = 0; k < blocks; k++) { each?.(k); mixer.mix(left, right, k * BLOCK); } return [left, right]; };
const pcm = (n, channels, f) => { const a = new Int16Array(n * channels); for (let k = 0; k < n; k++) for (let c = 0; c < channels; c++) a[k * channels + c] = Math.round(32767 * f(k, c)); return new Uint8Array(a.buffer); };
const source = ({ desk, I, F }, channels, rate, to = [{ to: -1, flags: 0 }], heard = 0) => { const v = desk.make(channels, rate), at = desk.at(v); I[at + V.FORM] = 2; F[at + V.MOST] = 4; I[at + V.HEARD] = heard; desk.sends(v, to); desk.open(v, KIND.SOURCE); return v; };
const start = ({ desk, I }, v, on = 1) => { I[desk.at(v) + V.PLAYING] = on; };
const tone = (x, f, from = 0, n = x.length - from) => { let a = 0, b = 0, all = 0; for (let k = 0; k < n; k++) { const w = .5 - .5 * Math.cos(2 * Math.PI * k / n), v = x[from + k] * w; a += v * Math.cos(2 * Math.PI * f * k / RATE); b += v * Math.sin(2 * Math.PI * f * k / RATE); all += v * v; } const much = 4 * Math.hypot(a, b) / n; return { much, rest: 10 * Math.log10(Math.max(1e-12, all - much * much * n * 3 / 16) / all) }; }; // how loud, and what else there is in dB
const jump = (x, from = 1) => { let m = 0; for (let k = Math.max(from, 1); k < x.length; k++) m = Math.max(m, Math.abs(x[k] - x[k - 1])); return m; };
const used = (d) => d.desk.map.reduce((n, x) => n + x, 0);

for (const [rate, ratio] of [[48000, 1], [44100, 1], [22050, 1], [44100, 2], [48000, .5]]) {
  const d = fresh(), v = source(d, 1, rate), f = 1000 / ratio; d.F[d.desk.at(v) + V.RATIO] = ratio; d.desk.submit(v, pcm(rate, 1, (k) => .5 * Math.sin(2 * Math.PI * f * k / rate))); start(d, v);
  const [l, r] = play(d, 180), t = tone(l, 1000, 1024, 19200), u = tone(r, 1000, 1024, 19200); say(Math.abs(t.much - .5) < .01 && Math.abs(u.much - .5) < .01 && t.rest < -55, `1000 Hz from a sound of ${rate} at speed ${ratio}`, `level ${t.much.toFixed(3)} and ${u.much.toFixed(3)}, everything else ${t.rest.toFixed(0)} dB`);
}
{ const d = fresh(), v = source(d, 2, 48000); d.desk.submit(v, pcm(48000, 2, (k, c) => .4 * Math.sin(2 * Math.PI * (c ? 3000 : 700) * k / 48000))); start(d, v); d.F.set([.5, 0, 0, 1], d.desk.at(v) + V.SEND + S.LEVELS); const [l, r] = play(d, 100); say(Math.abs(tone(l, 700, 1024).much - .2) < .01 && tone(l, 3000, 1024).much < .001 && Math.abs(tone(r, 3000, 1024).much - .4) < .01 && tone(r, 700, 1024).much < .001, 'left and right stay apart', `${tone(l, 700, 1024).much.toFixed(3)} and ${tone(r, 3000, 1024).much.toFixed(3)}`); }
{ // a loop and buffers one after the other must join without a click
  const d = fresh(), v = source(d, 1, 48000), wave = (k) => .5 * Math.sin(2 * Math.PI * k / 96); d.desk.submit(v, pcm(4800, 1, wave), { loops: 7, loop: 960, loopLength: 1920 }); for (let n = 0; n < 5; n++) d.desk.submit(v, pcm(960, 1, wave)); start(d, v); const [l] = play(d, 180), t = tone(l, 500, 1024, 20000); say(jump(l) < .034 && Math.abs(t.much - .5) < .005 && t.rest < -80, 'loops and buffers join', `largest step ${jump(l).toFixed(4)} of 0.0327, everything else ${t.rest.toFixed(0)} dB`);
}
{ // the next piece is only submitted when the program hears that the last one has ended, and the browser asks for several blocks at once
  const wave = (k) => .5 * Math.sin(2 * Math.PI * k / 48), all = 48000, one = 8192, run = (late, burst) => {
    const d = fresh(), v = source(d, 1, 24000, undefined, 1), views = []; let at = 0, seen = d.I[D.EVENTS], ends = 0, due = []; const give = () => { if (at >= all) return; const from = at; at += one; d.desk.submit(v, pcm(Math.min(one, all - from), 1, (k) => wave(from + k))); };
    give(); start(d, v); const [l] = play(d, 900, (k) => { if (k % burst) return; seen = d.desk.events(seen, (_, mark, what) => { if (what === HAPPENED.ENDS) { ends++; views.push([d.desk.state(v, true)[0], d.desk.state(v)[0], d.desk.state(v, true)[1]]); due.push(k + late); } }); while (due.length && due[0] <= k) { due.shift(); give(); } }); return { d, l, v, ends, views };
  };
  for (const [late, burst, what] of [[0, 4, 'at once'], [70, 8, '187 ms late']]) { const { d, l, ends, views } = run(late, burst), t = tone(l, 500, 1024, 90000); let last = l.length; while (last && Math.abs(l[last - 1]) < 1e-3) last--; say(jump(l) < .04 && t.rest < -50 && !d.I[D.LATE] && ends === 6 && Math.abs(last - all * 2) < 60 && views.every(([a, b], k) => a === 0 && b === 1) && views[0][2] === one, `pieces that are only asked for at the end, answered ${what}, join without a gap`, `largest step ${jump(l).toFixed(3)}, everything else ${t.rest.toFixed(0)} dB, ${ends} ends, heard until frame ${last} of ${all * 2}`); }
  const { d, l } = run(120, 4); say(d.I[D.LATE] === 5 && jump(l) > .1, 'one that comes far too late is counted', `${d.I[D.LATE]} times`);
}
{ // stopping, starting, a sudden change of volume
  const d = fresh(), v = source(d, 1, 48000), at = d.desk.at(v); d.desk.submit(v, pcm(960, 1, (k) => .5 * Math.cos(2 * Math.PI * k / 480)), { loops: 255 }); start(d, v); const [l] = play(d, 90, (k) => { if (k === 20) d.F[at + V.VOLUME] = .1; if (k === 40) d.F[at + V.VOLUME] = 1; if (k === 60) start(d, v, 0); }); say(jump(l, 300) < .014 && l.subarray(62 * BLOCK).every((x) => x === 0), 'louder, softer and stop without a click', `largest step ${jump(l, 300).toFixed(4)}, then silence`);
}
{ const d = fresh(), all = Array.from({ length: 12 }, () => source(d, 1, 48000)); for (const v of all) { d.desk.submit(v, pcm(48000, 1, (k) => .6 * Math.sin(2 * Math.PI * k / 100))); start(d, v); } const [l] = play(d, 60); say(Math.max(...l) <= 1 && Math.max(...l) > .95, 'twelve loud ones together stay within bounds', Math.max(...l).toFixed(3)); }
{ // the memory for what is played
  const d = fresh(4), v = source(d, 1, 48000), at = d.desk.at(v), one = pcm(9600, 1, () => .1); start(d, v); let most = 0; for (let n = 0; n < 3000; n++) { d.desk.submit(v, one); d.mixer.skip(75); most = Math.max(most, used(d)); } say(used(d) === 0 && most <= 5 && d.desk.state(v)[0] === 0, '3000 sounds one after the other leave nothing behind', `${used(d)} pages, ${most} at most`);
  start(d, v, 0); for (let n = 0; n < 60; n++) d.desk.submit(v, one); d.desk.flush(v); d.mixer.skip(1); const again = Array.from({ length: 64 }, () => d.desk.submit(v, one)).filter(Boolean).length; say(again === 64, 'after emptying the queue all its places are free', again);
  d.desk.close(v); say(used(d) === 0 && !d.I[at], 'a voice that ends gives everything back', used(d)); const w = source(d, 2, 48000), big = new Uint8Array(3 << 20); d.desk.submit(w, big); d.desk.submit(w, big); start(d, w); const full = d.I[D.FULL]; let n = 0; while (d.desk.state(w)[0]) { d.mixer.skip(1); n++; } say(full === 1 && Math.abs(n * BLOCK - 2 * big.length / 4) <= BLOCK, 'without room a sound is silent and takes as long', `${(n * BLOCK / RATE).toFixed(2)} s of ${(2 * big.length / 4 / RATE).toFixed(2)}`);
}
{ // a mix with an equalizer, and an echo that goes on after the sound has gone
  const d = fresh(), mix = d.desk.make(2, RATE, 1), at = d.desk.at(mix); d.I[at + V.EFFECTS] = 1; const e = at + V.EFFECT; d.I[e] = EFFECT.EQUALIZER; d.I[e + E.ON] = 1; d.F.set([1000, 2, 1, 800, 1, 1, 2000, 1, 1, 10000, 1, 1], e + E.VALUES); d.desk.sends(mix, [{ to: -1, flags: 0 }]); d.desk.open(mix, KIND.MIX);
  const v = source(d, 1, 48000, [{ to: mix, flags: 0 }]); d.desk.submit(v, pcm(48000, 1, (k) => .2 * Math.sin(2 * Math.PI * k / 48))); start(d, v); const t = tone(play(d, 150)[0], 1000, 4096); say(Math.abs(t.much - .4) < .01, 'the equalizer makes 1000 Hz twice as loud', t.much.toFixed(3));
  d.I[e] = EFFECT.REVERB; d.F.set([100, 7, 11, 5, 6, 6, 27, 27, 15, 15, 8, 4, 8, 6, 5000, 0, 0, 0, 0, 1, 100, 100], e + E.VALUES); play(d, 100); d.desk.close(v); const [l] = play(d, 750), loud = (a, b) => Math.sqrt(l.subarray(a * RATE, b * RATE).reduce((s, x) => s + x * x, 0) / ((b - a) * RATE)); say(loud(.1, .2) > .01 && loud(.1, .2) > loud(.5, .6) * 5 && loud(1.8, 2) < 1e-4, 'the echo goes on and dies away', [loud(.1, .2), loud(.5, .6), loud(1.8, 2)].map((x) => x.toExponential(1)).join(', '));
}
{ // how much work it is: 32 stereo sounds at another speed, each to two mixes, one with an echo
  const d = fresh(32), mixes = [1, 2].map((stage) => { const m = d.desk.make(2, RATE, stage), at = d.desk.at(m); if (stage === 2) { d.I[at + V.EFFECTS] = 1; d.I[at + V.EFFECT] = EFFECT.REVERB; d.I[at + V.EFFECT + 1] = 1; d.F.set([100, 7, 11, 5, 6, 6, 27, 27, 15, 15, 8, 4, 8, 6, 5000, 0, 0, 0, 0, 1.5, 100, 100], at + V.EFFECT + 4); } d.desk.sends(m, [{ to: -1, flags: 0 }]); d.desk.open(m, KIND.MIX); return m; });
  for (let n = 0; n < 32; n++) { const v = source(d, 2, 44100, mixes.map((to) => ({ to, flags: 0 }))), at = d.desk.at(v); d.F[at + V.FILTER + 2] = .5; d.I[at + V.FILTER] = 1; d.desk.submit(v, pcm(44100, 2, (k) => .02 * Math.sin(k * (n + 5) / 300)), { loops: 255 }); start(d, v); } play(d, 400); const t = performance.now(); play(d, 3750); const ms = performance.now() - t; say(ms < 2000, '32 sounds with filters and an echo', `${(ms / 100).toFixed(1)} % of one core`);
}
{ // the program and the sound thread at once, for two seconds
  const memory = new SharedArrayBuffer(room(16)), stop = new SharedArrayBuffer(16), flag = new Int32Array(stop), desk = new Desk(memory); desk.begin(); const d = { desk, I: desk.I, F: desk.F }, master = desk.make(2, RATE); desk.open(master, KIND.MASTER);
  const w = new Worker(new URL(import.meta.url), { workerData: { memory, stop } }); while (!desk.I[D.BLOCKS]) Atomics.wait(flag, 3, 0, 5);
  const one = Array.from({ length: 6 }, (_, n) => pcm(200 * 5 ** n % 60000 + 100, 1, (k) => .3 * Math.sin(k / 9))), voices = []; let seed = 9, acts = 0, heard = 0, seen = desk.I[D.EVENTS]; const any = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  for (const until = performance.now() + 2000; performance.now() < until; acts++) {
    const v = voices[any(voices.length || 1)], act = any(10); if (act < 2 && voices.length < 60) { voices.push(source(d, 1, 48000, undefined, 1)); continue; } if (v === undefined) continue;
    if (act < 6) desk.submit(v, one[any(6)], { loops: any(8) ? 0 : any(3) ? 3 : 255 }); else if (act === 6) start(d, v, any(3) ? 1 : 0); else if (act === 7) desk.flush(v); else if (act === 8) { desk.F[desk.at(v) + V.VOLUME] = any(100) / 100; desk.state(v); seen = desk.events(seen, () => { heard++; }); } else if (!any(4)) { desk.close(v); voices.splice(voices.indexOf(v), 1); }
  }
  for (const v of voices) desk.close(v); const left = used(d); Atomics.store(flag, 0, 1); Atomics.wait(flag, 3, 0, 3000); say(!flag[1] && !left && flag[2] > 100 && heard > 100, 'both at once', `${acts} actions, ${flag[2]} blocks, ${heard} things heard of, ${flag[1]} wrong samples, ${left} pages lost`); await w.terminate();
}
console.log(wrong ? `${wrong} wrong` : 'the sound is as it should be'); process.exit(wrong ? 1 : 0);

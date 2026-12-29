// How a program makes sound: XAudio2 2.7, its effects, and X3DAudio, which works out how loud a sound is in each speaker.
// Nothing is mixed here. What the program wants goes to the desk (mixer.mjs), from where the browser's sound thread takes it.
//
// All of it runs on the core that calls it: a voice is a number, and everything about it is in memory that all cores see.
import { CORE } from './core.mjs';
import { B, CHANNELS, D, E, EFFECT, HAPPENED, KIND, RATE, S, V } from './mixer.mjs';
import { CLASSES, METHODS, guid } from './objects.mjs';

const WRONG = 0x88960001, NO_FORMAT = 0x88890008, NONE = 0x80004002, UNKNOWN = '00000000-0000-0000-c000-000000000046', HEAR = 'waits for a sound', LEVEL = 0x4e4f5600; // LEVEL: marks an effect of ours, with its kind in the last byte
const COUNT = 8, NUMBER = 12; // in an object: how many hold it, and which voice or effect it is
const float = (w, p) => w.m.view.getFloat32(p, true), setFloat = (w, p, x) => w.m.view.setFloat32(p, x, true), given = (w, n) => w.m.xmm(n).getFloat32(0, true); // given: a float that was handed over as one of the first four
const between = (x, a, b) => Math.min(Math.max(x, a), b);

// ---- objects: a list of functions, how many hold it, a number
const kinds = new Map();
const kind = (name, list, functions) => { const names = list.split(' '); kinds.set(name, names); for (const n of names) METHODS.set(`${name}::${n}`, [functions[n], null]); return name; };
function make(w, name, number = 0) {
  w.sounds ??= new Map(); const names = kinds.get(name);
  if (!w.sounds.has(name)) { const at = w.allocate(names.length * 8); names.forEach((n, i) => w.set64(at + i * 8, w.entry(`${name}::${n}`, METHODS.get(`${name}::${n}`)[0], null, 'an object', CORE))); w.sounds.set(name, at); }
  const p = w.allocate(16, true); w.set64(p, w.sounds.get(name)); w.set32(p + COUNT, 1); w.set32(p + NUMBER, number); return p;
}
const HELD = {
  AddRef(p) { return Atomics.add(this.m.cells, (p + COUNT) / 4, 1) + 1; },
  QueryInterface(p, id, out) { const g = guid(this, id); if (g !== UNKNOWN && g !== IXAUDIO2) { this.set64(out, 0); return NONE; } Atomics.add(this.m.cells, (p + COUNT) / 4, 1); this.set64(out, p); return 0; },
  Release(p) { const n = Atomics.sub(this.m.cells, (p + COUNT) / 4, 1) - 1; if (!n) this.release(p); return n; },
};

// ---- effects. Only the settings are kept here; those of the reverb have different sizes, so they become floats.
const ROOM = [[0, 'f'], [4, 'u'], ...Array.from({ length: 12 }, (_, k) => [8 + k, 'b']), ...Array.from({ length: 8 }, (_, k) => [20 + k * 4, 'f'])], ROOM_SIZE = 52;
const BEGIN = { [EFFECT.EQUALIZER]: [100, 1, 1, 800, 1, 1, 2000, 1, 1, 10000, 1, 1], [EFFECT.REVERB]: [100, 5, 5, 5, 6, 6, 27, 27, 8, 8, 8, 4, 8, 4, 5000, 0, 0, 0, 0, 1, 100, 100], [EFFECT.OTHER]: [] };
const FX = kind('IXAPO', 'QueryInterface AddRef Release', HELD), effect = (w, k) => make(w, FX, LEVEL | k), what = (w, p) => { const n = w.u32(p + NUMBER); return (n & 0xffffff00) === LEVEL ? n & 255 : EFFECT.OTHER; }; // an effect of the program's own is left out
function effects(w, desk, v, chain) {
  const { I, F } = desk, at = desk.at(v), n = chain ? Math.min(w.u32(chain), 4) : 0, list = n ? w.u64(chain + 4) : 0; I[at + V.EFFECTS] = 0; I[at + V.OUT] = I[at + V.CHANNELS];
  for (let k = 0; k < n; k++) { const d = list + k * 16, p = at + V.EFFECT + k * E.SIZE, kind = what(w, w.u64(d)); I[p + E.KIND] = kind; I[p + E.ON] = w.u32(d + 8) ? 1 : 0; F.set(BEGIN[kind] ?? [], p + E.VALUES); I[p + E.NEWS]++; I[at + V.OUT] = between(w.u32(d + 12), 1, CHANNELS); }
  Atomics.store(I, at + V.EFFECTS, n);
}

// ---- voices. What is set counts at once, also when a program wants to change several things together.
const number = (w, p) => w.i32(p + NUMBER);
const on = (f) => function (p, ...a) { const desk = this.sound; desk.tend(); return f.call(this, desk, number(this, p), ...a); };
const sends = (w, desk, v, list) => desk.sends(v, list ? Array.from({ length: w.u32(list) }, (_, k) => { const p = w.u64(list + 4) + k * 12; return { flags: w.u32(p), to: number(w, w.u64(p + 4)) }; }) : [{ to: -1, flags: 0 }]);
const target = (w, desk, v, to) => desk.send(v, to ? number(w, to) : -1);
const setFilter = (w, desk, p, from) => { desk.I[p + 1] = w.i32(from); desk.F[p + 2] = between(float(w, from + 4), 0, 1); desk.F[p + 3] = between(float(w, from + 8), 1e-3, 1.5); desk.I[p] = 1; return 0; }, getFilter = (w, desk, p, to) => { w.set32(to, desk.I[p + 1]); setFloat(w, to + 4, desk.F[p + 2]); setFloat(w, to + 8, desk.F[p + 3]); };
const VOICE = 'GetVoiceDetails SetOutputVoices SetEffectChain EnableEffect DisableEffect GetEffectState SetEffectParameters GetEffectParameters SetFilterParameters GetFilterParameters SetOutputFilterParameters GetOutputFilterParameters SetVolume GetVolume SetChannelVolumes GetChannelVolumes SetOutputMatrix GetOutputMatrix DestroyVoice';
const voice = {
  GetVoiceDetails: on(function (desk, v, to) { const at = desk.at(v); this.set32(to, desk.I[at + V.FLAGS]); this.set32(to + 4, desk.I[at + V.CHANNELS]); this.set32(to + 8, desk.I[at + V.RATE]); }),
  SetOutputVoices: on(function (desk, v, list) { sends(this, desk, v, list); return 0; }),
  SetEffectChain: on(function (desk, v, chain) { effects(this, desk, v, chain); return 0; }),
  EnableEffect: on((desk, v, k) => { if (k < 4) desk.I[desk.at(v) + V.EFFECT + k * E.SIZE + E.ON] = 1; return 0; }), DisableEffect: on((desk, v, k) => { if (k < 4) desk.I[desk.at(v) + V.EFFECT + k * E.SIZE + E.ON] = 0; return 0; }),
  GetEffectState: on(function (desk, v, k, to) { this.set32(to, k < 4 ? desk.I[desk.at(v) + V.EFFECT + k * E.SIZE + E.ON] : 0); }),
  SetEffectParameters: on(function (desk, v, k, from, size) {
    const { I, F } = desk, p = desk.at(v) + V.EFFECT + k * E.SIZE, kind = I[p + E.KIND]; if (k >= I[desk.at(v) + V.EFFECTS]) return WRONG;
    if (kind === EFFECT.EQUALIZER && size >= 48) for (let n = 0; n < 12; n++) F[p + E.VALUES + n] = float(this, from + n * 4);
    else if (kind === EFFECT.REVERB && size >= ROOM_SIZE) ROOM.forEach(([at, form], n) => { F[p + E.VALUES + n] = form === 'f' ? float(this, from + at) : form === 'u' ? this.u32(from + at) : this.m.bytes[from + at]; });
    Atomics.add(I, p + E.NEWS, 1); return 0;
  }),
  GetEffectParameters: on(function (desk, v, k, to, size) {
    const { I, F } = desk, p = desk.at(v) + V.EFFECT + k * E.SIZE, kind = I[p + E.KIND]; if (k >= I[desk.at(v) + V.EFFECTS]) return WRONG; this.zero(to, size);
    if (kind === EFFECT.EQUALIZER && size >= 48) for (let n = 0; n < 12; n++) setFloat(this, to + n * 4, F[p + E.VALUES + n]);
    else if (kind === EFFECT.REVERB && size >= ROOM_SIZE) ROOM.forEach(([at, form], n) => { const x = F[p + E.VALUES + n]; if (form === 'f') setFloat(this, to + at, x); else if (form === 'u') this.set32(to + at, x); else this.m.bytes[to + at] = x; });
    return 0;
  }),
  SetFilterParameters: on(function (desk, v, from) { return setFilter(this, desk, desk.at(v) + V.FILTER, from); }), GetFilterParameters: on(function (desk, v, to) { getFilter(this, desk, desk.at(v) + V.FILTER, to); }),
  SetOutputFilterParameters: on(function (desk, v, to, from) { const p = target(this, desk, v, to); return p ? setFilter(this, desk, p + S.FILTER, from) : WRONG; }), GetOutputFilterParameters: on(function (desk, v, to, out) { const p = target(this, desk, v, to); if (p) getFilter(this, desk, p + S.FILTER, out); }),
  SetVolume: on(function (desk, v) { desk.F[desk.at(v) + V.VOLUME] = between(given(this, 1), -16777216, 16777216) || 0; return 0; }), GetVolume: on(function (desk, v, to) { setFloat(this, to, desk.F[desk.at(v) + V.VOLUME]); }),
  SetChannelVolumes: on(function (desk, v, n, from) { for (let k = 0; k < Math.min(n, CHANNELS); k++) desk.F[desk.at(v) + V.VOLUMES + k] = float(this, from + k * 4); return 0; }), GetChannelVolumes: on(function (desk, v, n, to) { for (let k = 0; k < Math.min(n, CHANNELS); k++) setFloat(this, to + k * 4, desk.F[desk.at(v) + V.VOLUMES + k]); }),
  SetOutputMatrix: on(function (desk, v, to, from, wide) { const p = target(this, desk, v, to), list = this.ptr(4); if (!p || from !== desk.I[desk.at(v) + V.OUT] || from * wide > CHANNELS * CHANNELS) return WRONG; for (let k = 0; k < from * wide; k++) desk.F[p + S.LEVELS + k] = float(this, list + k * 4) || 0; return 0; }),
  GetOutputMatrix: on(function (desk, v, to, from, wide) { const p = target(this, desk, v, to), list = this.ptr(4); for (let k = 0; k < Math.min(from * wide, CHANNELS * CHANNELS); k++) setFloat(this, list + k * 4, p ? desk.F[p + S.LEVELS + k] : 0); }),
  DestroyVoice(p) { this.sound.tend(); this.sound.close(number(this, p)); this.release(p); },
};
const MIXER = kind('IXAudio2Voice', VOICE, voice), SOURCE = kind('IXAudio2SourceVoice', `${VOICE} Start Stop SubmitSourceBuffer FlushSourceBuffers Discontinuity ExitLoop GetState SetFrequencyRatio GetFrequencyRatio SetSourceSampleRate`, {
  ...voice,
  Start: on((desk, v) => { Atomics.store(desk.I, desk.at(v) + V.PLAYING, 1); return 0; }), Stop: on((desk, v) => { Atomics.store(desk.I, desk.at(v) + V.PLAYING, 0); return 0; }),
  SubmitSourceBuffer: on(function (desk, v, p) {
    const [flags, size, , , begin, length, loop, loopLength, loops, low, high] = Array.from({ length: 11 }, (_, k) => this.u32(p + k * 4)), from = this.u64(p + 8);
    return desk.submit(v, this.m.bytes.subarray(from, from + size), { flags, begin, length, loop, loopLength, loops, low, high }) ? 0 : WRONG;
  }),
  FlushSourceBuffers: on((desk, v) => { desk.flush(v); return 0; }), ExitLoop: on((desk, v) => { Atomics.add(desk.I, desk.at(v) + V.EXIT, 1); return 0; }),
  Discontinuity: on((desk, v) => { const at = desk.at(v), n = desk.I[at + V.WRITTEN]; if (n !== desk.I[at + V.READ]) desk.I[desk.buffer(at, n - 1) + B.FLAGS] |= 0x40; return 0; }),
  GetState: on(function (desk, v, to) { const [waiting, played, context] = desk.state(v, this.teller === this.me.id); this.set32(to, context ? desk.I[context] : 0); this.set32(to + 4, context ? desk.I[context + 1] : 0); this.set32(to + 8, waiting); this.set64(to + 12, played); }),
  SetFrequencyRatio: on(function (desk, v) { const at = desk.at(v); desk.F[at + V.RATIO] = between(given(this, 1), 1 / 1024, desk.F[at + V.MOST]) || 1; return 0; }), GetFrequencyRatio: on(function (desk, v, to) { setFloat(this, to, desk.F[desk.at(v) + V.RATIO]); }),
  SetSourceSampleRate: on((desk, v, rate) => { desk.I[desk.at(v) + V.RATE] = between(rate, 1000, 200000); return 0; }),
});

// ---- the engine
const XAUDIO2 = '5a508685-a254-4fba-9b82-9a24b00306af', IXAUDIO2 = '8bcf1f58-9fe7-4583-8ac6-e2adc465c8bb', PCM = [1, 0, 0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71];
function begun(w, desk, v, out, name, kind, flags) { desk.I[desk.at(v) + V.FLAGS] = flags; w.set64(out, make(w, name, v)); desk.open(v, kind); return 0; }
const ENGINE = kind('IXAudio2', 'QueryInterface AddRef Release GetDeviceCount GetDeviceDetails Initialize RegisterForCallbacks UnregisterForCallbacks CreateSourceVoice CreateSubmixVoice CreateMasteringVoice StartEngine StopEngine CommitChanges GetPerformanceData SetDebugConfiguration', {
  ...HELD, Release(p) { const n = HELD.Release.call(this, p); if (!n && !(Atomics.sub(this.sound.I, D.ENGINES, 1) - 1)) { const { sound: desk } = this; Atomics.store(desk.I, D.ON, 0); for (let v = 0; v < desk.I[D.TOP]; v++) desk.close(v); } return n; },
  GetDeviceCount(p, out) { this.set32(out, 1); return 0; },
  GetDeviceDetails(p, n, to) { // two speakers: the browser makes of it what the player has
    if (n) return WRONG; this.zero(to, 1068); this.putWide(to, 'nova'); this.putWide(to + 512, 'Speakers of this browser'); this.set32(to + 1024, 15); const f = to + 1028;
    this.set16(f, 0xfffe); this.set16(f + 2, 2); this.set32(f + 4, RATE); this.set32(f + 8, RATE * 4); this.set16(f + 12, 4); this.set16(f + 14, 16); this.set16(f + 16, 22); this.set16(f + 18, 16); this.set32(f + 20, 3); this.m.bytes.set(PCM, f + 24); return 0;
  },
  Initialize() { this.sound.begin(); return 0; }, StartEngine() { this.sound.begin(); return 0; }, StopEngine() { Atomics.store(this.sound.I, D.ON, 0); },
  RegisterForCallbacks: () => 0, UnregisterForCallbacks() {}, CommitChanges: () => 0, SetDebugConfiguration() {},
  CreateSourceVoice(p, out, format, flags) {
    const { sound: desk } = this, { I, F } = desk, [, back, list, chain] = [4, 5, 6, 7].map((n) => this.ptr(n)), tag = this.u16(format) === 0xfffe ? this.u16(format + 24) : this.u16(format), bits = this.u16(format + 14), channels = this.u16(format + 2), most = this.m.view.getFloat32(this.at(4), true);
    this.set64(out, 0); if (!((tag === 1 && (bits === 8 || bits === 16)) || (tag === 3 && bits === 32)) || !channels || channels > CHANNELS) { this.host.missing?.('sound', `a sound of kind ${tag} with ${bits} bits and ${channels} channels`); return NO_FORMAT; }
    const v = desk.make(channels, this.u32(format + 4)); if (v < 0) return WRONG; const at = desk.at(v);
    I[at + V.FORM] = bits / 8; F[at + V.MOST] = between(most, 1 / 1024, 1024) || 2; I[at + V.HEARD] = back ? 1 : 0; I[at + V.CALL] = back | 0; I[at + V.CALL + 1] = Math.floor(back / 4294967296); effects(this, desk, v, chain); sends(this, desk, v, list); return begun(this, desk, v, out, SOURCE, KIND.SOURCE, flags);
  },
  CreateSubmixVoice(p, out, channels, rate) {
    const { sound: desk } = this, [flags, stage] = [this.arg(4), this.arg(5)]; this.set64(out, 0); if (!channels || channels > CHANNELS) return WRONG;
    const v = desk.make(channels, rate, stage); if (v < 0) return WRONG; effects(this, desk, v, this.ptr(7)); sends(this, desk, v, this.ptr(6)); return begun(this, desk, v, out, MIXER, KIND.MIX, flags);
  },
  CreateMasteringVoice(p, out, channels, rate) { const { sound: desk } = this; this.set64(out, 0); if (channels > CHANNELS || desk.I[D.MASTER]) return WRONG; const v = desk.make(channels || 2, rate || RATE); if (v < 0) return WRONG; effects(this, desk, v, this.ptr(6)); return begun(this, desk, v, out, MIXER, KIND.MASTER, this.arg(4)); },
  GetPerformanceData(p, to) { const { I } = this.sound; let all = 0; for (let v = 0; v < I[D.TOP]; v++) if (I[this.sound.at(v)] === KIND.SOURCE) all++; this.zero(to, 64); this.set32(to + 28, 960); this.set32(to + 36, I[D.SOUNDING]); this.set32(to + 40, all); },
});

// Tells a program what happened to its voices, on a thread that only does this. Order of its functions: a pass begins, a pass
// ends, the stream ends, a buffer begins, a buffer ends, a loop begins again.
const PLACE = { [HAPPENED.STREAM_ENDS]: 2, [HAPPENED.BEGINS]: 3, [HAPPENED.ENDS]: 4, [HAPPENED.LOOPS]: 5 };
async function tell(w) {
  const desk = w.sound, { I } = desk; let seen = Atomics.load(I, D.EVENTS); w.m.regs[4] = BigInt(w.threads.now.stack); w.teller = w.me.id;
  while (Atomics.load(I, D.ENGINES)) {
    await w.threads.wait(() => (Atomics.load(I, D.EVENTS) !== seen || !Atomics.load(I, D.ENGINES) ? 0 : undefined), I[D.SILENT] ? 10 : 100, HEAR); desk.tend(); const all = []; seen = desk.events(seen, (...e) => all.push(e));
    for (const [v, mark, what, low, high] of all) {
      const at = desk.at(v), alive = () => Atomics.load(I, at) === KIND.SOURCE && (I[at + V.MARK] & 255) === mark; Atomics.store(I, D.CALLING, v + 1);
      if (alive()) { const o = (I[at + V.CALL] >>> 0) + I[at + V.CALL + 1] * 4294967296; try { await w.m.go(w.u64(w.u64(o) + PLACE[what] * 8), undefined, o, (BigInt(high) << 32n) | BigInt(low >>> 0)); } finally { Atomics.store(I, D.CALLING, 0); } } else Atomics.store(I, D.CALLING, 0);
    }
  }
  w.telling = false; return 0;
}
CLASSES[XAUDIO2] = (w) => { if (!w.sound) return 0; Atomics.add(w.sound.I, D.ENGINES, 1); if (!w.telling) { w.telling = true; w.thread(1 << 18, { body: () => tell(w), core: CORE }); } return make(w, ENGINE); };
CLASSES['6a93130e-1d53-41d1-a9cf-e758800bb179'] = (w) => w.sound && effect(w, EFFECT.REVERB); CLASSES['cac1105f-619b-4d04-831a-44e1cbf12d57'] = (w) => w.sound && effect(w, EFFECT.OTHER); // the second only measures
const FXS = { 'a90bc001-e897-e897-7439-435500000000': EFFECT.EQUALIZER, 'a90bc001-e897-e897-7439-435500000001': EFFECT.OTHER, 'a90bc001-e897-e897-7439-435500000002': EFFECT.OTHER, 'a90bc001-e897-e897-7439-435500000003': EFFECT.OTHER };

// ---- where a sound comes from. Speakers stand around the listener; a sound between two of them is heard in both.
const SPEAKERS = [[1, -45], [2, 45], [4, 0], [8, null], [16, -135], [32, 135], [64, -22.5], [128, 22.5], [256, 180], [512, -90], [1024, 90]], stands = new Map();
// all: where each speaker stands, deep: which one is only for deep tones, ring and who: the others in a circle. The game asks for
// every sound in every picture, so all of this is worked out once, and nothing below makes lists that are thrown away.
const speakers = (mask) => {
  let s = stands.get(mask); if (s) return s; const all = SPEAKERS.filter(([bit]) => mask & bit).map(([, a], k, l) => (l.length === 2 && (mask & 3) === 3 ? a * 2 : a)), circle = all.map((a, k) => [a, k]).filter(([a]) => a !== null).sort((a, b) => a[0] - b[0]);
  stands.set(mask, s = { all, deep: all.indexOf(null), ring: circle.map(([a]) => a), who: circle.map(([, k]) => k) }); return s;
}, HEARS = new Float64Array(16); // how loud one channel is in each speaker
const share = (x) => (1 + Math.tan(x * Math.PI / 4)) / 2; // from -1, all in the other one, to 1
function spread({ ring, who }, angle, much, out) { // adds a sound from that direction, in degrees
  const many = ring.length; if (many === 1) { out[who[0]] += much; return; } let n = 0; while (n < many && ring[n] <= angle) n++; if (n === many) n = 0;
  const p = (n || many) - 1, a = ring[p], wide = (ring[n] - a + 360) % 360 || 360, x = ((angle - a + 720) % 360) / wide * 2 - 1, s = share(between(x, -1, 1)); out[who[n]] += much * s; out[who[p]] += much * (1 - s);
}
const curve = (w, p, d, other) => { // a line through points; other: what counts without one
  if (!p) return other(d); const at = w.u64(p), n = w.u32(p + 8); let [x, y] = [float(w, at), float(w, at + 4)]; if (d <= x) return y;
  for (let k = 1; k < n; k++) { const u = float(w, at + k * 8), v = float(w, at + k * 8 + 4); if (d <= u) return u > x ? y + (v - y) * (d - x) / (u - x) : v; x = u; y = v; } return y;
};
const three = (w, p) => [float(w, p), float(w, p + 4), float(w, p + 8)], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const turn = (x, z) => Math.atan2(x, z) * 180 / Math.PI;
const FIELD = {
  X3DAudioInitialize(mask, speed, to) { const { all, deep } = speakers(mask); this.set32(to, mask); this.set32(to + 4, all.length); this.set32(to + 8, deep); const v = given(this, 1); setFloat(this, to + 12, v); setFloat(this, to + 16, v); this.set32(to + 16, this.u32(to + 16) - 1); },
  X3DAudioCalculate(handle, listener, emitter, flags) {
    const out = this.ptr(4), front = three(this, listener), top = three(this, listener + 12), right = cross(top, front), here = three(this, listener + 24), there = three(this, emitter + 32), way = there.map((x, k) => x - here[k]), far = Math.hypot(...way), scale = float(this, emitter + 120) || 1, d = far / scale;
    setFloat(this, out + 44, far); const at = speakers(this.u32(handle)), { all: list, deep, ring, who } = at, from = this.u32(emitter + 64), wide = this.u32(out + 20), matrix = this.u64(out);
    if (flags & 1 && matrix) {
      const inner = float(this, emitter + 56), radius = float(this, emitter + 68), azimuths = this.u64(emitter + 72), ahead = three(this, emitter + 8), side = cross(three(this, emitter + 20), ahead), much = curve(this, this.u64(emitter + 80), d, (x) => Math.min(1, 1 / Math.max(x, 1e-6))), bass = flags & 0x20000 && deep >= 0 ? curve(this, this.u64(emitter + 88), d, (x) => Math.min(1, 1 / Math.max(x, 1e-6))) : 0;
      for (let c = 0; c < from; c++) {
        const l = HEARS.fill(0), a = azimuths ? float(this, azimuths + c * 4) : 0;
        if (from > 1 && a >= 6.2831) { if (deep >= 0) l[deep] = much; } else { // that number says: only deep tones
          const to = from > 1 ? way.map((x, k) => x + radius * (ahead[k] * Math.cos(a) + side[k] * Math.sin(a))) : way, x = dot(to, right), z = dot(to, front), r = Math.hypot(x, z), near = r < 1e-6 ? 0 : inner > 0 ? Math.min(1, r / inner) : 1, all = Math.max(0, 1 - near * 2) * much, rest = much - all; // how high it is doesn't matter
          if (all) for (const k of who) l[k] = all / ring.length; // very close: everywhere. Close by: also from the other side
          if (rest) { const s = share(near), t = turn(x, z); spread(at, t, rest * s, l); if (s < 1) spread(at, t > 0 ? t - 180 : t + 180, rest * (1 - s), l); }
          if (bass) l[deep] += bass;
        }
        for (let k = 0; k < Math.min(wide, list.length); k++) setFloat(this, matrix + (k * from + c) * 4, l[k]);
      }
    }
    if (flags & 2) { const p = this.u64(out + 8); if (p) for (let k = 0; k < wide; k++) setFloat(this, p + k * 4, 0); }
    if (flags & 4) setFloat(this, out + 24, curve(this, this.u64(emitter + 96), d, (x) => 1 - .25 * Math.min(1, x))); if (flags & 8) setFloat(this, out + 28, curve(this, this.u64(emitter + 104), d, () => .75)); if (flags & 16) setFloat(this, out + 32, curve(this, this.u64(emitter + 112), d, (x) => Math.min(1, 1 / Math.max(x, 1e-6))));
    if (flags & 0x20) { // how much higher it sounds because the two come closer
      const speed = float(this, handle + 12), much = float(this, emitter + 124), to = far > 1e-6 ? way.map((x) => -x / far) : [0, 0, 0], e = dot(three(this, emitter + 44), to), l = dot(three(this, listener + 36), to), [a, b] = [l, e].map((x) => Math.min(x * much, speed * .99));
      setFloat(this, out + 48, e); setFloat(this, out + 52, l); setFloat(this, out + 36, between((speed - a) / (speed - b), .5, 2));
    }
    if (flags & 0x40) setFloat(this, out + 40, far > 1e-6 ? Math.acos(between(-dot(three(this, emitter + 8), way) / far, -1, 1)) : Math.PI / 2);
  },
};

export const SOUND = { waveOutGetNumDevs() { return this.sound ? 1 : 0; }, CreateFX(id, out) { const k = FXS[guid(this, id)]; this.set64(out, 0); if (k === undefined || !this.sound) return NONE; this.set64(out, effect(this, k)); return 0; }, ...FIELD };
export const SOUNDS = [...Object.keys(FIELD), 'CreateFX', ...[...kinds].flatMap(([name, list]) => list.map((n) => `${name}::${n}`))]; // what runs on the core that calls it

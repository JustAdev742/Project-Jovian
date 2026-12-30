// Objects that Windows hands to a program (COM): a place in memory that starts with a list of functions. A program calls
// them by their place in that list, so an object here is a list of names in Microsoft's order and what each one does.
import { CORE, MANY } from './core.mjs';
import { bitmap } from './drawing.mjs';
import { I32 } from './wasm.mjs';

const NONE = 0x80004002, UNKNOWN = '00000000-0000-0000-c000-000000000046';
export const guid = (w, p) => { const h = (n, s) => n.toString(16).padStart(s, '0'), b = [...w.m.bytes.subarray(p + 8, p + 16)].map((n) => h(n, 2)).join(''); return `${h(w.u32(p), 8)}-${h(w.u16(p + 4), 4)}-${h(w.u16(p + 6), 4)}-${b.slice(0, 4)}-${b.slice(4)}`; };

// Functions that are called very often are also there as WebAssembly: the usual case of each, which returns. The rest goes on to
// the ordinary one. Handed over: 0 the stack, 1 to 4 the first four numbers. Given back: where to go on, and the result.
export const back = (c, value) => { c.get(0).op('i32.wrap_i64').mem('i64.load'); value(c); return c.op('return'); }, at = (c, k) => c.get(k).op('i32.wrap_i64');
const COUNT = 8, QUICK = { // how many hold on to an object is written in the object itself, right after its list of functions
  AddRef: MANY ? (c) => back(c, () => { at(c, 1).i32(1).atomic('i32.atomic.rmw.add', COUNT).i32(1).op('i32.add', 'i64.extend_i32_u'); }) : (c) => { at(c, 1); at(c, 1).mem('i32.load', COUNT).i32(1).op('i32.add').mem('i32.store', COUNT); back(c, () => at(c, 1).mem('i32.load', COUNT).op('i64.extend_i32_u')); },
  Release: MANY ? (c) => { // the last one goes on: only the core that made the object can take it away
    const n = c.local(I32); at(c, 1).mem('i32.load', COUNT).tee(n).i32(1).op('i32.gt_s').if(); at(c, 1).get(n).get(n).i32(1).op('i32.sub').atomic('i32.atomic.rmw.cmpxchg', COUNT).get(n).op('i32.eq').if(); back(c, () => c.get(n).i32(1).op('i32.sub', 'i64.extend_i32_u')).end().end();
  } : (c) => { at(c, 1).mem('i32.load', COUNT).i32(1).op('i32.gt_s').if(); at(c, 1); at(c, 1).mem('i32.load', COUNT).i32(1).op('i32.sub').mem('i32.store', COUNT); back(c, () => at(c, 1).mem('i32.load', COUNT).op('i64.extend_i32_u')).end(); },
};
export class Thing {
  kind = null;
  #w; #at;
  constructor(w, p) { this.#w = w; this.#at = p + COUNT; }
  get count() { return this.#w.i32(this.#at); } set count(n) { this.#w.set32(this.#at, n); }
  hold() { return Atomics.add(this.#w.m.cells, this.#at / 4, 1) + 1; } drop() { return Atomics.sub(this.#w.m.cells, this.#at / 4, 1) - 1; } // -> how many hold it now
}

const BASE = {
  QueryInterface(p, id, out) {
    const o = this.objects.get(p), g = guid(this, id), other = o.kind.ids.includes(g) ? null : this.kin?.(o, g);
    if (other) { other.hold(); this.set64(out, other.p); return 0; }
    if (g !== UNKNOWN && !o.kind.ids.includes(g)) { this.set64(out, 0); return NONE; }
    o.hold(); this.set64(out, p); return 0;
  },
  AddRef(p) { return this.objects.get(p).hold(); },
  Release(p) { const o = this.objects.get(p); if (!o) return 0; const n = o.drop(); if (!n) { o.gone?.(this); this.objects.delete(p); this.release(p); } return n; },
};
// ids: which interfaces it answers to. list: its functions in order, after the three every object has.
export const METHODS = new Map(); // by the name of the kind and the function: what it does, and its quick form
export const kind = (name, ids, list, functions) => {
  const k = { name, ids, list: ['QueryInterface', 'AddRef', 'Release', ...list.split(' ')], functions: { ...BASE, ...functions } };
  for (const n of k.list) METHODS.set(`${name}::${n}`, [k.functions[n], QUICK[n] && k.functions[n] === BASE[n] ? QUICK[n] : null]); return k;
};
export function object(w, k, state = {}, Kind = Thing) { // -> its address in the program's memory
  w.lists ??= new Map(); w.objects ??= new Map();
  if (!w.lists.has(k)) { const at = w.allocate(k.list.length * 8); k.list.forEach((n, i) => w.set64(at + i * 8, w.entry(`${k.name}::${n}`, ...METHODS.get(`${k.name}::${n}`), 'an object', CORE))); w.lists.set(k, at); }
  const p = w.allocate(16, true); w.set64(p, w.lists.get(k)); const o = new Kind(w, p); o.count = 1; w.objects.set(p, Object.assign(o, { kind: k }, state)); return p;
}
const it = (w, p) => w.objects.get(p);

// ---- pictures (the Windows Imaging Component)
const SOURCE = 'GetSize GetPixelFormat GetResolution CopyPalette CopyPixels', SOURCE_ID = '00000120-a8f2-4877-ba0a-fd2b6645fb94', BGR24 = [0x24, 0xc3, 0xdd, 0x6f, 3, 0x4e, 0xfe, 0x4b, 0xb1, 0x85, 0x3d, 0x77, 0x76, 0x8d, 0xc9, 0x0c];
const source = {
  GetSize(p, width, height) { const { picture } = it(this, p); this.set32(width, picture.width); this.set32(height, picture.height); return 0; },
  GetPixelFormat(p, out) { this.m.bytes.set(it(this, p).format, out); return 0; },
  GetResolution(p, x, y) { this.m.view.setFloat64(x, 96, true); this.m.view.setFloat64(y, 96, true); return 0; },
  CopyPixels(p, area, line, size) { // always handed over as blue, green, red, alpha: that is what programs convert to
    const { picture: { width, height, pixels } } = it(this, p), to = this.ptr(4), [x, y, n, m] = area ? [0, 4, 8, 12].map((k) => this.i32(area + k)) : [0, 0, width, height], v = this.m.view;
    if (line < n * 4 || (size >>> 0) < line * (m - 1) + n * 4) return 0x88982f8c; // not enough room
    for (let r = 0; r < m; r++) for (let c = 0; c < n; c++) { const q = pixels[(y + r) * width + x + c]; v.setUint32(to + r * line + c * 4, ((q & 0xff00ff00) | ((q & 255) << 16) | ((q >>> 16) & 255)) >>> 0, true); }
    return 0;
  },
};
const FRAME = kind('IWICBitmapFrameDecode', [SOURCE_ID, '3b16811b-6a43-4ec9-a813-3d930c13b940'], SOURCE + ' GetMetadataQueryReader GetColorContexts GetThumbnail', source);
const CONVERTER = kind('IWICFormatConverter', [SOURCE_ID, '00000301-a8f2-4877-ba0a-fd2b6645fb94'], SOURCE + ' Initialize CanConvert', {
  ...source, CanConvert(p, from, to, out) { this.set32(out, 1); return 0; },
  Initialize(p, from, format) { Object.assign(it(this, p), { picture: it(this, from).picture, format: this.m.bytes.slice(format, format + 16) }); return 0; },
});
const DECODER = kind('IWICBitmapDecoder', ['9edde9e7-8dee-47ea-99df-e6faf2ed44bf'], 'QueryCapability Initialize GetContainerFormat GetDecoderInfo CopyPalette GetMetadataQueryReader GetPreview GetColorContexts GetThumbnail GetFrameCount GetFrame', {
  GetFrameCount(p, out) { this.set32(out, 1); return 0; }, GetFrame(p, n, out) { this.set64(out, object(this, FRAME, { picture: it(this, p).picture, format: BGR24 })); return 0; },
});
const IMAGES = kind('IWICImagingFactory', ['ec5ec8a9-c395-4314-9c77-54d7a935ff70'], 'CreateDecoderFromFilename CreateDecoderFromStream CreateDecoderFromFileHandle CreateComponentInfo CreateDecoder CreateEncoder CreatePalette CreateFormatConverter CreateBitmapScaler CreateBitmapClipper CreateBitmapFlipRotator CreateStream CreateColorContext CreateColorTransformer CreateBitmap CreateBitmapFromSource CreateBitmapFromSourceRect CreateBitmapFromMemory CreateBitmapFromHBITMAP CreateBitmapFromHICON CreateComponentEnumerator CreateFastMetadataEncoderFromDecoder CreateFastMetadataEncoderFromFrameDecode CreateQueryWriter CreateQueryWriterFromReader', {
  CreateDecoderFromFilename(p, name) {
    const out = this.ptr(5), f = this.disk.files.get(this.path(this.wide(name)).toLowerCase()); this.set64(out, 0); if (!f) return 0x80070002;
    const b = new Uint8Array(f.size); f.read(0, b); const picture = bitmap(b); if (!picture) return 0x88982f50; // a kind of picture nobody here can read
    this.set64(out, object(this, DECODER, { picture })); return 0;
  },
  CreateFormatConverter(p, out) { this.set64(out, object(this, CONVERTER)); return 0; },
});

export const CLASSES = { 'cacaf262-9370-4615-a13b-9f5539da4c0a': IMAGES };
export const OBJECTS = {
  CoCreateInstance(id, outer, where, wanted) { // the firewall, speech and the like are simply not installed
    const out = this.ptr(4), k = CLASSES[guid(this, id)]; this.set64(out, 0); if (!k) return 0x80040154;
    if (typeof k === 'function') { const p = k(this); this.set64(out, p || 0); return p ? 0 : 0x80040154; } // sound, see sound.mjs
    if (!k.ids.includes(guid(this, wanted))) return NONE;
    this.set64(out, object(this, k)); return 0;
  },
};

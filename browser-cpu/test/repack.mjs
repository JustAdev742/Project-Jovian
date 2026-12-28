// A worker that packs pictures anew on this device's own graphics card (repack.mjs) and says how far the result is from the
// original. Any card can do the packing; only one that reads ETC2 can also show the result, and is then asked to.
// Open the page, then: new Worker('../test/repack.mjs', { type: 'module' }) and post it { blocks?: { bc1: [Uint8Array, across, rows], ... } }.
import { Repack, has, instead } from '../repack.mjs';

// ---- reading both kinds in plain JavaScript, straight from the descriptions of the formats: what the card's result is measured with
const u16 = (b, p) => b[p] | (b[p + 1] << 8), s8 = (x) => Math.max(-127, (x << 24) >> 24), clamp = (x, a = 0, z = 255) => Math.min(z, Math.max(a, x));
const five = (c) => { const r = c >> 11, g = (c >> 5) & 63, b = c & 31; return [(r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2)]; };
function colors(b, p, always) {
  const x = u16(b, p), y = u16(b, p + 2), a = five(x), c = five(y), l = [[...a, 255], [...c, 255]], mix = (m, n, d) => [...a.map((v, k) => (v * m + c[k] * n) / d), 255];
  if (always || x > y) l.push(mix(2, 1, 3), mix(1, 2, 3)); else l.push(mix(1, 1, 2), [0, 0, 0, 0]); return Array.from({ length: 16 }, (_, k) => [...l[(b[p + 4 + (k >> 2)] >> ((k & 3) * 2)) & 3]]);
}
function values(b, p, signed) {
  const f = signed ? s8 : (x) => x, x = f(b[p]), y = f(b[p + 1]), l = [x, y]; if (x > y) for (let k = 1; k < 7; k++) l.push(((7 - k) * x + k * y) / 7); else { for (let k = 1; k < 5; k++) l.push(((5 - k) * x + k * y) / 5); l.push(signed ? -127 : 0, signed ? 127 : 255); }
  let bits = 0n; for (let k = 0; k < 6; k++) bits |= BigInt(b[p + 2 + k]) << BigInt(k * 8); return Array.from({ length: 16 }, (_, k) => l[Number((bits >> BigInt(k * 3)) & 7n)]);
}
const OLD = {
  bc1: [8, (b, p) => colors(b, p, false)], bc2: [16, (b, p) => colors(b, p + 8, true).map((d, k) => [d[0], d[1], d[2], ((b[p + (k >> 1)] >> ((k & 1) * 4)) & 15) * 17])], bc3: [16, (b, p) => { const a = values(b, p); return colors(b, p + 8, true).map((d, k) => [d[0], d[1], d[2], a[k]]); }],
  bc4: [8, (b, p) => values(b, p).map((x) => [x])], bc4s: [8, (b, p) => values(b, p, true).map((x) => [x])], bc5: [16, (b, p) => { const g = values(b, p + 8); return values(b, p).map((x, k) => [x, g[k]]); }], bc5s: [16, (b, p) => { const g = values(b, p + 8, true); return values(b, p, true).map((x, k) => [x, g[k]]); }],
};
const STEP = [[2, 8], [5, 17], [9, 29], [13, 42], [18, 60], [24, 80], [33, 106], [47, 183]];
const TABLE = [[-3, -6, -9, -15, 2, 5, 8, 14], [-3, -7, -10, -13, 2, 6, 9, 12], [-2, -5, -8, -13, 1, 4, 7, 12], [-2, -4, -6, -13, 1, 3, 5, 12], [-3, -6, -8, -12, 2, 5, 7, 11], [-3, -7, -9, -11, 2, 6, 8, 10], [-4, -7, -8, -11, 3, 6, 7, 10], [-3, -5, -8, -11, 2, 4, 7, 10], [-2, -6, -8, -10, 1, 5, 7, 9], [-2, -5, -8, -10, 1, 4, 7, 9], [-2, -4, -8, -10, 1, 3, 7, 9], [-2, -5, -7, -10, 1, 4, 6, 9], [-3, -4, -7, -10, 2, 3, 6, 9], [-1, -2, -3, -10, 0, 1, 2, 9], [-4, -6, -8, -9, 3, 5, 7, 8], [-3, -5, -7, -9, 2, 4, 6, 8]];
const kinds = { ramp: 0, step: 0, two: 0, three: 0, both: 0 }, APART = [3, 6, 11, 16, 23, 32, 41, 64];
function etc(b, p) {
  const n = (from, many) => { let x = 0; for (let k = 0; k < many; k++) { const at = 63 - (from - k); x = (x << 1) | ((b[p + (at >> 3)] >> (7 - (at & 7))) & 1); } return x; }; // bits `from` downwards, as the description numbers them
  const flip = n(32, 1), s3 = (x) => (x > 3 ? x - 8 : x), out = Array(16), wide = (v) => (v << 3) | (v >> 2); let c;
  if (n(33, 1)) {
    const a = [n(63, 5), n(55, 5), n(47, 5)], d = [n(58, 3), n(50, 3), n(42, 3)].map(s3), e = a.map((v, k) => v + d[k]), off = (v) => v < 0 || v > 31; const list = (l) => Array.from({ length: 16 }, (_, k) => { const at = (k & 3) * 4 + (k >> 2); return [...l[(n(16 + at, 1) << 1) | n(at, 1)].map((v) => clamp(v)), 255]; }), add = (c, m) => c.map((v) => v + m);
    if (off(e[0])) { kinds.three++; const x = [(n(60, 2) << 2) | n(57, 2), n(55, 4), n(51, 4)].map((v) => v * 17), y = [n(47, 4), n(43, 4), n(39, 4)].map((v) => v * 17), m = APART[(n(35, 2) << 1) | n(32, 1)]; return list([x, add(y, m), y, add(y, -m)]); }
    if (off(e[1])) { kinds.both++; const x = [n(62, 4), (n(58, 3) << 1) | n(52, 1), (n(51, 1) << 3) | n(49, 3)], y = [n(46, 4), n(42, 4), n(38, 4)], v = (c) => (c[0] << 8) | (c[1] << 4) | c[2], m = APART[(n(34, 1) << 2) | (n(32, 1) << 1) | (v(x) >= v(y) ? 1 : 0)], X = x.map((c) => c * 17), Y = y.map((c) => c * 17); return list([add(X, m), add(X, -m), add(Y, m), add(Y, -m)]); }
    if (off(e[2])) { kinds.ramp++;
      const six = (v) => (v << 2) | (v >> 4), seven = (v) => (v << 1) | (v >> 6), O = [six(n(62, 6)), seven((n(56, 1) << 6) | n(54, 6)), six((n(48, 1) << 5) | (n(44, 2) << 3) | n(41, 3))], H = [six((n(38, 5) << 1) | n(32, 1)), seven(n(31, 7)), six(n(24, 6))], V = [six(n(18, 6)), seven(n(12, 7)), six(n(5, 6))];
      return Array.from({ length: 16 }, (_, k) => [...O.map((o, j) => clamp(((k & 3) * (H[j] - o) + (k >> 2) * (V[j] - o) + 4 * o + 2) >> 2)), 255]);
    } kinds.step++; c = [a.map(wide), e.map(wide)];
  } else { kinds.two++; c = [[n(63, 4), n(55, 4), n(47, 4)], [n(59, 4), n(51, 4), n(43, 4)]].map((l) => l.map((v) => v * 17)); }
  const t = [STEP[n(39, 3)], STEP[n(36, 3)]];
  for (let k = 0; k < 16; k++) { const x = k & 3, y = k >> 2, at = x * 4 + y, h = flip ? y >> 1 : x >> 1, low = n(at, 1), high = n(16 + at, 1), m = t[h][low] * (high ? -1 : 1); out[k] = [...c[h].map((v) => clamp(v + m)), 255]; } return out;
}
function eac(b, p, eleven, signed) {
  let bits = 0n; for (let k = 2; k < 8; k++) bits = (bits << 8n) | BigInt(b[p + k]); const base = signed ? s8(b[p]) : b[p], f = b[p + 1] >> 4, t = TABLE[b[p + 1] & 15];
  return Array.from({ length: 16 }, (_, k) => { const m = t[Number((bits >> BigInt(45 - ((k & 3) * 4 + (k >> 2)) * 3)) & 7n)]; if (!eleven) return clamp(base + m * f); return signed ? (clamp(base * 8 + m * (f ? f * 8 : 1), -1023, 1023) * 127) / 1023 : (clamp(base * 8 + 4 + m * (f ? f * 8 : 1), 0, 2047) * 255) / 2047; });
}
const NEW = {
  color: [8, etc], both: [16, (b, p) => { const a = eac(b, p); return etc(b, p + 8).map((d, k) => [d[0], d[1], d[2], a[k]]); }], one: [8, (b, p) => eac(b, p, true).map((x) => [x])], ones: [8, (b, p) => eac(b, p, true, true).map((x) => [x])],
  two: [16, (b, p) => { const g = eac(b, p + 8, true); return eac(b, p, true).map((x, k) => [x, g[k]]); }], twos: [16, (b, p) => { const g = eac(b, p + 8, true, true); return eac(b, p, true, true).map((x, k) => [x, g[k]]); }],
};

// ---- pictures to try it with: soft ones, sharp ones, noise, and corners. Packed simply: ends at the darkest and brightest dot
const SCENES = {
  soft: (x, y) => [128 + 90 * Math.sin(x / 19) * Math.cos(y / 23), 120 + 80 * Math.sin((x + y) / 31), 100 + 70 * Math.cos(x / 41 - y / 17), 255 * (0.5 + 0.5 * Math.sin(x / 29))],
  grain: (x, y) => { const g = ((Math.imul(x * 374761393 + y * 668265263, 1274126177) >>> 16) & 63) - 32, s = 110 + 50 * Math.sin(x / 13) * Math.sin(y / 11); return [s + g, s * 0.9 + g, s * 0.6 + g * 0.8, 255]; },
  edges: (x, y) => (((x >> 3) + (y >> 3)) & 1 ? [200, 60, 40, 255] : (x + y) % 11 < 5 ? [40, 90, 190, 0] : [230, 220, 90, 128]),
};
function pack(kind, scene, across, rows) {
  const size = OLD[kind][0], out = new Uint8Array(across * rows * size), five_ = (c) => ((c[0] >> 3) << 11) | ((c[1] >> 2) << 5) | (c[2] >> 3), signed = kind.endsWith('s'), near = (l, v) => l.reduce((b, x, k) => (Math.abs(x - v) < Math.abs(l[b] - v) ? k : b), 0);
  for (let by = 0; by < rows; by++) for (let bx = 0; bx < across; bx++) {
    const p = (by * across + bx) * size, d = Array.from({ length: 16 }, (_, k) => SCENES[scene](bx * 4 + (k & 3), by * 4 + (k >> 2)).map((v) => Math.round(clamp(v))));
    const color = (q) => { const g = (c) => c[0] * 0.3 + c[1] * 0.6 + c[2] * 0.1, s = [...d].sort((a, b) => g(b) - g(a)); let a = five_(s[0]), b = five_(s[15]); if (a < b) [a, b] = [b, a]; if (a === b && a) b = a - 1; else if (a === b) a = 1; new DataView(out.buffer).setUint32(q, a | (b << 16), true); const l = colors(out, q, true); let bits = 0; for (let k = 15; k >= 0; k--) { const e = l.length && [five(a), five(b)], c = [e[0], e[1], e[0].map((v, j) => (2 * v + e[1][j]) / 3), e[0].map((v, j) => (v + 2 * e[1][j]) / 3)]; bits = (bits << 2) | c.reduce((m, x, j) => { const w = x.reduce((n, v, i) => n + (v - d[k][i]) ** 2, 0); return w < m[1] ? [j, w] : m; }, [0, 1e9])[0]; } new DataView(out.buffer).setInt32(q + 4, bits, true); };
    const value = (q, part) => { const v = d.map((c) => (signed ? c[part] - 128 : c[part])); let a = Math.max(...v), b = Math.min(...v); if (signed) { a = Math.max(-127, a); b = Math.max(-127, b); } out[q] = a; out[q + 1] = b; const l = [a, b]; if (a > b) for (let k = 1; k < 7; k++) l.push(((7 - k) * a + k * b) / 7); let bits = 0n; for (let k = 15; k >= 0; k--) bits = (bits << 3n) | BigInt(near(l, v[k])); for (let k = 0; k < 6; k++) out[q + 2 + k] = Number((bits >> BigInt(k * 8)) & 255n); };
    if (kind === 'bc1') color(p); else if (kind === 'bc2') { for (let k = 0; k < 8; k++) out[p + k] = (d[k * 2][3] >> 4) | ((d[k * 2 + 1][3] >> 4) << 4); color(p + 8); } else if (kind === 'bc3') { value(p, 3); color(p + 8); } else { value(p, 0); if (size === 16) value(p + 8, 1); }
  }
  return out;
}
const NAMES = { bc1: 'bc1-rgba-unorm', bc2: 'bc2-rgba-unorm', bc3: 'bc3-rgba-unorm', bc4: 'bc4-r-unorm', bc4s: 'bc4-r-snorm', bc5: 'bc5-rg-unorm', bc5s: 'bc5-rg-snorm' };

self.onmessage = async ({ data: { blocks = {}, size = 64 } }) => {
  try {
    const adapter = await navigator.gpu.requestAdapter(), etc2 = adapter.features.has('texture-compression-etc2'), device = await adapter.requestDevice({ requiredFeatures: etc2 ? ['texture-compression-etc2'] : [] }), wrong = [], rows_ = []; device.onuncapturederror = (e) => wrong.push(e.error.message.slice(0, 600));
    const back = async (gpu, n) => { const b = device.createBuffer({ size: n, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), e = device.createCommandEncoder(); e.copyBufferToBuffer(gpu, 0, b, 0, n); device.queue.submit([e.finish()]); await b.mapAsync(1); return new Uint8Array(b.getMappedRange()).slice(); };
    const measure = (a, b) => { let sum = 0, n = 0, most = 0; a.forEach((x, k) => x.forEach((v, j) => { const d = Math.abs(v - b[k][j]); sum += d * d; n++; if (d > most) most = d; })); return { db: sum ? +(10 * Math.log10((255 * 255 * n) / sum)).toFixed(1) : 99, most: Math.round(most) }; };
    const list = []; for (const kind of Object.keys(OLD)) for (const scene of Object.keys(SCENES)) list.push([kind, scene, pack(kind, scene, size, size), size, size]); for (const [kind, all] of Object.entries(blocks)) all.forEach(([b, x, y], k) => list.push([kind, 'game ' + k, b, x, y]));
    for (const plain of [false, true]) for (const [kind, scene, bytes, across, rows] of list) {
      const how = instead(NAMES[kind], new Set(plain ? [] : ['texture-compression-etc2'])), r = new Repack(device), [step, decode] = OLD[kind]; if (!has(how.from)) continue;
      // The packing itself, read back as bytes. The card may not know the new kind, so nothing is made into a picture here.
      const row = across * step, wide = Math.ceil((across * (plain ? how.bytes * 4 : how.bytes)) / 256) * 256, tall = plain ? rows * 4 : rows, lines = plain ? 4 : 1, t = performance.now();
      r.in = device.createBuffer({ size: Math.ceil(bytes.length / 4) * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }); r.out = device.createBuffer({ size: wide * tall, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC }); device.queue.writeBuffer(r.in, 0, bytes);
      device.queue.writeBuffer(r.about, 0, new Uint32Array([0, row / 4, 0, wide / 4, across, rows, how.words / lines, 0])); const e = device.createCommandEncoder(), p = e.beginComputePass(); p.setPipeline(r.kind(how.from, how.to)); p.setBindGroup(0, device.createBindGroup({ layout: r.layout, entries: [{ binding: 0, resource: { buffer: r.about, size: 32 } }, { binding: 1, resource: { buffer: r.in } }, { binding: 2, resource: { buffer: r.out } }] }), [0]); p.dispatchWorkgroups(Math.ceil(across / 8), Math.ceil(rows / 4)); p.end(); device.queue.submit([e.finish()]);
      const made = await back(r.out, wide * tall), ms = performance.now() - t, a = [], b = []; for (let y = 0; y < rows; y++) for (let x = 0; x < across; x++) { a.push(...decode(bytes, y * row + x * step)); if (plain) for (let k = 0; k < 16; k++) { const q = (y * 4 + (k >> 2)) * wide + (x * 4 + (k & 3)) * how.bytes; b.push(Array.from({ length: how.bytes }, (_, j) => (kind.endsWith('s') ? s8(made[q + j]) : made[q + j]))); } else b.push(...NEW[how.to][1](made, y * wide + x * how.bytes)); }
      const m = measure(a, b), line = { kind, scene, to: how.name, ...m, ms: Math.round(ms) };
      if (!plain && etc2) { // and what the card itself sees in it, against what the reading above sees
        const tex = device.createTexture({ size: [across * 4, rows * 4], format: how.name, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST }), all = new Repack(device); all.add(how, { texture: tex, mipLevel: 0, origin: [0, 0, 0] }, bytes, 0, row, across, rows); all.run();
        const out = device.createBuffer({ size: across * rows * 256, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC }), look = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: `@group(0) @binding(0) var t: texture_2d<f32>; @group(0) @binding(1) var<storage, read_write> o: array<vec4<f32>>; @compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) i: vec3<u32>) { let s = textureDimensions(t); if (i.x < s.x && i.y < s.y) { o[i.y * s.x + i.x] = textureLoad(t, i.xy, 0); } }` }) } });
        const f = device.createCommandEncoder(), c = f.beginComputePass(); c.setPipeline(look); c.setBindGroup(0, device.createBindGroup({ layout: look.getBindGroupLayout(0), entries: [{ binding: 0, resource: tex.createView() }, { binding: 1, resource: { buffer: out } }] })); c.dispatchWorkgroups(across / 2, rows / 2); c.end(); device.queue.submit([f.finish()]);
        const seen = new Float32Array((await back(out, across * rows * 256)).buffer), g = kind.endsWith('s') ? 127 : 255, h = []; for (let y = 0; y < rows; y++) for (let x = 0; x < across; x++) for (let k = 0; k < 16; k++) { const q = ((y * 4 + (k >> 2)) * across * 4 + x * 4 + (k & 3)) * 4; h.push(b[0].map((_, j) => seen[q + j] * g)); } line.card = measure(b, h);
      }
      rows_.push(line);
    }
    postMessage({ done: true, etc2, rows: rows_, kinds, wrong });
  } catch (e) { postMessage({ done: true, error: String(e.stack) }); }
};

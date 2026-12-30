// node test/again.mjs : a deep picture that would be filled with what it holds already is left alone (gpu.mjs, recipe), and filled
// again as soon as anything that goes into it, or the picture itself, is another. With a card that does nothing.
import assert from 'node:assert/strict';
import fs from 'node:fs';
const flags = (l) => Object.fromEntries(l.map((n, k) => [n, 1 << k])), none = () => {};
globalThis.GPUBufferUsage = flags(['MAP_READ', 'MAP_WRITE', 'COPY_SRC', 'COPY_DST', 'INDEX', 'VERTEX', 'UNIFORM', 'STORAGE', 'INDIRECT', 'QUERY_RESOLVE']); globalThis.GPUTextureUsage = flags(['COPY_SRC', 'COPY_DST', 'TEXTURE_BINDING', 'STORAGE_BINDING', 'RENDER_ATTACHMENT']); globalThis.GPUShaderStage = flags(['VERTEX', 'FRAGMENT', 'COMPUTE']);
const { Card } = await import('../gpu.mjs'), { blank } = await import('../brush.mjs'), { format } = await import('../formats.mjs');
const thing = () => ({ destroy: none, createView: () => ({}), getBindGroupLayout: () => ({}) }), pass = new Proxy({}, { get: () => none });
const device = { features: new Set(), limits: { maxDynamicUniformBuffersPerPipelineLayout: 8, maxStorageBufferBindingSize: 1 << 27 }, lost: new Promise(none), queue: { writeBuffer: none, writeTexture: none, submit: none, onSubmittedWorkDone: async () => {} }, createCommandEncoder: () => new Proxy({ beginRenderPass: () => pass, finish: () => ({}) }, { get: (t, k) => t[k] ?? none }) };
for (const n of ['Buffer', 'Texture', 'Sampler', 'ShaderModule', 'BindGroup', 'BindGroupLayout', 'PipelineLayout', 'QuerySet', 'RenderPipeline', 'ComputePipeline']) device['create' + n] = thing; device.createRenderPipelineAsync = device.createComputePipelineAsync = async () => thing();
const said = [], card = new Card(device, null, (s) => said.push(s), none, null); let ids = 0; const born = (o) => { o.id = ++ids; return o; };
const buffer = (size, usage, bind) => { const b = born({ type: 1, size, usage, bind, misc: 0, stride: 0 }); card.buffer(b); return b; };
const picture = (depth, bind = 0x28) => { const r = born({ type: depth > 1 ? 4 : 3, width: 8, height: 8, depth, mips: 1, layers: 1, code: 28, samples: 1, usage: 0, bind, misc: 0, dimension: depth > 1 ? '3d' : '2d', format: format(28) }); card.texture(r); return r; };
const view = (r, use) => born({ resource: r, code: 28, format: format(28), shape: r.dimension, use, mip: 0, mips: 1, layer: 0, layers: r.depth, flags: 0 });
const shader = (name) => { const o = born({ stage: name.slice(-2), bytes: new Uint8Array(fs.readFileSync(new URL(`../bench/out/lanterns-${name}.dxbc`, import.meta.url))) }); card.shader(o); return o; };

const LAYERS = 6, set = blank(), deep = picture(LAYERS), other = picture(1), target = view(deep, 'target'), flat = view(other, 'target'), constants = buffer(256, 2, 4), bytes = new Uint8Array(256).map((_, k) => k);
card.written(constants, bytes, 4); set.vs.shader = shader('slice_vs'); set.gs.shader = shader('slice_gs'); const ps = set.ps.shader = shader('thing_ps'); set.ps.buffers.fill(constants); const read = picture(1), again = picture(1), looks = view(read, 'shader'); set.ps.views.fill(looks); set.shape = 4; set.viewports = [[0, 0, 8, 8, 0, 1]];
const aim = (v) => { set.targets[0] = v; card.aim(set); }; aim(target);
const d = { count: 3, start: 0, instances: LAYERS, first: 0 }, drawn = async (how = d) => { const n = card.stats.draws; await card.draw(set, how); return card.stats.draws - n; }; // how many layers it drew on
const same = async (why) => assert.equal(await drawn(), 0, why), anew = async (why) => { assert.equal(await drawn(), LAYERS, why); await same(`${why}, and then again`); };

await anew('the first time'); card.flush(); await same('in the next batch too');
card.written(constants, bytes, 4); await same('the same constants, sent once more');
const { reads } = ps, [reg, rows] = [...reads][0], row = rows.findIndex(Boolean), part = [0, 1, 2, 3].find((p) => rows[row] & (1 << p)); assert.ok(reg >= 0 && row >= 0);
bytes[row * 16 + part * 4] ^= 1; card.written(constants, bytes, 4); await anew('a constant that it reads');
{ const last = 255; assert.ok(![...reads.values()].some((l) => !l || l[15])); bytes[last] ^= 1; card.written(constants, bytes, 4); await same('a constant that it does not read'); }
// the picture itself: every way to change it
const box = { x: 0, y: 0, z: 0, width: 8, height: 8, depth: 1 }, dots = new Uint8Array(8 * 8 * 4);
card.fill(deep, 0, box, dots, 0, 32, 256); await anew('it was written from memory');
card.clear(target, [0, 0, 0, 0]); await anew('it is about to be cleared');
card.clear(target, [0, 0, 0, 0]); card.settle(); await anew('it was cleared');
const twin = picture(LAYERS); card.copy(deep, 0, [0, 0, 0], twin, 0, null); await anew('something was copied to it');
{ const one = set.gs.shader; set.gs.shader = null; await card.draw(set, { count: 3, start: 0, instances: 1, first: 0 }); set.gs.shader = one; await anew('something else was drawn on it'); }
{ const one = set.gs.shader; await same('nothing'); set.gs.shader = null; const n = card.stats.passes; await drawn({ count: 3, start: 0, instances: 1, first: 0 }); assert.equal(card.stats.passes - n, 1, 'a draw right after one that was left out has a pass of its own'); set.gs.shader = one; await anew('drawn on between two that are the same'); }
aim(flat); { const one = set.gs.shader; set.gs.shader = null; await card.draw(set, { count: 3, start: 0, instances: 1, first: 0 }); set.gs.shader = one; } aim(target); await same('something was drawn elsewhere');
// what it reads
card.fill(read, 0, box, dots, 0, 32, 256); await anew('a picture that it reads was written');
card.clear(view(read, 'target'), [1, 1, 1, 1]); await anew('a picture that it reads is about to be cleared');
card.copy(read, 0, [0, 0, 0], again, 0, null); await anew('a picture that it reads was copied to');
set.ps.views.fill(view(again, 'shader')); await anew('it reads another picture');
// how it is drawn
set.viewports = [[0, 0, 4, 8, 0, 1]]; await anew('another part of the picture'); assert.equal(await drawn({ ...d, instances: LAYERS - 1 }), LAYERS); await anew('another number of copies');
set.blend = born({ coverage: false, targets: Array.from({ length: 8 }, () => ({ on: true, color: [2, 2, 1], alpha: [2, 2, 1], mask: 15 })) }); assert.equal(await drawn(), LAYERS); assert.equal(await drawn(), LAYERS, 'what adds to the picture is always drawn'); set.blend = null; await anew('no longer added');
const q = { ask: 1, id: ++ids }; card.begin(q); assert.equal(await drawn(), LAYERS, 'somebody counts what is drawn'); card.end(q); assert.deepEqual(said, []);
console.log(`${LAYERS} layers are filled again when something changed, and only then`); process.exit(0);

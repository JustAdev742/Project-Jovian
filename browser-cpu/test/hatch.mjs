// node test/hatch.mjs : what the program's worker gets through page/hatch.mjs is what is in the files, whatever is asked for at the same
// time and however few places there are; and what goes wrong on the other side is said, not waited for.
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { Worker, isMainThread, workerData } from 'node:worker_threads';
import { Pack, PIECE, RAW, WORTH, count } from '../pack.mjs';
import { Hatch, serve, unpack } from '../page/hatch.mjs';

let seed = 11; const random = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
const make = (n, kind) => { const b = new Uint8Array(n); for (let k = 0; k < n; k++) b[k] = kind ? 97 + random(1 + kind) : random(256); return b; };
const files = [[PIECE * 5 + 77, 5], [300, 3], [PIECE * 40 + 1000, 9], [0, 0], [PIECE * 3, 0]].map(([n, kind], k) => ({ path: `file ${k}`, bytes: make(n, kind), size: n })); let first = 0; for (const f of files) { f.first = first; first += count(f.size); }
const OUT = files[2].first + 7, BAD = files[2].first + 9; // a piece that was left out, and a damaged one

if (!isMainThread) { // the side of the files
  const data = [], sizes = []; for (const f of files) for (let n = 0; n < count(f.size); n++) { const b = f.bytes.subarray(n * PIECE, (n + 1) * PIECE), z = zlib.deflateRawSync(b), raw = z.length > b.length * WORTH, no = f.first + n; if (no === BAD) z.fill(0xff, z.length >> 1); if (no !== OUT) data.push(raw ? b : z); sizes.push(no === OUT ? 0 : raw ? b.length + RAW : z.length); }
  const file = (b) => ({ getSize: () => b.length, read: (to, { at }) => { const part = b.subarray(at, at + to.length); to.set(part); return part.length; } }), pack = new Pack(file(Buffer.concat(data)), file(Buffer.from(Uint32Array.from(sizes).buffer))), { port, slow } = workerData;
  serve(port, async (n, size, room, at) => { if (n < 0) { process.exit(0); } if (slow) await new Promise((r) => setTimeout(r, random(8))); const p = pack.part(n, size); if (p) unpack(room, p, at, size); else { room.bytes.fill(0, at, at + size); port.postMessage({ gaps: pack.gaps.splice(0) }); } });
} else {
  const same = (f, from, to, b) => { const want = f.bytes.slice(from, to), lack = (OUT - f.first) * PIECE - from; if (f === files[2] && lack > -PIECE && lack < want.length) want.fill(0, Math.max(0, lack), Math.max(0, lack + PIECE)); assert.ok(Buffer.compare(want, b) === 0, `${f.path} ${from} ${to}`); };
  const bad = (f, from, to) => f === files[2] && from < (BAD - f.first + 1) * PIECE && to > (BAD - f.first) * PIECE;
  for (const slow of [false, true]) for (const places of [8, 24]) {
    const { port1: port, port2 } = new MessageChannel(), w = new Worker(new URL(import.meta.url), { workerData: { port: port2, slow }, transferList: [port2] }), gaps = new Set(); let asked = 0, answers = 0; const hatch = new Hatch(port, places, { patience: 4000, noted: () => { asked++; } }); port.onmessage = ({ data: m }) => { if (m.gaps) m.gaps.forEach((n) => gaps.add(n)); else { answers++; hatch.heard(m); } };
    const early = hatch.begin(files[0]), late = hatch.begin(files[2] === null ? files[2] : files[4]);
    { const f = files[2], out = new Uint8Array(1000); assert.equal(hatch.read(f, f.size - 500, out), 500); same(f, f.size - 500, f.size, out.subarray(0, 500)); assert.equal(hatch.read(f, f.size, out), 0); assert.equal(hatch.read(files[3], 0, out), 0); }
    same(files[0], 0, files[0].size, early()); await new Promise((r) => setTimeout(r, 60)); same(files[4], 0, files[4].size, late()); // one is finished at once, the other had some time
    let waited = 0, long = 0; await Promise.all(Array.from({ length: 24 }, async (_, k) => { // as many threads as the game has, each waiting for its own
      for (let j = 0; j < 25; j++) {
        const f = files[[0, 1, 2, 2, 2, 4][random(6)]], from = random(f.size), size = Math.min(f.size - from, 1 + random([100, 70000, PIECE * 2, PIECE * 5, PIECE * 12][random(5)])); if (bad(f, from, from + size)) continue;
        const got = hatch.soon(f, from, size, random(2) === 1); if (got) { waited++; assert.equal(await got, null); } if (size > places / 4 * PIECE) long++; if (random(6) === 0) await null;
        const out = new Uint8Array(size); assert.equal(hatch.read(f, from, out), size); same(f, from, from + size, out);
      }
    }));
    assert.ok(waited > 20 && long > 5, `${waited} waited, ${long} long ones`); assert.deepEqual([...gaps], [OUT]); assert.ok(hatch.held.every((n) => n === 0), 'nothing is held for ever'); assert.equal(hatch.bells.size, 0);
    { await new Promise((r) => setTimeout(r, 50)); const f = files[2], had = answers, from = asked; for (let n = 10; n < 40; n++) { const out = new Uint8Array(10); hatch.read(f, n * PIECE, out); same(f, n * PIECE, n * PIECE + 10, out); } await new Promise((r) => setTimeout(r, 50)); assert.ok(asked - from >= 30 - places); assert.equal(answers, had, 'nobody waited to hear, so nothing was said'); }
    const f = files[2], at = (BAD - f.first) * PIECE; for (let k = 0; k < 3; k++) assert.throws(() => hatch.read(f, at + 5, new Uint8Array(10)), /saved copy of the game is damaged/); assert.equal(await hatch.soon(f, at, 20), null); assert.equal(await hatch.soon(f, at - PIECE * 5, PIECE * 8), null); assert.throws(() => hatch.read(f, at - PIECE * 5, new Uint8Array(PIECE * 8)), /damaged/); // also in the middle of a long part
    { const out = new Uint8Array(50); hatch.read(f, at - 50, out); same(f, at - 50, at, out); } // the ones beside it are fine
    // The other side is gone: whoever waits hears of it.
    hatch.patience = 300; port.postMessage({ n: -1, size: 1, k: 0 }); await new Promise((r) => w.once('exit', r)); hatch.at.clear(); hatch.used = 0; const waiting = hatch.soon(files[0], 0, 100); hatch.lost('gone'); await waiting; assert.throws(() => hatch.read(files[0], 0, new Uint8Array(100)), /gone/); hatch.gone = ''; assert.throws(() => hatch.read(files[0], PIECE, new Uint8Array(100)), /don’t answer/);
    port.close(); console.log(`${places} places${slow ? ', a slow other side' : ''}: the same bytes, ${asked} pieces asked for`);
  }
  process.exit(0);
}

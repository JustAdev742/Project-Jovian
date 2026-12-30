// Finds out how much memory this device gives a tab: it takes more and more until the browser refuses, or closes the tab. The
// trail (trail.mjs) keeps the last size that worked. kind: 'program' (what the game's own memory is made of), 'card' (pictures).
const MB = 1 << 20, STEP = 64, MOST = 6144, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let seed = 0x9e3779b9; const fill = (b) => { const w = new Uint32Array(b.buffer, b.byteOffset, b.length >> 2); let x = seed; for (let k = 0; k < w.length; k++) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; w[k] = x; } seed = x; }; // noise: what is all the same gets squeezed to almost nothing, and then a phone seems to have more than it has

self.onmessage = async ({ data: { kind } }) => {
  const kept = []; let took = 0;
  try {
    if (kind === 'program') {
      { // two things that decide how the layer has to go about it: is all of it copied when it grows (then this takes long), and may a worker ask for a gigabyte that it never uses (see tidy.mjs). "MB" without a space: the page takes the largest number before " MB" for the result
        const small = new WebAssembly.Memory({ initial: 4096, maximum: 65536 }); fill(new Uint8Array(small.buffer)); const t = performance.now(); small.grow(16); const ms = performance.now() - t;
        const asks = [1024, 512, 256, 128, 64].find((n) => { try { return new ArrayBuffer(n * MB, { maxByteLength: n * MB }); } catch { return false; } }) ?? 0; postMessage({ step: `growing 256MB by 1 took ${ms.toFixed(1)} ms, asks for ${asks}MB at once` }); await sleep(25);
      }
      let all = 4032, memory; while (!memory) try { memory = new WebAssembly.Memory({ initial: all * 16, maximum: 65536 }); } catch (e) { if ((all -= 512) < 512) throw e; } // all of it at once: where growing copies, both copies would count
      postMessage({ step: `${kind}: ${all}MB are promised` }); for (; took < all; took += STEP) { postMessage({ step: `${kind} ${took} MB` }); await sleep(25); fill(new Uint8Array(memory.buffer, took * MB, STEP * MB)); }
    } else {
      const device = await (await navigator.gpu.requestAdapter()).requestDevice(), bytes = new Uint8Array(STEP * MB);
      for (; took < MOST; took += STEP) {
        postMessage({ step: `${kind} ${took} MB` }); await sleep(25); fill(bytes); device.pushErrorScope('out-of-memory');
        const b = device.createBuffer({ size: STEP * MB, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE }); device.queue.writeBuffer(b, 0, bytes); kept.push(b); await device.queue.onSubmittedWorkDone();
        const e = await device.popErrorScope(); if (e) throw new Error(e.message);
      }
    }
    postMessage({ done: took });
  } catch (e) { postMessage({ done: took, why: e.message }); }
};

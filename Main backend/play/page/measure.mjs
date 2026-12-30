// Finds out how much memory this device gives a tab: it takes more and more until the browser refuses, or closes the tab. The
// trail (trail.mjs) keeps the last size that worked. kind: 'program' (what the game's own memory is made of), 'card' (pictures).
const MB = 1 << 20, STEP = 64, MOST = 6144, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fill = (b) => { for (let k = 0; k < b.length; k += 4096) b[k] = (k >> 12) | 1; }; // memory only counts once something is written to it

self.onmessage = async ({ data: { kind } }) => {
  const kept = []; let took = 0;
  try {
    if (kind === 'program') {
      const memory = new WebAssembly.Memory({ initial: 16, maximum: 65536 });
      for (; took < 4032; took += STEP) { postMessage({ step: `${kind} ${took} MB` }); await sleep(25); const at = memory.buffer.byteLength; memory.grow(STEP * 16); fill(new Uint8Array(memory.buffer, at)); }
    } else {
      const device = await (await navigator.gpu.requestAdapter()).requestDevice(), bytes = new Uint8Array(STEP * MB); fill(bytes);
      for (; took < MOST; took += STEP) {
        postMessage({ step: `${kind} ${took} MB` }); await sleep(25); device.pushErrorScope('out-of-memory');
        const b = device.createBuffer({ size: STEP * MB, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE }); device.queue.writeBuffer(b, 0, bytes); kept.push(b); await device.queue.onSubmittedWorkDone();
        const e = await device.popErrorScope(); if (e) throw new Error(e.message);
      }
    }
    postMessage({ done: took });
  } catch (e) { postMessage({ done: took, why: e.message }); }
};

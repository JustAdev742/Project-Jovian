// Memory that is not needed any more, given back at once.
//
// Safari cleans up a worker's used memory when it has grown by about as much as was there after the last time, and it counts the
// memory of the program that runs there: 2 GB for 1.10. So it lets another 1 to 2 GB of rubbish pile up before it does anything, and
// an iPhone closes the tab long before that. Two ways around it:
//
// free(bytes): the memory of one buffer that nobody uses any more goes back now. Whoever still looks at the buffer sees an empty one.
// Only for bytes that have the whole buffer to themselves: a part of a larger one stays as it is.
// litter(bytes): for small things, which only the browser can clear away. It is told how many bytes were left lying about, and each
// time that is enough it asks for a gigabyte that nobody ever writes to. That takes no real memory, but the browser counts it, and cleans.
import { JUMPS } from './jumps.mjs';

export const free = ArrayBuffer.prototype.transfer ? (b) => { if (b?.buffer instanceof ArrayBuffer && b.byteLength === b.buffer.byteLength) try { b.buffer.transfer(0); } catch { /* in use: then the browser clears it away some day */ } } : () => {};

const ENOUGH = 48 * 2 ** 20; let pile = 0;
export const tidied = { asked: 0, done: 0 }; // how often it asked for a cleaning, and how often there was one
const seen = globalThis.FinalizationRegistry && new FinalizationRegistry(() => { tidied.done++; watch(); }), watch = () => seen?.register({}, 0);
export const litter = JUMPS ? null : (bytes) => {
  pile += bytes; if (pile < ENOUGH) return; pile = 0; if (!tidied.asked++) watch();
  for (const size of [2 ** 30, 2 ** 29, 2 ** 28]) try { new ArrayBuffer(size, { maxByteLength: size }); return; } catch { /* a smaller one, then */ }
};

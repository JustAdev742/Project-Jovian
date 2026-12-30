// Can this browser pause a program that got where it is by a jump (a "tail call") into another module? Safari 27 can't. On a PC its
// engine says "JSPI stack scan failed"; on an iPhone the whole tab closes. So Safari must never be asked by trying: it is known by its
// name, and every browser on an iPhone is Safari inside. There, all jumps are written as calls that return at once, which needs a
// little more of the stack. Chrome and its relatives, and Node, are known to do it right. Only a browser that is none of these is asked,
// with two tiny modules: the first jumps into the second, which waits for a promise.
const MODULE = [0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 0x60, 0, 0, 2, 7, 1, 1, 0x6e, 1, 0x66, 0, 0, 3, 2, 1, 0, 7, 5, 1, 1, 0x67, 0, 1, 10, 6, 1, 4, 0]; // () -> nothing, imports n.f, gives g
const made = (code, f) => new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array([...MODULE, code, 0, 0x0b])), { n: { f } }).exports.g; // code: 0x10 calls f, 0x12 jumps to it
const later = () => new WebAssembly.Suspending(() => new Promise((r) => setTimeout(r, 1)));

export const safari = (agent) => /AppleWebKit\//.test(agent) && !/(Chrome|Chromium)\//.test(agent);
const known = (agent) => (safari(agent) ? false : /(Chrome|Chromium|Node\.js)\//.test(agent) || typeof WebAssembly.Suspending !== 'function' ? true : undefined); // one that can't pause anything: nothing depends on it
// Asking takes a moment, and a worker hears messages from the first moment its code waits: before anything after this has run, so before
// it has said who listens (onmessage). What the page sent right after it made the worker would be lost. So it is kept until then.
function keep() {
  if (typeof WorkerGlobalScope !== 'function' || !(globalThis instanceof WorkerGlobalScope)) return;
  const kept = [], hear = (e) => { e.stopImmediatePropagation(); kept.push(e); }; let tries = 0; addEventListener('message', hear);
  const give = () => { if (!globalThis.onmessage && ++tries < 2000) { setTimeout(give, 1); return; } removeEventListener('message', hear); for (const e of kept) globalThis.onmessage?.(e); }; setTimeout(give, 1);
}
async function ask() {
  keep();
  try { await WebAssembly.promising(made(0x12, made(0x10, later())))(); return true; } catch { return false; }
}
// To test the way for Safari anywhere: node --import "data:text/javascript,globalThis.novaJumps=false" test/prove.mjs
export const JUMPS = globalThis.novaJumps ?? known(globalThis.navigator?.userAgent ?? '') ?? await ask();

// The pauses that the layer does need, one after the other. say: hears which one comes next, before it is tried, for a device that may not survive it.
export async function pauses(say) {
  await say('pause in one module'); await WebAssembly.promising(made(0x10, later()))();
  await say('pause through two modules'); await WebAssembly.promising(made(0x10, made(0x10, later())))();
  await say('pauses work');
}

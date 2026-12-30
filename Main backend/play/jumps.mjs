// Can this browser pause a program that got where it is by a jump (a "tail call") into another module? Safari 27 can't: it says
// "JSPI stack scan failed". Then such a jump is written as a call that returns at once, which needs a little of the stack. The
// browser is asked, not its name: two tiny modules, the first jumps into the second, and that one waits for a promise.
const MODULE = [0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 0x60, 0, 0, 2, 7, 1, 1, 0x6e, 1, 0x66, 0, 0, 3, 2, 1, 0, 7, 5, 1, 1, 0x67, 0, 1, 10, 6, 1, 4, 0]; // () -> nothing, imports n.f, gives g
const made = (code, f) => new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array([...MODULE, code, 0, 0x0b])), { n: { f } }).exports.g; // code: 0x10 calls f, 0x12 jumps to it

async function ask() {
  if (typeof WebAssembly.Suspending !== 'function') return true; // it can't pause anything, so nothing depends on it
  try { await WebAssembly.promising(made(0x12, made(0x10, new WebAssembly.Suspending(() => Promise.resolve()))))(); return true; } catch { return false; }
}
// To test the way for Safari anywhere: node --import "data:text/javascript,globalThis.novaJumps=false" test/prove.mjs
export const JUMPS = globalThis.novaJumps ?? await ask();

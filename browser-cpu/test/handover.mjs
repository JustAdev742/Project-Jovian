// node test/handover.mjs : registers that a function has to hand back as they were, on the way through an ordinary function in the middle of wild code.
// W keeps a number in a register and goes to B in an unusual way. B is ordinary: it calls A, which uses the register for itself and puts it back, so
// that the copy in memory is rubbish. Then B ends, and in the hard cases it does so with a jump through a pointer to X, which is wild again: what comes
// back is "everything is in memory". When W's next piece Y is reached, the register must hold W's number. In 1.10 it did not, and the lobby stopped.
import assert from 'node:assert/strict';
import { Machine } from '../machine.mjs';

const at = { W: 0x40, Y: 0x80, B: 0xc0, A: 0x100, C: 0x140, X: 0x400, Z: 0x440, G: 0x480, P: 0x800 }, N1 = [0x11, 0x11, 0, 0], N2 = [0x22, 0x22, 0, 0];
const rel = (from, to) => { const d = to - from; return [d & 255, (d >> 8) & 255, (d >> 16) & 255, (d >> 24) & 255]; }, lea = (here, to) => [0x48, 0x8d, 0x05, ...rel(here + 7, to)]; // lea rax, [to]
const bulk = Array.from({ length: 90 }, () => [0x48, 0xff, 0xc1]).flat(); // inc rcx, ninety times: too large to be put inside its caller
const kinds = {
  rbx: { keep: [0x53], set: (n) => [0x48, 0xc7, 0xc3, ...n], read: [0x48, 0x89, 0xd8], back: [0x5b] }, // push rbx; mov rbx, n; mov rax, rbx; pop rbx
  r14: { keep: [0x41, 0x56], set: (n) => [0x49, 0xc7, 0xc6, ...n], read: [0x4c, 0x89, 0xf0], back: [0x41, 0x5e] },
  xmm7: { keep: [0x48, 0x83, 0xec, 0x18, 0x0f, 0x29, 0x3c, 0x24], set: (n) => [0xb8, ...n, 0x66, 0x0f, 0x6e, 0xf8], read: [0x66, 0x0f, 0x7e, 0xf8], back: [0x0f, 0x28, 0x3c, 0x24, 0x48, 0x83, 0xc4, 0x18] }, // sub rsp, 24; movaps [rsp], xmm7; mov eax, n; movd xmm7, eax; movd eax, xmm7; movaps xmm7, [rsp]; add rsp, 24
};
const tails = { 'returns': () => [0xc3], 'jumps to X': (n) => [0xe9, ...rel(n + 5, at.X)], 'jumps through a pointer': (n) => [0xff, 0x25, ...rel(n + 6, at.P)], 'jumps to one that jumps through a pointer': (n) => [0xe9, ...rel(n + 5, at.G)] };
let all = 0;
for (const [name, k] of Object.entries(kinds)) for (const [tail, ends] of Object.entries(tails)) for (const calls of [true, false]) for (const way of ['call', 'go']) for (const ordinary of [true, false]) {
  const m = new Machine({ megabytes: 8 }), base = m.reserve(8192), put = (n, ...parts) => { const b = parts.flat(); assert.ok(b.length <= (n === 'C' ? 0x2c0 : 0x40), n); m.bytes.set(b, base + at[n]); };
  if (ordinary) m.images.push({ low: base, high: base + 4096, base }); // otherwise it is code that was unpacked while running
  { const first = [k.keep, k.set(N1)].flat(), n = at.W + first.length; put('W', first, lea(n, at.Y), 0x50, lea(n + 8, at.B), 0x50, 0xc3); } // push Y; push B; ret
  put('Y', k.read, k.back, 0xc3);
  { const body = calls ? [0x48, 0x83, 0xec, 0x28, 0xe8, ...rel(at.B + 9, at.A), 0x48, 0x83, 0xc4, 0x28] : [0x90]; put('B', body, ends(at.B + body.length)); }
  { const first = [k.keep, k.set(N2)].flat(), n = at.A + first.length; put('A', first, 0xe8, rel(n + 5, at.C), k.back, 0xc3); }
  put('C', bulk, k.read, 0xc3); put('G', [0x90, 0xff, 0x25], rel(at.G + 7, at.P)); put('X', lea(at.X, at.Z), 0x50, 0xc3); put('Z', 0xc3); m.view.setBigUint64(base + at.P, BigInt(base + at.X), true);
  const end = way === 'call' ? m.call(base + at.W) : await m.go(base + at.W, m.reserve(16384) + 16384);
  assert.equal(end & 0xffffffffn, 0x1111n, `${name}: B ${calls ? 'calls A and ' : ''}${tail}, run by ${way}, ${ordinary ? 'ordinary' : 'unpacked'} code`); all++;
}
console.log(`${all} ways through an ordinary function in the middle of wild code: every register came back as it was`);

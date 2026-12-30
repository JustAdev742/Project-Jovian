// node --stack-size=200 test/deep.mjs [how many]
// One function with thousands of branches inside one another. Translating it must not need more call stack for more branches: a
// phone has 512 KB, and 1.10 has such functions. Checked with both ways to write a branch: to a place of its own, and to one they share.
import { Machine } from '../machine.mjs';
const count = Number(process.argv[2] ?? 6000), le = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255]; let wrong = 0;
const check = (name, ok, more = '') => { if (!ok) wrong++; console.log(ok ? 'ok   ' : 'WRONG', name, more); };
function program(shared) { // eax = f(ecx): cmp ecx, k; je there, for every k
  const code = [], after = count * 12 + 6;
  for (let k = 0; k < count; k++) code.push(0x81, 0xf9, ...le(k), 0x0f, 0x84, ...le((shared ? after : after + k * 6) - (k * 12 + 12)));
  code.push(0xb8, ...le(-1), 0xc3); // none of them: -1
  for (let k = 0; k < (shared ? 1 : count); k++) code.push(0xb8, ...le(k * 3 + 1), 0xc3);
  return new Uint8Array(code);
}
for (const shared of [false, true]) {
  const m = new Machine({ megabytes: 64 }), at = 0x400000, name = `${count} branches ${shared ? 'to one place' : 'to places of their own'}`; m.bytes.set(program(shared), at);
  const t = performance.now(), f = (x) => Number(BigInt.asIntN(32, m.call(at, x)));
  try { check(name, [0, 1, count >> 1, count - 1].every((k) => f(k) === (shared ? 1 : k * 3 + 1)) && f(count) === -1 && f(-5) === -1, `${Math.round(performance.now() - t)} ms`); } catch (e) { check(name, false, e.message); }
}
console.log(wrong ? 'NOT RIGHT' : 'ALL RIGHT'); process.exit(wrong ? 1 : 0);

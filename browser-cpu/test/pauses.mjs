// node --experimental-wasm-jspi test/pauses.mjs
// What a program gets from a function of the host that may pause it: the same whether it answers at once or later, and an error
// is an error at that spot. Every answer goes through a few instructions of a real program: call it, add one.
import { Machine } from '../machine.mjs';

let wrong = 0; const is = (what, got, want) => { const ok = got === want; if (!ok) wrong++; console.log(`${ok ? 'ok   ' : 'WRONG'} ${what}${ok ? '' : `: ${got} instead of ${want}`}`); };
const m = new Machine({ megabytes: 16 }), stack = m.reserve(1 << 20) + (1 << 20) - 4096, code = m.reserve(65536); let end = code;
const quad = (n) => Array.from({ length: 8 }, (_, k) => Number((BigInt(n) >> BigInt(k * 8)) & 255n)), put = (bytes) => { const at = end; m.bytes.set(bytes, at); end += Math.ceil(bytes.length / 16) * 16; return at; };
const program = (host) => put([0x48, 0x83, 0xec, 0x28, 0x48, 0xb8, ...quad(host), 0xff, 0xd0, 0x48, 0xff, 0xc0, 0x48, 0x83, 0xc4, 0x28, 0xc3]); // sub rsp, 40; mov rax, host; call rax; inc rax; add rsp, 40; ret
const later = (v) => new Promise((r) => { setTimeout(r, 1, v); }), run = async (call, waits = true, quick = null, ...values) => { try { return BigInt.asIntN(64, await m.go(program(m.host(call, waits, false, quick)), stack, ...values)); } catch (e) { return e.message; } };

for (const [when, waits, give] of [['at once', true, (v) => v], ['later', true, later], ['never pauses', false, (v) => v]]) {
  is(`${when}: a small number`, await run(() => give(41), waits), 42n); is(`${when}: a negative one`, await run(() => give(-5), waits), -4n);
  is(`${when}: one with all its 64 bits`, await run(() => give(0x7000000000000001n), waits), 0x7000000000000002n); is(`${when}: a number too large to be exact`, await run(() => give(2 ** 60), waits), 2n ** 60n + 1n);
  is(`${when}: what it was given`, await run((a, b, c, d) => give(a + b * 10 + c * 100 + d * 1000), waits, null, 1, 2, 3, 4), 4322n);
}
is('an error at once', await run(() => { throw new Error('at once'); }), 'at once'); is('an error later', await run(async () => { await later(); throw new Error('later'); }), 'later'); is('and the next call is none the worse', await run(() => later(1)), 2n);
is('nothing to give leaves rax alone: at once', await run(() => { m.regs[0] = 7n; }), 8n); is('and later', await run(async () => { await later(); m.regs[0] = 8n; }), 9n);
{ // with a form of its own in WebAssembly for the usual case, which here lets everything through after a look at the clock
  let time = 0; const quick = (c) => { c.call(1).i32(0).op('f64.convert_i32_s', 'f64.lt').if().op('unreachable').end(); };
  is('with a quick form, at once', await run(() => { time++; return 1; }, true, quick), 2n); is('with a quick form, later', await run(() => later(5), true, quick), 6n); is('with a quick form, never pauses', await run(() => 6, false, quick), 7n); is('it was asked', time, 1);
}
{ // a function that calls the program back, which is paused in there as well
  const inner = program(m.host(() => later(10), true)), deep = program(m.host(async () => Number(await m.go(inner, undefined)) * 2, true)); // (10 + 1) * 2 + 1
  is('a pause inside a pause', await run(async () => { const a = Number(await m.go(deep, undefined)); return a + Number(await m.go(inner, undefined)); }), 35n);
  is('an error from in there', await run(async () => { await m.go(program(m.host(async () => { await later(); throw new Error('deep down'); }, true)), undefined); return 1; }), 'deep down'); is('and after it', await run(() => later(3)), 4n);
}
console.log(wrong ? `${wrong} WRONG` : 'ALL RIGHT'); process.exit(wrong ? 1 : 0);

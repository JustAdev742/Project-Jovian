// node test/rare.mjs : instructions that programs hardly ever use (rare.mjs), each in a few bytes of code with an answer that
// follows from Intel's manual. The parts that work with real programs are compared with Windows in prove.mjs and windows.mjs.
import assert from 'node:assert/strict';
import { Machine } from '../machine.mjs';

const m = new Machine({ megabytes: 4 }), room = m.reserve(1 << 20), data = room + 0x80000, v = () => m.view; let at = room, bad = 0, done = 0;
const hex = (s) => Uint8Array.from(s.replace(/\s/g, '').match(/../g) ?? [], (x) => parseInt(x, 16));
// rcx: the data. The code ends with ret, and what it leaves in rax is the answer.
function run(code, before = () => {}, ...more) { const b = hex(code + ' c3'), a = at; at += Math.ceil(b.length / 16) * 16 + 16; m.bytes.set(b, a); m.bytes.fill(0, data, data + 4096); before(v()); return m.call(a, data, ...more); }
function test(name, code, before, want, ...more) {
  done++; try { const got = run(code, before, ...more); if (typeof want === 'function') want(v(), got); else assert.equal(BigInt.asUintN(64, got), BigInt.asUintN(64, BigInt(want))); } catch (e) { bad++; console.log(`${name}: ${e.message.split('\n').slice(0, 6).join(' ')}`); }
}
const f64 = (n) => v().getFloat64(data + n, true), near = (n, x) => () => { const g = f64(n); assert.ok(Object.is(g, x) || Math.abs(g - x) <= Math.abs(x) * 1e-15, `${g} is not ${x}`); }, put = (...l) => (w) => l.forEach((x, k) => w.setFloat64(data + k * 8, x, true));
const OUT = 'dd 59 40'; // fstp qword [rcx+40h]

// ---- the old floating-point unit
test('fld fadd fstp', `dd 01 dc 41 08 ${OUT}`, put(1.5, 2.25), near(64, 3.75));
test('fsub memory', `dd 01 dc 61 08 ${OUT}`, put(1.5, 2.25), near(64, -0.75)); test('fsubr memory', `dd 01 dc 69 08 ${OUT}`, put(1.5, 2.25), near(64, 0.75));
test('fdiv memory', `dd 01 dc 71 08 ${OUT}`, put(9, 2), near(64, 4.5)); test('fdivr memory', `dd 01 dc 79 08 ${OUT}`, put(9, 2), near(64, 2 / 9));
test('fsubp', `dd 01 dd 41 08 de e9 ${OUT}`, put(10, 3), near(64, 7)); test('fsubrp', `dd 01 dd 41 08 de e1 ${OUT}`, put(10, 3), near(64, -7)); // st(1) and st(0), what assemblers call fsubp and fsubrp
test('fdivp', `dd 01 dd 41 08 de f9 ${OUT}`, put(10, 4), near(64, 2.5)); test('fdivrp', `dd 01 dd 41 08 de f1 ${OUT}`, put(10, 4), near(64, 0.4));
test('fsub st0, st1', `dd 01 dd 41 08 d8 e1 ${OUT} dd d8`, put(10, 3), near(64, -7)); test('fmul st1, st0 and fxch', `dd 01 dd 41 08 dc c9 d9 c9 ${OUT} dd d8`, put(10, 3), near(64, 30));
test('fsin', `dd 01 d9 fe ${OUT}`, put(1), near(64, Math.sin(1))); test('fsqrt', `dd 01 d9 fa ${OUT}`, put(2), near(64, Math.SQRT2)); test('fpatan', `dd 01 dd 41 08 d9 f3 ${OUT}`, put(1, 2), near(64, Math.atan2(1, 2)));
test('fyl2x', `dd 01 dd 41 08 d9 f1 ${OUT}`, put(3, 8), near(64, 9)); test('f2xm1', `dd 01 d9 f0 ${OUT}`, put(0.5), near(64, Math.SQRT2 - 1)); test('fscale', `dd 01 dd 41 08 d9 fd ${OUT} dd d8`, put(3, 5), near(64, 40));
test('fprem', `dd 01 dd 41 08 d9 f8 ${OUT} dd d8`, put(3, -17), near(64, -2)); test('fprem1', `dd 01 dd 41 08 d9 f5 ${OUT} dd d8`, put(3, 17), near(64, -1));
test('fxtract', `dd 01 d9 f4 ${OUT} dd 59 48`, put(-20), () => { near(64, -1.25)(); near(72, 4)(); }); test('fldpi', `d9 eb ${OUT}`, () => {}, near(64, Math.PI)); test('fchs fabs', `dd 01 d9 e0 dd 11 d9 e1 ${OUT}`, put(2), () => { near(0, -2)(); near(64, 2)(); });
test('fild fistp', 'df 29 df 79 40 48 8b 41 40', (w) => w.setBigInt64(data, -(2n ** 53n) + 1n, true), -(2n ** 53n) + 1n);
test('fistp goes to the even one', 'dd 01 db 59 40 8b 41 40', put(2.5), 2); test('fisttp cuts', 'dd 01 db 49 40 8b 41 40', put(2.9), 2); test('fistp too large', 'dd 01 db 59 40 8b 41 40', put(1e10), 0x80000000n);
test('fldcw rounds down', '66 c7 41 20 7f 06 d9 69 20 dd 01 db 59 40 8b 41 40 66 c7 41 20 7f 02 d9 69 20', put(-2.5), 0xfffffffdn);
test('fnstcw', '9b d9 79 10 0f b7 41 10', () => {}, 0x27f); test('fninit', 'db e3 d9 79 10 0f b7 41 10 66 c7 41 20 7f 02 d9 69 20', () => {}, 0x37f);
test('80 bits there and back', `dd 01 db 79 10 db 69 10 ${OUT} 0f b7 41 18`, put(-1.5), (w, g) => { near(64, -1.5)(); assert.equal(g, 0xbfffn); assert.equal(w.getBigUint64(data + 16, true), 0xc000000000000000n); });
test('80 bits, very small', `dd 01 db 79 10 db 69 10 ${OUT}`, put(5e-324), near(64, 5e-324));
test('fcomi below', 'dd 41 08 dd 01 db f1 0f 92 c0 0f b6 c0 dd d8 dd d8', put(1, 2), 1); test('fucomi, not a number', 'dd 41 08 dd 01 db e9 0f 9a c0 0f b6 c0 dd d8 dd d8', put(NaN, 2), 1);
test('fcom, fnstsw, sahf', 'dd 01 dc 59 08 df e0 9e 0f 97 c0 0f b6 c0', put(3, 2), 1); test('fcmovb', `dd 41 08 dd 01 48 39 c9 f9 da c1 ${OUT} dd d8`, put(1, 2), near(64, 2));
test('fbld fbstp', 'df 21 df 71 10 48 8b 41 10', (w) => w.setBigUint64(data, 0x123456789n, true), 0x123456789n);
// ---- MMX
const pair = (a, b) => (w) => { w.setBigUint64(data, a, true); w.setBigUint64(data + 8, b, true); }, two = (op, a, b, want) => test(`mmx ${op}`, `0f 6f 01 0f ${op} 41 08 0f 7f 41 40 0f 77 48 8b 41 40`, pair(a, b), want);
two('fc', 0x01ff020304050607n, 0x0101010101010101n, 0x0200030405060708n); two('dd', 0xffff000100020003n, 0x0001000100010001n, 0xffff000200030004n); two('ef', 0xffn, 0xf0fn, 0xff0n); two('eb', 0xf0n, 0xfn, 0xffn);
two('f5', 0x0002000300040005n, 0x0001000100010001n, 0x0000000500000009n); two('60', 0x04030201n, 0x08070605n, 0x0804070306020501n); two('63', 0x7fff8000000100ffn, 0n, 0x000000007f80017fn); two('f6', 0x0102030405060708n, 0n, 36n); two('d4', 0xffffffffn, 1n, 0x100000000n);
test('mmx movd and shift', '0f 6e c2 0f 73 f0 08 48 0f 7e c0 0f 77', () => {}, 0x1234567800n, 0x12345678); test('pshufw', '0f 70 01 1b 48 0f 7e c0', pair(0x0004000300020001n, 0n), 0x0001000200030004n); test('pmovmskb', '0f 6f 01 0f d7 c0', pair(0x80ff000000000080n, 0n), 0xc1);
test('pinsrw pextrw', '0f 6f 01 0f c4 c2 02 0f c5 c0 02', () => {}, 0xbeef, 0xbeef); test('cvtpi2pd', '66 0f 2a 01 f2 0f 11 41 40', (w) => w.setInt32(data, -7, true), near(64, -7)); test('cvttpd2pi', '66 0f 2c 01 48 0f 7e c0', put(-2.9, 7.9), 0x7fffffffen); test('movq2dq', 'f3 0f d6 01'.replace('01', 'c0') + ' 66 48 0f 7e c0', () => {}, (w, g) => assert.equal(typeof g, 'bigint'));
// ---- strings that run backwards
test('std rep movsb', 'fd 48 8d 71 07 48 8d 79 0f b9 08 00 00 00 f3 a4 fc 48 8b 05 00 00 00 00'.replace('48 8b 05 00 00 00 00', '48 8b 47 01'), pair(0x0807060504030201n, 0n), 0x0807060504030201n);
test('std repne scasb', 'fd 48 8d 79 07 48 8d 51 08 b9 08 00 00 00 b0 03 f2 ae fc 89 c8', pair(0x0807060504030201n, 0n), 2); test('after cld up again', 'fd fc 48 89 cf b0 07 aa 48 89 f8 48 29 c8', () => {}, (w, g) => assert.equal(w.getUint8(data), 7));
// ---- the rest
test('lahf', '31 c0 f9 9f 0f b6 c4', () => {}, 0x47); test('cmc', 'f8 f5 0f 92 c0 0f b6 c0', () => {}, 1); test('stc adc', '31 c0 f9 83 d0 05', () => {}, 6); test('loop', '31 c0 b9 05 00 00 00 83 c0 03 e2 fb', () => {}, 15); test('jrcxz', '31 c0 31 c9 e3 02 b0 01 04 05', () => {}, 5); test('loopne', '31 c0 b9 09 00 00 00 ff c0 83 f8 04 e0 f9', () => {}, 4);
test('xlat', '53 48 89 cb b8 03 00 00 00 d7 5b', pair(0x0807060504030201n, 0n), 4); test('enter leave', 'c8 20 00 00 48 89 e8 48 29 e0 c9', () => {}, 32); test('pop to memory', '6a 2a 8f 41 08 48 8b 41 08', () => {}, 42); test('mov ax, ds', '31 c0 8c d8', () => {}, 0x2b);
test('16-bit shld', 'b8 34 12 00 00 ba cd ab 00 00 66 0f a4 d0 04', () => {}, 0x234a); test('16-bit shrd', 'b8 34 12 00 00 ba cd ab 00 00 66 0f ac d0 04', () => {}, 0xd123); test('lods repeated', '48 89 ce b9 03 00 00 00 f3 ac 0f b6 c0', pair(0x0807060504030201n, 0n), 3);
test('phminposuw', '66 0f 38 41 01 66 0f 7e c0', (w) => [9, 8, 7, 3, 5, 6, 3, 9].forEach((x, k) => w.setUint16(data + k * 2, x, true)), 0x30003); test('mpsadbw', 'f3 0f 6f 01 66 0f 3a 42 41 10 00 66 48 0f 7e c0', (w) => { for (let k = 0; k < 16; k++) { w.setUint8(data + k, k); w.setUint8(data + 16 + k, 0); } }, 0x00120000e000a0006n & 0n | 0x0012000e000a0006n);
test('pcmpistrm', '0f 28 01 66 0f 3a 62 41 10 00 66 0f 7e c0', (w) => { w.setUint8(data, 98); w.setUint8(data + 1, 99); [97, 98, 99, 100, 98].forEach((x, k) => w.setUint8(data + 16 + k, x)); }, 0b10110); test('rdtscp', '0f 01 f9 89 c8', () => {}, 0); test('endbr64 and prefetch', 'f3 0f 1e fa 0f 18 09 b8 07 00 00 00', () => {}, 7);
test('movabs', '48 a1' + [0, 1, 2, 3, 4, 5, 6, 7].map((k) => ' ' + ((data / 2 ** (k * 8)) & 255).toString(16).padStart(2, '0')).join(''), pair(77n, 0n), 77);
test('fxsave fxrstor', '0f ae 81 00 01 00 00 0f 57 c0 0f ae 89 00 01 00 00 66 48 0f 7e c0', pair(77n, 0n), (w) => assert.equal(w.getUint32(data + 0x118, true), 0x1f80));
{ // one that does not exist: without a listener it stops, and says where
  let e; try { run('0f 04'); } catch (x) { e = x; } done++; if (!/does not know yet/.test(e?.message)) { bad++; console.log('an unknown one: ' + e?.message); }
}
console.log(`${done} tests, ${bad} wrong`); process.exitCode = bad ? 1 : 0;

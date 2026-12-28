// node test/lost.mjs : one function that the browser refuses does not end the program.
import assert from 'node:assert/strict';
import { Machine } from '../machine.mjs';
import { FAULT, ODD } from '../translate.mjs';

const make = () => { const m = new Machine({ megabytes: 4 }), room = m.reserve(4096), said = []; m.bytes.set([0xe8, 0x0b, 0, 0, 0, 0x83, 0xc0, 1, 0xc3], room); m.bytes.set([0xb8, 41, 0, 0, 0, 0xc3], room + 16); m.missed = (kind, text) => said.push(text); return { m, room, said, real: m.instantiate }; }; // calls a function that answers 41, and adds 1
{ const { m, room, said } = make(); assert.equal(m.call(room), 42n); assert.deepEqual(said, []); }
{ // refused once, as when memory is short for a moment: it makes room and tries again
  const { m, room, said, real } = make(); let n = 0, room_ = 0; m.short = () => { room_++; }; m.instantiate = function (...a) { if (!n++) throw new WebAssembly.CompileError('not now'); return real.apply(this, a); };
  assert.equal(m.call(room), 42n); assert.equal(room_, 1); assert.deepEqual(said, []);
}
{ // refused for good: the program is asked, with the error of an instruction that does not exist
  const { m, room, said, real } = make(); m.raise = () => { throw new Error('asked the program'); }; m.instantiate = function (code, first, list) { if (list.some((f) => f.address === room)) throw new WebAssembly.CompileError('refused'); return real.call(this, code, first, list); };
  assert.throws(() => m.call(room), /asked the program/); assert.equal(said.length, 1); assert.match(said[0], /could not be translated/);
}
{ // a program that unpacks itself and jumps there: what was read too early, and looked like an error, is read again
  for (const packed of [[0xe6, 0xa8, 0x88], [0x0f, 0x0b], [0xc5, 0xd1]]) { // out, ud2, and one the layer does not know
    const { m, room, said } = make(), to = room + 512; m.bytes.set([0xc7, 0x01, 0xb8, 42, 0, 0, 0x66, 0xc7, 0x41, 4, 0, 0xc3, 0xe9, 0xef, 1, 0, 0], room); m.bytes.set(packed, to); let real = 0;
    m.wary.push([room, room + 1024]); m.raise = () => { const again = m.outdated(Number(m.view.getBigUint64(FAULT + 16, true))); if (!again) { real++; throw new Error('a real one'); } m.view.setBigUint64(ODD, BigInt(again), true); };
    assert.equal(await m.go(room, m.reserve(8192) + 8192, to), 42n); assert.equal(real, 0); assert.deepEqual(said, []);
  }
  const { m, room } = make(); m.bytes.set([0xe6, 0xa8, 0xc3], room); m.raise = () => { if (m.outdated(0xc0000096)) return; throw new Error('a real one'); }; await assert.rejects(m.go(room, m.reserve(8192) + 8192), /a real one/);
}
console.log('one lost function does not end the program, nor does code that was read before it was unpacked');

// node test/lost.mjs : one function that the browser refuses does not end the program.
import assert from 'node:assert/strict';
import { Machine } from '../machine.mjs';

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
console.log('one lost function does not end the program');

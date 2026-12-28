// node --experimental-wasm-jspi test/mouse.mjs : when a program has the mouse to itself, and when the player gets it back
import assert from 'node:assert/strict';
import { Machine } from '../machine.mjs';
import { FUNCTIONS, Windows } from '../windows.mjs';

const make = () => { const m = new Machine({ megabytes: 4 }), held = [], w = new Windows(m, { screen: { hold: (on) => held.push(on) } }), at = m.reserve(64); const call = (name, ...a) => FUNCTIONS[name].apply(w, a); return { w, held, call, raw: (on) => { m.view.setUint16(at, 1, true); m.view.setUint16(at + 2, 2, true); m.view.setUint32(at + 4, on ? 0 : 1, true); call('RegisterRawInputDevices', at, 1, 16); } }; };
{ const { held, call } = make(); call('ShowCursor', 0); assert.deepEqual(held, [true]); call('ShowCursor', 1); assert.deepEqual(held, [true, false]); } // it hides the pointer
{ // Unreal: no shape for the pointer, and only how far the mouse went
  const { held, call, raw } = make(); assert.equal(call('SetCursor', 0), 0x20); assert.deepEqual(held, []); // no shape alone, as while a game loads: still the player's
  raw(true); assert.deepEqual(held, [true]); call('SetCursor', 0); assert.deepEqual(held, [true]); // told once
  call('SetCursor', 0x20); assert.deepEqual(held, [true, false]); call('SetCursor', 0); assert.deepEqual(held, [true, false, true]); raw(false); assert.deepEqual(held, [true, false, true, false]); // its menu opens, closes, and it lets go
}
console.log('a game that catches the mouse gets it, and its menus give it back');

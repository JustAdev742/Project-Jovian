// The browser's own sound thread: 375 times a second it asks for the next 128 frames, and mixes them from what the program
// has put on the desk (mixer.mjs). If it isn't there, or stops, the program moves its voices on by itself, without sound.
import { BLOCK, Desk, Mixer } from '../mixer.mjs';

registerProcessor('nova', class extends AudioWorkletProcessor {
  constructor({ processorOptions: { memory, bell, at } }) { super(); this.mixer = new Mixer(new Desk(memory, [new Int32Array(bell), at])); this.over = false; this.port.onmessage = () => { this.over = true; }; }
  process(_, [[left, right]]) { for (let k = 0; k + BLOCK <= left.length; k += BLOCK) this.mixer.mix(left, right, k); return !this.over; }
});

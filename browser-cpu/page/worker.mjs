// Runs one Windows program, away from the page so that the page never freezes. A Windows program expects to wait inside
// a function until something happens, and only a worker may do that. Input comes through shared memory; pictures go back as messages.
import { Machine } from '../machine.mjs';
import { Disk, Windows } from '../windows.mjs';
import { WRITTEN, READ, SHOWN, FIRST, EACH, PLACES } from './ring.mjs';

const KINDS = ['key', 'move', 'button', 'wheel', 'focus', 'size', 'close'];

function events(ring) {
  return (wait) => {
    let at = Atomics.load(ring, READ);
    if (at === Atomics.load(ring, WRITTEN)) { if (!(wait > 0)) return null; Atomics.wait(ring, WRITTEN, at, wait); if (at === Atomics.load(ring, WRITTEN)) return null; }
    const p = FIRST + ((at >>> 0) % PLACES) * EACH, [kind, a, b, c, d] = ring.subarray(p, p + EACH);
    Atomics.store(ring, READ, (at + 1) | 0);
    switch (KINDS[kind]) {
      case 'key': return { kind: 'key', code: a, scan: b, press: !!c, char: d };
      case 'move': return { kind: 'move', x: a, y: b, dx: c, dy: d };
      case 'button': return { kind: 'button', button: a, press: !!b, x: c, y: d };
      case 'wheel': return { kind: 'wheel', by: a, x: b, y: c };
      case 'focus': return { kind: 'focus', on: !!a };
      case 'size': return { kind: 'size', width: a, height: b };
      default: return { kind: 'close' };
    }
  };
}

self.onmessage = async ({ data: { file, files = [], name, args, shared } }) => {
  const ring = new Int32Array(shared), idle = new Int32Array(new SharedArrayBuffer(4)), disk = new Disk(), reader = new FileReaderSync();
  for (const f of files) disk.add('C:\\nova\\' + f.name, f.size, (from, to) => { const part = new Uint8Array(reader.readAsArrayBuffer(f.slice(from, from + to.length))); to.set(part); return part.length; });
  let sent = 0;
  const machine = new Machine({ megabytes: 64 });
  const host = {
    disk, print: (text) => postMessage({ print: text }), wait: (ms) => { Atomics.wait(idle, 0, 0, ms); },
    screen: {
      open: (title, width, height) => postMessage({ open: { title, width, height } }), title: (title) => postMessage({ title }), hold: (on) => postMessage({ hold: on }), next: events(ring),
      frame(pixels, width, height) {
        postMessage({ frame: pixels.buffer, width, height }, [pixels.buffer]);
        sent = (sent + 1) | 0; const shown = Atomics.load(ring, SHOWN); // one picture may wait to be shown, not a queue of them
        if (((sent - shown) | 0) > 1) Atomics.wait(ring, SHOWN, shown, 100);
      },
    },
  };
  const windows = new Windows(machine, host);
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const code = windows.run(bytes, { name, args });
    postMessage({ ended: code, stats: machine.stats });
  } catch (e) { postMessage({ stopped: e.message, where: String(e.stack), stats: machine.stats }); }
};

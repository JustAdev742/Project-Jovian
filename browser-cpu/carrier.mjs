// The carrier: a worker that holds a program's connections, because the worker that runs the program never stops to receive
// messages. It works the same in a page and, for the tests, in Node.
import { CELL, CLOSE, FAILED, OPEN, Ring, pack, unpack } from './wire.mjs';

const REFUSED = Uint8Array.of(0x4d, 0x27, 0, 0); // 10061: nobody there
const start = async ({ out, back, bell, at, url, origin }) => {
  const from = new Ring(out), to = new Ring(back), ring = new Int32Array(bell), waiting = [], open = new Set(); let socket = null, early = [];
  const wake = () => { Atomics.add(ring, at, 1); Atomics.notify(ring, at); };
  const give = (id, kind, data) => { if (kind === CLOSE || kind === FAILED) open.delete(id); if (waiting.length || !to.put(id, kind, data)) { waiting.push([id, kind, data]); if (waiting.length === 1) drain(); } wake(); };
  const drain = async () => { while (waiting.length) { const was = to.read; if (to.put(...waiting[0])) { waiting.shift(); wake(); } else await to.changed(CELL.READ, was); } };
  const line = () => { // one WebSocket for all of them, made when the first is needed and again after it was lost. Outside a browser it has to say itself which page it is for.
    const s = socket = origin ? new WebSocket(url, { headers: { origin } }) : new WebSocket(url); s.binaryType = 'arraybuffer'; early = [];
    s.onopen = () => { for (const b of early) s.send(b); early = []; };
    s.onmessage = (e) => { const { id, kind, data } = unpack(new Uint8Array(e.data)); if (open.has(id)) give(id, kind, data); };
    s.onclose = () => { if (socket !== s) return; socket = null; for (const id of [...open]) give(id, FAILED, REFUSED); };
  };
  for (;;) {
    const was = from.written; let r;
    while ((r = from.take())) {
      if (r.kind === OPEN) { open.add(r.id); if (!socket) line(); }
      if (!open.has(r.id) || !socket) continue;
      if (r.kind === CLOSE) open.delete(r.id);
      const b = pack(r.id, r.kind, r.data); if (socket.readyState === 1) socket.send(b); else early.push(b);
    }
    await from.changed(CELL.WRITTEN, was);
  }
};

if (globalThis.WorkerGlobalScope) self.onmessage = (e) => start(e.data);
else (await import('node:worker_threads')).parentPort?.on('message', start);

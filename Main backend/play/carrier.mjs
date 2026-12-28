// The carrier: a worker that holds a program's connections, because the worker that runs the program never stops to receive
// messages. It works the same in a page and, for the tests, in Node.
//
// Two ways out. `url`: everything goes through one WebSocket to a go-between (between.mjs) on this PC. `nova`: nothing runs
// on this PC but the tab: connections end in door.mjs, which asks Nova's server, and datagrams go through its relay.
import { doors, hello } from './door.mjs';
import { CELL, CLOSE, DATA, END, FAILED, OPEN, PIECE, Ring, UDP, pack, unpack } from './wire.mjs';

const REFUSED = Uint8Array.of(0x4d, 0x27, 0, 0); // 10061: nobody there
const NOTHING = new Uint8Array(0);
const LATE = 1 << 18; // with so many bytes still to send, a datagram is better lost than late
const start = async ({ out, back, bell, at, url, origin, nova, token, agent = '' }) => {
  const from = new Ring(out), to = new Ring(back), ring = new Int32Array(bell), waiting = [], open = new Set(), loose = new Set(); let socket = null, early = [];
  const wake = () => { Atomics.add(ring, at, 1); Atomics.notify(ring, at); };
  const give = (id, kind, data) => { if (kind === CLOSE || kind === FAILED) { open.delete(id); loose.delete(id); } if (waiting.length || !to.put(id, kind, data)) { if (loose.has(id) && kind === DATA) return; waiting.push([id, kind, data]); if (waiting.length === 1) drain(); } wake(); };
  const drain = async () => { while (waiting.length) { const was = to.read; if (to.put(...waiting[0])) { waiting.shift(); wake(); } else await to.changed(CELL.READ, was); } };
  const line = () => { // one WebSocket for all of them, made when the first is needed and again after it was lost. Outside a browser it has to say itself which page it is for.
    const s = socket = origin ? new WebSocket(url, { headers: { origin } }) : new WebSocket(url); s.binaryType = 'arraybuffer'; early = [];
    s.onopen = () => { for (const b of early) s.send(b); early = []; };
    s.onmessage = (e) => { const { id, kind, data } = unpack(new Uint8Array(e.data)); if (open.has(id)) give(id, kind, data); };
    s.onclose = () => { if (socket !== s) return; socket = null; for (const id of [...open]) give(id, FAILED, REFUSED); };
  };
  if (nova) { direct({ from, give, nova, token, agent }); return; }
  for (;;) {
    const was = from.written; let r;
    while ((r = from.take())) {
      if (r.kind === OPEN) { open.add(r.id); if (new TextDecoder().decode(r.data) === UDP) loose.add(r.id); if (!socket) line(); }
      if (!open.has(r.id) || !socket) continue;
      if (r.kind === CLOSE) { open.delete(r.id); loose.delete(r.id); }
      if (loose.has(r.id) && r.kind === DATA && socket.bufferedAmount > LATE) continue;
      const b = pack(r.id, r.kind, r.data); if (socket.readyState === 1) socket.send(b); else early.push(b);
    }
    await from.changed(CELL.WRITTEN, was);
  }
};

// ---- without a go-between
async function direct({ from, give, nova, token, agent }) {
  const door = doors({ nova, log: (text) => console.warn(text) }), open = new Map(), text = new TextDecoder(), names = new Map(), name = (b) => b.subarray(0, 6).join('.');
  let relay = null, tries = 0;
  const parts = (id, bytes) => { for (let k = 0; k < bytes.length; k += PIECE) give(id, DATA, bytes.slice(k, k + PIECE)); };
  // One connection to the relay for all of the game's datagram sockets. An answer goes to the one that last spoke to that place.
  const line = () => {
    const s = relay = new WebSocket(`${nova.replace(/\/$/, '').replace(/^http/, 'ws')}/nova/api/relay/play`, hello(['nova'], { authorization: `bearer ${token}`, 'user-agent': agent })); s.binaryType = 'arraybuffer';
    s.onopen = () => { tries = 0; }; s.onerror = () => {};
    s.onmessage = (e) => { const b = new Uint8Array(e.data), id = names.get(name(b)); if (open.has(id)) give(id, DATA, b); };
    s.onclose = () => { if (relay === s) { tries++; relay = { readyState: 3, until: Date.now() + Math.min(5000, 300 * 2 ** tries) }; } };
  };
  const far = (id) => ({ // a datagram that cannot leave now is lost, as on any network; the game asks again
    data: (b) => {
      if (b[0] !== 10 || b[1] !== 110) return; // the only places there are: see placeOf in the server's relay.ts
      names.set(name(b), id); if (names.size > 64) names.delete(names.keys().next().value);
      if (!relay || (relay.readyState === 3 && Date.now() > (relay.until ?? 0))) line();
      if (relay.readyState === 1 && relay.bufferedAmount <= LATE) relay.send(b);
    },
    end: () => {}, close: () => {},
  });
  for (;;) {
    const was = from.written; let r;
    while ((r = from.take())) {
      const { id, kind, data } = r;
      if (kind === OPEN) {
        const [where, port] = text.decode(data).split(' ');
        const way = where === UDP ? far(id) : door(Number(port), { send: (b) => { if (open.has(id)) parts(id, b); }, end: () => { if (open.has(id)) give(id, END, NOTHING); }, fail: () => { if (open.delete(id)) give(id, FAILED, REFUSED); } });
        if (!way) { give(id, FAILED, REFUSED); continue; }
        open.set(id, way); give(id, OPEN, NOTHING); continue;
      }
      const way = open.get(id); if (!way) continue;
      if (kind === DATA) way.data(data); else if (kind === END) way.end(); else if (kind === CLOSE) { open.delete(id); way.close(); }
    }
    await from.changed(CELL.WRITTEN, was);
  }
}

if (globalThis.WorkerGlobalScope) self.onmessage = (e) => start(e.data);
else (await import('node:worker_threads')).parentPort?.on('message', start);

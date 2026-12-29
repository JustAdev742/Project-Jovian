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
let told = null; // who waits to hear how starting a match went
let going = () => {}; // hears how the match in this tab is going
const match = () => new Promise((go) => { told = go; self.postMessage({ match: true }); }); // the page passes it on to the game
const start = async ({ out, back, bell, at, url, origin, nova, token, agent = '', hosts = false }) => {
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
  if (nova) { direct({ from, give, loose, nova, token, agent, hosts }); return; }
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
async function direct({ from, give, loose, nova, token, agent, hosts }) {
  const base = nova.replace(/\/$/, ''), sockets = base.replace(/^http/, 'ws'), say = (path, body) => fetch(`${base}/nova/api/${path}`, { ...(body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), signal: AbortSignal.timeout(8000) });
  let went = 0; // when this player was last sent to somebody else's match. One who is back so soon had no luck there, and gets their own.
  const elsewhere = async () => { if (Date.now() - went < 120000) return false; try { const { joinable } = await (await say('play/hosts')).json(); if (joinable > 0) went = Date.now(); return joinable > 0; } catch { return false; } };
  const door = doors({ nova, log: (text) => console.warn(text), match: hosts ? match : null, elsewhere }), open = new Map(), text = new TextDecoder(), names = new Map(), name = (b) => b.subarray(0, 6).join('.');
  let relay = null, tries = 0;
  const parts = (id, bytes) => { for (let k = 0; k < bytes.length; k += PIECE) give(id, DATA, bytes.slice(k, k + PIECE)); };
  // One connection to the relay for all of the game's datagram sockets. An answer goes to the one that last spoke to that place.
  const line = () => {
    const s = relay = new WebSocket(`${sockets}/nova/api/relay/play`, hello(['nova'], { authorization: `bearer ${token}`, 'user-agent': agent })); s.binaryType = 'arraybuffer';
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
  // The match of this tab, for others: they come through the relay, which gives each a number, and the game sees that as an
  // address: 10.111.x.y. Others can find the match from when its island is loaded until its bus leaves. If nobody came by
  // then, the relay is let go.
  const PORT = 7777, key = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const home = (id) => {
    const away = far(id), here = new Set(); let s = null, phase = 0, players = 1, beat = 0, tries = 0;
    const about = () => ({ tab: true, relay: key, port: PORT, playlist: `playlist_defaultsolo@${hosts}`, name: 'Browser', players, closed: phase !== 2 });
    const tell = () => { if (s?.readyState === 1) say('gameserver/register', about()).catch(() => {}); };
    const stop = () => { if (!s) return; const was = s; s = null; clearInterval(beat); here.clear(); say('gameserver/unregister', about()).catch(() => {}).finally(() => was.close()); };
    const start = () => {
      const w = s = new WebSocket(`${sockets}/nova/api/relay/host`, hello(['nova'], { 'x-nova-relay': key, 'user-agent': agent })); w.binaryType = 'arraybuffer';
      w.onopen = () => { tries = 0; clearInterval(beat); beat = setInterval(tell, 20000); tell(); }; w.onerror = () => {};
      w.onmessage = (e) => {
        const b = new Uint8Array(e.data), n = b[0] | (b[1] << 8); if (b.length < 3) { here.delete(n); return; } here.add(n);
        const d = new Uint8Array(b.length + 4); d.set([10, 111, n >> 8, n & 255, PORT >> 8, PORT & 255]); d.set(b.subarray(2), 6); give(id, DATA, d);
      };
      w.onclose = () => { if (s !== w) return; s = null; clearInterval(beat); if (++tries < 6) setTimeout(() => { if (!s && phase && phase < 5 && open.has(id)) start(); }, 500 * tries); };
    };
    going = ([now, n]) => { phase = now; players = Math.max(1, n); if (!phase || phase >= 5 || (phase > 2 && !here.size)) stop(); else if (phase === 2 && !s) start(); else tell(); };
    return {
      data: (b) => { if (b[0] !== 10 || b[1] !== 111) { away.data(b); return; } if (s?.readyState !== 1 || s.bufferedAmount > LATE) return; const f = b.slice(4); f[0] = b[3]; f[1] = b[2]; s.send(f); },
      end: () => {}, close: () => { going = () => {}; phase = 0; stop(); },
    };
  };
  for (;;) {
    const was = from.written; let r;
    while ((r = from.take())) {
      const { id, kind, data } = r;
      if (kind === OPEN) {
        const [where, port] = text.decode(data).split(' ');
        if (where === UDP) loose.add(id);
        const way = where === UDP ? (hosts && Number(port) === PORT ? home(id) : far(id)) : door(Number(port), { send: (b) => { if (open.has(id)) parts(id, b); }, end: () => { if (open.has(id)) give(id, END, NOTHING); }, fail: () => { if (open.delete(id)) give(id, FAILED, REFUSED); } });
        if (!way) { give(id, FAILED, REFUSED); continue; }
        open.set(id, way); give(id, OPEN, NOTHING); continue;
      }
      const way = open.get(id); if (!way) continue;
      if (kind === DATA) way.data(data); else if (kind === END) way.end(); else if (kind === CLOSE) { open.delete(id); way.close(); }
    }
    await from.changed(CELL.WRITTEN, was);
  }
}

const heard = (data) => { if (data.match !== undefined) { told?.(data.match); told = null; } else if (data.how) going(data.how); else void start(data); };
if (globalThis.WorkerGlobalScope) self.onmessage = ({ data }) => heard(data);
else (await import('node:worker_threads')).parentPort?.on('message', heard);

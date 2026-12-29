// The player's computer and their own phone, connected directly over their own network, so that the phone can play the game
// while it still arrives (lend.mjs on the computer, stream.mjs on the phone). Nova's server only passes on two short notes
// about how to connect. There are no helpers on the internet in between, on purpose: outside of one network the two can't
// reach each other.
const PART = (1 << 16) - 64, HEAD = 12, LIST = 0xffffffff, FULL = 1 << 20, REACH = 25000, ASK = 1500, AGAIN = 4000; // FULL: how much waits to be sent at most. Little, so that what the game needs at once isn't behind it
const LASTS = 10 * 60000; // for so long the two look for each other again when the connection breaks
const post = async (path, what) => { try { const r = await fetch('/nova/api/play/pair' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(what) }); return await r.json(); } catch { return { ok: false, away: true, message: 'Nova’s server didn’t answer. Check your connection and try again.' }; } };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const APART = 'Your phone and your computer can’t reach each other. Some networks block that, such as guest Wi-Fi. Use another Wi-Fi, or save the copy as a file.';

// Two devices that were connected once find each other again without a code: both keep a long random word that nobody else has.
const BOND = 'nova-bond', FORM = /^[0-9a-f]{32}$/, store = { get: () => { try { const b = localStorage.getItem(BOND); return FORM.test(b) ? b : null; } catch { return null; } }, set: (b) => { try { localStorage.setItem(BOND, b); } catch { /* then a code is needed again */ } } };
export const bonded = () => !!store.get();
const own = () => { let b = store.get(); if (!b) store.set(b = [...crypto.getRandomValues(new Uint8Array(16))].map((n) => n.toString(16).padStart(2, '0')).join('')); return b; };

async function written(pc) { // the note, once it has all the ways to get here
  if (pc.iceGatheringState !== 'complete') await Promise.race([new Promise((r) => pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && r())), pause(3000)]);
  return pc.localDescription.sdp;
}
function line(ended) { // one connection. ended: called once, when it is over
  const pc = new RTCPeerConnection({ iceServers: [] }), l = { pc, open: false, over: false, wire: null };
  l.end = () => { if (l.over) return; l.over = true; try { pc.close(); } catch { /* it was closed */ } ended(l); };
  pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') l.end(); else if (pc.connectionState === 'disconnected') setTimeout(() => { if (pc.connectionState === 'disconnected') l.end(); }, 6000); };
  return l;
}

// On the computer. what: for lend.mjs, { files, about, pieces, level } or only { level }: from the copy saved here.
// say: { code }, { reaching }, { joined }, { part }, { away }, { done }, { wrong }, { closed }
export function lend(what, say) {
  const worker = new Worker('./lend.mjs', { type: 'module' }), bond = own(); let text = null, now = null, over = false, met = false, got = 0;
  const end = (wrong) => { if (over) return; over = true; now?.end(); worker.onmessage = ({ data: m }) => { if (m.left) worker.terminate(); }; worker.postMessage({ leave: true }); setTimeout(() => worker.terminate(), 3000); say(wrong ? { wrong } : { closed: true }); };
  worker.onerror = (e) => end(`Something went wrong: ${e.message}`);
  worker.onmessage = ({ data: m }) => { if (over) return; if (m.failed) end(`The game couldn’t be read: ${m.failed}.`); else if (m.list) { text = new TextEncoder().encode(m.list); void look(); } else if (now?.open) { now.out.push({ n: m.n, bytes: m.bytes, long: m.raw ? m.bytes.length + 0x80000000 : m.bytes.length, at: 0 }); flow(now); } };
  worker.postMessage({ open: what });
  function flow(l) { // pieces in parts, and only as many as the connection takes
    while (l.out.length && l.wire.readyState === 'open' && l.wire.bufferedAmount < FULL) {
      const o = l.out[0], n = Math.min(PART, o.bytes.length - o.at), b = new Uint8Array(HEAD + n), v = new DataView(b.buffer); v.setUint32(0, o.n, true); v.setUint32(4, o.at, true); v.setUint32(8, o.long, true); b.set(o.bytes.subarray(o.at, o.at + n), HEAD);
      l.wire.send(b); o.at += n; if (o.at >= o.bytes.length) { l.out.shift(); if (o.n !== LIST) worker.postMessage({ room: 1 }); }
    }
  }
  async function look() { // waits for the phone, the first time and whenever the connection broke
    const until = Date.now() + LASTS;
    while (!over && Date.now() < until) {
      const l = now = line(() => { if (over || now !== l) return; if (l.open) { say({ away: true }); void look(); } }); l.out = []; const wire = l.wire = l.pc.createDataChannel('pieces'); wire.binaryType = 'arraybuffer'; wire.bufferedAmountLowThreshold = FULL >> 1; wire.onbufferedamountlow = () => flow(l);
      wire.onopen = () => { l.open = met = true; say({ joined: true }); wire.send(JSON.stringify({ bond })); l.out.push({ n: LIST, bytes: text, long: text.length, at: 0 }); flow(l); worker.postMessage({ fresh: 10 }); };
      wire.onclose = () => l.end();
      wire.onmessage = ({ data }) => { let m = null; try { m = JSON.parse(data); } catch { return; } if (Array.isArray(m.need)) worker.postMessage({ need: m.need, first: !!m.first }); else if (m.got >= 0) say({ part: got = Math.min(1, m.got) }); else if (m.done) { say({ done: true }); end(); } };
      await l.pc.setLocalDescription(await l.pc.createOffer()); const r = await post('', { offer: await written(l.pc), bond }); if (over) return;
      if (!r.ok) { if (met && r.away) { l.end(); await pause(AGAIN); continue; } end(r.message); return; }
      if (!met) say({ code: r.code }); let bad = 0;
      for (;; await pause(document.hidden ? ASK * 2 : ASK)) {
        const w = await post('/wait', { code: r.code, key: r.key }); if (over) return;
        if (w.answer) { say({ reaching: true }); await l.pc.setRemoteDescription({ type: 'answer', sdp: w.answer }); await pause(REACH); if (l.open || over) return; if (!met) { end(APART); return; } break; }
        if (Date.now() > until) break; if (!w.ok && ++bad > 5) break; if (w.ok) bad = 0;
      }
      l.end();
    }
    if (!over) end(met ? 'Your phone didn’t come back. Get a new code to go on from the same place.' : 'That code has run out. Get a new one.');
  }
  return { stop: () => end() };
}

// On the phone. code: the six numbers, or nothing: the computer it knows from last time. quiet: only once, and without a
// word when that computer isn't there. say: { reaching }, { game: { files, name, level } }, { part, ready }, { away },
// { back }, { needs }, { complete }, { wrong }, { closed }. What comes back has `worker`, which hands the pieces to the game.
export function borrow(code, program, say, quiet = false) {
  const worker = new Worker('./stream.mjs', { type: 'module' }); let now = null, over = false, met = false, complete = false; worker.postMessage({ program });
  const end = (wrong) => { if (over) return; over = true; now?.end(); worker.onmessage = ({ data: m }) => { if (m.left) worker.terminate(); }; worker.postMessage({ leave: true }); setTimeout(() => worker.terminate(), 5000); say(wrong ? { wrong } : { closed: true }); };
  worker.onerror = (e) => end(`Something went wrong: ${e.message}`);
  worker.onmessage = ({ data: m }) => {
    if (over) return; if (m.send) { if (now?.wire?.readyState === 'open') now.wire.send(JSON.stringify(m.send)); return; }
    if (m.failed) { end(m.failed === 'room' ? 'There isn’t enough free space on this phone. Free some up, then go on.' : `The game couldn’t be read: ${m.failed}.`); return; } if (m.complete) complete = true; say(m);
  };
  async function join(ask) { // -> '' or what is wrong
    const r = await post('/take', ask); if (over) return ''; if (!r.ok) return r.message || APART;
    say({ reaching: true }); const l = now = line(() => { worker.postMessage({ lost: true }); if (over || complete || now !== l || !l.open) return; say({ away: true }); void again(); });
    l.pc.ondatachannel = ({ channel }) => {
      l.wire = channel; channel.binaryType = 'arraybuffer'; l.open = true; if (met) say({ back: true }); met = true;
      channel.onmessage = ({ data }) => { if (over) return; if (typeof data !== 'string') { worker.postMessage(data, [data]); return; } try { const { bond } = JSON.parse(data); if (FORM.test(bond)) store.set(bond); } catch { /* not for this page */ } };
      channel.onclose = () => l.end();
    };
    await l.pc.setRemoteDescription({ type: 'offer', sdp: r.offer }); await l.pc.setLocalDescription(await l.pc.createAnswer());
    const a = await post('/answer', { code: r.code, answer: await written(l.pc) }); if (!a.ok) { l.end(); return a.message || APART; }
    for (let t = 0; t < REACH && !l.open && !over; t += 250) await pause(250); if (!l.open) { l.end(); return APART; } return '';
  }
  const again = async () => { const until = Date.now() + LASTS; while (!over && Date.now() < until) { await pause(AGAIN); if (over || now?.open && !now.over) return; if (!(await join({ bond: store.get() }).catch(() => APART))) return; } if (!over) say({ gone: true }); };
  join(code ? { code } : { bond: store.get() }).then((wrong) => { if (wrong) end(quiet ? undefined : wrong); }).catch(() => end('Your browser can’t connect to other devices.'));
  return { worker, stop: () => end() };
}

// Through a file, for when the two can't reach each other. The player carries it over themselves.
export async function toFile(level, say) {
  const to = await showSaveFilePicker({ suggestedName: 'fortnite-for-my-phone.nova' }), out = await to.createWritable(), worker = new Worker('./carry.mjs', { type: 'module' }); let total = 0, done = 0, stopped = false;
  const stop = async () => { if (stopped) return; stopped = true; worker.terminate(); await out.abort().catch(() => {}); say({ closed: true }); };
  worker.onmessage = async ({ data: m }) => {
    if (stopped) return;
    try {
      if (m.failed) throw new Error(m.failed); if (m.opened) { total = m.opened.total; worker.postMessage({ begin: 0 }); return; }
      if (m.end) { stopped = true; await out.close(); worker.terminate(); say({ done: true, file: to.name }); return; }
      await out.write(m.part); done += m.data; say({ part: total ? done / total : 1 }); worker.postMessage({ more: true });
    } catch (e) { stopped = true; worker.terminate(); await out.abort().catch(() => {}); say({ wrong: e.name === 'QuotaExceededError' ? 'There’s no room for the file there. Choose another place.' : `The file couldn’t be written: ${e.message}.` }); }
  };
  worker.postMessage({ open: { level } }); return { stop };
}
export function fromFile(file, program, say) {
  const worker = new Worker('./carry.mjs', { type: 'module' }); let over = false; const end = (what) => { if (over) return; over = true; worker.terminate(); say(what); };
  worker.onerror = (e) => end({ wrong: `Something went wrong: ${e.message}` });
  worker.onmessage = ({ data: m }) => { if (m.failed) end({ wrong: m.failed === 'room' ? 'There isn’t enough free space on this device. Free some up, then go on.' : `${m.failed}${/[.!?]$/.test(m.failed) ? '' : '.'}` }); else if (m.saved) end({ done: true }); else if (m.left) end({ closed: true }); else if (m.got >= 0) say({ part: m.total ? m.got / m.total : 1, got: m.got, total: m.total }); };
  worker.postMessage({ file, program }); return { stop: () => { end({ closed: true }); } };
}

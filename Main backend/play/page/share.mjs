// The player's computer and their own phone, connected directly over their own network, so that the phone gets its small
// copy of the game (carry.mjs does the packing). Nova's server only passes on two short notes about how to connect. There
// are no helpers on the internet in between, on purpose: outside of one network the two can't reach each other.
const PART = 1 << 16, FULL = 8 << 20, LOW = 2 << 20, REACH = 25000, ASK = 1500; // FULL, LOW: how much waits to be sent at most, and when there may be more
const post = async (path, what) => { try { const r = await fetch('/nova/api/play/pair' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(what) }); return await r.json(); } catch { return { ok: false, message: 'Nova’s server didn’t answer. Check your connection and try again.' }; } };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const APART = 'Your phone and your computer can’t reach each other. Some networks block that, such as guest Wi-Fi. Use another Wi-Fi, or save the copy as a file.';
const LOST = 'The connection was lost. Get a new code to go on from the same place.';

async function written(pc) { // the note, once it has all the ways to get here
  if (pc.iceGatheringState !== 'complete') await Promise.race([new Promise((r) => pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && r())), pause(3000)]);
  return pc.localDescription.sdp;
}
function link(say) { // what both sides need: a connection, a worker, and one place where it all ends
  const pc = new RTCPeerConnection({ iceServers: [] }), worker = new Worker('./carry.mjs', { type: 'module' }), s = { pc, worker, over: false, open: false, done: false };
  s.end = (wrong) => { if (s.over) return; s.over = true; try { pc.close(); } catch { /* it was closed */ } worker.onmessage = ({ data: m }) => { if (m.left) worker.terminate(); }; worker.postMessage({ leave: true }); setTimeout(() => worker.terminate(), 5000); say(wrong ? { wrong } : { closed: true }); };
  worker.onerror = (e) => s.end(`Something went wrong: ${e.message}`);
  pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') s.end(s.open ? LOST : APART); else if (pc.connectionState === 'disconnected') setTimeout(() => { if (pc.connectionState === 'disconnected') s.end(LOST); }, 6000); };
  return s;
}

// On the computer. level: how small the copy is (pack.mjs). say: { code }, { joined }, { part }, { done }, { wrong }, { closed }
export function give(level, say) {
  const s = link(say), { pc, worker } = s, wire = pc.createDataChannel('game'); let mark = null, total = 0, sent = 0, asked = false, ended = false, key = null, code = null;
  wire.binaryType = 'arraybuffer'; wire.bufferedAmountLowThreshold = LOW;
  const next = () => { if (!s.over && !asked && !ended && wire.readyState === 'open' && wire.bufferedAmount < FULL) { asked = true; worker.postMessage({ more: true }); } };
  wire.onbufferedamountlow = next;
  const hello = () => { if (mark && wire.readyState === 'open') wire.send(JSON.stringify({ mark, total })); };
  wire.onopen = () => { s.open = true; say({ joined: true }); hello(); };
  wire.onclose = () => { if (!s.done) s.end(LOST); };
  wire.onmessage = ({ data }) => { let m = null; try { m = JSON.parse(data); } catch { return; } if (Number.isSafeInteger(m.from) && m.from >= 0 && !sent) { sent = 1; asked = true; worker.postMessage({ begin: m.from }); } else if (m.got >= 0) say({ part: total ? Math.min(1, m.got / total) : 1 }); else if (m.saved) { s.done = true; say({ done: true }); s.end(); } else if (m.failed) s.end(m.failed === 'room' ? 'There isn’t enough free space on your phone.' : 'Your phone couldn’t save the copy. Try again.'); };
  worker.onmessage = ({ data: m }) => {
    if (s.over) return; if (m.failed) { s.end(`The copy couldn’t be read: ${m.failed}.`); return; }
    if (m.opened) { ({ mark, total } = m.opened); hello(); return; }
    asked = false; if (m.end) { ended = true; return; } for (let at = 0; at < m.part.length; at += PART) wire.send(m.part.subarray(at, at + PART)); next();
  };
  worker.postMessage({ open: { level } });
  void (async () => {
    await pc.setLocalDescription(await pc.createOffer()); const r = await post('', { offer: await written(pc) }); if (s.over) return; if (!r.ok) { s.end(r.message); return; }
    ({ code, key } = r); say({ code }); const until = Date.now() + r.lasts * 1000;
    for (let bad = 0; !s.over; await pause(ASK)) {
      if (document.hidden && Date.now() < until) continue; const w = await post('/wait', { code, key }); if (s.over) return;
      if (w.answer) { say({ reaching: true }); await pc.setRemoteDescription({ type: 'answer', sdp: w.answer }); await pause(REACH); if (!s.open) s.end(APART); return; }
      if (Date.now() > until) { s.end('That code has run out. Get a new one.'); return; } if (!w.ok && ++bad > 5) { s.end(w.message); return; } if (w.ok) bad = 0;
    }
  })().catch(() => s.end('Your browser can’t connect to other devices.'));
  return { stop: () => s.end() };
}

// On the phone. say: { reaching }, { part }, { done }, { wrong, retry }, { closed }
export function take(code, program, say) {
  const s = link(say), { pc, worker } = s; let wire = null, here = null, theirs = null, told = 0;
  const go = () => { if (!here || !theirs) return; wire.send(JSON.stringify({ from: here.mark === theirs.mark ? here.done : 0 })); theirs = null; };
  worker.onmessage = ({ data: m }) => {
    if (s.over) return; if (m.here) { here = m.here; go(); return; }
    if (m.failed) { try { wire.send(JSON.stringify({ failed: m.failed })); } catch { /* it's gone already */ } setTimeout(() => s.end(m.failed === 'room' ? 'There isn’t enough free space on this phone. Free some up, then go on.' : `The copy couldn’t be saved: ${m.failed}.`), 300); return; }
    if (m.got >= 0) { say({ part: m.total ? m.got / m.total : 1, got: m.got, total: m.total }); if (performance.now() - told > 500 || m.got === m.total) { told = performance.now(); try { wire.send(JSON.stringify({ got: m.got })); } catch { /* it's gone already */ } } }
    if (m.saved) { s.done = true; try { wire.send('{"saved":true}'); } catch { /* it's gone already */ } setTimeout(() => { say({ done: true }); s.end(); }, 400); }
  };
  pc.ondatachannel = ({ channel }) => {
    wire = channel; wire.binaryType = 'arraybuffer'; s.open = true;
    wire.onmessage = ({ data }) => { if (s.over) return; if (typeof data === 'string') { try { theirs = JSON.parse(data); } catch { return; } worker.postMessage({ hello: true }); } else worker.postMessage({ bytes: data, program }, [data]); };
    wire.onclose = () => { if (!s.done) s.end(LOST); };
  };
  void (async () => {
    const r = await post('/take', { code }); if (s.over) return; if (!r.ok) { s.end(r.message); return; }
    say({ reaching: true }); await pc.setRemoteDescription({ type: 'offer', sdp: r.offer }); await pc.setLocalDescription(await pc.createAnswer());
    const a = await post('/answer', { code: code.replace(/\D/g, ''), answer: await written(pc) }); if (s.over) return; if (!a.ok) { s.end(a.message); return; }
    await pause(REACH); if (!s.open) s.end(APART);
  })().catch(() => s.end('Your browser can’t connect to other devices.'));
  return { stop: () => s.end() };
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

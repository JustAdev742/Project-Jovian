// The launcher's proxy, inside the tab. A game opens ordinary connections to a port on "this PC" and speaks HTTP, WebSocket
// or, for old versions, a stream of XML through them. A page may not open such connections, but it may use fetch() and
// WebSocket. So the other end of the game's connection is here, and what it asks goes to Nova's server with those two.
// Runs in the carrier (carrier.mjs), and the same in Node for the tests.
//
// make(port, { send(bytes), end(), fail() }) -> { data(bytes), end(), close() } or null when nothing is behind that port.
import { createSplitter, plainNames, toStream } from './chat.mjs';
import { Matchmaker, wantsMatch } from './matchmaker.mjs';

const text = new TextDecoder(), latin = new TextDecoder('latin1'), utf8 = new TextEncoder(), NONE = new Uint8Array(0);
const join = (a, b) => { if (!a.length) return b; const all = new Uint8Array(a.length + b.length); all.set(a); all.set(b, a.length); return all; };
const letters = (bytes) => btoa(String.fromCharCode(...bytes)), url64 = (s) => letters(utf8.encode(s)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const pause = (ms) => new Promise((go) => { setTimeout(go, ms); });

const LARGEST = 32 << 20, SLOW = 100000; // milliseconds: a server that was asleep needs about a minute
const OWN = /^(host|connection|keep-alive|proxy-connection|transfer-encoding|content-length|upgrade|te|trailer|expect|accept-encoding|user-agent|origin|referer|cookie)$/; // what fetch() sets itself
const NOT_BACK = /^(connection|keep-alive|transfer-encoding|content-length|content-encoding|trailer|upgrade|vary|access-control-.*|cross-origin-.*|x-nova-.*)$/;
const SAYS = { 200: 'OK', 201: 'Created', 204: 'No Content', 304: 'Not Modified', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict', 429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable' };
// The list of protocols for a WebSocket to Nova's server. It answers with 'nova' when it knows none of the others,
// because a browser hangs up when none of its list is chosen; the last entry holds the headers (the server's tab.ts).
export const hello = (asked, headers) => [...new Set(asked.map((s) => s.trim()).filter((s) => /^[!#$%&'*+.^`|~\w-]+$/.test(s))), `nova.${url64(JSON.stringify(headers))}`];

// What the game reports about itself all the time: Nova's server throws it away, so it does not have to travel.
const UNREAD = [['POST', '/datarouter/']];

// match: starts a match in this tab (see matchmaker.mjs). Without it the player waits for a match on somebody else's computer.
// elsewhere(): a promise of whether somebody else's match can be joined right now. Then the player is sent there instead.
export function doors({ nova, fetch = globalThis.fetch.bind(globalThis), Socket = globalThis.WebSocket, log = () => {}, match = null, elsewhere = async () => false }) {
  const base = nova.replace(/\/$/, ''), sockets = base.replace(/^http/, 'ws');

  // ---- HTTP: requests come one after another on the same connection, and are answered in that order
  function web({ send, end, fail }) {
    let rest = NONE, socket = null, closed = false, busy = Promise.resolve(), finished = false;
    const answer = (status, headers, body, bare) => {
      const h = headers.filter(([k]) => !NOT_BACK.test(k)); if (!bare) h.push(['content-length', body.length]);
      const head = utf8.encode(`HTTP/1.1 ${status} ${SAYS[status] ?? 'Status'}\r\n${h.map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n`); send(body.length ? join(head, body) : head);
    };
    const ask = async ({ method, path, headers, body }) => {
      if (closed) return;
      if (UNREAD.some(([m, p]) => m === method && path.toLowerCase().startsWith(p))) { answer(204, [], NONE, true); return; }
      const own = Object.fromEntries([...headers].filter(([k]) => !OWN.test(k)));
      const agent = headers.get('user-agent'); if (agent) own['x-nova-agent'] = agent; // a page may not change the ordinary one, and the server knows the version from it
      const again = method === 'GET' || /\/client\/QueryProfile\b/i.test(path); // asking twice changes nothing
      for (let n = 1; ; n++) {
        try {
          const r = await fetch(base + path, { method, headers: own, body: body.length && method !== 'GET' && method !== 'HEAD' ? body : undefined, redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(SLOW) });
          const all = new Uint8Array(await r.arrayBuffer()); if (closed) return;
          answer(r.status || 502, [...r.headers], method === 'HEAD' ? NONE : all, r.status === 204 || r.status === 304); break;
        } catch (e) {
          if (again && n < 3 && !closed) { await pause(n * 400); continue; }
          log(`Nova's server could not be reached: ${method} ${path.split('?')[0].replace(/eg1~[\w.-]+/g, '***')} (${e.name})`);
          answer(502, [['content-type', 'application/json']], utf8.encode('{"error":"nova could not be reached"}')); break;
        }
      }
      if (/^close$/i.test(headers.get('connection') ?? '')) { finished = true; end(); }
    };

    // ---- a WebSocket of the game's own: the hello is answered here, and the messages are taken out of their wrapping
    const talk = async ({ path, headers }) => {
      const asked = (headers.get('sec-websocket-protocol') ?? '').split(',').map((s) => s.trim()).filter(Boolean), pass = headers.get('authorization');
      // A page cannot add a line to a WebSocket's hello, except the list of protocols: there go the ones the server needs.
      const list = hello([...asked, 'nova'], { ...(pass && { authorization: pass }), 'user-agent': headers.get('user-agent') ?? '' });
      const own = match && wantsMatch(pass) && !(await elsewhere()); if (closed) return;
      const s = socket = own ? new Matchmaker(match) : new Socket(sockets + path, list); s.binaryType = 'arraybuffer';
      const early = []; let parts = [], first = 0, up = false;
      socket.take = () => { // what the game says: always scrambled, and perhaps in pieces
        for (;;) {
          if (rest.length < 2) return;
          const last = rest[0] & 128, kind = rest[0] & 15; let n = rest[1] & 127, at = 2;
          if (n === 126) { if (rest.length < 4) return; n = (rest[2] << 8) | rest[3]; at = 4; } else if (n === 127) { if (rest.length < 10) return; n = Number(new DataView(rest.buffer, rest.byteOffset).getBigUint64(2)); at = 10; }
          const mask = rest[1] & 128 ? 4 : 0; if (n > LARGEST) { close(); fail(); return; }
          if (rest.length < at + mask + n) return;
          const data = rest.slice(at + mask, at + mask + n); if (mask) for (let k = 0; k < n; k++) data[k] ^= rest[at + (k & 3)];
          rest = rest.subarray(at + mask + n);
          if (kind === 8) { send(wrap(8, data.subarray(0, 2))); finished = true; try { s.close(1000); } catch { /* already */ } end(); return; }
          if (kind === 9) { send(wrap(10, data)); continue; } if (kind === 10) continue;
          if (kind) { first = kind; parts = []; } parts.push(data);
          if (last) { const whole = parts.reduce(join, NONE), m = first === 1 ? text.decode(whole) : whole; parts = []; if (up) s.send(m); else early.push(m); }
        }
      };
      s.onopen = async () => {
        const sum = letters(new Uint8Array(await crypto.subtle.digest('SHA-1', utf8.encode((headers.get('sec-websocket-key') ?? '') + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'))));
        if (closed) { s.close(); return; }
        const chosen = asked.includes(s.protocol) ? `Sec-WebSocket-Protocol: ${s.protocol}\r\n` : '';
        send(utf8.encode(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${sum}\r\n${chosen}\r\n`));
        up = true; for (const m of early) s.send(m); early.length = 0; for (const m of held) got(m); held = null;
      };
      let held = []; const got = (m) => send(typeof m === 'string' ? wrap(1, utf8.encode(m)) : wrap(2, new Uint8Array(m)));
      s.onmessage = (e) => { if (closed) return; if (held) held.push(e.data); else got(e.data); };
      s.onclose = (e) => { if (closed || finished) return; finished = true; if (up) send(wrap(8, Uint8Array.of(e.code >> 8, e.code & 255))); end(); };
      s.onerror = () => { if (!up && !closed) { finished = true; answer(502, [], NONE); end(); } };
    };
    const wrap = (kind, data) => { const n = data.length, head = n < 126 ? Uint8Array.of(128 | kind, n) : n < 65536 ? Uint8Array.of(128 | kind, 126, n >> 8, n & 255) : new Uint8Array(10); if (n >= 65536) { head[0] = 128 | kind; head[1] = 127; new DataView(head.buffer).setBigUint64(2, BigInt(n)); } return n ? join(head, data) : head; };

    let now = null; // the request whose body is still arriving
    const read = () => {
      for (;;) {
        if (socket) { socket.take(); return; }
        if (!now) {
          let at = -1; for (let k = 3; k < rest.length; k++) if (rest[k] === 10 && rest[k - 1] === 13 && rest[k - 2] === 10 && rest[k - 3] === 13) { at = k + 1; break; }
          if (at < 0) { if (rest.length > 65536) { close(); fail(); } return; }
          const [first, ...lines] = latin.decode(rest.subarray(0, at - 4)).split('\r\n'), [method, path] = first.split(' '), headers = new Map(); rest = rest.subarray(at);
          for (const l of lines) { const k = l.indexOf(':'); if (k > 0) headers.set(l.slice(0, k).trim().toLowerCase(), l.slice(k + 1).trim()); }
          if (!path?.startsWith('/')) { answer(400, [], NONE); finished = true; end(); return; }
          now = { method, path, headers, body: NONE, left: Number(headers.get('content-length') ?? 0), pieces: /chunked/i.test(headers.get('transfer-encoding') ?? '') };
          if (!(now.left <= LARGEST)) { close(); fail(); return; }
          if (/websocket/i.test(headers.get('upgrade') ?? '')) { void talk(now); now = null; continue; }
          if (/100-continue/i.test(headers.get('expect') ?? '')) send(utf8.encode('HTTP/1.1 100 Continue\r\n\r\n'));
        }
        if (now.pieces) { // a body in pieces, each with its length before it
          const end = rest.indexOf(10); if (end < 0) return; const n = parseInt(latin.decode(rest.subarray(0, end)), 16);
          if (!(n >= 0) || now.body.length + n > LARGEST) { close(); fail(); return; }
          if (rest.length < end + 1 + n + 2) return;
          now.body = join(now.body, rest.slice(end + 1, end + 1 + n)); rest = rest.subarray(end + 1 + n + 2); if (n) continue;
        } else { if (rest.length < now.left) return; now.body = rest.slice(0, now.left); rest = rest.subarray(now.left); }
        const r = now; now = null; busy = busy.then(() => ask(r));
      }
    };
    const close = () => { closed = true; try { socket?.close(); } catch { /* already */ } };
    return { data: (b) => { if (closed || finished) return; rest = join(rest, b); read(); }, end: () => { busy.then(() => { if (!socket && !finished) end(); }); }, close };
  }

  // ---- chat, friends and parties of the oldest versions: a stream of XML, which the server wants in a WebSocket (see chat.mjs)
  function chat({ send, end }) {
    const letters = new TextDecoder(); let s = null, waiting = [], opened = 0, over = false;
    const stop = () => { if (over) return; over = true; try { s?.close(); } catch { /* already */ } end(); }, say = (xml) => { if (waiting) waiting.push(xml); else if (s.readyState === 1) s.send(xml); };
    const split = createSplitter((kind, xml) => {
      if (kind === 'close') { say('<close xmlns="urn:ietf:params:xml:ns:xmpp-framing"/>'); setTimeout(stop, 500); return; }
      if (kind === 'element') { if (s) say(plainNames(xml)); return; }
      if (!s) {
        s = new Socket(`${sockets}/`, 'xmpp');
        s.onopen = () => { for (const x of waiting) s.send(x); waiting = null; };
        s.onmessage = (e) => { const m = String(e.data).trim(), out = m && toStream(m, opened === 1); if (out && !over) send(utf8.encode(out)); };
        s.onclose = stop; s.onerror = () => { log("Nova's chat could not be reached"); stop(); };
      }
      opened++; say('<open xmlns="urn:ietf:params:xml:ns:xmpp-framing" to="prod.ol.epicgames.com" version="1.0"/>');
    });
    return { data: (b) => { if (over) return; try { split(letters.decode(b, { stream: true })); } catch (e) { log(`chat: ${e.message}`); stop(); } }, end: stop, close: () => { over = true; try { s?.close(); } catch { /* already */ } } };
  }
  return (port, to) => (port === 3551 ? web(to) : port === 3553 ? chat(to) : null);
}

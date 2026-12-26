// ═══════════════════════════════════════════════════════════════════════════
//  Chat, friends and parties for the oldest versions.
//
//  Fortnite 7.40 speaks XMPP inside a WebSocket. 1.10 has no WebSocket code for it at all (its
//  library is libjingle): it opens a plain TCP connection and streams XML. This accepts that on
//  127.0.0.1 and passes it on as the WebSocket kind, so the server has one chat system, and a 1.10
//  player and a 7.40 player see each other.
//
//  What differs between the two:
//    • The stream is opened with <stream:stream>, and never closed until goodbye, where a WebSocket
//      sends <open/>.
//    • TCP has no message borders, so whole elements have to be cut out of the stream.
//    • libjingle writes <bind:bind xmlns:bind="…"> where the server expects <bind xmlns="…">.
//    • It would act on an offer of encryption or compression. This never leaves the PC, so neither
//      is offered.
// ═══════════════════════════════════════════════════════════════════════════
const net = require('net');

const MAX_ELEMENT = 256 * 1024;
const TAG = /<(?:!--[\s\S]*?-->|\?[\s\S]*?\?>|(\/?)([\w:.-]+)(?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*\s*(\/?)>)/y;

/** Feed it text; it calls back with 'open', 'close' and each whole element. */
function createSplitter(on) {
  let buf = ''; let depth = 0; let at = 0; // buf starts where the current element does
  const drop = () => { buf = buf.slice(at); at = 0; };
  return (text) => {
    buf += text;
    for (;;) {
      const next = buf.indexOf('<', at);
      if (next < 0) { at = buf.length; if (!depth) drop(); break; }
      if (!depth) { at = next; drop(); }
      TAG.lastIndex = depth ? next : 0;
      const m = TAG.exec(buf);
      if (!m) break; // not all of it is here yet
      at = TAG.lastIndex;
      const [tag, closing, name, empty] = m;
      if (name === 'stream:stream') { depth = 0; drop(); on(closing ? 'close' : 'open', tag); continue; }
      if (name) depth += closing ? -1 : empty ? 0 : 1;
      if (depth > 0) continue;
      depth = 0;
      const whole = buf.slice(0, at);
      drop();
      if (name) on('element', whole);
    }
    if (buf.length > MAX_ELEMENT) throw new Error('an element is too long');
  };
}

/** <a:b xmlns:a="u"> → <b xmlns="u">, which means the same. `stream:` stays, as the server uses it itself. */
function plainNames(xml) {
  const spaces = {};
  for (const m of xml.matchAll(/\sxmlns:([\w.-]+)=("[^"]*"|'[^']*')/g)) if (m[1] !== 'stream') spaces[m[1]] = m[2].slice(1, -1);
  return Object.entries(spaces).reduce((x, [p, uri]) => x
    .replace(new RegExp(`\\sxmlns:${p}=("[^"]*"|'[^']*')`, 'g'), '')
    .replace(new RegExp(`<${p}:([\\w.-]+)`, 'g'), `<$1 xmlns="${uri}"`)
    .replace(new RegExp(`</${p}:`, 'g'), '</'), xml);
}

/** What the server says, as a TCP client expects it. '' = nothing to pass on. */
function toStream(xml, first) {
  if (/^<open[\s/>]/.test(xml)) {
    const id = /\bid="([^"]*)"/.exec(xml)?.[1] || 'nova'; const from = /\bfrom="([^"]*)"/.exec(xml)?.[1] || '';
    return `${first ? '<?xml version="1.0"?>' : ''}<stream:stream from="${from}" id="${id}" version="1.0" xml:lang="en" xmlns="jabber:client" xmlns:stream="http://etherx.jabber.org/streams">`;
  }
  if (/^<close[\s/>]/.test(xml)) return '</stream:stream>';
  if (/^<stream:features/.test(xml)) return xml.replace(/<starttls\b[^>]*\/>/g, '').replace(/<compression\b[\s\S]*?<\/compression>/g, '').replace(/<auth\b[^>]*\/>/g, '');
  return xml;
}

/** `connect(url, protocol)` makes a WebSocket; `url` is the proxy itself, so chat takes the same way as everything else. */
function createOldChat({ url, connect = (u, p) => new WebSocket(u, p), log = console }) {
  return net.createServer((socket) => {
    socket.setNoDelay(true);
    let ws = null; let waiting = []; let opened = 0;
    const end = () => { try { ws && ws.close(); } catch { /* gone */ } socket.destroy(); };
    const send = (xml) => { if (waiting) waiting.push(xml); else ws.send(xml); };

    const split = createSplitter((kind, xml) => {
      if (kind === 'close') { send('<close xmlns="urn:ietf:params:xml:ns:xmpp-framing"/>'); setTimeout(end, 500).unref(); return; }
      if (kind === 'element') { if (ws) send(plainNames(xml)); return; }
      if (!ws) {
        ws = connect(url, 'xmpp');
        ws.addEventListener('open', () => { for (const x of waiting) ws.send(x); waiting = null; });
        ws.addEventListener('message', (e) => {
          const text = String(e.data).trim();
          const out = text && toStream(text, opened === 1);
          if (out && !socket.destroyed) socket.write(out);
        });
        ws.addEventListener('close', () => socket.end());
        ws.addEventListener('error', () => { log.log('[nova-proxy] old chat: the server could not be reached'); end(); });
      }
      opened++;
      send('<open xmlns="urn:ietf:params:xml:ns:xmpp-framing" to="prod.ol.epicgames.com" version="1.0"/>');
    });

    socket.setEncoding('utf8');
    socket.on('data', (text) => { try { split(text); } catch (e) { log.log(`[nova-proxy] old chat: ${e.message}`); end(); } });
    socket.on('error', end);
    socket.on('close', end);
  });
}

module.exports = { createOldChat, createSplitter, plainNames, toStream };

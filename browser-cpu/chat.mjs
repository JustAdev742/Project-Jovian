// Between the chat of the oldest versions, a plain stream of XML, and the kind inside a WebSocket that Nova's server speaks.
// The same three functions as in nova-proxy/old-chat.js, which says what differs and why; test/door.mjs checks that they stay the same.
const MAX_ELEMENT = 256 * 1024;
const TAG = /<(?:!--[\s\S]*?-->|\?[\s\S]*?\?>|(\/?)([\w:.-]+)(?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*\s*(\/?)>)/y;

/** Feed it text; it calls back with 'open', 'close' and each whole element. */
export function createSplitter(on) {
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
export function plainNames(xml) {
  const spaces = {};
  for (const m of xml.matchAll(/\sxmlns:([\w.-]+)=("[^"]*"|'[^']*')/g)) if (m[1] !== 'stream') spaces[m[1]] = m[2].slice(1, -1);
  return Object.entries(spaces).reduce((x, [p, uri]) => x
    .replace(new RegExp(`\\sxmlns:${p}=("[^"]*"|'[^']*')`, 'g'), '')
    .replace(new RegExp(`<${p}:([\\w.-]+)`, 'g'), `<$1 xmlns="${uri}"`)
    .replace(new RegExp(`</${p}:`, 'g'), '</'), xml);
}

/** What the server says, as a TCP client expects it. '' = nothing to pass on. */
export function toStream(xml, first) {
  if (/^<open[\s/>]/.test(xml)) {
    const id = /\bid="([^"]*)"/.exec(xml)?.[1] || 'nova'; const from = /\bfrom="([^"]*)"/.exec(xml)?.[1] || '';
    return `${first ? '<?xml version="1.0"?>' : ''}<stream:stream from="${from}" id="${id}" version="1.0" xml:lang="en" xmlns="jabber:client" xmlns:stream="http://etherx.jabber.org/streams">`;
  }
  if (/^<close[\s/>]/.test(xml)) return '</stream:stream>';
  if (/^<stream:features/.test(xml)) return xml.replace(/<starttls\b[^>]*\/>/g, '').replace(/<compression\b[\s\S]*?<\/compression>/g, '').replace(/<auth\b[^>]*\/>/g, '');
  return xml;
}

import type { IncomingHttpHeaders, IncomingMessage } from 'http';

// A GAME THAT RUNS IN A BROWSER TAB (browser-cpu/). It asks Nova's server directly, with what a page may use:
//   - fetch() cannot set User-Agent, which is how the server knows a game's version. The tab sends the game's own as
//     `x-nova-agent`, and it is put back here, before anything reads it.
//   - a WebSocket cannot carry headers at all, except the list of subprotocols. The tab adds one entry to that list,
//     `nova.<base64url of a JSON object>`, with the headers the server needs.
// Neither says anything a program could not already send, so nothing here is trusted more than before.

const HELLO = /^nova\.([A-Za-z0-9_-]{1,8192})$/;
const FROM_HELLO = ['authorization', 'user-agent', 'x-nova-relay'] as const; // the last one: a tab that runs a match others can join

/** Is this a player whose game runs in a tab? Such a player can only reach a match through the relay. */
export const isTab = (headers: IncomingHttpHeaders | Record<string, unknown>): boolean => typeof headers['x-nova-agent'] === 'string';

export function restoreAgent(headers: IncomingHttpHeaders): void {
  if (isTab(headers)) headers['user-agent'] = String(headers['x-nova-agent']).slice(0, 512);
}

/** Takes the tab's entry out of a WebSocket's hello and puts the headers it carries where they belong. It holds a
 *  login, so this comes before the first line is logged. */
export function readHello(req: IncomingMessage): void {
  const asked = String(req.headers['sec-websocket-protocol'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  const at = asked.findIndex((s) => HELLO.test(s));
  if (at < 0) return;
  const [entry] = asked.splice(at, 1);
  req.headers['sec-websocket-protocol'] = asked.join(', ');
  req.headers['x-nova-agent'] = '';
  try {
    const said = JSON.parse(Buffer.from(HELLO.exec(entry)![1], 'base64url').toString('utf8'));
    for (const name of FROM_HELLO) if (typeof said?.[name] === 'string') req.headers[name] = said[name].slice(0, 6000);
    if (typeof said?.['user-agent'] === 'string') req.headers['x-nova-agent'] = said['user-agent'].slice(0, 512);
  } catch { /* not ours after all: it goes on without them */ }
}

/** The subprotocol to answer with. A browser gives up when it offered some and none is chosen. */
export function chooseProtocol(protocols: Iterable<string>): string | false {
  const list = [...protocols].map((p) => p.toLowerCase());
  return list.includes('xmpp') ? 'xmpp' : list.includes('nova') ? 'nova' : false;
}

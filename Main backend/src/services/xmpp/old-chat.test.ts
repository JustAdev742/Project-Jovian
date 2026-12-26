/**
 * Chat for Fortnite 1.10, which streams XMPP over plain TCP instead of a WebSocket.
 *
 * A stand-in for its chat library (libjingle, which writes prefixed names and numbers its requests 0, 1, 2)
 * signs in through nova-proxy's bridge to the real chat server, and talks with a 7.40-style client.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import WebSocket from 'ws';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { createOldChat, createSplitter, plainNames, toStream } = require(path.resolve(__dirname, '../../../../nova-proxy/old-chat.js'));
const DB = path.join(os.tmpdir(), `nova-oldchat-${process.pid}.db`);
const OLD = 'b'.repeat(32); const NEW = 'c'.repeat(32);
const quiet = { log() {} };
let server: http.Server; let bridge: net.Server; let port = 0; let tcp = 0;
const portOf = (s: any) => (s.address() as net.AddressInfo).port;

before(async () => {
  process.env.NOVA_DB_PATH = DB;
  const { initDatabase, ensureAccount, storeToken } = (await import('../../database')) as any;
  await initDatabase();
  for (const [id, name] of [[OLD, 'Season1'], [NEW, 'Season7']]) {
    ensureAccount(id, name);
    storeToken(`token-${name}`, id, 'nova', 'password', new Date(Date.now() + 3600_000).toISOString());
  }
  server = http.createServer();
  ((await import('./xmpp.server')) as any).attachXmppWebSocket(server, 'TEST');
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = portOf(server);
  bridge = createOldChat({ url: `ws://127.0.0.1:${port}/`, log: quiet });
  await new Promise<void>((r) => bridge.listen(0, '127.0.0.1', r));
  tcp = portOf(bridge);
});
after(async () => {
  bridge.close(); server.closeAllConnections(); server.close();
  for (const s of ['', '-wal', '-shm']) try { fs.unlinkSync(DB + s); } catch { /* never existed */ }
});

const STREAM = '<stream:stream to="prod.ol.epicgames.com" xml:lang="*" version="1.0" xmlns:stream="http://etherx.jabber.org/streams" xmlns="jabber:client">\r\n';
const plain = (id: string, token: string) => Buffer.from(`\0${id}\0${token}`).toString('base64');

function talk(write: (s: string) => void) {
  let all = '';
  return {
    add: (s: string) => { all += s; }, all: () => all, write,
    async until(re: RegExp) {
      const t = Date.now();
      while (!re.test(all)) { if (Date.now() - t > 4000) assert.fail(`no ${re} in ${all.slice(-600)}`); await new Promise((r) => setTimeout(r, 5)); }
      const got = all; all = ''; return got;
    },
  };
}
async function oldClient() {
  const socket = net.connect(tcp, '127.0.0.1'); const t = talk((s) => socket.write(s));
  socket.on('data', (d) => t.add(d.toString())); socket.on('error', () => {});
  t.write(STREAM);
  const offer = await t.until(/<\/stream:features>/);
  assert.match(offer, /^<\?xml version="1.0"\?><stream:stream [^>]*id="[^"]+"/);
  assert.match(offer, /<mechanism>PLAIN<\/mechanism>/);
  assert.doesNotMatch(offer, /starttls|compress|iq-auth/, 'an offer it would act on');
  t.write(`<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl" mechanism="PLAIN">${plain(OLD, 'token-Season1')}</auth>`);
  await t.until(/<success/);
  t.write(STREAM);
  assert.match(await t.until(/<\/stream:features>/), /^<stream:stream [\s\S]*xmpp-bind/, 'a second stream, without a second <?xml?>');
  // In two pieces, as TCP may deliver it.
  t.write('<iq type="set" id="0"><bind:bind xmlns:bind="urn:ietf:params:xml:ns:xmpp-bind"><bind:reso');
  await new Promise((r) => setTimeout(r, 20));
  t.write('urce>V2:Fortnite:WIN::AAAA</bind:resource></bind:bind></iq>');
  assert.match(await t.until(/<\/iq>/), /id="0"[\s\S]*<jid>b{32}@prod\.ol\.epicgames\.com\/V2:Fortnite:WIN::AAAA<\/jid>/);
  t.write('<iq type="set" id="1"><session:session xmlns:session="urn:ietf:params:xml:ns:xmpp-session"/></iq>');
  await t.until(/id="1"[^>]*type="result"/);
  return { ...t, socket };
}
async function newClient() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`, 'xmpp'); const t = talk((s) => ws.send(s));
  ws.on('message', (d) => t.add(d.toString()));
  await new Promise((r) => ws.on('open', r));
  t.write('<open xmlns="urn:ietf:params:xml:ns:xmpp-framing" to="prod.ol.epicgames.com" version="1.0"/>');
  await t.until(/mechanisms/);
  t.write(`<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl" mechanism="PLAIN">${plain(NEW, 'token-Season7')}</auth>`);
  await t.until(/<success/);
  t.write('<iq id="_xmpp_bind1" type="set" xmlns="jabber:client"><bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"><resource>V2:Fortnite:WIN::BBBB</resource></bind></iq>');
  await t.until(/<jid>/);
  t.write('<iq id="_xmpp_session1" type="set" xmlns="jabber:client"><session xmlns="urn:ietf:params:xml:ns:xmpp-session"/></iq>');
  await t.until(/_xmpp_session1/);
  return { ...t, ws };
}

describe('chat for versions that stream it over TCP', () => {
  test('1.10 signs in, and talks with a 7.40 player both ways', async () => {
    const modern = await newClient();
    const old = await oldClient();
    await modern.until(/<presence[^>]*from="b{32}@/);
    old.write(`<message to="${NEW}@prod.ol.epicgames.com" type="chat"><body>hi &amp; hello</body></message>`);
    assert.match(await modern.until(/<\/message>/), /from="b{32}@[\s\S]*<body>hi/);
    modern.write(`<message to="${OLD}@prod.ol.epicgames.com" type="chat" xmlns="jabber:client"><body>hey</body></message>`);
    assert.match(await old.until(/<\/message>/), /from="c{32}@[\s\S]*<body>hey/);

    old.write('<presence to="Party-1@muc.prod.ol.epicgames.com/Season1"><muc:x xmlns:muc="http://jabber.org/protocol/muc"/></presence>');
    assert.match(await old.until(/code="201"/), /from="Party-1@muc/);

    old.write('</stream:stream>');
    await modern.until(/<presence[^>]*type="unavailable"/);
    modern.ws.close(); old.socket.destroy();
  });

  test('elements are cut out of the stream wherever TCP breaks it', () => {
    const stream = `<?xml version="1.0"?>${STREAM} <presence/>\n<message a="1>2"><body>x</body><!-- <b> --></message> <iq id='3'><q><r/></q></iq></stream:stream>`;
    for (const size of [1, 2, 3, 7, 50, 5000]) {
      const got: string[] = [];
      const split = createSplitter((kind: string, xml: string) => got.push(kind === 'element' ? xml.trim() : kind));
      for (let i = 0; i < stream.length; i += size) split(stream.slice(i, i + size));
      assert.deepEqual(got, ['open', '<presence/>', `<message a="1>2"><body>x</body><!-- <b> --></message>`, `<iq id='3'><q><r/></q></iq>`, 'close'], `pieces of ${size}`);
    }
    assert.throws(() => createSplitter(() => {})(`<a>${'x'.repeat(300000)}`), /too long/);
  });

  test('prefixed names and offers are rewritten, the rest is left alone', () => {
    assert.equal(plainNames('<iq id="0"><b:bind xmlns:b="u"><b:r>1</b:r></b:bind></iq>'), '<iq id="0"><bind xmlns="u"><r xmlns="u">1</r></bind></iq>');
    assert.equal(plainNames('<message><body>a:b &lt;c:d&gt;</body></message>'), '<message><body>a:b &lt;c:d&gt;</body></message>');
    assert.equal(toStream('<close xmlns="x"/>', false), '</stream:stream>');
    assert.equal(toStream('<presence from="a"/>', false), '<presence from="a"/>');
  });
});

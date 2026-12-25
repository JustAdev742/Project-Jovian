// ═══════════════════════════════════════════════════════════════════════════
//  The part of Nova's server that runs on the player's own PC.
//
//  Every request the game made used to cross the internet, uncompressed, on a new TLS connection,
//  including ones whose answer never changes. This forwards the same requests, but:
//
//    FIXED answers come from the local host agent (the same backend code, on this machine). Game
//          telemetry is the busiest endpoint of all and never leaves the PC.
//    SHARED pages (news, shop, timeline, hotfix files) are kept here. The SERVER marks them, with
//          `x-nova-shared: <seconds>` and an ETag, so what is cached and for how long is its
//          decision. After that we ask "changed?" and normally get an empty 304.
//    LOCKERS arrive as only what differs from the 1,365-item set everyone owns, and are rebuilt
//          here (`x-nova-compact`). See the backend's services/mcp/profiles/compact.ts.
//    THE REST is asked for gzipped and over one kept-alive connection.
//
//  The game sees exactly the bytes-for-meaning it always did. If anything here cannot be done, the
//  request simply goes upstream the ordinary way.
// ═══════════════════════════════════════════════════════════════════════════
const http = require('http');
const https = require('https');
const zlib = require('zlib');

const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer']);
/** Bookkeeping between the server and this proxy. Clients never see it. */
const PRIVATE = new Set(['x-nova-shared', 'x-nova-compact', 'etag']);

/** Answers that are the same constant on every server. Anything the server may want to change (news,
 *  bans, shop) is deliberately NOT here. */
const FIXED = [
  ['POST', '/datarouter/'],
  ['*', '/eulatracking/'],
  ['GET', '/waitingroom/'],
  ['GET', '/fortnite/api/v2/versioncheck/'],
  ['GET', '/fortnite/api/versioncheck'],
  ['GET', '/fortnite/api/game/v2/enabled_features'],
  ['GET', '/fortnite/api/receipts/v1/'],
];

const pathOf = (url) => (url || '/').split('?')[0];
const isFixed = (req) => FIXED.some(([m, p]) => (m === '*' || m === req.method) && pathOf(req.url).toLowerCase().startsWith(p));

const HOTFIX_LIST = '/fortnite/api/cloudstorage/system';
const MAX_CACHED = 200;

function corsHeaders(req) {
  const origin = req.headers.origin;
  return origin ? { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', vary: 'Origin' } : {};
}

function createEdge({ target, agent, timeoutMs = 90000, log = console }) {
  const upstream = new URL(target);
  const local = new URL(agent);
  const secure = upstream.protocol === 'https:';
  // One warm connection instead of a TLS handshake per request. Idle sockets are dropped after 15s,
  // well before a server or load balancer would close them under us.
  const pool = new (secure ? https : http).Agent({ keepAlive: true, maxSockets: 16, maxFreeSockets: 4, timeout: 15000 });

  /** url + user-agent (several answers depend on the game build) → stored response */
  const cache = new Map();
  /** The shared locker set: { version, item, ids }, or null until loaded. */
  let base = null;

  function hydrate(profile) {
    if (!profile || !profile._nova) return profile;
    const missing = new Set(profile._nova.missing);
    const items = {};
    for (const id of base.ids) {
      if (missing.has(id)) continue;
      items[id] = profile.items[id] || { templateId: id, attributes: { ...base.item.attributes, variants: [] }, quantity: base.item.quantity };
    }
    for (const k of Object.keys(profile.items)) if (!(k in items)) items[k] = profile.items[k];
    const { _nova, ...rest } = profile;
    return { ...rest, items };
  }

  function hydrateEnvelope(text) {
    const res = JSON.parse(text);
    const each = (changes) => { for (const c of changes || []) if (c.profile) c.profile = hydrate(c.profile); };
    each(res.profileChanges);
    for (const m of res.multiUpdate || []) each(m.profileChanges);
    return JSON.stringify(res);
  }

  function request(where, usePool, method, path, headers, body, timeout) {
    return new Promise((resolve, reject) => {
      const lib = where.protocol === 'https:' ? https : http;
      const r = lib.request({
        hostname: where.hostname, port: where.port || undefined, method, path, headers,
        ...(usePool ? { agent: pool } : {}),
      }, resolve);
      const timer = setTimeout(() => r.destroy(Object.assign(new Error(`no answer in ${timeout / 1000}s`), { code: 'EDGETIMEOUT' })), timeout);
      r.on('response', () => clearTimeout(timer));
      r.on('error', (e) => { clearTimeout(timer); reject(e); });
      if (body && typeof body.pipe === 'function') body.pipe(r); else r.end(body && body.length ? body : undefined);
    });
  }

  function collect(stream) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      stream.on('data', (c) => chunks.push(c));
      stream.on('end', () => resolve(Buffer.concat(chunks)));
      stream.on('error', reject);
      stream.on('aborted', () => reject(Object.assign(new Error('answer cut short'), { code: 'ECONNRESET' })));
    });
  }
  const unpack = (buf, encoding) => (encoding === 'gzip' ? zlib.gunzipSync(buf) : buf);

  function outHeaders(from, req, extra) {
    const h = {};
    for (const [k, v] of Object.entries(from)) if (!HOP_BY_HOP.has(k) && !PRIVATE.has(k)) h[k] = v;
    return { ...h, ...extra };
  }

  function sendWhole(req, res, status, headers, body) {
    const h = outHeaders(headers, req, corsHeaders(req));
    delete h['content-encoding'];
    h['content-length'] = String(body.length);
    res.writeHead(status, h);
    res.end(body);
  }

  function sendCached(req, res, hit) {
    let body = hit.body;
    // "What time is it" is the one field a kept copy must not get wrong.
    if (pathOf(req.url).endsWith('/calendar/v1/timeline')) {
      body = Buffer.from(body.toString('utf8').replace(/"currentTime":"[^"]*"/, `"currentTime":"${new Date().toISOString()}"`));
    }
    sendWhole(req, res, 200, hit.headers, body);
  }

  const keyOf = (req) => `${req.url}|${req.headers['user-agent'] || ''}`;

  function remember(key, req, headers, body) {
    const old = cache.get(key);
    // The game discards ALL hotfix files if one does not match the list, so a changed list must
    // never be served next to a kept copy of an old file.
    if (pathOf(req.url) === HOTFIX_LIST && (!old || old.tag !== headers.etag)) {
      for (const k of cache.keys()) if (k.startsWith(`${HOTFIX_LIST}/`)) cache.delete(k);
    }
    if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value);
    const { date, 'content-length': _l, 'content-encoding': _e, 'access-control-allow-origin': _o, vary, ...keep } = headers;
    cache.set(key, { tag: headers.etag, headers: keep, body, freshUntil: Date.now() + Number(headers['x-nova-shared']) * 1000 });
  }

  /**
   * Forward one request upstream. Resolves true when the client has been answered.
   * Rejects (before writing anything) on a connection-level failure, so the caller may retry.
   */
  async function forward(req, res, body) {
    const key = req.method === 'GET' ? keyOf(req) : null;
    const hit = key && cache.get(key);
    if (hit && Date.now() < hit.freshUntil) { sendCached(req, res, hit); return; }

    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP_BY_HOP.has(k)) headers[k] = v;
    headers.host = upstream.host;
    headers['accept-encoding'] = 'gzip';
    if (hit) headers['if-none-match'] = hit.tag; else delete headers['if-none-match'];
    if (base) headers['x-nova-edge'] = base.version;
    if (Buffer.isBuffer(body)) { if (body.length || req.method !== 'GET') headers['content-length'] = String(body.length); }

    let up;
    try {
      up = await request(upstream, true, req.method, req.url, headers, body, timeoutMs);
    } catch (e) {
      // The server is asleep or unreachable. A page we already have is far better than a failed login.
      if (hit) { sendCached(req, res, hit); return; }
      throw e;
    }

    if (hit && up.statusCode === 304) {
      up.resume();
      hit.freshUntil = Date.now() + (Number(up.headers['x-nova-shared']) || 60) * 1000;
      sendCached(req, res, hit);
      return;
    }
    if (hit && up.statusCode >= 500) { up.resume(); sendCached(req, res, hit); return; }

    const encoding = up.headers['content-encoding'];
    if (up.headers['x-nova-compact'] || (key && up.statusCode === 200 && up.headers['x-nova-shared'])) {
      let whole = unpack(await collect(up), encoding);
      if (up.headers['x-nova-compact']) whole = Buffer.from(hydrateEnvelope(whole.toString('utf8')));
      else remember(key, req, up.headers, whole);
      sendWhole(req, res, up.statusCode, up.headers, whole);
      return;
    }

    const h = outHeaders(up.headers, req, {});
    if (encoding === 'gzip' && !/\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
      delete h['content-encoding'];
      delete h['content-length'];
      res.writeHead(up.statusCode, h);
      const gunzip = zlib.createGunzip();
      gunzip.on('error', () => res.destroy());
      up.on('error', () => res.destroy());
      up.pipe(gunzip).pipe(res);
    } else {
      res.writeHead(up.statusCode, h);
      up.on('error', () => res.destroy());
      up.pipe(res);
    }
  }

  /** Answer a fixed request from the local agent. False = the agent is not up, ask upstream instead. */
  async function fromAgent(req, res, body) {
    try {
      const headers = { ...req.headers, host: local.host, 'content-length': String(body.length) };
      delete headers['transfer-encoding'];
      const up = await request(local, false, req.method, req.url, headers, body, 4000);
      if (up.statusCode >= 500) { up.resume(); return false; }
      const whole = await collect(up);
      const h = outHeaders(up.headers, req, {});
      delete h['content-length'];
      if (up.statusCode !== 204) h['content-length'] = String(whole.length);
      res.writeHead(up.statusCode, h);
      res.end(whole);
      return true;
    } catch {
      return false;
    }
  }

  /** The browser half of the launcher asks permission before most calls. That answer is always yes. */
  function preflight(req, res) {
    if (req.method !== 'OPTIONS' || !req.headers['access-control-request-method']) return false;
    res.writeHead(204, {
      ...corsHeaders(req),
      'access-control-allow-methods': 'GET,HEAD,PUT,PATCH,POST,DELETE',
      'access-control-allow-headers': req.headers['access-control-request-headers'] || '*',
      'access-control-max-age': '86400',
      'content-length': '0',
    });
    res.end();
    return true;
  }

  /** Load the shared locker set: from this PC's agent, or from the server if the agent is not up. */
  async function loadBase() {
    for (const [where, pooled, wait] of [[local, false, 3000], [upstream, true, timeoutMs]]) {
      try {
        const up = await request(where, pooled, 'GET', '/nova/api/edge/base', { host: where.host, 'accept-encoding': 'gzip' }, null, wait);
        const text = unpack(await collect(up), up.headers['content-encoding']).toString('utf8');
        const b = JSON.parse(text);
        if (up.statusCode === 200 && b && b.version && Array.isArray(b.ids) && b.item) { base = b; return true; }
      } catch { /* try the next one */ }
    }
    return false;
  }
  /** Keep trying quietly. Until it succeeds the server just sends full lockers. */
  function keepBase(delay = 2000) {
    loadBase().then((ok) => {
      if (ok) { log.log(`[nova-proxy] locker set ${base.version} ready (${base.ids.length} items)`); return; }
      setTimeout(() => keepBase(Math.min(delay * 2, 60000)), delay).unref();
    });
  }

  return { isFixed, forward, fromAgent, preflight, keepBase, loadBase, close: () => pool.destroy(), _cache: cache };
}

module.exports = { createEdge };

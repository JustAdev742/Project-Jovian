/**
 * Send less.
 *
 * Two independent things, both invisible to the game:
 *
 *   COMPRESSION. Nothing was compressed: a login pulled over a megabyte of JSON. nova-proxy asks for
 *   gzip and unpacks it before the game sees it, and the launcher's webview does the same natively.
 *
 *   SHARED PAGES. News, timeline, shop, keychain and the hotfix files are the same for every player,
 *   yet every login downloaded all of them again. They now carry `x-nova-shared: <seconds>` and an
 *   ETag. nova-proxy keeps its copy that long, then asks "changed?" and normally gets an empty 304.
 *   THE SERVER DECIDES what is shared and for how long, so changing the news still reaches everyone
 *   within that time with no launcher update.
 *
 * The ETag ignores fields that are only "now" (currentTime, lastModified, …); otherwise every
 * response would look new and nothing would ever be a 304.
 */
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import type { FastifyInstance } from 'fastify';

/** Below this, gzip's overhead and an extra header cost more than they save. */
const MIN_COMPRESS_BYTES = 700;

const HOUR = 3600;
/** Exact path, or a prefix ending in '/'. Value: seconds a player's PC may reuse it before asking. */
const SHARED: [string, number][] = [
  ['/fortnite/api/cloudstorage/system', 60],
  // The mode menu is written into this one. The game compares it with the hash in the list above, so a
  // copy older than the list would look corrupt: always ask (an unchanged file is an empty 304).
  ['/fortnite/api/cloudstorage/system/DefaultGame.ini', 1],
  ['/fortnite/api/cloudstorage/system/', 60],
  ['/content/api/pages/fortnite-game', 60],
  ['/fortnite/api/calendar/v1/timeline', 60],
  ['/fortnite/api/storefront/v2/catalog', 300],
  ['/fortnite/api/storefront/v2/keychain', 6 * HOUR],
  ['/nova/api/news', 300],
  ['/nova/api/community', 60],
  ['/nova/api/edge/base', 6 * HOUR],
];

export function sharedSeconds(path: string, now = Date.now()): number {
  for (const [p, s] of SHARED) {
    if (!(p.endsWith('/') ? path.startsWith(p) : path === p)) continue;
    // The shop changes at 00:00 UTC; a copy must not outlive the day it belongs to.
    if (path.endsWith('/v2/catalog')) return Math.max(1, Math.min(s, Math.ceil((86_400_000 - (now % 86_400_000)) / 1000)));
    return s;
  }
  return 0;
}

const VOLATILE = /"(?:currentTime|_activeDate|lastModified|uploaded|serverTime)":"[^"]*"/g;

export function stableTag(body: string | Buffer): string {
  return `"${crypto.createHash('sha1').update(String(body).replace(VOLATILE, '')).digest('base64url')}"`;
}

/**
 * SYNCHRONOUS ON PURPOSE, gzip included. An async onSend hook means `reply.send()` returns before the
 * reply is actually sent, and this codebase is full of `if (reply.sent) return` straight after one
 * (requireAuth, ownsAccount, …). With an async hook those read false, and an expired token was
 * answered twice. The bodies are small enough (compact lockers) that the ~0.2 ms is not worth that.
 */
export function leanResponses(app: FastifyInstance): void {
  app.addHook('onSend', (request, reply, payload, done) => {
    if (typeof payload !== 'string' && !Buffer.isBuffer(payload)) return done(null, payload);

    const seconds = request.method === 'GET' && reply.statusCode === 200 ? sharedSeconds(request.url.split('?')[0]) : 0;
    if (seconds) {
      const tag = stableTag(payload);
      reply.header('etag', tag);
      reply.header('x-nova-shared', String(seconds));
      if (request.headers['if-none-match'] === tag) {
        reply.code(304).removeHeader('content-type').removeHeader('content-length');
        return done(null, '');
      }
    }

    if (payload.length < MIN_COMPRESS_BYTES || reply.getHeader('content-encoding')) return done(null, payload);
    if (!/\bgzip\b/.test(String(request.headers['accept-encoding'] || ''))) return done(null, payload);
    // Player settings files are already-dense binary; everything else here is JSON or ini text.
    if (!seconds && !/json|text/.test(String(reply.getHeader('content-type') || ''))) return done(null, payload);
    reply.header('content-encoding', 'gzip').header('vary', 'accept-encoding').removeHeader('content-length');
    done(null, zlib.gzipSync(payload, { level: 5 }));
  });
}

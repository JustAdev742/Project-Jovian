import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { deviceOf, isPrivate, stillHere } from './lock';
import { canLink, linked } from './mydrive';

// THE BROWSER VERSION, at /play. This server hands out the page and the layer that runs a game in the tab; it never
// has or sends a game. The player picks the folder of their own copy, and the browser reads it on their PC. They may keep a
// copy in their own Google Drive, which their browser talks to directly (page/drive.mjs). With NOVA_PLAY_OWNER set, all of
// it is only for the owner's own devices (lock.ts).
//
// The files are a copy of browser-cpu/, made by tools/stage-play.mjs, because Render only sees "Main backend".

const FOLDER = path.join(__dirname, '../../../play');
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.woff2': 'font/woff2', '.json': 'application/json', '.dll': 'application/octet-stream', '.txt': 'text/plain; charset=utf-8' };
// Shared memory, which the layer cannot do without, is only given to a page that shuts itself off from other sites.
const ALONE = { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'same-origin' };
// This page handles a login, so it may load and reach nothing but this server.
// The one exception is the player's own Google Drive, when this server has a client id for it.
const CLIENT = /^[\w-]+\.apps\.googleusercontent\.com$/.exec(process.env.NOVA_GOOGLE_CLIENT?.trim() ?? '')?.[0];
const ONLY_US = `default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'${CLIENT ? ' https://www.googleapis.com' : ''}; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

interface Part { body: Buffer; packed: Buffer; tag: string; type: string }

const markOf = (what: Buffer | string): string => createHash('sha256').update(what).digest('base64url').slice(0, 22);
const part = (body: Buffer, type: string): Part => ({ body, packed: type.startsWith('font') ? body : zlib.gzipSync(body, { level: 9 }), tag: `"${markOf(body)}"`, type });
const madeOf = (parts: Map<string, Part>): string => markOf([...parts].map(([name, p]) => name + p.tag).sort().join());

/** Read once, when the server starts: nothing outside this list can be asked for. */
function load(folder: string): Map<string, Part> {
  const parts = new Map<string, Part>();
  const walk = (dir: string, at: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const type = TYPES[path.extname(e.name)];
      if (e.isDirectory()) walk(path.join(dir, e.name), `${at}${e.name}/`);
      else if (type) {
        parts.set(at + e.name, part(fs.readFileSync(path.join(dir, e.name)), type));
      }
    }
  };
  if (fs.existsSync(folder)) walk(folder, '');
  // The page carries the mark of all files together, so it notices when a browser shows an old one from its memory.
  const page = parts.get('page/index.html');
  if (page) { const body = Buffer.from(page.body.toString('utf8').replace('<head>', `<head>\n<meta name="nova-made" content="${madeOf(parts)}">`)); parts.set('page/index.html', part(body, page.type)); }
  return parts;
}

export async function playRoutes(fastify: FastifyInstance): Promise<void> {
  const parts = load(FOLDER), made = /name="nova-made" content="([\w-]+)"/.exec(parts.get('page/index.html')?.body.toString('utf8') ?? '')?.[1];
  if (!parts.has('page/index.html')) return; // a host's agent, which ships without it

  const held = Object.fromEntries([...parts].filter(([name]) => /\.(mjs|woff2)$/.test(name) || name === 'page/index.html').map(([name, p]) => [name === 'page/index.html' ? 'page/' : name, p.tag.slice(1, -1)]));

  // The address as it was asked for: this server ignores a slash at the end when it picks a route, but a browser does not
  // when it works out where "../machine.mjs" is.
  const answer = async (request: FastifyRequest, reply: FastifyReply) => {
    const asked = request.url.split('?')[0].slice('/play/'.length), closed = isPrivate(), device = closed ? deviceOf(request) : null;
    if (closed && !device && asked !== '' && asked !== 'page' && !asked.startsWith('fonts/')) { // somebody else, or a new device of the owner's
      const lock = asked === 'page/' ? parts.get('page/lock.html') : undefined; reply.status(401).headers({ 'cache-control': 'no-store', 'x-robots-tag': 'noindex' });
      return lock ? reply.headers({ 'content-type': lock.type, 'content-security-policy': ONLY_US, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' }).send(lock.body) : reply.send({ error: 'private' });
    }
    if (asked === '' || asked === 'page') return reply.redirect('/play/page/');
    // What a device keeps so that the page opens while this server sleeps (page/always.mjs): everything the page starts with, with its tags.
    if (asked === 'files/') return reply.header('cache-control', 'no-store').send({ made, files: held });
    // The page's first question: does its server offer a game? This one never does, and the tab does everything itself.
    if (asked === 'game/') {
      if (device) stillHere(request, reply, device); // here and not with the page, which a device may have from its own memory
      const mine = device && { private: { owner: device.owner, linked: linked() } };
      return reply.headers({ ...ALONE, 'cache-control': 'no-store' }).send({ direct: true, made, ...(CLIENT && (!closed || canLink()) && { drive: CLIENT }), ...mine });
    }
    const found = parts.get(asked === 'page/' ? 'page/index.html' : asked);
    if (!found) return reply.status(404).send({ error: 'not found' });
    // Always asked again, and almost always answered "you have it": a new version reaches everyone at once.
    reply.headers({ ...ALONE, 'cache-control': closed ? 'private, no-cache' : 'no-cache', etag: found.tag, 'content-type': found.type, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', vary: 'accept-encoding' });
    if (asked === 'page/always.mjs') reply.header('service-worker-allowed', '/play');
    if (found.type.startsWith('text/html')) reply.header('content-security-policy', ONLY_US);
    if (String(request.headers['if-none-match'] || '').replace(/W\//g, '').includes(found.tag)) return reply.status(304).send();
    if (found.packed !== found.body && /\bgzip\b/.test(String(request.headers['accept-encoding'] || ''))) return reply.header('content-encoding', 'gzip').send(found.packed);
    return reply.header('content-encoding', 'identity').send(found.body);
  };
  fastify.get('/play', answer);
  fastify.get('/play/*', answer);
}

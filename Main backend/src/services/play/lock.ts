import crypto from 'node:crypto';
import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { getGlobalConfig, setGlobalConfig } from '../../database';

// THE BROWSER VERSION FOR ITS OWNER ALONE. With NOVA_PLAY_OWNER set, /play and everything the page asks of this server is
// only for devices that the owner approved; anybody else gets a page that says so (page/lock.html) and nothing more. Without
// it, /play is open and a player brings their own copy, as before.
//
// NOVA_PLAY_OWNER is the SHA-256 of the owner's key, so the key itself is on no server. Who opens the page with the key is
// the owner; the owner gets one-time codes for their other devices. A device is remembered with a cookie that scripts can't
// read, and only a hash of it is kept here. There is room for a few devices, because it is meant for one person's own.

export const MOST_DEVICES = 5;
const COOKIE = '__Host-nova-device', KEPT = 'play.devices', STAYS_S = 400 * 86_400, DAY_MS = 86_400_000;
const CODE_MS = 10 * 60_000, TRIES = 10, LETTERS = '23456789ABCDEFGHJKMNPQRSTVWXYZ', CODE_LONG = 8;

export interface Device { id: string; hash: string; name: string; owner: boolean; added: number; seen: number }

const owner = (): string => process.env.NOVA_PLAY_OWNER?.trim().toLowerCase() ?? '';
/** Set to anything at all means closed: a mistake in it must not open the page. */
export const isPrivate = (): boolean => owner() !== '';
const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
const same = (a: string, b: string): boolean => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

function devices(): Device[] { try { const l = JSON.parse(getGlobalConfig(KEPT) ?? '[]'); return Array.isArray(l) ? l : []; } catch { return []; } }
const keep = (l: Device[]): void => setGlobalConfig(KEPT, JSON.stringify(l));

/** The device that asks, if it is an approved one. */
export function deviceOf(request: FastifyRequest): Device | null {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]{8})\\.([\\w-]{43})(?:;|$)`).exec(String(request.headers.cookie ?? ''));
  const d = m && devices().find((x) => x.id === m[1]); return d && same(d.hash, sha(m[2])) ? d : null;
}
const cookie = (value: string, lasts = STAYS_S): string => `${COOKIE}=${value}; Path=/; Max-Age=${lasts}; Secure; HttpOnly; SameSite=Lax`;

/** Once a day the page moves the cookie's end further away, so a device that is used stays approved. */
export function stillHere(request: FastifyRequest, reply: FastifyReply, d: Device): void {
  if (Date.now() - d.seen < DAY_MS) return;
  keep(devices().map((x) => (x.id === d.id ? { ...x, seen: Date.now() } : x)));
  const value = new RegExp(`${COOKIE}=([\\w.-]+)`).exec(String(request.headers.cookie))?.[1]; if (value) reply.header('set-cookie', cookie(value));
}

const NOT_YOURS = { ok: false, private: true, message: 'This device isn’t approved. Reload the page.' };
/** For every route of the page's own: other sites can't use an approved device's cookie, and others have none. */
export async function onlyMine(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!isPrivate()) return;
  const from = request.headers['sec-fetch-site'];
  if (!deviceOf(request) || (from !== undefined && from !== 'same-origin' && from !== 'none')) await reply.status(401).header('cache-control', 'no-store').send(NOT_YOURS);
}
export async function onlyOwner(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!isPrivate()) { await reply.status(404).send({ ok: false }); return; }
  await onlyMine(request, reply); if (reply.sent) return;
  if (!deviceOf(request)?.owner) await reply.status(403).send({ ok: false, message: 'Only your own computer can do this.' });
}

/** What a person would call the device, from what its browser says about itself. */
export function nameOf(agent: string): string {
  const on = /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Android/.test(agent) ? (/Mobile/.test(agent) ? 'Android phone' : 'Android tablet') : /Windows/.test(agent) ? 'Windows PC' : /CrOS/.test(agent) ? 'Chromebook' : /Macintosh/.test(agent) ? 'Mac' : /Linux/.test(agent) ? 'Linux PC' : 'Device';
  const by = /Edg\w*\//.test(agent) ? 'Edge' : /OPR\//.test(agent) ? 'Opera' : /Firefox\/|FxiOS/.test(agent) ? 'Firefox' : /Chrome\/|CriOS/.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : '';
  return by ? `${on}, ${by}` : on;
}

export async function lockRoutes(fastify: FastifyInstance): Promise<void> {
  const codes = new Map<string, number>(), came = new Map<string, number[]>(); // a code -> until when; who tried in vain, and when
  const tired = (who: string): boolean => { const now = Date.now(); for (const [k, l] of came) if (now - (l.at(-1) ?? 0) > CODE_MS) came.delete(k); return (came.get(who) ?? []).filter((t) => now - t < CODE_MS).length >= TRIES; };

  /** POST /nova/api/play/unlock { key } or { code } — approves the device that asks. */
  fastify.post('/nova/api/play/unlock', async (request, reply) => {
    reply.header('cache-control', 'no-store'); if (!isPrivate()) return reply.send({ ok: true });
    const from = request.headers['sec-fetch-site']; if (from !== undefined && from !== 'same-origin') return reply.status(403).send({ ok: false });
    if (tired(request.ip)) return reply.status(429).send({ ok: false, message: 'Too many tries in a short time. Wait ten minutes, then try again.' });
    const b = request.body as { key?: unknown; code?: unknown } | null, code = String(b?.code ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
    const mine = typeof b?.key === 'string' && b.key.length >= 32 && same(sha(b.key), owner());
    if (!mine && !((codes.get(code) ?? 0) > Date.now())) {
      came.set(request.ip, [...(came.get(request.ip) ?? []), Date.now()]);
      return reply.status(403).send({ ok: false, message: b?.key ? 'This link doesn’t work any more.' : 'That code doesn’t work. Get a new one on your computer.' });
    }
    let l = devices(); const here = deviceOf(request);
    if (here) { if (mine && !here.owner) keep(l.map((x) => (x.id === here.id ? { ...x, owner: true } : x))); return reply.send({ ok: true }); }
    // The owner always gets in: then the device that wasn't used for the longest time makes room.
    if (l.length >= MOST_DEVICES) { if (!mine) return reply.status(409).send({ ok: false, message: `You have ${MOST_DEVICES} devices already. Remove one on your computer first.` }); const oldest = l.reduce((a, x) => (x.seen < a.seen ? x : a)); l = l.filter((x) => x !== oldest); }
    if (!mine) codes.delete(code);
    const id = crypto.randomBytes(4).toString('hex'), secret = crypto.randomBytes(32).toString('base64url'), now = Date.now();
    keep([...l, { id, hash: sha(secret), name: nameOf(String(request.headers['user-agent'] ?? '')), owner: mine, added: now, seen: now }]);
    return reply.header('set-cookie', cookie(`${id}.${secret}`)).send({ ok: true });
  });

  await fastify.register(async (own) => {
    own.addHook('onRequest', onlyOwner);
    const list = (request: FastifyRequest) => { const me = deviceOf(request)?.id; return { ok: true, most: MOST_DEVICES, devices: devices().map(({ id, name, added, seen }) => ({ id, name, added, seen, here: id === me })) }; };
    own.get('/nova/api/play/devices', async (request, reply) => reply.header('cache-control', 'no-store').send(list(request)));

    /** POST /nova/api/play/devices/code — a code that approves one device. A new one replaces the last. */
    own.post('/nova/api/play/devices/code', async (_request, reply) => {
      if (devices().length >= MOST_DEVICES) return reply.status(409).send({ ok: false, message: `You have ${MOST_DEVICES} devices already. Remove one to add another.` });
      const code = Array.from({ length: CODE_LONG }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join(''); codes.clear(); codes.set(code, Date.now() + CODE_MS);
      return reply.header('cache-control', 'no-store').send({ ok: true, code, lasts: CODE_MS / 1000 });
    });

    /** POST /nova/api/play/devices/remove { id } — it gets nothing from then on. */
    own.post('/nova/api/play/devices/remove', async (request, reply) => {
      const id = String((request.body as { id?: unknown } | null)?.id ?? ''); if (id === deviceOf(request)?.id) return reply.status(400).send({ ok: false, message: 'This is the device you’re using.' });
      keep(devices().filter((x) => x.id !== id)); return reply.send(list(request));
    });
  });
}

import crypto from 'node:crypto';
import { isIP } from 'node:net';
import { FastifyInstance } from 'fastify';
import { onlyMine } from './lock';

// FROM THE PLAYER'S COMPUTER TO THEIR OWN PHONE. The browser version runs from the player's own copy of the game, and a
// phone has none. The computer sends the part a phone needs straight to it, over their own network. This is only where the
// two find each other: a short code for two small notes about how to connect. No part of the game comes through here, and
// both have to be on the same network, so it can't be used to hand the game to somebody else.
//
// Two devices that were connected once find each other again without a code, after a break or on another day: the computer
// also leaves a long random word (`bond`) that only the two of them know.

const LASTS_MS = 10 * 60_000, LARGEST = 16_000, MOST = 200, EACH = 12, GUESSES = 20;

const BOND = /^[0-9a-f]{32}$/, AGAIN = 200; // AGAIN: how often one address may look for a computer it knows, in ten minutes

interface Pair { offer: string; key: string; from: string; until: number; taken: boolean; answer: string | null; bond: string | null }

/** Whether two addresses are one home: the same IPv4 address, or the same IPv6 network. One of each kind can't be told. */
export function sameHome(a: string, b: string): boolean {
  const plain = (s: string) => s.replace(/^::ffff:(?=\d+\.)/i, '');
  const [x, y] = [plain(a), plain(b)], kind = isIP(x);
  if (kind === 0 || kind !== isIP(y)) return kind !== 0 && isIP(y) !== 0;
  if (kind === 4) return x === y;
  const net = (s: string) => { const [head, tail] = s.split('%')[0].split('::'), h = head ? head.split(':') : [], t = tail ? tail.split(':') : []; const all = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t]; return all.slice(0, 4).map((p) => parseInt(p, 16)).join(':'); };
  return net(x) === net(y);
}

export async function pairRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.addHook('onRequest', onlyMine);
  const pairs = new Map<string, Pair>(), came = new Map<string, number[]>();
  const sweep = () => { const now = Date.now(); for (const [c, p] of pairs) if (p.until < now) pairs.delete(c); for (const [k, l] of came) if (now - (l.at(-1) ?? 0) > LASTS_MS) came.delete(k); };
  const tooOften = (what: string, most: number): boolean => { const now = Date.now(), l = (came.get(what) ?? []).filter((t) => now - t < LASTS_MS); came.set(what, l); if (l.length >= most) return true; l.push(now); return false; };
  const note = (x: unknown): string | null => (typeof x === 'string' && x.length > 0 && x.length <= LARGEST && x.startsWith('v=0') ? x : null);
  const OLD = { ok: false, message: 'That code doesn’t work any more. Get a new one on your computer.' }, OFTEN = { ok: false, message: 'Too many tries in a short time. Wait ten minutes, then try again.' };

  /** POST /nova/api/play/pair { offer } — the computer starts. The key is only for asking whether the phone has answered. */
  fastify.post('/nova/api/play/pair', async (request, reply) => {
    sweep(); const offer = note((request.body as { offer?: unknown } | null)?.offer);
    if (!offer) return reply.status(400).send({ ok: false, message: 'Your browser didn’t say how to reach it. Reload the page and try again.' });
    const known = (request.body as { bond?: unknown }).bond, bond = typeof known === 'string' && BOND.test(known) ? known : null;
    if (bond) for (const [c, p] of pairs) if (p.bond === bond && p.from === request.ip) pairs.delete(c); // its older note is of no use any more
    if (tooOften(`offer ${request.ip}`, bond ? EACH * 5 : EACH)) return reply.status(429).send(OFTEN);
    if (pairs.size >= MOST) return reply.status(503).send({ ok: false, message: 'Nova is busy right now. Try again in a few minutes.' });
    let code = ''; do code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0'); while (pairs.has(code));
    const key = crypto.randomBytes(16).toString('hex'); pairs.set(code, { offer, key, from: request.ip, until: Date.now() + LASTS_MS, taken: false, answer: null, bond });
    return reply.header('cache-control', 'no-store').send({ ok: true, code, key, lasts: LASTS_MS / 1000 });
  });

  /** POST /nova/api/play/pair/take { code } or { bond } — the phone gets the computer's note, once. */
  fastify.post('/nova/api/play/pair/take', async (request, reply) => {
    sweep(); const b = request.body as { code?: unknown; bond?: unknown } | null, bond = typeof b?.bond === 'string' && BOND.test(b.bond) ? b.bond : null;
    const code = bond ? [...pairs].find(([, x]) => x.bond === bond && !x.taken)?.[0] ?? '' : String(b?.code ?? '').replace(/\D/g, ''), p = pairs.get(code);
    if (tooOften(`${bond ? 'again' : 'take'} ${request.ip}`, bond ? AGAIN : GUESSES)) return reply.status(429).send(OFTEN);
    if (!p || p.taken) return reply.status(404).send(OLD);
    if (!sameHome(p.from, request.ip)) return reply.status(403).send({ ok: false, message: 'Your phone and your computer need to be on the same Wi-Fi. Connect both to it, then try again.' });
    p.taken = true; return reply.header('cache-control', 'no-store').send({ ok: true, offer: p.offer, code });
  });

  /** POST /nova/api/play/pair/answer { code, answer } — and leaves its own. */
  fastify.post('/nova/api/play/pair/answer', async (request, reply) => {
    const b = request.body as { code?: unknown; answer?: unknown } | null, p = pairs.get(String(b?.code ?? '')), answer = note(b?.answer);
    if (!p || !p.taken || p.answer || p.until < Date.now() || !sameHome(p.from, request.ip)) return reply.status(404).send(OLD);
    if (!answer) return reply.status(400).send({ ok: false, message: 'Your browser didn’t say how to reach it. Reload the page and try again.' });
    p.answer = answer; return reply.send({ ok: true });
  });

  /** POST /nova/api/play/pair/wait { code, key } — the computer asks whether the phone is there. Once it is, both notes go. */
  fastify.post('/nova/api/play/pair/wait', async (request, reply) => {
    const b = request.body as { code?: unknown; key?: unknown } | null, code = String(b?.code ?? ''), p = pairs.get(code);
    if (!p || p.key !== b?.key || p.until < Date.now()) return reply.status(404).send(OLD);
    if (p.answer) pairs.delete(code);
    return reply.header('cache-control', 'no-store').send({ ok: true, answer: p.answer });
  });
}

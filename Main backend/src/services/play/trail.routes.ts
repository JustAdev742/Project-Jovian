import { FastifyInstance } from 'fastify';
import { getGlobalConfig, setGlobalConfig } from '../../database';
import { deviceOf, isPrivate, onlyMine, onlyOwner } from './lock';

// What an approved device did before its browser closed the tab (page/trail.mjs). A tab that uses too much memory is closed
// without a word, so the page sends the steps the next time it opens. The owner reads them; the newest few are kept.
const KEPT = 'play.trails', MOST = 24, LONGEST = 24_000;
export interface Trail { name: string; came: number; trail: unknown }
const trails = (): Trail[] => { try { const l = JSON.parse(getGlobalConfig(KEPT) ?? '[]'); return Array.isArray(l) ? l : []; } catch { return []; } };

export async function trailRoutes(fastify: FastifyInstance): Promise<void> {
  /** POST /nova/api/play/trail { what, at, facts, steps } */
  fastify.post('/nova/api/play/trail', { onRequest: onlyMine, bodyLimit: 64 * 1024 }, async (request, reply) => {
    const name = isPrivate() ? deviceOf(request)?.name : null; if (!name) return reply.status(404).send({ ok: false }); // an open page keeps nothing about its visitors
    const b = request.body as { what?: unknown; at?: unknown; facts?: unknown; steps?: unknown } | null; if (!b || typeof b !== 'object' || !Array.isArray(b.steps)) return reply.status(400).send({ ok: false });
    const trail = { what: String(b.what ?? '').slice(0, 80), at: Number(b.at) || 0, facts: b.facts ?? {}, steps: b.steps.slice(-200) }; if (JSON.stringify(trail).length > LONGEST) return reply.status(413).send({ ok: false });
    setGlobalConfig(KEPT, JSON.stringify([...trails(), { name, came: Date.now(), trail }].slice(-MOST))); return reply.send({ ok: true });
  });
  /** GET /nova/api/play/trails — for the owner's own computer. */
  fastify.get('/nova/api/play/trails', { onRequest: onlyOwner }, async (_request, reply) => reply.header('cache-control', 'no-store').send({ ok: true, trails: trails() }));
}

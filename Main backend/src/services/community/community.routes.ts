/**
 * The community layer over HTTP. Rules live in store.ts; this is who may ask for what.
 *
 *   GET  /nova/api/community                      everyone, and the same for everyone (lean.ts shares it)
 *   GET  /nova/api/community/me                   this player: may I vote, what did I pick, where am I going
 *   POST /nova/api/community/votes/:id/ballot     { optionId }
 *   POST /nova/api/community/events/:id/rsvp      { going }
 *   GET  /nova/api/admin/community                the page to run it from
 *   …/admin/community/…                           admin only, JSON only, every change recorded
 *
 * Nothing here lists who voted for what, except to an admin reviewing a vote. Results are published
 * once they are final: showing them during a vote tells a cheat how many more accounts they need.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireAuth } from '../../middleware/auth.middleware';
import { MODES_740 } from '../../version/playlists-740';
import { adminOk } from '../nova/diagnostics.routes';
import * as s from './store';
import { renderCommunityLogin, renderCommunityPage } from './admin.page';

const RECENT_MS = 14 * 86_400_000;
const mode = (name: string) => ({ mode: name, label: s.nameOf(s.modeOf(name)!) });

/** What everyone may see. A pure function of the data and the time. */
export function publicFeed(now = Date.now()) {
  const since = new Date(now - RECENT_MS).toISOString();
  const events = s.allEvents().filter((e) => e.status === 'live' || e.status === 'scheduled' || (e.status === 'ended' && e.endsAt! > since))
    .sort((a, b) => (a.startsAt! < b.startsAt! ? -1 : 1))
    .map((e) => ({
      id: e.id, title: e.title, summary: e.summary, body: e.body, status: e.status, startsAt: e.startsAt, endsAt: e.endsAt,
      modes: e.modes.map(mode), going: s.rsvpCount(e.id), players: e.status === 'scheduled' ? 0 : s.eventPlayers(e.id).players,
    }));
  const votes = s.allVotes().filter((v) => !['draft', 'cancelled'].includes(v.status) && v.closesAt > since).map((v) => {
    const done = v.status === 'applied';
    const counts = done ? s.tally(v.id) : null;
    return {
      id: v.id, title: v.title, description: v.description, kind: v.kind, opensAt: v.opensAt, closesAt: v.closesAt,
      // 'counting' covers the review and a tie: from a player's side both are "closed, not decided yet".
      status: done ? 'done' : v.status === 'open' ? 'open' : v.status === 'scheduled' ? 'upcoming' : 'counting',
      options: v.options.map((o) => ({ id: o.id, label: o.label, description: o.description, votes: counts ? counts[o.id] : null })),
      winner: done ? v.winner : null, featureHours: v.kind === 'mode' ? v.featureHours : null,
    };
  });
  const featured = s.featuredAt(now);
  return {
    announcements: s.currentAnnouncements('launcher', now).slice(0, 5).map((a) => ({ id: a.id, title: a.title, body: a.body, at: a.startsAt })),
    events, votes,
    modes: s.offeredModes(now).map((m) => ({ ...mode(m), until: featured.find((f) => f.mode === m)?.until ?? null })),
  };
}

export function myState(accountId: string) {
  const votes: Record<string, { eligible: boolean; reason: string; choice: string | null }> = {};
  for (const v of s.allVotes()) {
    if (v.status !== 'open' && !s.ballotOf(v.id, accountId)) continue;
    votes[v.id] = { ...s.eligibility(v, accountId), choice: s.ballotOf(v.id, accountId) };
  }
  return { votes, going: s.goingTo(accountId) };
}

/** Everything an admin page needs, in one answer. */
export function adminState(now = Date.now()) {
  return {
    now: new Date(now).toISOString(),
    events: s.allEvents().map((e) => ({ ...e, going: s.rsvpCount(e.id), ...s.eventPlayers(e.id) })),
    announcements: s.allAnnouncements(),
    votes: s.allVotes().map((v) => ({ ...v, counts: s.tally(v.id), electorate: s.electorateSize(v.id), wouldQualify: s.wouldQualify(v.minAccountDays, v.minPlayDays, now) })),
    rotation: s.allRotation(now), baseModes: s.baseModes(), offered: s.offeredModes(now), switches: s.hostSwitches(),
    hostable: MODES_740.filter((m) => !m.blocked).map((m) => ({ mode: m.name, label: s.nameOf(m), size: m.size, modifiers: m.modifiers })),
    audit: s.recentAudit(40),
  };
}

// A person changing their mind is fine; a script flipping a vote thousands of times is only writes.
const taps = new Map<string, number[]>();
function tooFast(accountId: string, now = Date.now()): boolean {
  const recent = (taps.get(accountId) || []).filter((t) => now - t < 60_000);
  recent.push(now);
  taps.set(accountId, recent.slice(-30));
  if (taps.size > 2000) taps.delete(taps.keys().next().value as string);
  return recent.length > 20;
}

type Handler = (request: FastifyRequest, reply: FastifyReply) => unknown;
/** Turn a CommunityError into its answer; anything else is a real fault and stays one. */
const answer = (fn: Handler): Handler => (request, reply) => {
  try {
    return reply.send(fn(request, reply) ?? { ok: true });
  } catch (e: any) {
    if (!(e instanceof s.CommunityError)) throw e;
    return reply.status(e.status).send({ ok: false, code: e.code, message: e.message });
  }
};
const player = (fn: (accountId: string, id: string, body: any) => unknown): Handler => answer((request) => {
  const accountId = (request as any).accountId as string;
  if (tooFast(accountId)) throw new s.CommunityError(429, 'slow-down', 'Too many changes at once. Wait a minute.');
  return fn(accountId, (request.params as any).id, request.body || {});
});

export async function communityRoutes(app: FastifyInstance): Promise<void> {
  app.get('/nova/api/community', async (_request, reply) => reply.send(publicFeed()));
  app.get('/nova/api/community/me', { preHandler: requireAuth }, async (request, reply) => reply.send(myState((request as any).accountId)));
  app.post('/nova/api/community/votes/:id/ballot', { preHandler: requireAuth }, async (request, reply) =>
    player((accountId, id, body) => ({ ok: true, ...s.castBallot(id, accountId, String(body.optionId || '')) }))(request, reply));
  app.post('/nova/api/community/events/:id/rsvp', { preHandler: requireAuth }, async (request, reply) =>
    player((accountId, id, body) => ({ ok: true, ...s.rsvp(id, accountId, body.going !== false) }))(request, reply));

  // ── admin ──────────────────────────────────────────────────────────────────────────────────────
  const refuse = (reply: FastifyReply) => reply.status(403).send({ ok: false, code: 'admin', message: 'Sign in as an admin first.' });
  /** A change. JSON only: a form on another site can post to us, but cannot send this content type. */
  const change = (url: string, action: string, fn: (id: string, body: any, sub: string) => unknown) => app.post(`/nova/api/admin/community${url}`, async (request, reply) => {
    if (!adminOk(request)) return refuse(reply);
    if (!/^application\/json\b/.test(String(request.headers['content-type'] || ''))) return reply.status(415).send({ ok: false, code: 'json', message: 'Send JSON.' });
    const p = request.params as any;
    return answer(() => {
      const body = { ...(request.body as any) };
      delete body.secret; // adminOk accepts it here; it must never reach the record of changes
      const out = fn(p.id || '', body, p.sub || '');
      s.audit('admin', p.sub ? `${action}:${p.sub}` : action, p.id || (out as any)?.id || '-', body);
      return { ok: true, result: out ?? null };
    })(request, reply);
  });

  app.get('/nova/api/admin/community', async (request, reply) => {
    const ok = adminOk(request);
    return reply.status(ok ? 200 : 403).header('content-type', 'text/html; charset=utf-8').header('cache-control', 'no-store')
      .send(ok ? renderCommunityPage(adminState()) : renderCommunityLogin());
  });
  // How many players a vote's rules would let in, while the admin is still choosing them.
  app.get('/nova/api/admin/community/qualify', async (request, reply) => {
    const q = request.query as any;
    const n = (v: unknown, max: number) => Math.min(max, Math.max(0, Math.trunc(Number(v)) || 0));
    return adminOk(request) ? reply.send({ count: s.wouldQualify(n(q.days, 365), n(q.played, 60)) }) : refuse(reply);
  });
  app.get('/nova/api/admin/community/state', async (request, reply) => (adminOk(request) ? reply.send(adminState()) : refuse(reply)));
  app.get('/nova/api/admin/community/votes/:id/ballots', async (request, reply) => (adminOk(request)
    ? answer(() => ({ ballots: s.reviewBallots((request.params as any).id) }))(request, reply) : refuse(reply)));

  change('/events', 'event', (_id, b) => s.saveEvent(b));
  change('/events/:id', 'event', (id, b) => s.saveEvent(b, Date.now(), id));
  change('/events/:id/:sub', 'event', (id, _b, sub) => s.eventAction(id, sub));
  change('/announcements', 'announcement', (_id, b) => s.saveAnnouncement(b));
  change('/announcements/:id', 'announcement', (id, b) => s.saveAnnouncement(b, Date.now(), id));
  change('/announcements/:id/delete', 'announcement:delete', (id) => s.deleteAnnouncement(id));
  change('/votes', 'vote', (_id, b) => s.saveVote(b));
  change('/votes/:id', 'vote', (id, b) => s.saveVote(b, Date.now(), id));
  change('/votes/:id/void', 'vote:void', (id, b) => s.voidBallot(id, String(b.accountId || ''), b.reason));
  change('/votes/:id/:sub', 'vote', (id, b, sub) => s.voteAction(id, sub, b));
  change('/modes', 'modes', (_id, b) => s.setBaseModes(b.modes));
  change('/feature', 'feature', (_id, b) => s.featureMode(b));
  change('/feature/:id/end', 'feature:end', (id) => s.endFeature(id));
  change('/switches', 'switches', (_id, b) => s.setHostSwitches(b));
}

/**
 * Run the clock: now (to catch up on whatever fell due while the server slept), then every 15 s.
 * Only the server everyone shares does this; a player's own copy has nothing to schedule.
 */
export function startCommunityClock(): NodeJS.Timeout {
  const run = () => { try { for (const d of s.tick()) console.log(`[Community] ${d}`); } catch (e: any) { console.error(`[Community] clock: ${e?.message || e}`); } };
  s.forgetOldPlayDays();
  run();
  const t = setInterval(run, 15_000);
  t.unref();
  return t;
}

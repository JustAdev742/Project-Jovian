/**
 * Parties for versions that keep them on the server instead of in chat: from 14.60 there is no other kind, and from 8.30
 * the client can use them (docs/research/06 §3.2). 7.40 and 1.10 never ask for any of this; their parties are in
 * xmpp.server.ts.
 *
 * Every change is told to each member over chat, which is how the others see it. The answers and messages have the shape
 * Project Reload's server uses (routes/party.js, BSD-3-Clause, Copyright (c) 2024-2026, Project Reload); the rules about
 * who may do what are Nova's. No client that uses it has run on Nova yet.
 *
 * Kept in memory: a restart ends all parties, the client is told its party is gone and makes a new one.
 */
import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireAuth } from '../../middleware/auth.middleware';
import { sendEpicError } from '../../utils/error-handler';
import { getFriends } from '../../database';
import { generateUUID } from '../../utils/uuid';
import { Clients, sendServiceMessage } from '../xmpp/xmpp.server';

interface Member { account_id: string; meta: Record<string, string>; connections: any[]; revision: number; updated_at: string; joined_at: string; role: 'CAPTAIN' | 'MEMBER' }
interface Invite { party_id: string; sent_by: string; sent_to: string; meta: any; sent_at: string; updated_at: string; expires_at: string; status: 'SENT' }
interface Party {
  id: string; created_at: string; updated_at: string; config: any; members: Member[]; applicants: any[];
  meta: Record<string, string>; invites: Invite[]; revision: number; intentions: any[];
}
interface Ping { sent_by: string; sent_to: string; sent_at: string; expires_at: string; meta: any }

const parties = new Map<string, Party>();
let pings: Ping[] = [];
/** Member → when they last had a chat connection, or did something here. */
const seen = new Map<string, number>();

const HOUR_MS = 3600_000;
const GONE_MS = 2 * 60_000;
const NOTE = 'com.epicgames.social.party.notification.v0.';
const DN = 'urn:epic:member:dn_s';

const now = () => new Date().toISOString();
const inAnHour = () => new Date(Date.now() + HOUR_MS).toISOString();
const alive = (x: { expires_at: string }) => Date.parse(x.expires_at) > Date.now();
const partiesOf = (accountId: string) => [...parties.values()].filter((p) => p.members.some((m) => m.account_id === accountId));
const memberOf = (p: Party, accountId: string) => p.members.find((m) => m.account_id === accountId);
const captainOf = (p: Party) => p.members.find((m) => m.role === 'CAPTAIN') ?? p.members[0];
const nameOf = (p: Party, accountId: string) => memberOf(p, accountId)?.meta[DN] ?? '';
/** Only what is really text: these come from a player and go to other players' games. */
const texts = (o: any): Record<string, string> => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).filter(([k, v]) => typeof v === 'string' && k !== '__proto__')) as Record<string, string>;
const names = (a: any): string[] => (Array.isArray(a) ? a : Object.keys(a && typeof a === 'object' ? a : {})).map(String);

function tell(p: Party, type: string, body: Record<string, unknown>): void {
  for (const m of p.members) sendServiceMessage(m.account_id, { ...body, party_id: p.id, ns: 'Fortnite', sent: now(), type: NOTE + type });
}

function tellChanged(p: Party, updated: Record<string, string>, removed: string[]): void {
  tell(p, 'PARTY_UPDATED', {
    captain_id: captainOf(p)?.account_id ?? '', created_at: p.created_at, updated_at: p.updated_at,
    invite_ttl_seconds: p.config.invite_ttl, max_number_of_members: p.config.max_size, party_privacy_type: p.config.joinability,
    party_state_overriden: {}, party_state_removed: removed, party_state_updated: updated,
    party_sub_type: p.meta['urn:epic:cfg:party-type-id_s'], party_type: 'DEFAULT', revision: p.revision,
  });
}

/** Who sits in which squad slot is a text the leader's game wrote; the server keeps it right as people come and go. */
function seats(p: Party, change: (list: { memberId: string; absoluteMemberIdx: number }[]) => void): Record<string, string> {
  const key = p.meta['Default:RawSquadAssignments_j'] ? 'Default:RawSquadAssignments_j' : 'RawSquadAssignments_j';
  try {
    const value = JSON.parse(p.meta[key]);
    if (!Array.isArray(value.RawSquadAssignments)) return {};
    change(value.RawSquadAssignments);
    p.meta[key] = JSON.stringify(value);
    return { [key]: p.meta[key] };
  } catch { return {}; } // the leader's game has not written one
}

function takeOut(p: Party, accountId: string, type: 'MEMBER_LEFT' | 'MEMBER_KICKED' | 'MEMBER_EXPIRED'): void {
  tell(p, type, { account_id: accountId, member_state_update: {}, revision: p.revision });
  p.members = p.members.filter((m) => m.account_id !== accountId);
  p.updated_at = now();
  if (!p.members.length) { parties.delete(p.id); return; }
  if (!p.members.some((m) => m.role === 'CAPTAIN')) {
    p.members[0].role = 'CAPTAIN';
    tell(p, 'MEMBER_NEW_CAPTAIN', { account_id: p.members[0].account_id, member_state_update: {}, revision: p.revision });
  }
  const updated = seats(p, (list) => {
    const at = list.findIndex((s) => s.memberId === accountId);
    if (at >= 0) list.splice(at, 1);
  });
  p.revision++;
  tellChanged(p, updated, []);
}

function newMember(accountId: string, info: any, role: Member['role']): Member {
  const at = now();
  const c = info?.connection ?? {};
  return {
    account_id: accountId, meta: texts(info?.meta), revision: 0, updated_at: at, joined_at: at, role,
    connections: [{ id: String(c.id ?? ''), connected_at: at, updated_at: at, yield_leadership: c.yield_leadership === true, meta: texts(c.meta) }],
  };
}

/** An open party takes anyone; any other needs an invite, a ping, or a friend inside. */
function mayJoin(p: Party, accountId: string): boolean {
  if (p.config.joinability === 'OPEN') return true;
  if (p.invites.some((i) => i.sent_to === accountId && alive(i))) return true;
  if (pings.some((x) => x.sent_to === accountId && alive(x) && memberOf(p, x.sent_by))) return true;
  const friends = new Set(getFriends(accountId).filter((f) => f.status === 'accepted').map((f) => f.friend_id));
  return p.members.some((m) => friends.has(m.account_id));
}

function join(p: Party, accountId: string, info: any, reply: FastifyReply) {
  const joined = { status: 'JOINED', party_id: p.id };
  if (memberOf(p, accountId)) return reply.send(joined);
  if (!mayJoin(p, accountId)) return sendEpicError(reply, 403, 'errors.com.epicgames.social.party.party_join_forbidden', 'This party is private.');
  if (p.members.length >= p.config.max_size) return sendEpicError(reply, 400, 'errors.com.epicgames.social.party.party_is_full', 'This party is full.');
  for (const old of partiesOf(accountId)) takeOut(old, accountId, 'MEMBER_LEFT');
  const member = newMember(accountId, info, 'MEMBER');
  p.members.push(member);
  p.invites = p.invites.filter((i) => i.sent_to !== accountId);
  pings = pings.filter((x) => !(x.sent_to === accountId && memberOf(p, x.sent_by)));
  p.updated_at = now();
  const updated = seats(p, (list) => {
    let free = 0;
    while (list.some((s) => s.absoluteMemberIdx === free)) free++;
    list.push({ memberId: accountId, absoluteMemberIdx: free });
  });
  p.revision++;
  reply.send(joined);
  tell(p, 'MEMBER_JOINED', {
    account_id: accountId, account_dn: member.connections[0].meta[DN] ?? member.meta[DN] ?? '', connection: member.connections[0],
    joined_at: member.joined_at, updated_at: member.updated_at, member_state_updated: member.meta, revision: 0,
  });
  tellChanged(p, updated, []);
}

function ping(from: string, to: string, meta: any, name: string, version: string): Ping {
  pings = pings.filter((x) => alive(x) && !(x.sent_by === from && x.sent_to === to)).slice(-2000);
  const p: Ping = { sent_by: from, sent_to: to, sent_at: now(), expires_at: inAnHour(), meta: texts(meta) };
  pings.push(p);
  sendServiceMessage(to, { expires: p.expires_at, meta: p.meta, ns: 'Fortnite', pinger_dn: name, pinger_id: from, sent: p.sent_at, version, type: `${NOTE}PING` });
  return p;
}

const refuse = (reply: FastifyReply, why: string) => sendEpicError(reply, 403, 'errors.com.epicgames.social.party.unauthorized', why);
const noParty = (reply: FastifyReply) => sendEpicError(reply, 404, 'errors.com.epicgames.social.party.party_not_found', 'This party does not exist.', 51002);

/** Members who closed the game without leaving. Runs once a minute. */
export function dropTheGone(at = Date.now()): void {
  const connected = new Set(Clients.filter((c) => c.authenticated).map((c) => c.accountId));
  for (const p of [...parties.values()]) {
    for (const m of [...p.members]) {
      if (connected.has(m.account_id)) seen.set(m.account_id, at);
      else if (at - (seen.get(m.account_id) ?? 0) > GONE_MS) takeOut(p, m.account_id, 'MEMBER_EXPIRED');
    }
    p.invites = p.invites.filter(alive);
  }
  pings = pings.filter(alive);
  for (const [id, t] of seen) if (at - t > HOUR_MS) seen.delete(id);
}
setInterval(dropTheGone, 60_000).unref?.();

export async function partyRoutes(fastify: FastifyInstance): Promise<void> {
  const auth = { preHandler: requireAuth };
  const base = '/party/api/v1/Fortnite';
  const me = (r: FastifyRequest): string => { const id = String((r as any).accountId); seen.set(id, Date.now()); return id; };
  const params = (r: FastifyRequest) => r.params as { partyId: string; accountId: string; pingerId: string };
  const version = (r: FastifyRequest) => String((r as any).gameVersion?.id ?? '');

  fastify.get(`${base}/user/:accountId`, auth, async (request, reply) => {
    const id = me(request);
    if (id !== params(request).accountId) return refuse(reply, 'These are somebody else’s parties.');
    return {
      current: partiesOf(id), pending: [],
      invites: [...parties.values()].flatMap((p) => p.invites).filter((i) => i.sent_to === id && alive(i)),
      pings: pings.filter((x) => x.sent_to === id && alive(x)),
    };
  });
  fastify.get(`${base}/user/:accountId/notifications/undelivered/count`, auth, async (request) => {
    const id = me(request);
    return {
      pings: pings.filter((x) => x.sent_to === id && alive(x)).length,
      invites: [...parties.values()].flatMap((p) => p.invites).filter((i) => i.sent_to === id && alive(i)).length,
    };
  });

  fastify.post(`${base}/parties`, auth, async (request, reply) => {
    const id = me(request);
    const body = (request.body ?? {}) as any;
    if (parties.size >= 5000) return sendEpicError(reply, 503, 'errors.com.epicgames.common.server_error', 'Too many parties.');
    for (const old of partiesOf(id)) takeOut(old, id, 'MEMBER_LEFT');
    const at = now();
    const asked = body.config && typeof body.config === 'object' ? body.config : {};
    const p: Party = {
      id: generateUUID().replace(/-/g, ''), created_at: at, updated_at: at,
      config: {
        type: 'DEFAULT', joinability: 'OPEN', discoverability: 'ALL', sub_type: 'default', invite_ttl: 14400,
        join_confirmation: false, intention_ttl: 60, ...asked, max_size: Math.min(16, Math.max(1, Number(asked.max_size) || 16)),
      },
      members: [newMember(id, body.join_info, 'CAPTAIN')], applicants: [], meta: texts(body.meta), invites: [], revision: 0, intentions: [],
    };
    parties.set(p.id, p);
    return p;
  });

  fastify.get(`${base}/parties/:partyId`, auth, async (request, reply) => {
    const p = parties.get(params(request).partyId);
    if (!p) return noParty(reply);
    const id = me(request);
    return memberOf(p, id) || mayJoin(p, id) ? p : refuse(reply, 'This party is private.');
  });

  fastify.patch(`${base}/parties/:partyId`, auth, async (request, reply) => {
    const p = parties.get(params(request).partyId);
    if (!p) return noParty(reply);
    if (memberOf(p, me(request))?.role !== 'CAPTAIN') return refuse(reply, 'Only the party leader can change the party.');
    const body = (request.body ?? {}) as any;
    if (body.config && typeof body.config === 'object') p.config = { ...p.config, ...body.config, max_size: Math.min(16, Math.max(1, Number(body.config.max_size) || p.config.max_size)) };
    const updated = texts(body.meta?.update);
    const removed = names(body.meta?.delete);
    for (const k of removed) delete p.meta[k];
    Object.assign(p.meta, updated);
    p.revision = Number.isInteger(body.revision) ? body.revision : p.revision + 1;
    p.updated_at = now();
    reply.status(204).send();
    tellChanged(p, updated, removed);
  });

  fastify.patch(`${base}/parties/:partyId/members/:accountId/meta`, auth, async (request, reply) => {
    const p = parties.get(params(request).partyId);
    if (!p) return noParty(reply);
    const id = me(request);
    const m = memberOf(p, id);
    if (!m || id !== params(request).accountId) return refuse(reply, 'You can only change yourself.');
    const body = (request.body ?? {}) as any;
    const updated = texts(body.update);
    const removed = names(body.delete);
    for (const k of removed) delete m.meta[k];
    Object.assign(m.meta, updated);
    m.revision = Number.isInteger(body.revision) ? body.revision : m.revision + 1;
    m.updated_at = p.updated_at = now();
    reply.status(204).send();
    tell(p, 'MEMBER_STATE_UPDATED', {
      account_id: id, account_dn: m.meta[DN] ?? '', member_state_updated: updated, member_state_removed: removed, member_state_overridden: {},
      updated_at: m.updated_at, revision: m.revision,
    });
  });

  fastify.post(`${base}/parties/:partyId/members/:accountId/join`, auth, async (request, reply) => {
    const p = parties.get(params(request).partyId);
    if (!p) return noParty(reply);
    const id = me(request);
    if (id !== params(request).accountId) return refuse(reply, 'You can only join as yourself.');
    return join(p, id, request.body, reply);
  });

  fastify.delete(`${base}/parties/:partyId/members/:accountId`, auth, async (request, reply) => {
    const p = parties.get(params(request).partyId);
    if (!p) return noParty(reply);
    const id = me(request);
    const { accountId } = params(request);
    if (id !== accountId && memberOf(p, id)?.role !== 'CAPTAIN') return refuse(reply, 'Only the party leader can remove someone.');
    reply.status(204).send();
    if (memberOf(p, accountId)) takeOut(p, accountId, id === accountId ? 'MEMBER_LEFT' : 'MEMBER_KICKED');
  });

  fastify.post(`${base}/parties/:partyId/members/:accountId/promote`, auth, async (request, reply) => {
    const p = parties.get(params(request).partyId);
    if (!p) return noParty(reply);
    const captain = memberOf(p, me(request));
    const next = memberOf(p, params(request).accountId);
    if (captain?.role !== 'CAPTAIN' || !next) return refuse(reply, 'Only the party leader can choose the next leader, from the party.');
    captain.role = 'MEMBER';
    next.role = 'CAPTAIN';
    p.updated_at = now();
    reply.status(204).send();
    tell(p, 'MEMBER_NEW_CAPTAIN', { account_id: next.account_id, member_state_update: {}, revision: p.revision });
  });

  fastify.post(`${base}/parties/:partyId/invites/:accountId`, auth, async (request, reply) => {
    const p = parties.get(params(request).partyId);
    if (!p) return noParty(reply);
    const id = me(request);
    if (!memberOf(p, id)) return refuse(reply, 'You are not in this party.');
    const to = params(request).accountId;
    const at = now();
    const invite: Invite = { party_id: p.id, sent_by: id, sent_to: to, meta: texts(request.body), sent_at: at, updated_at: at, expires_at: inAnHour(), status: 'SENT' };
    p.invites = p.invites.filter((i) => alive(i) && !(i.sent_to === to && i.sent_by === id)).slice(-100);
    p.invites.push(invite);
    reply.status(204).send();
    const friends = new Set(getFriends(to).filter((f) => f.status === 'accepted').map((f) => f.friend_id));
    sendServiceMessage(to, {
      expires: invite.expires_at, meta: invite.meta, ns: 'Fortnite', party_id: p.id, inviter_dn: nameOf(p, id), inviter_id: id, invitee_id: to,
      members_count: p.members.length, friends_ids: p.members.map((m) => m.account_id).filter((m) => friends.has(m)),
      sent_at: at, updated_at: at, sent: at, type: `${NOTE}INITIAL_INVITE`,
    });
    if ((request.query as any)?.sendPing === 'true') ping(id, to, request.body, nameOf(p, id), version(request));
  });

  const decline = async (request: FastifyRequest, reply: FastifyReply) => {
    const p = parties.get(params(request).partyId);
    if (!p) return noParty(reply);
    const id = me(request);
    if (id !== params(request).accountId) return refuse(reply, 'This invite is not yours.');
    const mine = p.invites.filter((i) => i.sent_to === id);
    p.invites = p.invites.filter((i) => i.sent_to !== id);
    reply.status(204).send();
    for (const i of mine) sendServiceMessage(i.sent_by, {
      expires: i.expires_at, meta: i.meta, ns: 'Fortnite', party_id: p.id, inviter_dn: nameOf(p, i.sent_by), inviter_id: i.sent_by, invitee_id: id,
      sent_at: i.sent_at, updated_at: now(), sent: now(), type: `${NOTE}INVITE_DECLINED`,
    });
  };
  fastify.post(`${base}/parties/:partyId/invites/:accountId/decline`, auth, decline);
  fastify.post(`${base}/parties/:partyId/invites/:accountId/:inviteId/decline`, auth, decline);

  // A ping is "come and join me", without naming a party: whoever gets it asks where the sender is now.
  fastify.post(`${base}/user/:accountId/pings/:pingerId`, auth, async (request, reply) => {
    const id = me(request);
    const { accountId, pingerId } = params(request);
    if (id !== pingerId) return refuse(reply, 'You can only ping as yourself.');
    const mine = partiesOf(id)[0];
    return ping(id, accountId, (request.body as any)?.meta, (request as any).displayName ?? (mine ? nameOf(mine, id) : ''), version(request));
  });
  fastify.delete(`${base}/user/:accountId/pings/:pingerId`, auth, async (request, reply) => {
    const id = me(request);
    const { accountId, pingerId } = params(request);
    if (id !== accountId && id !== pingerId) return refuse(reply, 'This ping is not yours.');
    pings = pings.filter((x) => !(x.sent_to === accountId && x.sent_by === pingerId));
    return reply.status(204).send();
  });
  fastify.get(`${base}/user/:accountId/pings/:pingerId/parties`, auth, async (request, reply) => {
    const id = me(request);
    if (id !== params(request).accountId) return refuse(reply, 'This ping is not yours.');
    return partiesOf(params(request).pingerId).filter((p) => mayJoin(p, id));
  });
  fastify.post(`${base}/user/:accountId/pings/:pingerId/join`, auth, async (request, reply) => {
    const id = me(request);
    if (id !== params(request).accountId) return refuse(reply, 'You can only join as yourself.');
    const p = partiesOf(params(request).pingerId)[0];
    return p ? join(p, id, request.body, reply) : noParty(reply);
  });
}

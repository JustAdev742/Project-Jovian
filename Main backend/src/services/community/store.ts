/**
 * The community layer: announcements, events, votes, and what is featured because of them.
 *
 * Design: docs/research/05-events-and-community.md, Part C. What changed since it was written:
 *
 *   THE SERVER SLEEPS. Nothing here may depend on being awake at a given moment. Every transition is
 *   "should have happened by now", applied by tick(now), which also runs once at start. A vote that
 *   closed while everyone was asleep closes, is counted and applied when the server wakes, with the
 *   times it was given, not the time it woke. tick() is idempotent, so running it twice changes nothing.
 *
 *   ANYONE CAN MAKE AN ACCOUNT, and every player arrives from the same address, so "one vote per
 *   account" says little about people. Who may vote is therefore fixed at the moment a vote opens:
 *   registered accounts of a minimum age that have actually queued for matches on enough days. The
 *   play days come from authenticated matchmaking tickets, never from anything a host reports.
 *
 * Times are ISO-8601 UTC text, compared as text, which is why every one of them goes through iso().
 */
import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { rawDatabase } from '../../database';
import { MODES_740, type Mode740 } from '../../version/playlists-740';

export const SOLO = 'Playlist_DefaultSolo';
const MODE_BY_NAME = new Map(MODES_740.map((m) => [m.name.toLowerCase(), m]));
export const modeOf = (name: string): Mode740 | undefined => MODE_BY_NAME.get(String(name || '').toLowerCase());

export const SURFACES = ['launcher', 'news', 'urgent', 'login', 'matchmaking'] as const;
export type Surface = typeof SURFACES[number];

export interface Announcement { id: string; title: string; body: string; surfaces: Surface[]; priority: number; startsAt: string; endsAt: string | null }
export interface CommunityEvent {
  id: string; title: string; summary: string; body: string; modes: string[];
  status: 'draft' | 'scheduled' | 'live' | 'ended' | 'cancelled'; startsAt: string | null; endsAt: string | null; rev: number;
}
export interface VoteOption { id: string; label: string; description: string; mode: string | null }
export interface Vote {
  id: string; title: string; description: string; kind: 'mode' | 'poll';
  status: 'draft' | 'scheduled' | 'open' | 'closed' | 'needs_decision' | 'applied' | 'cancelled';
  opensAt: string; closesAt: string; minAccountDays: number; minPlayDays: number;
  featureHours: number; applyDelayMinutes: number; winner: string | null; rev: number; options: VoteOption[];
}
export interface Featured { mode: string; label: string; until: string; source: string }

/** A request that cannot be carried out, in words fit to show the person who made it. */
export class CommunityError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
const bad = (message: string) => new CommunityError(400, 'invalid', message);

let ready: Database.Database | null = null;
/** The tables are made on first use, so any route or test that touches this finds them. */
const db = (): Database.Database => {
  const d = rawDatabase();
  if (d !== ready) { ready = d; createTables(d); }
  return d;
};
const newId = (prefix: string) => `${prefix}_${crypto.randomBytes(8).toString('hex')}`;

export function iso(value: unknown, what = 'time'): string {
  const t = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(String(value));
  if (!Number.isFinite(t)) throw bad(`That ${what} is not a date.`);
  return new Date(t).toISOString();
}
const plus = (at: string, ms: number) => new Date(Date.parse(at) + ms).toISOString();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function createTables(d: Database.Database): void {
  d.exec(`
    CREATE TABLE IF NOT EXISTS community_events (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
      modes TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'draft', starts_at TEXT, ends_at TEXT,
      created_at TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS community_announcements (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, surfaces TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 0,
      starts_at TEXT NOT NULL, ends_at TEXT, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS community_votes (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft',
      opens_at TEXT NOT NULL, closes_at TEXT NOT NULL, min_account_days INTEGER NOT NULL, min_play_days INTEGER NOT NULL,
      feature_hours INTEGER NOT NULL, apply_delay_minutes INTEGER NOT NULL, winner TEXT, applied_at TEXT, created_at TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS vote_options (
      id TEXT PRIMARY KEY, vote_id TEXT NOT NULL, label TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', mode TEXT, sort INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS vote_electorate (vote_id TEXT NOT NULL, account_id TEXT NOT NULL, PRIMARY KEY (vote_id, account_id));
    CREATE TABLE IF NOT EXISTS vote_ballots (
      vote_id TEXT NOT NULL, account_id TEXT NOT NULL, option_id TEXT NOT NULL, voided TEXT, cast_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY (vote_id, account_id)
    );
    CREATE TABLE IF NOT EXISTS rotation_overrides (
      id TEXT PRIMARY KEY, mode TEXT NOT NULL, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, source TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS event_rsvps (event_id TEXT NOT NULL, account_id TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (event_id, account_id));
    CREATE TABLE IF NOT EXISTS event_players (event_id TEXT NOT NULL, account_id TEXT NOT NULL, tickets INTEGER NOT NULL DEFAULT 1, first_at TEXT NOT NULL, PRIMARY KEY (event_id, account_id));
    CREATE TABLE IF NOT EXISTS play_days (account_id TEXT NOT NULL, day TEXT NOT NULL, tickets INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (account_id, day));
    CREATE TABLE IF NOT EXISTS admin_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL, detail TEXT);
  `);
}

/** Make the tables now. Called before saved data is restored, which needs them to exist. */
export function initCommunity(): void { db(); }

export function audit(actor: string, action: string, target: string, detail?: unknown): void {
  db().prepare('INSERT INTO admin_audit (at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)')
    .run(new Date().toISOString(), actor, action, target, detail === undefined ? null : JSON.stringify(detail));
}
export const recentAudit = (n = 50): any[] => db().prepare('SELECT at, actor, action, target, detail FROM admin_audit ORDER BY id DESC LIMIT ?').all(n);

// ── small settings, kept in the existing key/value table ─────────────────────────────────────────

function setting<T>(key: string, fallback: T): T {
  const r = db().prepare('SELECT value FROM global_config WHERE key = ?').get(`community.${key}`) as { value: string } | undefined;
  try { return r ? JSON.parse(r.value) : fallback; } catch { return fallback; }
}
function saveSetting(key: string, value: unknown): void {
  db().prepare("INSERT OR REPLACE INTO global_config (key, value, updated_at) VALUES (?, ?, datetime('now'))").run(`community.${key}`, JSON.stringify(value));
}

/**
 * Switches for game-server behaviour that has not been proven in a played match. The coordinator hands
 * them to each host as it starts a server, so one can be turned off for everyone in seconds.
 */
export interface HostSwitches { teams: boolean; teamEnd: boolean }
export const hostSwitches = (): HostSwitches => ({ teams: false, teamEnd: false, ...setting<Partial<HostSwitches>>('host', {}) });
export function setHostSwitches(next: Partial<HostSwitches>): HostSwitches {
  const merged = { ...hostSwitches(), ...Object.fromEntries(Object.entries(next).filter(([k, v]) => ['teams', 'teamEnd'].includes(k) && typeof v === 'boolean')) } as HostSwitches;
  saveSetting('host', merged);
  return merged;
}

/** Modes always on offer. Solo cannot be removed: it is what everything falls back to. */
export const baseModes = (): string[] => [...new Set([SOLO, ...setting<string[]>('baseModes', [])])].filter((m) => modeOf(m) && !modeOf(m)!.blocked);
export function setBaseModes(modes: unknown): string[] {
  if (!Array.isArray(modes)) throw bad('Send a list of modes.');
  saveSetting('baseModes', modes.map((m) => hostable(String(m)).name).filter((m) => m !== SOLO));
  return baseModes();
}

/** The mode, or a reason it cannot be offered. */
export function hostable(name: string): Mode740 {
  const m = modeOf(name);
  if (!m) throw bad(`${name || 'That mode'} is not a 7.40 mode.`);
  if (m.blocked) throw bad(`${m.label} can’t be hosted yet: ${m.blocked}.`);
  return m;
}

// ── shared checks ────────────────────────────────────────────────────────────────────────────────

function text(v: unknown, what: string, max: number, required = true): string {
  const s = typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim() : '';
  if (!s && required) throw bad(`${what} is required.`);
  if (s.length > max) throw bad(`${what} is too long (${s.length} of ${max} characters).`);
  return s;
}
function whole(v: unknown, what: string, min: number, max: number, fallback: number): number {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${what} must be a whole number from ${min} to ${max}.`);
  return n;
}
function checkRev(have: number, sent: unknown): void {
  if (sent !== undefined && Number(sent) !== have) throw new CommunityError(409, 'changed', 'Someone else changed this. Reload and try again.');
}

// ── announcements ────────────────────────────────────────────────────────────────────────────────

const toAnnouncement = (r: any): Announcement => ({ id: r.id, title: r.title, body: r.body, surfaces: JSON.parse(r.surfaces), priority: r.priority, startsAt: r.starts_at, endsAt: r.ends_at });

export function saveAnnouncement(input: any, now = Date.now(), id?: string): Announcement {
  const old = id ? announcement(id) : null;
  if (id && !old) throw new CommunityError(404, 'missing', 'That announcement no longer exists.');
  const m = { ...old, ...input };
  const surfaces = [...new Set(Array.isArray(m.surfaces) ? m.surfaces : ['launcher', 'news'])] as Surface[];
  if (surfaces.length === 0 || surfaces.some((s) => !SURFACES.includes(s))) throw bad('Choose where it should appear.');
  const a: Announcement = {
    id: old?.id ?? newId('ann'), title: text(m.title, 'A title', 80), body: text(m.body, 'A message', 600), surfaces,
    priority: whole(m.priority, 'Priority', 0, 10, 0), startsAt: iso(m.startsAt || now, 'start time'), endsAt: m.endsAt ? iso(m.endsAt, 'end time') : null,
  };
  if (a.endsAt && a.endsAt <= a.startsAt) throw bad('It has to end after it starts.');
  db().prepare(`INSERT INTO community_announcements (id, title, body, surfaces, priority, starts_at, ends_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET title = excluded.title, body = excluded.body, surfaces = excluded.surfaces, priority = excluded.priority, starts_at = excluded.starts_at, ends_at = excluded.ends_at`)
    .run(a.id, a.title, a.body, JSON.stringify(a.surfaces), a.priority, a.startsAt, a.endsAt, iso(now));
  return a;
}
export function announcement(id: string): Announcement | null {
  const r = db().prepare('SELECT * FROM community_announcements WHERE id = ?').get(id);
  return r ? toAnnouncement(r) : null;
}
export const allAnnouncements = (): Announcement[] => db().prepare('SELECT * FROM community_announcements ORDER BY starts_at DESC').all().map(toAnnouncement);
export function deleteAnnouncement(id: string): void {
  if (!db().prepare('DELETE FROM community_announcements WHERE id = ?').run(id).changes) throw new CommunityError(404, 'missing', 'That announcement no longer exists.');
}
export function currentAnnouncements(surface: Surface, now = Date.now()): Announcement[] {
  const t = iso(now);
  return db().prepare('SELECT * FROM community_announcements WHERE starts_at <= ? AND (ends_at IS NULL OR ends_at > ?) ORDER BY priority DESC, starts_at DESC').all(t, t)
    .map(toAnnouncement).filter((a) => a.surfaces.includes(surface));
}

// ── events ───────────────────────────────────────────────────────────────────────────────────────

const toEvent = (r: any): CommunityEvent => ({ id: r.id, title: r.title, summary: r.summary, body: r.body, modes: JSON.parse(r.modes), status: r.status, startsAt: r.starts_at, endsAt: r.ends_at, rev: r.rev });
export const allEvents = (): CommunityEvent[] => db().prepare('SELECT * FROM community_events ORDER BY COALESCE(starts_at, created_at) DESC').all().map(toEvent);
export function event(id: string): CommunityEvent {
  const r = db().prepare('SELECT * FROM community_events WHERE id = ?').get(id);
  if (!r) throw new CommunityError(404, 'missing', 'That event no longer exists.');
  return toEvent(r);
}

/** Create, or change one that has not finished. With both times set it is scheduled; without, a draft. */
export function saveEvent(input: any, now = Date.now(), id?: string): CommunityEvent {
  const old = id ? event(id) : null;
  if (old) {
    checkRev(old.rev, input.rev);
    if (['ended', 'cancelled'].includes(old.status)) throw bad('That event is over. Make a new one instead.');
  }
  const m = { ...old, ...input };
  const modes = [...new Set((Array.isArray(m.modes) ? m.modes : []).map((x: unknown) => hostable(String(x)).name))] as string[];
  const startsAt = m.startsAt ? iso(m.startsAt, 'start time') : null;
  const endsAt = m.endsAt ? iso(m.endsAt, 'end time') : null;
  if (startsAt && endsAt && endsAt <= startsAt) throw bad('It has to end after it starts.');
  if (!!startsAt !== !!endsAt) throw bad('Give both a start and an end, or neither to keep it as a draft.');
  if (endsAt && endsAt <= iso(now)) throw bad('That end time has already passed.');
  if (old?.status === 'live' && old.startsAt !== startsAt) throw bad('It has already started, so its start time can’t change.');
  const e: CommunityEvent = {
    id: old?.id ?? newId('evt'), title: text(m.title, 'A title', 80), summary: text(m.summary, 'The summary', 160, false), body: text(m.body, 'The description', 2000, false),
    modes, startsAt, endsAt, status: old?.status === 'live' ? 'live' : startsAt ? 'scheduled' : 'draft', rev: (old?.rev ?? 0) + 1,
  };
  db().prepare(`INSERT INTO community_events (id, title, summary, body, modes, status, starts_at, ends_at, created_at, rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET title = excluded.title, summary = excluded.summary, body = excluded.body, modes = excluded.modes, status = excluded.status,
      starts_at = excluded.starts_at, ends_at = excluded.ends_at, rev = excluded.rev`)
    .run(e.id, e.title, e.summary, e.body, JSON.stringify(e.modes), e.status, e.startsAt, e.endsAt, iso(now), e.rev);
  tick(now);
  return event(e.id);
}

export function eventAction(id: string, action: string, now = Date.now()): CommunityEvent {
  const e = event(id);
  const set = (sql: string, ...p: unknown[]) => db().prepare(`UPDATE community_events SET ${sql}, rev = rev + 1 WHERE id = ?`).run(...p, id);
  if (action === 'start') {
    if (!['draft', 'scheduled'].includes(e.status)) throw bad('Only an event that has not started can be started.');
    const ends = e.endsAt && e.endsAt > iso(now) ? e.endsAt : plus(iso(now), DAY);
    set("status = 'live', starts_at = ?, ends_at = ?", iso(now), ends);
  } else if (action === 'end') {
    if (e.status !== 'live') throw bad('That event is not running.');
    set("status = 'ended', ends_at = ?", iso(now));
  } else if (action === 'cancel') {
    if (['ended', 'cancelled'].includes(e.status)) throw bad('That event is already over.');
    set("status = 'cancelled'");
  } else throw bad('Unknown action.');
  return event(id);
}

export function rsvp(eventId: string, accountId: string, going: boolean, now = Date.now()): { going: boolean; count: number } {
  const e = event(eventId);
  if (!['scheduled', 'live'].includes(e.status)) throw new CommunityError(409, 'closed', 'That event is over.');
  if (going) db().prepare('INSERT OR IGNORE INTO event_rsvps (event_id, account_id, at) VALUES (?, ?, ?)').run(eventId, accountId, iso(now));
  else db().prepare('DELETE FROM event_rsvps WHERE event_id = ? AND account_id = ?').run(eventId, accountId);
  return { going, count: rsvpCount(eventId) };
}
export const goingTo = (accountId: string): string[] => db().prepare('SELECT event_id FROM event_rsvps WHERE account_id = ?').pluck().all(accountId) as string[];
export const rsvpCount = (id: string): number => (db().prepare('SELECT COUNT(*) AS c FROM event_rsvps WHERE event_id = ?').get(id) as any).c;
export const eventPlayers = (id: string): { players: number; tickets: number } =>
  db().prepare('SELECT COUNT(*) AS players, COALESCE(SUM(tickets), 0) AS tickets FROM event_players WHERE event_id = ?').get(id) as any;

// ── votes ────────────────────────────────────────────────────────────────────────────────────────

const optionsOf = (id: string): VoteOption[] => db().prepare('SELECT id, label, description, mode FROM vote_options WHERE vote_id = ? ORDER BY sort').all(id) as VoteOption[];
const toVote = (r: any): Vote => ({
  id: r.id, title: r.title, description: r.description, kind: r.kind, status: r.status, opensAt: r.opens_at, closesAt: r.closes_at,
  minAccountDays: r.min_account_days, minPlayDays: r.min_play_days, featureHours: r.feature_hours, applyDelayMinutes: r.apply_delay_minutes,
  winner: r.winner, rev: r.rev, options: optionsOf(r.id),
});
export const allVotes = (): Vote[] => db().prepare('SELECT * FROM community_votes ORDER BY opens_at DESC').all().map(toVote);
export function vote(id: string): Vote {
  const r = db().prepare('SELECT * FROM community_votes WHERE id = ?').get(id);
  if (!r) throw new CommunityError(404, 'missing', 'That vote no longer exists.');
  return toVote(r);
}

export function saveVote(input: any, now = Date.now(), id?: string): Vote {
  const old = id ? vote(id) : null;
  if (old) {
    checkRev(old.rev, input.rev);
    // People have been told the question and the choices. Changing either would change what their vote meant.
    if (!['draft', 'scheduled'].includes(old.status)) throw bad('Voting has started, so it can’t be edited. You can still close or cancel it.');
  }
  const m = { ...old, ...input };
  const kind = m.kind === 'poll' ? 'poll' : 'mode';
  const raw: any[] = Array.isArray(m.options) ? m.options : [];
  if (raw.length < 2 || raw.length > 6) throw bad('A vote needs 2 to 6 choices.');
  const options: VoteOption[] = raw.map((o) => {
    const mode = kind === 'mode' ? hostable(String(o?.mode ?? '')) : null;
    return { id: newId('opt'), label: text(o?.label || (mode && nameOf(mode)), 'Each choice', 60), description: text(o?.description, 'The choice’s description', 160, false), mode: mode?.name ?? null };
  });
  const dup = <T>(list: T[]) => new Set(list).size !== list.length;
  if (dup(options.map((o) => o.label.toLowerCase())) || (kind === 'mode' && dup(options.map((o) => o.mode)))) throw bad('Two choices are the same.');
  const opensAt = iso(m.opensAt || now, 'opening time');
  const closesAt = iso(m.closesAt || plus(opensAt, 2 * DAY), 'closing time');
  if (closesAt <= opensAt) throw bad('Voting has to close after it opens.');
  if (closesAt <= iso(now)) throw bad('That closing time has already passed.');
  const v = {
    id: old?.id ?? newId('vote'), title: text(m.title, 'A question', 100), description: text(m.description, 'The description', 400, false), kind, opensAt, closesAt,
    minAccountDays: whole(m.minAccountDays, 'Account age', 0, 365, 1), minPlayDays: whole(m.minPlayDays, 'Days played', 0, 60, 1),
    featureHours: whole(m.featureHours, 'Hours featured', 1, 24 * 30, 24 * 7), applyDelayMinutes: whole(m.applyDelayMinutes, 'Review time', 0, 7 * 24 * 60, 60), rev: (old?.rev ?? 0) + 1,
  };
  db().transaction(() => {
    db().prepare(`INSERT INTO community_votes (id, title, description, kind, status, opens_at, closes_at, min_account_days, min_play_days, feature_hours, apply_delay_minutes, created_at, rev)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET title = excluded.title, description = excluded.description, kind = excluded.kind, status = excluded.status,
      opens_at = excluded.opens_at, closes_at = excluded.closes_at, min_account_days = excluded.min_account_days, min_play_days = excluded.min_play_days,
      feature_hours = excluded.feature_hours, apply_delay_minutes = excluded.apply_delay_minutes, rev = excluded.rev`)
      .run(v.id, v.title, v.description, v.kind, m.draft ? 'draft' : 'scheduled', v.opensAt, v.closesAt, v.minAccountDays, v.minPlayDays, v.featureHours, v.applyDelayMinutes, iso(now), v.rev);
    db().prepare('DELETE FROM vote_options WHERE vote_id = ?').run(v.id);
    const ins = db().prepare('INSERT INTO vote_options (id, vote_id, label, description, mode, sort) VALUES (?, ?, ?, ?, ?, ?)');
    options.forEach((o, i) => ins.run(o.id, v.id, o.label, o.description, o.mode, i));
  })();
  tick(now);
  return vote(v.id);
}

export const nameOf = (m: Mode740): string => (/^(Solo|Duos|Trios|Squads)$|Solos$|Duos$|Squads$/.test(m.label) ? m.label : `${m.label} ${['', 'Solo', 'Duos', 'Trios', 'Squads'][m.size]}`);

/** Fix who may vote, as of the opening time. Only registered accounts, old enough, that have played. */
function snapshotElectorate(v: Vote): number {
  const born = plus(v.opensAt, -v.minAccountDays * DAY);
  return db().prepare(`
    INSERT OR IGNORE INTO vote_electorate (vote_id, account_id)
    SELECT ?, l.fortnite_account_id FROM launcher_accounts l JOIN accounts a ON a.id = l.fortnite_account_id
     WHERE a.banned = 0 AND strftime('%Y-%m-%dT%H:%M:%fZ', l.created_at) <= ?
       AND (SELECT COUNT(*) FROM play_days p WHERE p.account_id = a.id AND p.day <= ?) >= ?`)
    .run(v.id, born, v.opensAt.slice(0, 10), v.minPlayDays).changes;
}

/** How many players could vote if it opened now: an admin should see "0" before announcing it. */
export function wouldQualify(minAccountDays: number, minPlayDays: number, now = Date.now()): number {
  return (db().prepare(`SELECT COUNT(*) AS c FROM launcher_accounts l JOIN accounts a ON a.id = l.fortnite_account_id
     WHERE a.banned = 0 AND strftime('%Y-%m-%dT%H:%M:%fZ', l.created_at) <= ?
       AND (SELECT COUNT(*) FROM play_days p WHERE p.account_id = a.id) >= ?`).get(plus(iso(now), -minAccountDays * DAY), minPlayDays) as any).c;
}
export const electorateSize = (voteId: string): number => (db().prepare('SELECT COUNT(*) AS c FROM vote_electorate WHERE vote_id = ?').get(voteId) as any).c;

export function eligibility(v: Vote, accountId: string): { eligible: boolean; reason: string } {
  if (db().prepare('SELECT 1 FROM vote_electorate WHERE vote_id = ? AND account_id = ?').get(v.id, accountId)) return { eligible: true, reason: '' };
  const need = [
    v.minAccountDays ? `an account at least ${v.minAccountDays} day${v.minAccountDays === 1 ? '' : 's'} old` : '',
    v.minPlayDays ? `a match played on ${v.minPlayDays} day${v.minPlayDays === 1 ? '' : 's'}` : '',
  ].filter(Boolean).join(' and ');
  return { eligible: false, reason: `This vote was open to players who had ${need || 'an account'} when it started.` };
}

export function castBallot(voteId: string, accountId: string, optionId: string, now = Date.now()): { changed: boolean } {
  return db().transaction(() => {
    const v = vote(voteId);
    const t = iso(now);
    if (v.status !== 'open' || t < v.opensAt || t >= v.closesAt) throw new CommunityError(409, 'closed', 'Voting is closed.');
    const e = eligibility(v, accountId);
    if (!e.eligible) throw new CommunityError(403, 'not-eligible', e.reason);
    if (!v.options.some((o) => o.id === optionId)) throw bad('That is not one of the choices.');
    const had = db().prepare('SELECT option_id, voided FROM vote_ballots WHERE vote_id = ? AND account_id = ?').get(voteId, accountId) as any;
    if (had?.voided) throw new CommunityError(403, 'voided', 'Your vote was removed by an admin.');
    db().prepare(`INSERT INTO vote_ballots (vote_id, account_id, option_id, cast_at, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(vote_id, account_id) DO UPDATE SET option_id = excluded.option_id, updated_at = excluded.updated_at`).run(voteId, accountId, optionId, t, t);
    return { changed: !!had && had.option_id !== optionId };
  })();
}
export const ballotOf = (voteId: string, accountId: string): string | null =>
  (db().prepare('SELECT option_id FROM vote_ballots WHERE vote_id = ? AND account_id = ? AND voided IS NULL').get(voteId, accountId) as any)?.option_id ?? null;

export function tally(voteId: string): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries(optionsOf(voteId).map((o) => [o.id, 0]));
  for (const r of db().prepare('SELECT option_id, COUNT(*) AS c FROM vote_ballots WHERE vote_id = ? AND voided IS NULL GROUP BY option_id').all(voteId) as any[]) out[r.option_id] = r.c;
  return out;
}

/** What an admin looks at before a result takes effect: ballots with something odd about them. */
export function reviewBallots(voteId: string): { accountId: string; name: string; optionId: string; castAt: string; voided: string | null; flags: string[] }[] {
  const v = vote(voteId);
  const rows = db().prepare(`SELECT b.account_id, a.display_name, b.option_id, b.cast_at, b.voided, l.created_at,
      (SELECT COUNT(*) FROM play_days p WHERE p.account_id = b.account_id) AS days
    FROM vote_ballots b JOIN accounts a ON a.id = b.account_id LEFT JOIN launcher_accounts l ON l.fortnite_account_id = b.account_id WHERE b.vote_id = ? ORDER BY b.cast_at`).all(voteId) as any[];
  return rows.map((r, i) => {
    const flags: string[] = [];
    if (r.created_at && Date.parse(`${r.created_at.replace(' ', 'T')}Z`) > Date.parse(v.opensAt) - 3 * DAY) flags.push('new account');
    if (r.days <= 1) flags.push('played once');
    const near = (o: any) => o && o.option_id === r.option_id && Math.abs(Date.parse(o.cast_at) - Date.parse(r.cast_at)) < 10_000;
    if (near(rows[i - 1]) || near(rows[i + 1])) flags.push('same choice within 10 seconds of another');
    return { accountId: r.account_id, name: r.display_name, optionId: r.option_id, castAt: r.cast_at, voided: r.voided, flags };
  });
}
export function voidBallot(voteId: string, accountId: string, reason: unknown): void {
  if (['applied', 'cancelled'].includes(vote(voteId).status)) throw bad('That vote is finished.');
  if (!db().prepare('UPDATE vote_ballots SET voided = ? WHERE vote_id = ? AND account_id = ?').run(text(reason, 'A reason', 200), voteId, accountId).changes) throw new CommunityError(404, 'missing', 'That player did not vote.');
}

function applyWinner(v: Vote, at: string): void {
  const won = v.options.find((o) => o.id === v.winner);
  if (won?.mode) {
    db().prepare('INSERT INTO rotation_overrides (id, mode, starts_at, ends_at, source, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(newId('rot'), won.mode, at, plus(at, v.featureHours * HOUR), `vote:${v.id}`, at);
  }
  db().prepare("UPDATE community_votes SET status = 'applied', applied_at = ?, rev = rev + 1 WHERE id = ?").run(at, v.id);
}

function closeVote(v: Vote): void {
  const counts = tally(v.id);
  const top = Math.max(...Object.values(counts));
  const leaders = v.options.filter((o) => counts[o.id] === top);
  // Nobody voted, or a tie: that is a person's call, not a coin toss.
  const decided = top > 0 && leaders.length === 1;
  db().prepare('UPDATE community_votes SET status = ?, winner = ?, rev = rev + 1 WHERE id = ?').run(decided ? 'closed' : 'needs_decision', decided ? leaders[0].id : null, v.id);
}

export function voteAction(id: string, action: string, input: any = {}, now = Date.now()): Vote {
  db().transaction(() => {
    const v = vote(id);
    const t = iso(now);
    if (action === 'open') {
      if (!['draft', 'scheduled'].includes(v.status)) throw bad('That vote has already started.');
      if (v.closesAt <= t) throw bad('Its closing time has passed. Edit that first.');
      db().prepare("UPDATE community_votes SET status = 'scheduled', opens_at = ? WHERE id = ?").run(t, id);
    } else if (action === 'close') {
      if (v.status !== 'open') throw bad('Voting is not open.');
      db().prepare('UPDATE community_votes SET closes_at = ? WHERE id = ?').run(t, id);
    } else if (action === 'decide') {
      if (!['needs_decision', 'closed'].includes(v.status)) throw bad('There is nothing to decide yet.');
      if (!v.options.some((o) => o.id === input.optionId)) throw bad('Choose one of the options.');
      db().prepare("UPDATE community_votes SET status = 'closed', winner = ?, rev = rev + 1 WHERE id = ?").run(input.optionId, id);
    } else if (action === 'apply') {
      if (v.status !== 'closed') throw bad('There is no result to apply.');
      applyWinner(v, t);
    } else if (action === 'cancel') {
      if (['applied', 'cancelled'].includes(v.status)) throw bad('That vote is already finished.');
      db().prepare("UPDATE community_votes SET status = 'cancelled', rev = rev + 1 WHERE id = ?").run(id);
    } else throw bad('Unknown action.');
  })();
  tick(now);
  return vote(id);
}

// ── the clock ────────────────────────────────────────────────────────────────────────────────────

/**
 * Apply everything whose time has come. Safe at any moment, any number of times, and after any gap.
 * Returns what it did, for the log.
 */
export function tick(now = Date.now()): string[] {
  const did: string[] = [];
  const t = iso(now);
  db().transaction(() => {
    for (const r of db().prepare("SELECT id, title, ends_at FROM community_events WHERE status = 'scheduled' AND starts_at <= ?").all(t) as any[]) {
      // Slept through the whole thing: it is over, and must not flash up as live.
      const missed = r.ends_at <= t;
      db().prepare('UPDATE community_events SET status = ?, rev = rev + 1 WHERE id = ?').run(missed ? 'ended' : 'live', r.id);
      did.push(`event “${r.title}” ${missed ? 'ended (while the server slept)' : 'is live'}`);
    }
    for (const r of db().prepare("SELECT id, title FROM community_events WHERE status = 'live' AND ends_at <= ?").all(t) as any[]) {
      db().prepare("UPDATE community_events SET status = 'ended', rev = rev + 1 WHERE id = ?").run(r.id);
      did.push(`event “${r.title}” ended`);
    }
    for (const r of db().prepare("SELECT * FROM community_votes WHERE status = 'scheduled' AND opens_at <= ?").all(t) as any[]) {
      const v = toVote(r);
      const n = snapshotElectorate(v);
      db().prepare("UPDATE community_votes SET status = 'open', rev = rev + 1 WHERE id = ?").run(v.id);
      did.push(`vote “${v.title}” opened to ${n} player(s)`);
    }
    for (const r of db().prepare("SELECT * FROM community_votes WHERE status = 'open' AND closes_at <= ?").all(t) as any[]) {
      closeVote(toVote(r));
      did.push(`vote “${r.title}” closed`);
    }
    for (const r of db().prepare("SELECT * FROM community_votes WHERE status = 'closed' AND applied_at IS NULL").all() as any[]) {
      const v = toVote(r);
      // Counted from the closing time, so sleeping through the review does not extend it. The mode is
      // featured from NOW, so players still get all the hours they voted for.
      if (plus(v.closesAt, v.applyDelayMinutes * 60_000) > t) continue;
      applyWinner(v, t);
      did.push(`vote “${v.title}” applied: ${v.options.find((o) => o.id === v.winner)?.label}`);
    }
  })();
  for (const d of did) audit('scheduler', 'tick', d);
  return did;
}

/** When something is next due, or null. The clock can rest until then. */
export function nextDue(): string | null {
  const r = db().prepare(`SELECT MIN(at) AS at FROM (
      SELECT starts_at AS at FROM community_events WHERE status = 'scheduled' UNION ALL SELECT ends_at FROM community_events WHERE status = 'live'
      UNION ALL SELECT opens_at FROM community_votes WHERE status = 'scheduled' UNION ALL SELECT closes_at FROM community_votes WHERE status = 'open')`).get() as any;
  const waiting = (db().prepare("SELECT * FROM community_votes WHERE status = 'closed' AND applied_at IS NULL").all() as any[]).map((v) => plus(v.closes_at, v.apply_delay_minutes * 60_000));
  return [r.at, ...waiting].filter(Boolean).sort()[0] ?? null;
}

// ── what is on offer right now ───────────────────────────────────────────────────────────────────

export function featuredAt(now = Date.now()): Featured[] {
  const t = iso(now);
  const out = new Map<string, Featured>();
  const add = (mode: string, until: string, source: string) => {
    const m = modeOf(mode);
    if (!m || m.blocked) return;
    const had = out.get(m.name);
    if (!had || had.until < until) out.set(m.name, { mode: m.name, label: nameOf(m), until, source });
  };
  for (const e of allEvents()) if (e.status === 'live' && e.endsAt! > t) for (const m of e.modes) add(m, e.endsAt!, `event:${e.id}`);
  for (const r of db().prepare('SELECT * FROM rotation_overrides WHERE starts_at <= ? AND ends_at > ? ORDER BY created_at').all(t, t) as any[]) add(r.mode, r.ends_at, r.source);
  return [...out.values()];
}
/** Every mode a player can queue for: what the menu shows, and the only modes a server is started in. */
export const offeredModes = (now = Date.now()): string[] => [...new Set([...baseModes(), ...featuredAt(now).map((f) => f.mode)])];

export function featureMode(input: any, now = Date.now()): string {
  const m = hostable(String(input?.mode ?? ''));
  const id = newId('rot');
  db().prepare('INSERT INTO rotation_overrides (id, mode, starts_at, ends_at, source, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, m.name, iso(now), plus(iso(now), whole(input?.hours, 'Hours', 1, 24 * 90, 24) * HOUR), 'admin', iso(now));
  return id;
}
export const allRotation = (now = Date.now()): any[] => db().prepare('SELECT id, mode, starts_at AS startsAt, ends_at AS endsAt, source FROM rotation_overrides WHERE ends_at > ? ORDER BY ends_at').all(iso(now));
export function endFeature(id: string, now = Date.now()): void {
  if (!db().prepare('UPDATE rotation_overrides SET ends_at = ? WHERE id = ? AND ends_at > ?').run(iso(now), id, iso(now)).changes) throw new CommunityError(404, 'missing', 'That mode is no longer featured.');
}

/** No vote can look further back than 60 days, so older days are only weight. */
export function forgetOldPlayDays(now = Date.now()): void {
  db().prepare('DELETE FROM play_days WHERE day < ?').run(plus(iso(now), -90 * DAY).slice(0, 10));
}

/** An authenticated player asked to play `mode`. The only source of "has played", for votes and events. */
export function notePlayed(accountId: string, mode: string, now = Date.now()): void {
  const t = iso(now);
  db().prepare('INSERT INTO play_days (account_id, day) VALUES (?, ?) ON CONFLICT(account_id, day) DO UPDATE SET tickets = tickets + 1').run(accountId, t.slice(0, 10));
  for (const e of allEvents()) {
    if (e.status !== 'live' || (e.modes.length && !e.modes.some((m) => m.toLowerCase() === mode.toLowerCase()))) continue;
    db().prepare('INSERT INTO event_players (event_id, account_id, first_at) VALUES (?, ?, ?) ON CONFLICT(event_id, account_id) DO UPDATE SET tickets = tickets + 1').run(e.id, accountId, t);
  }
}

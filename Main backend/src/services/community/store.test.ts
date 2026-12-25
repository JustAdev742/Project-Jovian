/**
 * The community rules, on a fixed clock.
 *
 * The server sleeps, so the case that matters most is "nobody was awake when it was due": a vote must
 * open to the right people, close, be counted and take effect correctly however late tick() runs.
 */
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DB = path.join(os.tmpdir(), `nova-community-${process.pid}.db`);
process.env.NOVA_DB_PATH = DB;

type Store = typeof import('./store');
let s: Store;
let raw: import('better-sqlite3').Database;

const T0 = Date.parse('2027-01-10T12:00:00Z');
const H = 3_600_000;
const D = 24 * H;
const at = (ms: number) => new Date(ms).toISOString();

/** A registered player whose account is `ageDays` old at T0 and who queued on `days` earlier days. */
function player(id: string, ageDays: number, days: number, banned = 0): string {
  raw.prepare('INSERT INTO accounts (id, display_name, banned) VALUES (?, ?, ?)').run(id, id, banned);
  raw.prepare('INSERT INTO launcher_accounts (id, username, email, password_hash, password_salt, fortnite_account_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(`l-${id}`, id, `${id}@x`, 'h', 's', id, at(T0 - ageDays * D).slice(0, 19).replace('T', ' '));
  for (let i = 1; i <= days; i++) s.notePlayed(id, s.SOLO, T0 - i * D);
  return id;
}
const BLITZ = 'Playlist_Blitz_Solo';
const SNIPE = 'Playlist_Snipers_Solo';
const modeVote = (extra: any = {}, now = T0) => s.saveVote({
  title: 'Which mode this weekend?', opensAt: T0 + H, closesAt: T0 + 5 * H, minAccountDays: 1, minPlayDays: 1, applyDelayMinutes: 60, featureHours: 48,
  options: [{ mode: BLITZ }, { mode: SNIPE }], ...extra,
}, now);
const code = (c: string) => (e: any) => e.code === c;

before(async () => {
  const { Config } = await import('../../config');
  assert.ok(path.resolve(Config.DB_PATH).startsWith(path.resolve(os.tmpdir())), 'refusing to run on a real database');
  const d = await import('../../database');
  await d.initDatabase();
  raw = d.rawDatabase();
  s = await import('./store');
  s.initCommunity();
});
after(() => { raw?.close(); for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) { try { fs.unlinkSync(f); } catch { /* fine */ } } });
beforeEach(() => {
  for (const t of ['community_events', 'community_announcements', 'community_votes', 'vote_options', 'vote_electorate', 'vote_ballots', 'rotation_overrides', 'event_rsvps', 'event_players', 'play_days', 'admin_audit', 'launcher_accounts', 'accounts']) raw.prepare(`DELETE FROM ${t}`).run();
  raw.prepare("DELETE FROM global_config WHERE key LIKE 'community.%'").run();
});

describe('votes', () => {
  test('open to the right people, close, wait for review, then feature the winner', () => {
    player('ann', 5, 2); player('bob', 5, 1);
    player('fresh', 0, 0); player('idle', 30, 0); player('banned', 30, 5, 1);
    const v = modeVote();
    assert.equal(v.status, 'scheduled');
    assert.throws(() => s.castBallot(v.id, 'ann', v.options[0].id, T0), code('closed'));

    s.tick(T0 + H);
    assert.equal(s.vote(v.id).status, 'open');
    assert.equal(s.electorateSize(v.id), 2);
    s.castBallot(v.id, 'ann', v.options[0].id, T0 + 2 * H);
    assert.deepEqual(s.castBallot(v.id, 'ann', v.options[1].id, T0 + 3 * H), { changed: true });
    s.castBallot(v.id, 'bob', v.options[1].id, T0 + 3 * H);
    for (const id of ['fresh', 'idle', 'banned']) assert.throws(() => s.castBallot(v.id, id, v.options[0].id, T0 + 3 * H), code('not-eligible'));
    assert.deepEqual(s.tally(v.id), { [v.options[0].id]: 0, [v.options[1].id]: 2 });

    // At the closing second it is closed, even if the clock has not ticked yet.
    assert.throws(() => s.castBallot(v.id, 'ann', v.options[0].id, T0 + 5 * H), code('closed'));
    s.tick(T0 + 5 * H);
    assert.equal(s.vote(v.id).status, 'closed');
    assert.deepEqual(s.featuredAt(T0 + 5 * H), [], 'nothing changes during the review hour');
    s.tick(T0 + 6 * H);
    assert.deepEqual(s.offeredModes(T0 + 6 * H), [s.SOLO, SNIPE]);
    s.tick(T0 + 6 * H); s.tick(T0 + 7 * H);
    assert.equal(s.allRotation(T0 + 7 * H).length, 1, 'applied once however often the clock runs');
    assert.deepEqual(s.offeredModes(T0 + 6 * H + 48 * H), [s.SOLO], 'and it ends');
  });

  test('the server slept through all of it', () => {
    player('ann', 5, 2);
    const v = modeVote();
    s.tick(T0 + H);
    s.castBallot(v.id, 'ann', v.options[0].id, T0 + 2 * H);
    const woke = T0 + 3 * D;
    s.tick(woke);
    assert.equal(s.vote(v.id).status, 'applied');
    assert.deepEqual(s.featuredAt(woke).map((f) => [f.mode, f.until]), [[BLITZ, at(woke + 48 * H)]], 'players still get all 48 hours');
  });

  test('opening late does not let in accounts made after the opening time', () => {
    player('old', 5, 2);
    raw.prepare('INSERT INTO accounts (id, display_name) VALUES (?, ?)').run('late', 'late');
    raw.prepare('INSERT INTO launcher_accounts (id, username, email, password_hash, password_salt, fortnite_account_id, created_at) VALUES (?,?,?,?,?,?,?)').run('l-late', 'late', 'late@x', 'h', 's', 'late', at(T0 + 2 * H).slice(0, 19).replace('T', ' '));
    s.notePlayed('late', s.SOLO, T0 + 2 * H);
    const v = modeVote({ minAccountDays: 0 });
    s.tick(T0 + 3 * H);
    assert.equal(s.electorateSize(v.id), 1);
  });

  test('a tie, or no votes at all, waits for an admin', () => {
    player('ann', 5, 2); player('bob', 5, 2);
    const v = modeVote();
    s.tick(T0 + H);
    s.castBallot(v.id, 'ann', v.options[0].id, T0 + 2 * H);
    s.castBallot(v.id, 'bob', v.options[1].id, T0 + 2 * H);
    s.tick(T0 + 9 * H);
    assert.equal(s.vote(v.id).status, 'needs_decision');
    assert.deepEqual(s.offeredModes(T0 + 9 * H), [s.SOLO]);
    s.voteAction(v.id, 'decide', { optionId: v.options[1].id }, T0 + 10 * H);
    assert.deepEqual(s.offeredModes(T0 + 10 * H), [s.SOLO, SNIPE]);

    const empty = modeVote({ opensAt: T0 + 11 * H, closesAt: T0 + 12 * H }, T0 + 10 * H);
    s.tick(T0 + 20 * H);
    assert.equal(s.vote(empty.id).status, 'needs_decision');
  });

  test('a removed ballot does not count and cannot be cast again', () => {
    player('ann', 5, 2); player('alt', 2, 1);
    const v = modeVote();
    s.tick(T0 + H);
    s.castBallot(v.id, 'ann', v.options[0].id, T0 + 2 * H);
    s.castBallot(v.id, 'alt', v.options[1].id, T0 + 2 * H);
    const alt = s.reviewBallots(v.id).find((b) => b.accountId === 'alt')!;
    assert.deepEqual(alt.flags, ['new account', 'played once']);
    s.voidBallot(v.id, 'alt', 'second account');
    assert.throws(() => s.castBallot(v.id, 'alt', v.options[1].id, T0 + 3 * H), code('voided'));
    s.tick(T0 + 9 * H);
    assert.equal(s.vote(v.id).winner, v.options[0].id);
  });

  test('refuses what could not work', () => {
    const no = (extra: any, words: RegExp) => assert.throws(() => modeVote(extra), (e: any) => e.status === 400 && words.test(e.message));
    no({ options: [{ mode: BLITZ }] }, /2 to 6/);
    no({ options: [{ mode: BLITZ }, { mode: BLITZ }] }, /same/);
    no({ options: [{ mode: BLITZ }, { mode: 'Playlist_Respawn_24' }] }, /can’t be hosted yet/);
    no({ options: [{ mode: BLITZ }, { mode: '/Game/../../evil' }] }, /not a 7.40 mode/);
    no({ closesAt: T0 }, /close after/);
    no({ opensAt: 'soon' }, /not a date/);
    no({ title: '' }, /required/);
    no({ featureHours: 1.5 }, /whole number/);
    const v = modeVote();
    assert.throws(() => s.saveVote({ title: 'x', rev: 99 }, T0, v.id), code('changed'));
    s.tick(T0 + H);
    assert.throws(() => s.saveVote({ title: 'A different question' }, T0 + H, v.id), /can’t be edited/);
  });

  test('a poll changes nothing in the game', () => {
    player('ann', 5, 2);
    const v = s.saveVote({ kind: 'poll', title: 'Favourite landing spot?', opensAt: T0, closesAt: T0 + H, options: [{ label: 'Frosty Flights' }, { label: 'Happy Hamlet' }] }, T0);
    s.castBallot(v.id, 'ann', v.options[0].id, T0 + 1000);
    s.tick(T0 + 5 * H);
    assert.equal(s.vote(v.id).status, 'applied');
    assert.deepEqual(s.offeredModes(T0 + 5 * H), [s.SOLO]);
  });
});

describe('events and announcements', () => {
  test('an event runs on time, features its mode and counts who really queued', () => {
    player('ann', 5, 0);
    const e = s.saveEvent({ title: 'Blitz night', modes: [BLITZ], startsAt: T0 + H, endsAt: T0 + 3 * H }, T0);
    assert.equal(e.status, 'scheduled');
    s.rsvp(e.id, 'ann', true, T0); s.rsvp(e.id, 'ann', true, T0);
    assert.equal(s.rsvpCount(e.id), 1);
    s.notePlayed('ann', BLITZ, T0);
    s.tick(T0 + H);
    assert.deepEqual(s.offeredModes(T0 + H), [s.SOLO, BLITZ]);
    s.notePlayed('ann', s.SOLO, T0 + 2 * H); s.notePlayed('ann', BLITZ, T0 + 2 * H); s.notePlayed('ann', BLITZ, T0 + 2 * H);
    assert.deepEqual({ ...s.eventPlayers(e.id) }, { players: 1, tickets: 2 });
    s.tick(T0 + 3 * H);
    assert.equal(s.event(e.id).status, 'ended');
    assert.deepEqual(s.offeredModes(T0 + 3 * H), [s.SOLO]);
  });

  test('an event nobody was awake for is over, not live', () => {
    const e = s.saveEvent({ title: 'Missed', startsAt: T0 + H, endsAt: T0 + 2 * H }, T0);
    s.tick(T0 + D);
    assert.equal(s.event(e.id).status, 'ended');
  });

  test('drafts, starting now, ending now', () => {
    const e = s.saveEvent({ title: 'Draft' }, T0);
    assert.equal(e.status, 'draft');
    assert.equal(s.eventAction(e.id, 'start', T0).status, 'live');
    assert.throws(() => s.saveEvent({ startsAt: T0 + H, endsAt: T0 + 2 * H }, T0, e.id), /already started/);
    assert.equal(s.eventAction(e.id, 'end', T0 + H).status, 'ended');
    assert.throws(() => s.eventAction(e.id, 'cancel', T0 + H), /already over/);
    assert.throws(() => s.saveEvent({ title: 'Half', startsAt: T0 + H }, T0), /both/);
  });

  test('announcements appear only where and when they were asked to', () => {
    s.saveAnnouncement({ title: 'Hello', body: 'World', surfaces: ['news'], startsAt: T0, endsAt: T0 + H }, T0);
    s.saveAnnouncement({ title: 'First', body: 'x', surfaces: ['news', 'launcher'], priority: 5, startsAt: T0 }, T0);
    assert.deepEqual(s.currentAnnouncements('news', T0).map((a) => a.title), ['First', 'Hello']);
    assert.deepEqual(s.currentAnnouncements('launcher', T0).map((a) => a.title), ['First']);
    assert.deepEqual(s.currentAnnouncements('news', T0 + H).map((a) => a.title), ['First']);
    assert.throws(() => s.saveAnnouncement({ title: 'x', body: 'y', surfaces: ['everywhere'] }, T0), /where it should appear/);
  });

  test('the next due time covers every kind of change', () => {
    assert.equal(s.nextDue(), null);
    s.saveEvent({ title: 'E', startsAt: T0 + 2 * H, endsAt: T0 + 3 * H }, T0);
    assert.equal(s.nextDue(), at(T0 + 2 * H));
    modeVote();
    assert.equal(s.nextDue(), at(T0 + H));
  });
});

describe('modes', () => {
  test('Solo is always on offer, and only modes a server can host can be added', () => {
    assert.deepEqual(s.setBaseModes(['playlist_defaultduo', s.SOLO]), [s.SOLO, 'Playlist_DefaultDuo']);
    assert.throws(() => s.setBaseModes(['Playlist_50v50']), /can’t be hosted/);
    assert.deepEqual(s.setBaseModes([]), [s.SOLO]);
    const id = s.featureMode({ mode: BLITZ, hours: 2 }, T0);
    assert.deepEqual(s.offeredModes(T0 + H), [s.SOLO, BLITZ]);
    s.endFeature(id, T0 + H);
    assert.deepEqual(s.offeredModes(T0 + H), [s.SOLO]);
  });
  test('unproven server behaviour is off until switched on', () => {
    assert.deepEqual(s.hostSwitches(), { teams: false, teamEnd: false });
    assert.deepEqual(s.setHostSwitches({ teams: true, other: true } as any), { teams: true, teamEnd: false });
  });
});

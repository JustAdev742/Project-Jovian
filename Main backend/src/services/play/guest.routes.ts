import { FastifyInstance } from 'fastify';
import { ensureAccount, getAccountIdByDisplayName, getLauncherAccountByUsername, rawDatabase, storeToken } from '../../database';
import { GUEST, newGuestId, newGuestName } from '../../utils/guest';
import { generateAccessToken } from '../auth/token.service';
import { hostsFor } from '../matchmaking/matchmaking.routes';
import { onlyMine } from './lock';

// PLAYING WITHOUT AN ACCOUNT, for the browser version. A guest is an ordinary account to the game and to
// every other route, with an id that says what it is (utils/guest.ts). It lasts as long as its login does.

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{2,15}$/;
/** Longer than a login lasts, so nobody loses their name in the middle of a match. */
const STAYS_HOURS = 24;
/** One place on the internet, and everyone together: enough for a room full of friends, not for filling the disk. */
const EACH = 12, WINDOW_MS = 10 * 60_000, MOST = 500;

/** Every table with an account in it, found once: a table that is added later is swept as well. */
let places: { table: string; column: string }[] | null = null;
function owned(): { table: string; column: string }[] {
  if (places) return places;
  const db = rawDatabase();
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_%' ESCAPE '\\'").pluck().all() as string[];
  places = tables.flatMap((table) => (db.prepare(`SELECT name FROM pragma_table_info(?)`).pluck().all(table) as string[])
    .filter((column) => column === 'account_id' || column === 'friend_id').map((column) => ({ table, column })));
  return places;
}

/** Forgets guests who came more than a day ago. Returns how many. */
export function sweepGuests(hours = STAYS_HOURS): number {
  const db = rawDatabase();
  const old = db.prepare(`SELECT id FROM accounts WHERE id >= ? AND id < ? AND created_at <= datetime('now', ?)`).pluck().all(GUEST, `${GUEST}g`, `-${hours} hours`) as string[];
  if (old.length === 0) return 0;
  const from = [...owned().map(({ table, column }) => db.prepare(`DELETE FROM "${table}" WHERE "${column}" = ?`)), db.prepare('DELETE FROM accounts WHERE id = ?')];
  db.transaction(() => { for (const id of old) for (const s of from) s.run(id); })();
  return old.length;
}

export async function guestRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.addHook('onRequest', onlyMine);
  const came = new Map<string, number[]>();
  const tooMany = (who: string): boolean => {
    const now = Date.now(), recent = (came.get(who) ?? []).filter((t) => now - t < WINDOW_MS);
    if (came.size > 5000) for (const [k, l] of came) if (now - (l.at(-1) ?? 0) > WINDOW_MS) came.delete(k);
    if (recent.length >= EACH) { came.set(who, recent); return true; }
    recent.push(now); came.set(who, recent); return false;
  };

  /**
   * GET /nova/api/play/hosts — a tab runs its own match, unless somebody else's can still be joined. This says whether
   * there is one. Only numbers, about nobody.
   */
  fastify.get('/nova/api/play/hosts', async (_request, reply) => reply.header('cache-control', 'no-store').send({ ok: true, ...hostsFor('1.10', true) }));

  /** POST /nova/api/play/guest  { name? } — answers like a sign-in, so the page treats both the same. */
  fastify.post('/nova/api/play/guest', async (request, reply) => {
    const asked = String((request.body as { name?: unknown } | null)?.name ?? '').trim();
    if (asked && !NAME.test(asked)) return reply.status(400).send({ ok: false, field: 'name', message: 'Names are 3 to 16 letters, numbers, dots, hyphens or underscores, and start with a letter or number.' });
    // A name that belongs to somebody stays theirs: in a match it is all that others see of a player.
    if (asked && (getLauncherAccountByUsername(asked) || getAccountIdByDisplayName(asked))) return reply.status(409).send({ ok: false, field: 'name', message: 'Someone already has this name. Choose another one.' });
    if (tooMany(request.ip)) return reply.status(429).send({ ok: false, message: 'Too many guests from your network in a short time. Try again in ten minutes.' });

    sweepGuests();
    const here = rawDatabase().prepare('SELECT COUNT(*) FROM accounts WHERE id >= ? AND id < ?').pluck().get(GUEST, `${GUEST}g`) as number;
    if (here >= MOST) return reply.status(503).send({ ok: false, message: 'Nova has as many guests as it can take right now. Try again later, or sign in.' });

    const id = newGuestId(); let display = asked;
    for (let k = 0; !display && k < 20; k++) { const n = newGuestName(); if (!getAccountIdByDisplayName(n)) display = n; }
    display ||= `Guest-${id.slice(-6)}`; ensureAccount(id, display);
    const access = generateAccessToken(id, display, 'nova-tab', 'guest');
    storeToken(access.token, id, 'nova-tab', 'guest', access.expiresAt);
    return reply.send({ ok: true, guest: true, accountId: id, displayName: display, token: access.token, expiresAt: access.expiresAt });
  });
}

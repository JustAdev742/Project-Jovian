/**
 * A durable copy of the database, for a host whose disk is wiped when it sleeps.
 *
 * SQLite stays exactly what it was: the live, synchronous database every one of the ~80 call sites
 * already uses. This keeps a copy of the rows that matter in Postgres (Neon) and puts them back on
 * start. It is off unless DATABASE_URL is set, so a player's PC and a server with a real disk are
 * unaffected.
 *
 * HOW A CHANGE GETS THERE. Triggers on each durable table note the changed row's key in
 * `_durable_dirty`, inside the same SQLite transaction as the change itself, so there is no way to
 * change a row without it being noted and no call site to remember. A flush sends the CURRENT contents
 * of the noted rows (or their deletion). Ten changes to one row are one write.
 *
 * WHEN. Things a player would notice losing (accounts, friends, lockers, V-Bucks) go out within
 * ~2 seconds. The rest rides along with the next flush, or goes every 20 minutes. That is not only
 * about traffic: Neon's free allowance is hours AWAKE, it sleeps after 5 idle minutes, and a
 * trickle of unimportant writes would hold it awake all month. A clean stop flushes everything.
 *
 * WAKING UP IS CHEAP. The server may start many times a day and Neon's free transfer is 5 GB a month,
 * so bulky things nobody needs at start (players' settings files, doctor reports) are left in the
 * copy and fetched the first time something asks for them: fetchRow() and ensure().
 *
 * WHAT CAN BE LOST: up to ~2s of the first group (~20 min of the second) if the process is KILLED.
 * Render signals before it sleeps, restarts or redeploys, and that path flushes.
 *
 * NOT COPIED: anything of a guest (utils/guest.ts), who was told that nothing is saved; login tokens (they are signed, so they stay valid without the table), game telemetry
 * and `sessions`, which are bounded, disposable, and read by nothing after a restart.
 */
import type Database from 'better-sqlite3';
import { GUEST } from './utils/guest';

/** The one thing we need from Postgres. `neon()` over HTTPS in production, PGlite in tests. */
export type Query = (text: string, params: unknown[]) => Promise<any[]>;

export interface TableSpec {
  name: string;
  /** Goes out within seconds rather than minutes. */
  urgent?: boolean;
  /** Not loaded at start; see fetchRow() and ensure(). */
  onDemand?: boolean;
  /** Keep only this many newest rows in the copy (append-only logs). */
  keep?: number;
}

const MAIN_TABLES: TableSpec[] = [
  { name: 'accounts', urgent: true },
  { name: 'launcher_accounts', urgent: true },
  { name: 'athena_profiles', urgent: true },
  { name: 'currency', urgent: true },
  { name: 'friends', urgent: true },
  { name: 'inventory', urgent: true },
  { name: 'loadouts', urgent: true },
  { name: 'client_files', urgent: true, onDemand: true },
  { name: 'global_config', urgent: true },
  { name: 'anticheat_flags', keep: 5000 },
  { name: 'player_stats' },
  { name: 'achievements' },
  { name: 'match_history' },
  { name: 'match_participants' },
  { name: 'diagnostics' },
  // The community layer (services/community/store.ts). What people decided or announced goes at once;
  // the running tallies of who played can wait for the next flush.
  { name: 'community_events', urgent: true },
  { name: 'community_announcements', urgent: true },
  { name: 'community_votes', urgent: true },
  { name: 'vote_options', urgent: true },
  { name: 'vote_electorate', urgent: true },
  { name: 'vote_ballots', urgent: true },
  { name: 'rotation_overrides', urgent: true },
  { name: 'event_rsvps', urgent: true },
  { name: 'event_players' },
  { name: 'play_days' },
  { name: 'admin_audit', keep: 2000 },
];

/** The fleet doctor's own database. Only the player list is needed before someone opens the dashboard. */
export const DOCTOR_TABLES: TableSpec[] = [
  { name: 'players' },
  { name: 'lines', onDemand: true, keep: 20_000 },
  { name: 'reports', onDemand: true, keep: 300 },
];

export const URGENT_MS = 2000;
/** Three idle-time flushes an hour hold Neon awake for a quarter of it, at most. */
export const LAZY_MS = 20 * 60_000;
const BATCH_ROWS = 200;
const PAGE_ROWS = 1000;

/** SQLite values as JSON. Blobs need marking; everything else is already text or a number. */
const encode = (row: any) => JSON.stringify(row, (_k, v) => (v?.type === 'Buffer' && Array.isArray(v.data) ? { $b64: Buffer.from(v.data).toString('base64') } : v));
const decode = (text: string) => JSON.parse(text, (_k, v) => (v && typeof v === 'object' && typeof v.$b64 === 'string' ? Buffer.from(v.$b64, 'base64') : v));

const ident = (s: string) => { if (!/^[a-z_][a-z0-9_]*$/i.test(s)) throw new Error(`bad identifier ${s}`); return s; };

export interface DurableStats { restored: number; flushes: number; rowsSent: number; bytesSent: number; pending: number; lastError: string | null }

export class Durable {
  private keys = new Map<string, string[]>();
  private specs = new Map<string, TableSpec>();
  /** Per table, an SQL condition that is true for rows that are not about a guest. */
  private lasting = new Map<string, (row: string) => string>();
  private loaded = new Map<string, Promise<void>>();
  /** Runs after a successful flush: another database can send its own while Neon is awake anyway. */
  afterFlush: (() => void) | null = null;
  private table: string;
  private inFlight: Promise<boolean> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private since = 0;
  private urgentSince = 0;
  private retryAt = 0;
  private failures = 0;
  /** Which start this is. A redeploy briefly runs two servers; see reconcile(). */
  private readonly me = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  private restoredAt = '';
  readonly stats: DurableStats = { restored: 0, flushes: 0, rowsSent: 0, bytesSent: 0, pending: 0, lastError: null };

  constructor(private db: Database.Database, private pg: Query, private opts: { table?: string; tables?: TableSpec[]; log?: (m: string) => void } = {}) {
    this.table = ident(opts.table || 'nova_rows');
    this.log = opts.log || ((m) => console.log(`[Durable] ${m}`));
  }
  private log: (m: string) => void;

  /** Load the saved rows into SQLite, then start watching for changes. Throws if the copy is unreachable. */
  async start(): Promise<void> {
    const t0 = Date.now();
    await this.pg(`CREATE TABLE IF NOT EXISTS ${this.table} (tbl text NOT NULL, pk text NOT NULL, data text NOT NULL, src text NOT NULL, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (tbl, pk))`, []);
    for (const spec of this.opts.tables || MAIN_TABLES) {
      const cols = this.db.prepare(`PRAGMA table_info(${ident(spec.name)})`).all() as { name: string; pk: number }[];
      if (cols.length === 0) continue; // not created in this build
      const pk = cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => ident(c.name));
      if (pk.length === 0) throw new Error(`${spec.name} has no primary key`);
      this.keys.set(spec.name, pk);
      const whose = cols.map((c) => c.name).filter((c) => c === 'account_id' || c === 'friend_id' || (spec.name === 'accounts' && c === 'id'));
      // IS NOT, because a row without an account is about nobody in particular and does belong in the copy.
      this.lasting.set(spec.name, (row) => whose.map((c) => `substr(${row}.${c}, 1, ${GUEST.length}) IS NOT '${GUEST}'`).join(' AND ') || '1');
      this.specs.set(spec.name, spec);
    }
    this.restoredAt = String((await this.pg('SELECT now()::text AS t', []))[0].t);
    // Rows this disk already has. Whatever of them the copy turns out to lack must be sent: that is how
    // an existing database is brought in (start once with the old nova.db in place), and otherwise it
    // is just the built-in default account.
    const had = new Map<string, Set<string>>();
    for (const [name, pk] of this.keys) {
      const keys = this.db.prepare(`SELECT json_array(${pk.join(', ')}) AS k FROM ${name} WHERE ${this.lasting.get(name)!(name)}`).pluck().all() as string[];
      if (keys.length) had.set(name, new Set(keys));
    }
    await this.restore([...this.specs.values()].filter((s) => !s.onDemand).map((s) => s.name), had);
    await this.reserveIds();
    this.watch();
    const note = this.db.prepare('INSERT INTO _durable_dirty (tbl, pk) VALUES (?, ?)');
    this.db.transaction(() => { for (const [name, keys] of had) for (const k of keys) note.run(name, k); })();
    this.timer = setInterval(() => { void this.tick(); }, 500);
    this.timer.unref();
    this.log(`ready in ${Date.now() - t0} ms: ${this.stats.restored} rows restored, ${this.keys.size} tables kept`);
  }

  private async restore(tables: string[], had: Map<string, Set<string>>): Promise<void> {
    if (tables.length === 0) return;
    // One ordered walk over the copy, a page at a time, so memory stays flat however big it grows.
    let last: [string, string] = ['', ''];
    // accounts before launcher_accounts (a foreign key), whatever order the pages arrive in.
    this.db.pragma('foreign_keys = OFF');
    try {
      for (;;) {
        const rows = await this.pg(`SELECT tbl, pk, data FROM ${this.table} WHERE tbl = ANY($3::text[]) AND (tbl, pk) > ($1, $2) ORDER BY tbl, pk LIMIT ${PAGE_ROWS}`, [...last, tables]);
        if (rows.length === 0) break;
        this.put(rows);
        for (const r of rows) had.get(r.tbl)?.delete(r.pk);
        this.stats.restored += rows.length;
        const end = rows[rows.length - 1];
        last = [end.tbl, end.pk];
        if (rows.length < PAGE_ROWS) break;
      }
    } finally {
      this.db.pragma('foreign_keys = ON');
    }
  }

  /** New rows in a table whose old ones are still in the copy must not reuse their numbers. */
  private async reserveIds(): Promise<void> {
    for (const s of this.specs.values()) {
      const auto = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? AND sql LIKE '%AUTOINCREMENT%'").get(s.name);
      if (!s.onDemand || !auto) continue;
      const top = Number((await this.pg(`SELECT max((pk::json->>0)::bigint)::text AS m FROM ${this.table} WHERE tbl = $1`, [s.name]))[0]?.m || 0);
      const cur = Number((this.db.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(s.name) as any)?.seq || 0);
      if (top <= cur) continue;
      this.db.prepare('DELETE FROM sqlite_sequence WHERE name = ?').run(s.name);
      this.db.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(s.name, top);
    }
  }

  /** Load an on-demand table, once. */
  ensure(tbl: string): Promise<void> {
    let p = this.loaded.get(tbl);
    if (!p) {
      p = this.takeIn(`SELECT tbl, pk, data FROM ${this.table} WHERE tbl = $1`, [tbl]).then(() => undefined);
      p.catch(() => this.loaded.delete(tbl)); // a failed load is tried again next time
      this.loaded.set(tbl, p);
    }
    return p;
  }

  /** Load one on-demand row, if the copy has it and we do not hold something newer. */
  async fetchRow(tbl: string, key: unknown[]): Promise<void> {
    await this.takeIn(`SELECT tbl, pk, data FROM ${this.table} WHERE tbl = $1 AND pk = $2`, [tbl, JSON.stringify(key)]);
  }

  /** Rows from the copy → SQLite, leaving alone anything changed here and not yet sent. */
  private async takeIn(sql: string, params: unknown[]): Promise<number> {
    const rows = await this.pg(sql, params);
    const mine = this.db.prepare('SELECT 1 FROM _durable_dirty WHERE tbl = ? AND pk = ?');
    const theirs = rows.filter((r) => !mine.get(r.tbl, r.pk));
    if (theirs.length === 0) return 0;
    // Putting them in trips the triggers; those notes are about rows the copy already has.
    const mark = this.db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM _durable_dirty').get() as { m: number };
    this.db.pragma('foreign_keys = OFF');
    try {
      this.put(theirs);
      this.db.prepare('DELETE FROM _durable_dirty WHERE id > ?').run(mark.m);
    } finally { this.db.pragma('foreign_keys = ON'); }
    return theirs.length;
  }

  /** Write rows from the copy into SQLite. Columns this build does not have are ignored. */
  private put(rows: { tbl: string; pk: string; data: string }[]): void {
    const insert = this.db.transaction(() => {
      for (const r of rows) {
        if (!this.keys.has(r.tbl)) continue;
        const known = new Set((this.db.prepare(`PRAGMA table_info(${ident(r.tbl)})`).all() as { name: string }[]).map((c) => c.name));
        const data = decode(r.data);
        const cols = Object.keys(data).filter((c) => known.has(c)).map(ident);
        this.db.prepare(`INSERT OR REPLACE INTO ${r.tbl} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(cols.map((c) => data[c]));
      }
    });
    insert();
  }

  private watch(): void {
    // APPEND-ONLY, deliberately not one row per key: inside a trigger SQLite replaces the trigger's own
    // conflict rule with the outer statement's, so an upsert here would be silently skipped by the
    // INSERT OR IGNOREs this codebase uses. With no unique key there is no conflict to get wrong.
    this.db.exec(`CREATE TABLE IF NOT EXISTS _durable_dirty (id INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT NOT NULL, pk TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS _durable_dirty_key ON _durable_dirty (tbl, pk);`);
    for (const [name, pk] of this.keys) {
      const key = (row: 'NEW' | 'OLD') => `json_array(${pk.map((c) => `${row}.${c}`).join(', ')})`;
      const lasts = this.lasting.get(name)!;
      const note = (row: 'NEW' | 'OLD') => `INSERT INTO _durable_dirty (tbl, pk) VALUES ('${name}', ${key(row)});`;
      this.db.exec(`
        DROP TRIGGER IF EXISTS _durable_${name}_i; CREATE TRIGGER _durable_${name}_i AFTER INSERT ON ${name} WHEN ${lasts('NEW')} BEGIN ${note('NEW')} END;
        DROP TRIGGER IF EXISTS _durable_${name}_u; CREATE TRIGGER _durable_${name}_u AFTER UPDATE ON ${name} WHEN ${lasts('NEW')} BEGIN ${note('OLD')} ${note('NEW')} END;
        DROP TRIGGER IF EXISTS _durable_${name}_d; CREATE TRIGGER _durable_${name}_d AFTER DELETE ON ${name} WHEN ${lasts('OLD')} BEGIN ${note('OLD')} END;`);
    }
  }

  /** Rows waiting, with the newest note about each: a change made while sending has a higher one. */
  private dirty(limit: number): { tbl: string; pk: string; id: number }[] {
    return this.db.prepare('SELECT tbl, pk, MAX(id) AS id FROM _durable_dirty GROUP BY tbl, pk LIMIT ?').all(limit) as any;
  }

  /** Decide whether it is time. Cheap: it runs twice a second and usually reads one empty table. */
  private async tick(): Promise<void> {
    const counts = this.db.prepare('SELECT tbl, COUNT(DISTINCT pk) AS c FROM _durable_dirty GROUP BY tbl').all() as { tbl: string; c: number }[];
    this.stats.pending = counts.reduce((n, r) => n + r.c, 0);
    const now = Date.now();
    if (counts.length === 0) { this.since = this.urgentSince = 0; return; }
    if (!this.since) this.since = now;
    if (!this.urgentSince && counts.some((r) => this.specs.get(r.tbl)?.urgent)) this.urgentSince = now;
    if (now < this.retryAt) return;
    if ((this.urgentSince && now - this.urgentSince >= URGENT_MS) || now - this.since >= LAZY_MS) await this.flush();
  }

  /** Send everything noted so far. True when nothing is left waiting. */
  flush(): Promise<boolean> {
    if (!this.inFlight) this.inFlight = this.send().finally(() => { this.inFlight = null; });
    return this.inFlight;
  }

  private async send(): Promise<boolean> {
    try {
      for (;;) {
        const batch = this.dirty(BATCH_ROWS);
        if (batch.length === 0) { this.since = this.urgentSince = 0; this.stats.pending = 0; break; }
        const up: { tbl: string; pk: string; data: string }[] = [];
        const gone: { tbl: string; pk: string }[] = [];
        for (const d of batch) {
          const cols = this.keys.get(d.tbl);
          if (!cols) continue;
          const row = this.db.prepare(`SELECT * FROM ${d.tbl} WHERE ${cols.map((c) => `${c} IS ?`).join(' AND ')}`).get(JSON.parse(d.pk));
          if (row) up.push({ tbl: d.tbl, pk: d.pk, data: encode(row) }); else gone.push({ tbl: d.tbl, pk: d.pk });
        }
        // One round trip each, as a JSON array: no parameter-count limit and nothing interpolated.
        if (up.length) {
          const json = JSON.stringify(up);
          await this.pg(`INSERT INTO ${this.table} (tbl, pk, data, src) SELECT r->>'tbl', r->>'pk', r->>'data', $2 FROM json_array_elements($1::json) r
            ON CONFLICT (tbl, pk) DO UPDATE SET data = excluded.data, src = excluded.src, at = now()`, [json, this.me]);
          this.stats.bytesSent += json.length;
        }
        if (gone.length) {
          await this.pg(`DELETE FROM ${this.table} t USING json_array_elements($1::json) r WHERE t.tbl = r->>'tbl' AND t.pk = r->>'pk'`, [JSON.stringify(gone)]);
        }
        // Forget only what was sent: a row changed meanwhile has a newer note, which stays.
        const forget = this.db.prepare('DELETE FROM _durable_dirty WHERE tbl = ? AND pk = ? AND id <= ?');
        this.db.transaction(() => { for (const d of batch) forget.run(d.tbl, d.pk, d.id); })();
        this.stats.rowsSent += batch.length;
      }
      this.stats.flushes++;
      if (this.failures) this.log(`saving again after ${this.failures} failed attempt(s)`);
      this.failures = 0;
      this.stats.lastError = null;
      this.afterFlush?.();
      return true;
    } catch (e: any) {
      // Nothing is lost: the notes are still in SQLite. Try again, less and less often.
      this.failures++;
      this.stats.lastError = String(e?.message || e).slice(0, 300);
      this.retryAt = Date.now() + Math.min(60_000, 1000 * 2 ** Math.min(this.failures, 6));
      if (this.failures === 1 || this.failures % 10 === 0) this.log(`could not save (${this.stats.lastError}); ${this.stats.pending} row(s) waiting, will retry`);
      return false;
    }
  }

  /**
   * Take in what a server we replaced saved after we had already loaded.
   *
   * A redeploy starts the new server before stopping the old one, whose last flush therefore lands
   * after our restore. Called shortly after start. Rows we have changed ourselves are left alone.
   */
  async reconcile(): Promise<number> {
    const n = await this.takeIn(`SELECT tbl, pk, data FROM ${this.table} WHERE at > $1::timestamptz AND src <> $2`, [this.restoredAt, this.me]);
    if (n) this.log(`took in ${n} row(s) the previous server saved while stopping`);
    return n;
  }

  /** Append-only logs keep their newest rows; without this the copy would only ever grow. */
  async prune(): Promise<void> {
    for (const s of this.specs.values()) {
      if (!s.keep) continue;
      await this.pg(`DELETE FROM ${this.table} WHERE tbl = $1 AND pk IN (SELECT pk FROM ${this.table} WHERE tbl = $1 ORDER BY at DESC OFFSET ${Number(s.keep)})`, [s.name]);
    }
  }

  /** Save everything and stop. Bounded: a host gives a stopping server a limited time. */
  async stop(limitMs = 20_000): Promise<boolean> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const until = Date.now() + limitMs;
    let ok = false;
    while (!ok && Date.now() < until) {
      ok = await Promise.race([this.flush(), new Promise<boolean>((r) => setTimeout(() => r(false), until - Date.now()))]);
      if (!ok) await new Promise((r) => setTimeout(r, 500));
    }
    return ok;
  }
}

// ── The one the backend uses ─────────────────────────────────────────────────────────────────────

let main: Durable | null = null;
let doctor: Durable | null = null;
export const durable = (): Durable | null => main;
export const doctorDurable = (): Durable | null => doctor;

/** On only where the disk is not to be trusted. Named for Nova, so a DATABASE_URL some other tool set
 *  on a player's PC can never switch this on. */
export const durableUrl = (): string => process.env.NOVA_DATABASE_URL || '';

/**
 * Load the saved data and start keeping it. Call once the tables exist and before accepting requests.
 *
 * Starting WITHOUT the saved rows is not an option: every player would look unregistered, and new
 * rows would replace the old. So this retries (a sleeping database and a network that is not up yet
 * are both normal at start) and then throws, and the host tries the whole start again.
 */
export async function startDurable(db: Database.Database, openDoctor?: () => Database.Database): Promise<boolean> {
  const url = durableUrl();
  if (!url) return false;
  const { neon } = await import('@neondatabase/serverless');
  const sql = neon(url);
  const query: Query = (text, params) => sql.query(text, params as any[]) as Promise<any[]>;
  const up = async (make: () => Durable): Promise<Durable> => {
    for (let attempt = 1; ; attempt++) {
      const d = make();
      try { await d.start(); return d; } catch (e: any) {
        if (attempt >= 6) throw new Error(`could not load the saved database: ${e?.message || e}`);
        console.warn(`[Durable] load attempt ${attempt} failed (${String(e?.message || e).slice(0, 200)}), retrying`);
        await new Promise((r) => setTimeout(r, 1000 * attempt));
      }
    }
  };
  [main, doctor] = await Promise.all([
    up(() => new Durable(db, query)),
    openDoctor ? up(() => new Durable(openDoctor(), query, { table: 'nova_doctor_rows', tables: DOCTOR_TABLES })) : null,
  ]);
  main.afterFlush = () => { void doctor?.flush(); };
  const both = (f: (d: Durable) => Promise<unknown>) => { for (const d of [main, doctor]) if (d) f(d).catch(() => {}); };
  for (const ms of [45_000, 120_000]) setTimeout(() => both((d) => d.reconcile()), ms).unref();
  setTimeout(() => both((d) => d.prune()), 180_000).unref();
  return true;
}

/** Save everything now, because the process is ending. True if nothing was left behind. */
export async function stopDurable(limitMs = 20_000): Promise<boolean> {
  const done = await Promise.all([main, doctor].map((d) => (d ? d.stop(limitMs) : true)));
  return done.every(Boolean);
}

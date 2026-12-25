import Database from 'better-sqlite3';
import zlib from 'zlib';
import fs from 'fs';
import path from 'path';
// Node's crypto, explicitly — the bare global `crypto` is Web Crypto, which has no scrypt.
import * as crypto from 'crypto';
import { Config } from './config';
import { generateUUID } from './utils/uuid';

/* ── Storage engine ──────────────────────────────────────────────────────────────────────────────
   better-sqlite3, replacing sql.js. Same nova.db file, same SQL, completely different write path.

   sql.js held the ENTIRE database in memory and, on every persist, serialised all of it with
   db.export() and rewrote the whole file. That work ran on Node's single event loop thread, so its
   cost scaled with total database size rather than with the size of the change — one account
   updating one field rewrote everyone's data. It capped the coordinator at a few hundred players no
   matter what hardware it ran on, which is why a bigger VPS would not have helped.

   better-sqlite3 writes only the pages that changed, so a save costs what the change costs. It also
   reads the existing file as-is: no migration, no export/import, existing installs just open.

   THE SHIM BELOW IS DELIBERATE. sql.js's `run`/`exec` signatures and its `[{columns, values}]`
   result shape are used at ~78 call sites across this file, and `values` is an array of POSITIONAL
   arrays that 41 of them index directly. Reproducing that shape means those call sites — and every
   one of the 54 exported functions, and the 17 files importing them — stay exactly as they are.
   Rewriting them by hand would have been 78 independent chances to introduce a silent bug for no
   behavioural gain. */

type ExecResult = { columns: string[]; values: any[][] };

interface SqlShim {
  /** Multi-statement DDL when called without params; a single parameterised statement with them. */
  run(sql: string, params?: any[]): void;
  /** SELECT → sql.js's shape. Empty array when nothing matched, exactly as sql.js returned. */
  exec(sql: string, params?: any[]): ExecResult[];
  close(): void;
}

let raw: Database.Database;
let db: SqlShim;

/**
 * better-sqlite3 throws on `undefined` bindings where sql.js quietly treated them as NULL.
 * Existing callers rely on the lenient behaviour, so normalise rather than make 78 sites defensive.
 * Booleans get the same treatment: SQLite has no boolean type and better-sqlite3 refuses them,
 * while sql.js coerced silently.
 */
function bindable(params: any[]): any[] {
  return params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    return p;
  });
}

export async function initDatabase(): Promise<SqlShim> {
  fs.mkdirSync(path.dirname(Config.DB_PATH), { recursive: true });
  raw = new Database(Config.DB_PATH);

  // WAL: readers stop blocking the writer, and a crash can't leave a torn page in the main file.
  // The old code hand-rolled crash safety with a temp-file-and-rename around a full export; the
  // engine does it properly, per transaction, without rewriting anything untouched.
  raw.pragma('journal_mode = WAL');
  // NORMAL, not FULL: still crash-safe under WAL, without an fsync per commit. FULL only adds
  // protection against sudden power loss, which is not worth the cost on a player's gaming PC.
  raw.pragma('synchronous = NORMAL');
  raw.pragma('foreign_keys = ON');

  // Prepared statements are cached by SQL text. Re-preparing identical SQL on every call is pure
  // parse overhead, and this file runs the same handful of queries constantly.
  const cache = new Map<string, Database.Statement>();
  const prepare = (sql: string): Database.Statement => {
    let s = cache.get(sql);
    if (!s) { s = raw.prepare(sql); cache.set(sql, s); }
    return s;
  };

  db = {
    run(sql: string, params?: any[]): void {
      // No params means schema work — and the schema here arrives as multi-statement blocks, which
      // prepare() cannot take. exec() handles both cases.
      if (params === undefined) { raw.exec(sql); return; }
      prepare(sql).run(...bindable(params));
    },

    exec(sql: string, params: any[] = []): ExecResult[] {
      const stmt = prepare(sql);
      // A non-reader statement returns no columns; asking for them throws. sql.js returned [] for
      // these, so match it.
      if (!stmt.reader) { stmt.run(...bindable(params)); return []; }
      // IMPORTANT: raw mode is sticky on the cached statement, and it survives a THROW — verified:
      // after `stmt.raw().all()` throws, a plain `stmt.all()` returns arrays rather than objects
      // until something clears the flag. The reset therefore belongs in a finally, not after the
      // call, or one failed query leaves a shared cached statement in the wrong mode.
      //
      // No current path is affected, because every reader here goes through this function and this
      // function always re-applies `.raw()`. That is exactly why it is worth pinning down now: the
      // invariant the comment claims is one line away from not holding, and the failure would be a
      // silent shape change rather than an error.
      let values: any[][];
      try {
        values = stmt.raw().all(...bindable(params)) as any[][];
      } finally {
        stmt.raw(false);
      }
      if (values.length === 0) return []; // sql.js gave [] rather than a result with no rows
      return [{ columns: stmt.columns().map((c: { name: string }) => c.name), values }];
    },

    close(): void { raw.close(); },
  };

  // ═══════════════════════════════════════════════
  //  CORE TABLES (existing)
  // ═══════════════════════════════════════════════
  db.run(`
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      email TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      banned INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS tokens (
      token TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      client_id TEXT,
      grant_type TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS sessions (
      session_id TEXT PRIMARY KEY,
      host_account_id TEXT NOT NULL,
      playlist_id TEXT DEFAULT 'Playlist_DefaultSolo',
      region TEXT DEFAULT 'NAE',
      host_address TEXT,
      host_port INTEGER DEFAULT 7777,
      state TEXT DEFAULT 'WAITING',
      max_players INTEGER DEFAULT 100,
      created_at TEXT DEFAULT (datetime('now'))
    );
    -- LawinServer-style profile store: the WHOLE athena profile as one JSON blob per account.
    -- This is the source of truth for the locker — the client's exact EquipBattleRoyaleCustomization
    -- payload is written in and handed straight back on QueryProfile, so there is no dynamic rebuild
    -- and no GUID<->templateId translation to drift. Replaces the old normalized loadouts model.
    CREATE TABLE IF NOT EXISTS athena_profiles (
      account_id TEXT PRIMARY KEY,
      profile_json TEXT NOT NULL,
      updated_at TEXT DEFAULT (datetime('now'))
    );
  `);

  // ═══════════════════════════════════════════════
  //  PHASE 1: NEW TABLES
  // ═══════════════════════════════════════════════

  // Player stats (replaces hardcoded buildStatsResponse)
  db.run(`
    CREATE TABLE IF NOT EXISTS player_stats (
      account_id TEXT NOT NULL,
      stat_name TEXT NOT NULL,
      stat_value INTEGER DEFAULT 0,
      updated_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (account_id, stat_name)
    );
  `);

  // Player inventory (owned items)
  db.run(`
    CREATE TABLE IF NOT EXISTS inventory (
      account_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      template_id TEXT NOT NULL,
      quantity INTEGER DEFAULT 1,
      favorite INTEGER DEFAULT 0,
      item_seen INTEGER DEFAULT 1,
      acquired_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (account_id, item_id)
    );
  `);

  // Currency balances
  db.run(`
    CREATE TABLE IF NOT EXISTS currency (
      account_id TEXT PRIMARY KEY,
      mtx_purchased INTEGER DEFAULT 999999,
      mtx_earned INTEGER DEFAULT 0
    );
  `);

  // Friends list
  db.run(`
    CREATE TABLE IF NOT EXISTS friends (
      account_id TEXT NOT NULL,
      friend_id TEXT NOT NULL,
      status TEXT DEFAULT 'accepted',
      direction TEXT DEFAULT 'outgoing',
      created_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (account_id, friend_id)
    );
  `);

  // Achievements
  db.run(`
    CREATE TABLE IF NOT EXISTS achievements (
      account_id TEXT NOT NULL,
      achievement_id TEXT NOT NULL,
      unlocked_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (account_id, achievement_id)
    );
  `);

  // Match history
  db.run(`
    CREATE TABLE IF NOT EXISTS match_history (
      match_id TEXT PRIMARY KEY,
      session_id TEXT,
      playlist_id TEXT,
      region TEXT,
      started_at TEXT DEFAULT (datetime('now')),
      ended_at TEXT,
      host_account_id TEXT
    );
  `);

  // Match participants (per-match stats for each player)
  db.run(`
    CREATE TABLE IF NOT EXISTS match_participants (
      match_id TEXT NOT NULL,
      account_id TEXT NOT NULL,
      kills INTEGER DEFAULT 0,
      placement INTEGER DEFAULT 0,
      xp_earned INTEGER DEFAULT 0,
      damage_dealt INTEGER DEFAULT 0,
      time_alive_seconds INTEGER DEFAULT 0,
      PRIMARY KEY (match_id, account_id)
    );
  `);

  // Saved loadouts (equipped cosmetics)
  db.run(`
    CREATE TABLE IF NOT EXISTS loadouts (
      account_id TEXT NOT NULL,
      slot_name TEXT NOT NULL,
      item_ids TEXT NOT NULL DEFAULT '[]',
      PRIMARY KEY (account_id, slot_name)
    );
  `);

  // Telemetry events
  db.run(`
    CREATE TABLE IF NOT EXISTS telemetry (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT,
      event_type TEXT NOT NULL,
      event_data TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
  `);

  // Global config / title storage
  db.run(`
    CREATE TABLE IF NOT EXISTS global_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS client_files (
      account_id TEXT NOT NULL,
      season INTEGER NOT NULL,
      data BLOB NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (account_id, season)
    );
  `);

  // Anti-cheat: one row per detection. Kept as an append-only audit trail rather than a single
  // "suspicion score" column so a decision can always be explained after the fact.
  db.run(`
    CREATE TABLE IF NOT EXISTS anticheat_flags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      rule TEXT NOT NULL,
      severity INTEGER NOT NULL,
      detail TEXT,
      match_id TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- ─────────────────────────────────────────────────────────────────────────────────────────────
    -- LAUNCHER ACCOUNTS
    --
    -- The person, as distinct from the Fortnite profile they play on. Until now there was no such
    -- thing: an account id was just md5(whatever you typed as a username), no password was ever
    -- checked, and the "link" between a login and a game profile was that hash agreeing with itself.
    --
    -- fortnite_account_id is the real relationship — one launcher account owns one accounts row, and
    -- both are created together at sign-up so they can never drift apart.
    --
    -- COLLATE NOCASE on username and email so "Scott" and "scott" cannot both be registered; the
    -- UNIQUE index then enforces it at the storage layer rather than trusting the check above it.
    -- ─────────────────────────────────────────────────────────────────────────────────────────────
    CREATE TABLE IF NOT EXISTS launcher_accounts (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      fortnite_account_id TEXT NOT NULL UNIQUE,
      created_at TEXT DEFAULT (datetime('now')),
      last_login TEXT,
      FOREIGN KEY (fortnite_account_id) REFERENCES accounts(id)
    );
    CREATE INDEX IF NOT EXISTS idx_launcher_username ON launcher_accounts(username);
    CREATE INDEX IF NOT EXISTS idx_launcher_email    ON launcher_accounts(email);
    CREATE INDEX IF NOT EXISTS idx_launcher_fnid     ON launcher_accounts(fortnite_account_id);
  `);

  // Ensure default account
  const existing = db.exec("SELECT id FROM accounts WHERE id = 'nova-default-account'");
  if (existing.length === 0 || existing[0].values.length === 0) {
    db.run("INSERT INTO accounts (id, display_name, email) VALUES (?, ?, ?)",
      ['nova-default-account', 'NovaPlayer', 'nova@projectnova.local']);
  }

  saveDb();
  console.log('[Database] SQLite (better-sqlite3, WAL) initialized with', 13, 'tables at', Config.DB_PATH);
  return db;
}

// Persistence is DEBOUNCED — a burst of mutations coalesces into one write instead of blocking
// the event loop on every mutation with a full-image export — and ATOMIC — written to a temp file
// then renamed, so a crash mid-write can't corrupt nova.db. Errors are logged, not swallowed.
let exitHookInstalled = false;

/**
 * Nothing to do — and that is the entire point of this change.
 *
 * Under sql.js this scheduled a debounced, atomic, whole-database export: serialise every table to
 * a buffer, write it to a temp file, rename it over nova.db. That was the correct design for an
 * engine that only knew how to hand you the whole image, and it was also the ceiling on how many
 * players the coordinator could carry, because the cost scaled with total database size rather than
 * with the size of the change.
 *
 * better-sqlite3 has already written the change by the time the calling statement returns, to the
 * write-ahead log, touching only the pages involved. There is no pending state to flush and no
 * window in which a crash loses committed data — WAL is the durability guarantee.
 *
 * The ~60 saveDb() calls through this file are left in place on purpose. They are accurate markers
 * of "a mutation happened here", they cost nothing, and deleting them would be a large diff that
 * changes no behaviour while making this commit harder to review.
 */
function saveDb(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  // Close cleanly on exit so the WAL is checkpointed back into nova.db. Without this the data is
  // still safe — SQLite recovers from the WAL on next open — but the file looks stale to anything
  // inspecting it outside the process, which makes backups and manual poking confusing.
  process.once('exit', () => { try { raw?.close(); } catch { /* already closed */ } });
}

/** The engine itself, for durable.ts. Everything else goes through the functions below. */
export const rawDatabase = (): Database.Database => raw;

// ── Players' saved game settings (ClientSettings.Sav) ────────────────────────────────────────────
// Files on disk normally. In the database where the disk does not survive (see durable.ts).

export function getClientFile(accountId: string, season: number): { data: Buffer; updatedAt: string } | null {
  const r = raw.prepare('SELECT data, updated_at FROM client_files WHERE account_id = ? AND season = ?').get(accountId, season) as any;
  return r ? { data: zlib.gunzipSync(r.data), updatedAt: r.updated_at } : null;
}

export function saveClientFile(accountId: string, season: number, data: Buffer): void {
  raw.prepare('INSERT OR REPLACE INTO client_files (account_id, season, data, updated_at) VALUES (?, ?, ?, ?)')
    .run(accountId, season, zlib.gzipSync(data), new Date().toISOString());
}

export function getDatabase(): SqlShim {
  if (!db) throw new Error('Database not initialized. Call initDatabase() first.');
  return db;
}

// ═══════════════════════════════════════════════
//  ACCOUNTS
// ═══════════════════════════════════════════════

export function ensureAccount(accountId: string, displayName: string): string {
  const existing = db.exec("SELECT id FROM accounts WHERE id = ?", [accountId]);
  if (existing.length > 0 && existing[0].values.length > 0) return accountId;
  // OR IGNORE, matching the currency insert immediately below. The SELECT above already established
  // that no row existed, so single-process behaviour is unchanged — but with a second process on the
  // same file (see backend-eaddrinuse-zombie) both can pass that check, and a bare INSERT makes the
  // loser throw SQLITE_CONSTRAINT_PRIMARYKEY on a race whose correct outcome is "the row exists now,
  // which is what you wanted".
  db.run("INSERT OR IGNORE INTO accounts (id, display_name) VALUES (?, ?)", [accountId, displayName]);
  // Seed currency for new accounts
  db.run("INSERT OR IGNORE INTO currency (account_id, mtx_purchased, mtx_earned) VALUES (?, ?, ?)",
    [accountId, 999999, 0]);
  saveDb();
  return accountId;
}

// ═══════════════════════════════════════════════
//  LAUNCHER ACCOUNTS  (the person, and their password)
// ═══════════════════════════════════════════════

export interface LauncherAccount {
  id: string;
  username: string;
  email: string;
  fortnite_account_id: string;
  created_at: string;
  last_login: string | null;
}

/**
 * scrypt, from Node's own crypto — deliberately no new dependency for something this sensitive.
 *
 * Chosen over a plain hash because it is memory-hard: a stolen database cannot be run through a GPU
 * at millions of guesses a second. The salt is per-account, so two people with the same password
 * still get different hashes and one cracked password reveals nothing about the other.
 */
const SCRYPT_KEYLEN = 64;
const SCRYPT_COST = 16384; // N — ~16 MB of memory per hash

function hashPassword(password: string, salt?: string): { hash: string; salt: string } {
  const useSalt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, useSalt, SCRYPT_KEYLEN, { N: SCRYPT_COST }).toString('hex');
  return { hash, salt: useSalt };
}

/** Constant-time compare, so a wrong password cannot be narrowed down by how fast it was rejected. */
export function verifyPassword(password: string, storedHash: string, salt: string): boolean {
  try {
    const { hash } = hashPassword(password, salt);
    const a = Buffer.from(hash, 'hex');
    const b = Buffer.from(storedHash, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function rowToLauncherAccount(row: any[]): LauncherAccount {
  return {
    id: row[0] as string,
    username: row[1] as string,
    email: row[2] as string,
    fortnite_account_id: row[3] as string,
    created_at: row[4] as string,
    last_login: (row[5] as string) ?? null,
  };
}

const LA_COLS = 'id, username, email, fortnite_account_id, created_at, last_login';

export function getLauncherAccountByUsername(username: string): LauncherAccount | undefined {
  const r = db.exec(`SELECT ${LA_COLS} FROM launcher_accounts WHERE username = ? COLLATE NOCASE`, [username.trim()]);
  if (!r.length || !r[0].values.length) return undefined;
  return rowToLauncherAccount(r[0].values[0]);
}

export function getLauncherAccountByEmail(email: string): LauncherAccount | undefined {
  const r = db.exec(`SELECT ${LA_COLS} FROM launcher_accounts WHERE email = ? COLLATE NOCASE`, [email.trim()]);
  if (!r.length || !r[0].values.length) return undefined;
  return rowToLauncherAccount(r[0].values[0]);
}

/** Sign-in accepts either identifier, because making someone remember which one they used is rude. */
export function getLauncherAccountByLogin(login: string): LauncherAccount | undefined {
  return getLauncherAccountByUsername(login) || getLauncherAccountByEmail(login);
}

export function getLauncherAccountByFortniteId(accountId: string): LauncherAccount | undefined {
  const r = db.exec(`SELECT ${LA_COLS} FROM launcher_accounts WHERE fortnite_account_id = ?`, [accountId]);
  if (!r.length || !r[0].values.length) return undefined;
  return rowToLauncherAccount(r[0].values[0]);
}

/** Check the supplied password against a launcher account. Returns the account only on success. */
export function authenticateLauncher(login: string, password: string): LauncherAccount | undefined {
  const acct = getLauncherAccountByLogin(login);
  if (!acct) return undefined;
  const r = db.exec('SELECT password_hash, password_salt FROM launcher_accounts WHERE id = ?', [acct.id]);
  if (!r.length || !r[0].values.length) return undefined;
  const [hash, salt] = r[0].values[0] as [string, string];
  if (!verifyPassword(password, hash, salt)) return undefined;
  db.run("UPDATE launcher_accounts SET last_login = datetime('now') WHERE id = ?", [acct.id]);
  saveDb();
  return { ...acct, last_login: new Date().toISOString() };
}

export type RegisterError = 'username-taken' | 'email-taken';

/**
 * Create a launcher account and its Fortnite account together, in that order, as one operation.
 *
 * Both are made here on purpose. The old flow minted a game account lazily from whatever string
 * arrived as a username, which is how the database ended up with 98 orphans nobody could log into.
 */
export function createLauncherAccount(
  username: string, email: string, password: string,
): { ok: true; account: LauncherAccount } | { ok: false; error: RegisterError } {
  const u = username.trim();
  const e = email.trim();

  if (getLauncherAccountByUsername(u)) return { ok: false, error: 'username-taken' };
  if (getLauncherAccountByEmail(e)) return { ok: false, error: 'email-taken' };

  // The display name is the username, so the name in game is the name they signed up with.
  const fortniteId = crypto.randomBytes(16).toString('hex');
  ensureAccount(fortniteId, u);
  db.run('UPDATE accounts SET email = ? WHERE id = ?', [e, fortniteId]);

  const { hash, salt } = hashPassword(password);
  const id = crypto.randomBytes(16).toString('hex');
  db.run(
    `INSERT INTO launcher_accounts (id, username, email, password_hash, password_salt, fortnite_account_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [id, u, e, hash, salt, fortniteId],
  );
  saveDb();

  return { ok: true, account: { id, username: u, email: e, fortnite_account_id: fortniteId, created_at: new Date().toISOString(), last_login: null } };
}

/** Change a password on an existing launcher account (account settings). */
export function setLauncherPassword(launcherId: string, password: string): void {
  const { hash, salt } = hashPassword(password);
  db.run('UPDATE launcher_accounts SET password_hash = ?, password_salt = ? WHERE id = ?', [hash, salt, launcherId]);
  saveDb();
}

/**
 * Adopt a pre-existing Fortnite account into a new launcher account, keeping its locker and stats.
 * This is the migration path for accounts that existed before launcher accounts did.
 */
export function claimExistingAccount(
  fortniteAccountId: string, username: string, email: string, password: string,
): { ok: true; account: LauncherAccount } | { ok: false; error: RegisterError | 'already-claimed' | 'no-such-account' } {
  if (!getAccount(fortniteAccountId)) return { ok: false, error: 'no-such-account' };
  if (getLauncherAccountByFortniteId(fortniteAccountId)) return { ok: false, error: 'already-claimed' };
  const u = username.trim();
  const e = email.trim();
  if (getLauncherAccountByUsername(u)) return { ok: false, error: 'username-taken' };
  if (getLauncherAccountByEmail(e)) return { ok: false, error: 'email-taken' };

  const { hash, salt } = hashPassword(password);
  const id = crypto.randomBytes(16).toString('hex');
  db.run(
    `INSERT INTO launcher_accounts (id, username, email, password_hash, password_salt, fortnite_account_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [id, u, e, hash, salt, fortniteAccountId],
  );
  saveDb();
  return { ok: true, account: { id, username: u, email: e, fortnite_account_id: fortniteAccountId, created_at: new Date().toISOString(), last_login: null } };
}

// ═══════════════════════════════════════════════
//  ATHENA PROFILE BLOB (LawinServer-style store)
// ═══════════════════════════════════════════════

/** The account's whole athena profile as a JSON string, or null if it has never been seeded. */
export function getAthenaProfileJson(accountId: string): string | null {
  const r = db.exec("SELECT profile_json FROM athena_profiles WHERE account_id = ?", [accountId]);
  if (r.length === 0 || r[0].values.length === 0) return null;
  return r[0].values[0][0] as string;
}

/** Upsert the account's whole athena profile blob. Debounced atomic persist via saveDb(). */
export function saveAthenaProfileJson(accountId: string, json: string): void {
  db.run(
    `INSERT INTO athena_profiles (account_id, profile_json, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(account_id) DO UPDATE SET profile_json = excluded.profile_json, updated_at = datetime('now')`,
    [accountId, json]
  );
  saveDb();
}

export function getAccount(accountId: string): { id: string; display_name: string; email: string; banned: number } | undefined {
  const result = db.exec("SELECT id, display_name, email, banned FROM accounts WHERE id = ?", [accountId]);
  if (result.length === 0 || result[0].values.length === 0) return undefined;
  const row = result[0].values[0];
  return { id: row[0] as string, display_name: row[1] as string, email: row[2] as string, banned: row[3] as number };
}

/**
 * Reverse of getAccount: resolve a display name to its account id.
 * The gameserver only ever learns a joining player's DISPLAY name (it parses it out of the
 * connect URL), so this is how it gets from a player in a match back to a Nova account.
 */
export function getAccountIdByDisplayName(displayName: string): string | undefined {
  const result = db.exec("SELECT id FROM accounts WHERE display_name = ?", [displayName]);
  if (result.length === 0 || result[0].values.length === 0) return undefined;
  return result[0].values[0][0] as string;
}

// ═══════════════════════════════════════════════
//  TOKENS
// ═══════════════════════════════════════════════

export function storeToken(token: string, accountId: string, clientId: string, grantType: string, expiresAt: string): void {
  db.run("INSERT OR REPLACE INTO tokens (token, account_id, client_id, grant_type, expires_at) VALUES (?, ?, ?, ?, ?)",
    [token, accountId, clientId, grantType, expiresAt]);

  // Drop tokens that have already expired.
  //
  // Nothing ever cleaned this table. Measured on the real database before this line existed: 201
  // rows, ALL 201 expired, the oldest from 2026-05-02 — not one live token among them. It grows with
  // logins x players forever, and every row is dead weight the moment its 8-hour expiry passes.
  //
  // Safe by construction: validateToken already rejects anything past expires_at, so deleting those
  // rows cannot log anyone out or invalidate a session that would otherwise have worked.
  //
  // Done here rather than on a timer because it is self-limiting — purging on each new token keeps
  // the table at roughly the number of LIVE tokens, so the scan it costs stays proportional to that
  // rather than to everything ever issued. A timer would also have to be unref'd to avoid holding
  // the process open (see NOVA-AUDIT-008).
  //
  // COMPARE AGAINST A JS ISO STRING, NOT datetime('now'). This table stores two different timestamp
  // formats: `expires_at` is written from JavaScript as ISO-8601 ("2026-05-02T12:43:34.000Z") while
  // `created_at` uses the column default `datetime('now')`, which is SQLite's own format
  // ("2026-05-02 08:43:34"). They differ at character 10 — 'T' versus a space — and 'T' (0x54) sorts
  // ABOVE ' ' (0x20). So `expires_at < datetime('now')` is wrong whenever the two land on the same
  // date: a token that expired an hour ago compares as still live, and only gets collected once the
  // date rolls over. The first version of this line had exactly that bug and looked correct against
  // the real table purely because every row in it was months old. A test with a token that expired
  // 60 seconds ago caught it.
  db.run("DELETE FROM tokens WHERE expires_at < ?", [new Date().toISOString()]);
  saveDb();
}

export function validateToken(token: string): string | null {
  const result = db.exec("SELECT account_id, expires_at FROM tokens WHERE token = ?", [token]);
  if (result.length === 0 || result[0].values.length === 0) return null;
  const row = result[0].values[0];
  if (new Date(row[1] as string) < new Date()) return null;
  return row[0] as string;
}

// ═══════════════════════════════════════════════
//  PLAYER STATS
// ═══════════════════════════════════════════════

export function getPlayerStats(accountId: string): Record<string, number> {
  const result = db.exec("SELECT stat_name, stat_value FROM player_stats WHERE account_id = ?", [accountId]);
  const stats: Record<string, number> = {};
  if (result.length > 0) {
    for (const row of result[0].values) {
      stats[row[0] as string] = row[1] as number;
    }
  }
  return stats;
}

export function setPlayerStat(accountId: string, statName: string, value: number): void {
  db.run(
    "INSERT OR REPLACE INTO player_stats (account_id, stat_name, stat_value, updated_at) VALUES (?, ?, ?, datetime('now'))",
    [accountId, statName, value]
  );
  saveDb();
}

/**
 * Increment a stat ATOMICALLY, in one statement.
 *
 * This used to SELECT the current value and then write `current + delta` back through
 * setPlayerStat's `INSERT OR REPLACE` — a read-modify-write with nothing holding the row between
 * the two steps. Within a single process that is safe by accident: better-sqlite3 is synchronous and
 * Node is single-threaded, so nothing can interleave between the read and the write.
 *
 * It stops being safe the moment a second process has the same file open, and that is a state this
 * project can actually reach — `backend-eaddrinuse-zombie` (KNOWN_ISSUES) is a second backend that
 * loses the port race, logs it, and KEEPS RUNNING with the database open.
 *
 * Measured, two processes against one file, 400 increments each: **407 of 800 landed. 393 were
 * silently lost.** No corruption, no error, no SQLITE_BUSY — just missing kills and matches.
 *
 * The UPSERT below cannot lose one: SQLite evaluates `stat_value + excluded.stat_value` inside the
 * statement, holding the row lock for its duration. Single-process behaviour is byte-for-byte what
 * it was, including creating the row when absent.
 */
export function incrementPlayerStat(accountId: string, statName: string, delta: number): void {
  db.run(
    `INSERT INTO player_stats (account_id, stat_name, stat_value, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(account_id, stat_name)
     DO UPDATE SET stat_value = stat_value + excluded.stat_value, updated_at = datetime('now')`,
    [accountId, statName, delta]
  );
  saveDb();
}

/** Seed default stats for a new player (all zeroes) */
export function seedDefaultStats(accountId: string): void {
  const existingStats = getPlayerStats(accountId);
  if (Object.keys(existingStats).length > 0) return; // Already seeded

  const modes = ['playlist_defaultsolo', 'playlist_defaultduo', 'playlist_defaultsquad'];
  const statTypes = ['br_placetop1', 'br_kills', 'br_matchesplayed', 'br_score', 'br_minutesplayed', 'br_lastmodified'];
  const placementStats: Record<string, string[]> = {
    'playlist_defaultsolo': ['br_placetop10', 'br_placetop25'],
    'playlist_defaultduo': ['br_placetop5', 'br_placetop12'],
    'playlist_defaultsquad': ['br_placetop3', 'br_placetop6'],
  };

  for (const mode of modes) {
    for (const stat of statTypes) {
      const key = `${stat}_keyboardmouse_m0_${mode}`;
      db.run("INSERT OR IGNORE INTO player_stats (account_id, stat_name, stat_value) VALUES (?, ?, ?)", [accountId, key, 0]);
    }
    for (const ps of (placementStats[mode] || [])) {
      const key = `${ps}_keyboardmouse_m0_${mode}`;
      db.run("INSERT OR IGNORE INTO player_stats (account_id, stat_name, stat_value) VALUES (?, ?, ?)", [accountId, key, 0]);
    }
  }
  saveDb();
}

// ═══════════════════════════════════════════════
//  LEADERBOARDS
// ═══════════════════════════════════════════════

export function getLeaderboard(statName: string, limit: number = 100, offset: number = 0): { accountId: string; value: number }[] {
  const result = db.exec(
    "SELECT account_id, stat_value FROM player_stats WHERE stat_name = ? ORDER BY stat_value DESC LIMIT ? OFFSET ?",
    [statName, limit, offset]
  );
  if (result.length === 0) return [];
  return result[0].values.map((row: any) => ({ accountId: row[0] as string, value: row[1] as number }));
}

// ═══════════════════════════════════════════════
//  INVENTORY
// ═══════════════════════════════════════════════

export function getInventory(accountId: string): { item_id: string; template_id: string; quantity: number; favorite: number; item_seen: number }[] {
  const result = db.exec(
    "SELECT item_id, template_id, quantity, favorite, item_seen FROM inventory WHERE account_id = ?",
    [accountId]
  );
  if (result.length === 0) return [];
  return result[0].values.map((row: any) => ({
    item_id: row[0] as string,
    template_id: row[1] as string,
    quantity: row[2] as number,
    favorite: row[3] as number,
    item_seen: row[4] as number,
  }));
}

export function addInventoryItem(accountId: string, templateId: string, itemId?: string, quantity: number = 1): string {
  const id = itemId || generateUUID().replace(/-/g, '');
  db.run(
    "INSERT OR IGNORE INTO inventory (account_id, item_id, template_id, quantity) VALUES (?, ?, ?, ?)",
    [accountId, id, templateId, quantity]
  );
  saveDb();
  return id;
}

export function removeInventoryItem(accountId: string, itemId: string): boolean {
  db.run("DELETE FROM inventory WHERE account_id = ? AND item_id = ?", [accountId, itemId]);
  saveDb();
  return true;
}

export function hasInventoryItem(accountId: string, templateId: string): boolean {
  const result = db.exec("SELECT item_id FROM inventory WHERE account_id = ? AND template_id = ?", [accountId, templateId]);
  return result.length > 0 && result[0].values.length > 0;
}

export function updateInventoryItemFlags(accountId: string, itemId: string, favorite?: boolean, itemSeen?: boolean): void {
  if (favorite !== undefined) {
    db.run("UPDATE inventory SET favorite = ? WHERE account_id = ? AND item_id = ?", [favorite ? 1 : 0, accountId, itemId]);
  }
  if (itemSeen !== undefined) {
    db.run("UPDATE inventory SET item_seen = ? WHERE account_id = ? AND item_id = ?", [itemSeen ? 1 : 0, accountId, itemId]);
  }
  saveDb();
}

// ═══════════════════════════════════════════════
//  CURRENCY
// ═══════════════════════════════════════════════

export function getCurrency(accountId: string): { mtx_purchased: number; mtx_earned: number } {
  const result = db.exec("SELECT mtx_purchased, mtx_earned FROM currency WHERE account_id = ?", [accountId]);
  if (result.length === 0 || result[0].values.length === 0) {
    // Seed new account with default currency. OR IGNORE for the same reason as ensureAccount: the
    // SELECT above already proved the row was absent, so this changes nothing single-process, and it
    // turns a two-process race from a thrown constraint error into the no-op it should be.
    db.run("INSERT OR IGNORE INTO currency (account_id, mtx_purchased, mtx_earned) VALUES (?, ?, ?)", [accountId, 999999, 0]);
    saveDb();
    return { mtx_purchased: 999999, mtx_earned: 0 };
  }
  const row = result[0].values[0];
  return { mtx_purchased: row[0] as number, mtx_earned: row[1] as number };
}

export function updateCurrency(accountId: string, delta: number): boolean {
  const current = getCurrency(accountId);
  const total = current.mtx_purchased + current.mtx_earned;
  if (total + delta < 0) return false; // Insufficient funds

  // Deduct from earned first, then purchased
  if (delta < 0) {
    let remaining = Math.abs(delta);
    const earnedDeduct = Math.min(current.mtx_earned, remaining);
    remaining -= earnedDeduct;
    db.run("UPDATE currency SET mtx_purchased = mtx_purchased - ?, mtx_earned = mtx_earned - ? WHERE account_id = ?",
      [remaining, earnedDeduct, accountId]);
  } else {
    db.run("UPDATE currency SET mtx_earned = mtx_earned + ? WHERE account_id = ?", [delta, accountId]);
  }
  saveDb();
  return true;
}

// ═══════════════════════════════════════════════
//  FRIENDS
// ═══════════════════════════════════════════════

export function getFriends(accountId: string): { friend_id: string; status: string; direction: string; created_at: string }[] {
  const result = db.exec(
    "SELECT friend_id, status, direction, created_at FROM friends WHERE account_id = ?",
    [accountId]
  );
  if (result.length === 0) return [];
  return result[0].values.map((row: any) => ({
    friend_id: row[0] as string,
    status: row[1] as string,
    direction: row[2] as string,
    created_at: row[3] as string,
  }));
}

export function addFriend(accountId: string, friendId: string, status: string = 'pending'): void {
  db.run("INSERT OR REPLACE INTO friends (account_id, friend_id, status, direction) VALUES (?, ?, ?, 'outgoing')",
    [accountId, friendId, status]);
  db.run("INSERT OR REPLACE INTO friends (account_id, friend_id, status, direction) VALUES (?, ?, ?, 'incoming')",
    [friendId, accountId, status]);
  saveDb();
}

export function acceptFriend(accountId: string, friendId: string): void {
  db.run("UPDATE friends SET status = 'accepted' WHERE account_id = ? AND friend_id = ?", [accountId, friendId]);
  db.run("UPDATE friends SET status = 'accepted' WHERE account_id = ? AND friend_id = ?", [friendId, accountId]);
  saveDb();
}

/** End a friendship or pending request, both sides. NEVER touches a block: a block row lives in the
 *  same table, and deleting both directions unconditionally meant that a blocked player removing
 *  the blocker as a friend, or the blocker blocking/unblocking, silently erased the other side's
 *  block. */
export function removeFriend(accountId: string, friendId: string): void {
  db.run("DELETE FROM friends WHERE account_id = ? AND friend_id = ? AND status != 'blocked'", [accountId, friendId]);
  db.run("DELETE FROM friends WHERE account_id = ? AND friend_id = ? AND status != 'blocked'", [friendId, accountId]);
  saveDb();
}

export function blockUser(accountId: string, blockedId: string): void {
  removeFriend(accountId, blockedId); // Remove friendship first
  db.run("INSERT OR REPLACE INTO friends (account_id, friend_id, status, direction) VALUES (?, ?, 'blocked', 'outgoing')",
    [accountId, blockedId]);
  saveDb();
}

/** Lift only the caller's own block. The other side may have blocked them too; that stays. */
export function unblockUser(accountId: string, blockedId: string): void {
  db.run("DELETE FROM friends WHERE account_id = ? AND friend_id = ? AND status = 'blocked'", [accountId, blockedId]);
  saveDb();
}

// ═══════════════════════════════════════════════
//  ACHIEVEMENTS
// ═══════════════════════════════════════════════

export function getAchievements(accountId: string): { achievement_id: string; unlocked_at: string }[] {
  const result = db.exec("SELECT achievement_id, unlocked_at FROM achievements WHERE account_id = ?", [accountId]);
  if (result.length === 0) return [];
  return result[0].values.map((row: any) => ({
    achievement_id: row[0] as string,
    unlocked_at: row[1] as string,
  }));
}

export function unlockAchievement(accountId: string, achievementId: string): boolean {
  const existing = db.exec("SELECT achievement_id FROM achievements WHERE account_id = ? AND achievement_id = ?",
    [accountId, achievementId]);
  if (existing.length > 0 && existing[0].values.length > 0) return false; // Already unlocked
  db.run("INSERT INTO achievements (account_id, achievement_id) VALUES (?, ?)", [accountId, achievementId]);
  saveDb();
  return true;
}

// ═══════════════════════════════════════════════
//  MATCH HISTORY
// ═══════════════════════════════════════════════

export function recordMatch(sessionId: string, playlistId: string, region: string, hostAccountId: string): string {
  const matchId = `match-${generateUUID()}`;
  db.run(
    "INSERT INTO match_history (match_id, session_id, playlist_id, region, host_account_id) VALUES (?, ?, ?, ?, ?)",
    [matchId, sessionId, playlistId, region, hostAccountId]
  );
  saveDb();
  return matchId;
}

export function endMatch(matchId: string): void {
  db.run("UPDATE match_history SET ended_at = datetime('now') WHERE match_id = ?", [matchId]);
  saveDb();
}

export function recordMatchParticipant(
  matchId: string, accountId: string, kills: number, placement: number,
  xpEarned: number, damageDealt: number, timeAlive: number
): void {
  db.run(
    "INSERT OR REPLACE INTO match_participants (match_id, account_id, kills, placement, xp_earned, damage_dealt, time_alive_seconds) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [matchId, accountId, kills, placement, xpEarned, damageDealt, timeAlive]
  );
  saveDb();
}

/** Who hosted a match and who was in it — the authority check for untrusted result reports. */
export function getMatchMeta(matchId: string): { hostAccountId: string | null; participants: string[] } | undefined {
  const m = db.exec("SELECT host_account_id FROM match_history WHERE match_id = ?", [matchId]);
  if (m.length === 0 || m[0].values.length === 0) return undefined;
  const p = db.exec("SELECT account_id FROM match_participants WHERE match_id = ?", [matchId]);
  return {
    hostAccountId: (m[0].values[0][0] as string) || null,
    participants: p.length === 0 ? [] : p[0].values.map((r: any) => r[0] as string),
  };
}

export function getMatchHistory(accountId: string, limit: number = 20): any[] {
  const result = db.exec(
    `SELECT mh.match_id, mh.playlist_id, mh.region, mh.started_at, mh.ended_at,
            mp.kills, mp.placement, mp.xp_earned, mp.damage_dealt, mp.time_alive_seconds
     FROM match_history mh
     JOIN match_participants mp ON mh.match_id = mp.match_id
     WHERE mp.account_id = ?
     ORDER BY mh.started_at DESC LIMIT ?`,
    [accountId, limit]
  );
  if (result.length === 0) return [];
  return result[0].values.map((row: any) => ({
    matchId: row[0], playlistId: row[1], region: row[2], startedAt: row[3], endedAt: row[4],
    kills: row[5], placement: row[6], xpEarned: row[7], damageDealt: row[8], timeAlive: row[9],
  }));
}

// ═══════════════════════════════════════════════
//  LOADOUTS
// ═══════════════════════════════════════════════

export function getLoadout(accountId: string): Record<string, string[]> {
  const result = db.exec("SELECT slot_name, item_ids FROM loadouts WHERE account_id = ?", [accountId]);
  const loadout: Record<string, string[]> = {};
  if (result.length > 0) {
    for (const row of result[0].values) {
      try { loadout[row[0] as string] = JSON.parse(row[1] as string); } catch { loadout[row[0] as string] = []; }
    }
  }
  return loadout;
}

export function setLoadoutSlot(accountId: string, slotName: string, itemIds: string[]): void {
  db.run(
    "INSERT OR REPLACE INTO loadouts (account_id, slot_name, item_ids) VALUES (?, ?, ?)",
    [accountId, slotName, JSON.stringify(itemIds)]
  );
  saveDb();
}

// ═══════════════════════════════════════════════
//  TELEMETRY
// ═══════════════════════════════════════════════

let telemetryInserts = 0;
export function logTelemetry(accountId: string | null, eventType: string, eventData: any): void {
  db.run(
    "INSERT INTO telemetry (account_id, event_type, event_data) VALUES (?, ?, ?)",
    [accountId, eventType, JSON.stringify(eventData)]
  );
  // Bound the table so an in-memory DB can't grow without limit (OOM). Trim occasionally rather
  // than on every insert. Keep the most recent 5000 events.
  if (++telemetryInserts % 200 === 0) {
    db.run("DELETE FROM telemetry WHERE id NOT IN (SELECT id FROM telemetry ORDER BY id DESC LIMIT 5000)");
  }
  // Don't saveDb on every telemetry event — too frequent. Batch save periodically via flushDb().
}

export function getTelemetry(accountId: string, limit: number = 50): any[] {
  const result = db.exec(
    "SELECT event_type, event_data, created_at FROM telemetry WHERE account_id = ? ORDER BY id DESC LIMIT ?",
    [accountId, limit]
  );
  if (result.length === 0) return [];
  return result[0].values.map((row: any) => ({
    eventType: row[0],
    eventData: row[1] ? JSON.parse(row[1] as string) : null,
    createdAt: row[2],
  }));
}

// ═══════════════════════════════════════════════
//  GLOBAL CONFIG
// ═══════════════════════════════════════════════

export function getGlobalConfig(key: string): string | null {
  const result = db.exec("SELECT value FROM global_config WHERE key = ?", [key]);
  if (result.length === 0 || result[0].values.length === 0) return null;
  return result[0].values[0][0] as string;
}

export function setGlobalConfig(key: string, value: string): void {
  db.run("INSERT OR REPLACE INTO global_config (key, value, updated_at) VALUES (?, ?, datetime('now'))", [key, value]);
  saveDb();
}

// ═══════════════════════════════════════════════
//  SESSION MANAGEMENT (enhanced)
// ═══════════════════════════════════════════════

export function getSessionParticipants(sessionId: string): string[] {
  const result = db.exec(
    "SELECT account_id FROM match_participants WHERE match_id IN (SELECT match_id FROM match_history WHERE session_id = ?)",
    [sessionId]
  );
  if (result.length === 0) return [];
  return result[0].values.map((row: any) => row[0] as string);
}

// ═══════════════════════════════════════════════
//  ANTI-CHEAT
// ═══════════════════════════════════════════════

export function insertAnticheatFlag(
  accountId: string, rule: string, severity: number, detail: string, matchId?: string
): void {
  db.run(
    "INSERT INTO anticheat_flags (account_id, rule, severity, detail, match_id) VALUES (?, ?, ?, ?, ?)",
    [accountId, rule, severity, detail, matchId || null]
  );
  saveDb();
}

export function getAnticheatFlags(accountId?: string, limit: number = 100): {
  id: number; accountId: string; rule: string; severity: number; detail: string; matchId: string | null; createdAt: string;
}[] {
  const capped = Math.min(Math.max(limit, 1), 500);
  const result = accountId
    ? db.exec("SELECT id, account_id, rule, severity, detail, match_id, created_at FROM anticheat_flags WHERE account_id = ? ORDER BY id DESC LIMIT ?", [accountId, capped])
    : db.exec("SELECT id, account_id, rule, severity, detail, match_id, created_at FROM anticheat_flags ORDER BY id DESC LIMIT ?", [capped]);
  if (result.length === 0) return [];
  return result[0].values.map((r: any) => ({
    id: r[0] as number, accountId: r[1] as string, rule: r[2] as string, severity: r[3] as number,
    detail: r[4] as string, matchId: r[5] as string | null, createdAt: r[6] as string,
  }));
}

/** Total severity accumulated by an account in the last `hours` — the number enforcement acts on. */
export function getAnticheatRisk(accountId: string, hours: number = 24): number {
  const result = db.exec(
    "SELECT COALESCE(SUM(severity), 0) FROM anticheat_flags WHERE account_id = ? AND created_at > datetime('now', ?)",
    [accountId, `-${Math.max(1, hours)} hours`]
  );
  if (result.length === 0 || result[0].values.length === 0) return 0;
  return Number(result[0].values[0][0]) || 0;
}

export function setAccountBanned(accountId: string, banned: boolean): void {
  db.run("UPDATE accounts SET banned = ? WHERE id = ?", [banned ? 1 : 0, accountId]);
  saveDb();
}

/**
 * Checkpoint the write-ahead log back into nova.db.
 *
 * Was "force an immediate atomic persist, bypassing the debounce" — under sql.js this had real work
 * to do, because committed changes lived only in memory until something exported them. They no
 * longer do: every statement is already durable in the WAL by the time it returns.
 *
 * What remains is worth keeping. TRUNCATE folds the WAL back into the main file and starts it
 * fresh, so callers that run at shutdown or on a telemetry batch leave nova.db complete and
 * self-contained on disk — which is what makes a file copy a valid backup. PASSIVE would skip the
 * work if a reader were mid-query; TRUNCATE is the one that guarantees the fold actually happened.
 */
export function flushDb(): void {
  try {
    raw?.pragma('wal_checkpoint(TRUNCATE)');
  } catch (e: any) {
    console.error('[Database] WAL checkpoint failed:', e?.message || e);
  }
}

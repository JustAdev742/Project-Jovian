/**
 * The durable copy must not lose or invent a row. Real SQLite, real Postgres (PGlite, in-process).
 *
 * Each test is a way data could go missing: a kind of write the triggers miss, a change made while
 * the previous one is being sent, the copy being unreachable, a redeploy with two servers alive.
 *
 * Run: npm test
 */
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { PGlite } from '@electric-sql/pglite';
import { Durable, DOCTOR_TABLES, type Query } from './durable';

const DB = path.join(os.tmpdir(), `nova-durable-${process.pid}.db`);
process.env.NOVA_DB_PATH = DB;

let pg: PGlite;
let schema: string;
let dbm: any;
let n = 0;
const open: Durable[] = [];

const query: Query = async (text, params) => (await pg.query(text, params as any[])).rows as any[];
/** A fresh server: an empty disk with only the tables, as after a sleep. */
function freshDisk(): Database.Database {
  const d = new Database(':memory:');
  d.exec(schema);
  return d;
}
async function server(disk: Database.Database, table: string, q: Query = query, tables?: any): Promise<Durable> {
  const d = new Durable(disk, q, { table, log: () => {}, tables });
  await d.start();
  open.push(d);
  return d;
}
const dump = (d: Database.Database, t: string) => d.prepare(`SELECT * FROM ${t}`).all().map((r) => JSON.stringify(r)).sort();
const table = () => `rows_${++n}`;

before(async () => {
  pg = new PGlite();
  dbm = await import('./database');
  await dbm.initDatabase();
  const { initDiagnosticStore } = await import('./services/nova/diagnostics.store');
  initDiagnosticStore();
  schema = (dbm.rawDatabase().prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'").all() as { sql: string }[]).map((r) => `${r.sql};`).join('\n');
});
after(async () => {
  for (const d of open) await d.stop(100).catch(() => {});
  await pg.close();
  dbm.rawDatabase().close();
  for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) { try { fs.unlinkSync(f); } catch { /* fine */ } }
});

describe('a server that slept comes back with everything', () => {
  test('except what guests did: that is never sent, whichever way it is written', async () => {
    const t = table(), disk = freshDisk(), G = `9e570000${'a'.repeat(24)}`, before = new Database(':memory:'); before.exec(schema);
    before.prepare('INSERT INTO accounts (id, display_name) VALUES (?, ?)').run(G, 'here already'); await (await server(before, t)).flush();
    const s = await server(disk, t), put = disk.prepare('INSERT INTO accounts (id, display_name) VALUES (?, ?)');
    put.run('real', 'Real'); put.run(G, 'Guest-1'); disk.prepare('UPDATE accounts SET banned = 1 WHERE id = ?').run(G);
    disk.prepare("INSERT INTO athena_profiles (account_id, profile_json) VALUES (?, '{}')").run(G); disk.prepare('INSERT INTO friends (account_id, friend_id) VALUES (?, ?)').run('real', G);
    disk.prepare('DELETE FROM accounts WHERE id = ?').run(G); await s.flush();
    const rows = (await query(`SELECT tbl, pk FROM ${t}`, [])).map((r: any) => `${r.tbl} ${r.pk}`);
    assert.ok(rows.some((r) => r === 'accounts ["real"]')); assert.ok(!rows.some((r) => r.includes('9e570000')), rows.join('\n'));
  });
  test('every kind of player data, written through the real functions, survives', async () => {
    const live = dbm.rawDatabase();
    const t = table();
    const a = await server(live, t);
    dbm.ensureAccount('a'.repeat(32), 'Alice');
    dbm.ensureAccount('b'.repeat(32), 'Bob "quote" ünï 🎮');
    dbm.addFriend('a'.repeat(32), 'b'.repeat(32), 'pending');
    dbm.acceptFriend('b'.repeat(32), 'a'.repeat(32));
    dbm.updateCurrency('a'.repeat(32), -1500);
    dbm.setPlayerStat('a'.repeat(32), 'br_kills', 7);
    dbm.saveAthenaProfileJson('a'.repeat(32), '{"rvn":3}');
    dbm.saveClientFile('a'.repeat(32), 7, Buffer.from([0, 255, 1, 2, 250]));
    dbm.setAccountBanned?.('b'.repeat(32), true);
    live.prepare("INSERT INTO launcher_accounts (id, username, email, password_hash, password_salt, fortnite_account_id) VALUES ('l1','alice','a@x','h','s',?)").run('a'.repeat(32));
    assert.equal(await a.flush(), true);

    const disk = freshDisk();
    await server(disk, t);
    for (const tb of ['accounts', 'launcher_accounts', 'athena_profiles', 'currency', 'friends', 'player_stats', 'global_config']) {
      assert.deepEqual(dump(disk, tb), dump(live, tb), tb);
    }
    assert.ok(dump(disk, 'accounts').length >= 2);
    assert.equal((disk.prepare('SELECT COUNT(*) c FROM _durable_dirty').get() as any).c, 0, 'restoring rows marked them as changes');
    assert.ok(dump(live, 'accounts').some((r) => r.includes('nova-default-account')), 'the row that predates the copy');
    await a.stop(1000);
    live.exec((live.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all() as any[]).map((r) => `DROP TRIGGER ${r.name};`).join(''));
  });

  test('an old database already on the disk is brought in, without replacing newer saved rows', async () => {
    const t = table();
    const first = freshDisk(); const a = await server(first, t);
    first.exec("INSERT INTO accounts (id, display_name) VALUES ('1', 'saved')");
    await a.stop(1000);
    const old = freshDisk();
    old.exec("INSERT INTO accounts (id, display_name) VALUES ('1', 'older'), ('2', 'only here'); INSERT INTO currency (account_id) VALUES ('2')");
    const b = await server(old, t);
    await b.flush();
    const back = freshDisk(); await server(back, t);
    assert.deepEqual(back.prepare('SELECT display_name d FROM accounts ORDER BY id').all().map((r: any) => r.d), ['saved', 'only here']);
    assert.equal(dump(back, 'currency').length, 1);
  });

  test('tokens and telemetry are not copied', async () => {
    const t = table();
    const disk = freshDisk();
    const d = await server(disk, t);
    disk.exec("INSERT INTO tokens (token, account_id, expires_at) VALUES ('t','a','2099'); INSERT INTO telemetry (event_type) VALUES ('x');");
    await d.flush();
    assert.equal((await query(`SELECT count(*)::int c FROM ${t}`, []))[0].c, 0);
  });
});

describe('every way a row can change is noticed', () => {
  let disk: Database.Database; let d: Durable; let t: string;
  beforeEach(async () => { t = table(); disk = freshDisk(); d = await server(disk, t); });
  const saved = async () => (await query(`SELECT data FROM ${t} WHERE tbl = 'accounts' ORDER BY pk`, [])).map((r) => JSON.parse(r.data).display_name);
  const add = (id: string, name: string, how = 'INSERT') => disk.prepare(`${how} INTO accounts (id, display_name) VALUES (?, ?)`).run(id, name);

  test('insert, update, replace, upsert, ignore, delete', async () => {
    add('1', 'one'); add('2', 'two'); add('3', 'three'); await d.flush();
    disk.prepare("UPDATE accounts SET display_name = 'ONE' WHERE id = '1'").run();
    add('2', 'TWO', 'INSERT OR REPLACE');
    disk.prepare("INSERT INTO accounts (id, display_name) VALUES ('3', 'x') ON CONFLICT(id) DO UPDATE SET display_name = 'THREE'").run();
    add('4', 'four', 'INSERT OR IGNORE'); add('4', 'ignored', 'INSERT OR IGNORE');
    await d.flush();
    assert.deepEqual(await saved(), ['ONE', 'TWO', 'THREE', 'four']);
    disk.prepare("DELETE FROM accounts WHERE id IN ('1','3')").run();
    await d.flush();
    assert.deepEqual(await saved(), ['TWO', 'four']);
  });

  test('a changed key removes the old row and saves the new one', async () => {
    add('1', 'one'); await d.flush();
    disk.prepare("UPDATE accounts SET id = '9' WHERE id = '1'").run();
    await d.flush();
    assert.deepEqual((await query(`SELECT pk FROM ${t}`, [])).map((r) => r.pk), ['["9"]']);
  });

  test('a rolled-back change is not saved', async () => {
    disk.exec('BEGIN'); add('1', 'never'); disk.exec('ROLLBACK');
    await d.flush();
    assert.deepEqual(await saved(), []);
  });

  test('many changes to one row are one write; hundreds of rows all arrive', async () => {
    for (let i = 0; i < 50; i++) disk.prepare("INSERT OR REPLACE INTO accounts (id, display_name) VALUES ('1', ?)").run(`v${i}`);
    await d.flush();
    assert.equal(d.stats.rowsSent, 1);
    assert.deepEqual(await saved(), ['v49']);
    for (let i = 0; i < 950; i++) add(`m${i}`, `n${i}`);
    await d.flush();
    assert.equal((await saved()).length, 951);
    const back = freshDisk();
    await server(back, t);
    assert.deepEqual(dump(back, 'accounts'), dump(disk, 'accounts'));
  });
});

describe('when things go wrong', () => {
  test('a change made WHILE the previous one is being sent is not forgotten', async () => {
    const t = table(); const disk = freshDisk();
    let during: (() => void) | null = null;
    const slow: Query = async (text, params) => {
      if (text.startsWith('INSERT') && during) { const f = during; during = null; f(); }
      return query(text, params);
    };
    const d = await server(disk, t, slow);
    disk.exec("INSERT INTO accounts (id, display_name) VALUES ('1', 'first')");
    during = () => disk.exec("UPDATE accounts SET display_name = 'second' WHERE id = '1'; DELETE FROM accounts WHERE id = 'x'; INSERT OR IGNORE INTO accounts (id, display_name) VALUES ('2', 'late')");
    await d.flush();
    const rows = await query(`SELECT data FROM ${t} ORDER BY pk`, []);
    assert.deepEqual(rows.map((r) => JSON.parse(r.data).display_name), ['second', 'late']);
  });

  test('the copy being down loses nothing: it waits, then sends', async () => {
    const t = table(); const disk = freshDisk();
    let down = false;
    const d = await server(disk, t, async (x, p) => { if (down) throw new Error('unreachable'); return query(x, p); });
    down = true;
    disk.exec("INSERT INTO accounts (id, display_name) VALUES ('1', 'kept')");
    assert.equal(await d.flush(), false);
    assert.match(d.stats.lastError!, /unreachable/);
    down = false;
    assert.equal(await d.stop(5000), true);
    assert.equal((await query(`SELECT count(*)::int c FROM ${t}`, []))[0].c, 1);
  });

  test('starting refuses, rather than coming up empty, when the copy cannot be read', async () => {
    const d = new Durable(freshDisk(), async () => { throw new Error('unreachable'); }, { table: table(), log: () => {} });
    await assert.rejects(d.start(), /unreachable/);
  });

  test('a redeploy: what the old server saves on its way out reaches the new one, but never over newer data', async () => {
    const t = table(); const oldDisk = freshDisk(); const newDisk = freshDisk();
    const old = await server(oldDisk, t);
    oldDisk.exec("INSERT INTO accounts (id, display_name) VALUES ('1', 'a'), ('2', 'b')");
    await old.flush();
    const fresh = await server(newDisk, t);
    oldDisk.exec("UPDATE accounts SET display_name = 'late change' WHERE id = '1'; UPDATE accounts SET display_name = 'stale' WHERE id = '2'; INSERT INTO accounts (id, display_name) VALUES ('3', 'joined late')");
    await old.stop(2000);
    newDisk.exec("UPDATE accounts SET display_name = 'newer' WHERE id = '2'");
    assert.equal(await fresh.reconcile(), 2);
    assert.deepEqual(newDisk.prepare('SELECT display_name d FROM accounts ORDER BY id').all().map((r: any) => r.d), ['late change', 'newer', 'joined late']);
    await fresh.flush();
    assert.equal(JSON.parse((await query(`SELECT data FROM ${t} WHERE pk = '["2"]'`, []))[0].data).display_name, 'newer');
  });
});

describe('waking up is cheap', () => {
  test('a settings file is not loaded at start, and is there when asked for', async () => {
    const t = table(); const disk = freshDisk();
    const d = await server(disk, t);
    const bytes = Buffer.from([31, 139, 0, 255, 10, 13, 0]);
    disk.prepare("INSERT INTO client_files VALUES ('p', 7, ?, 'now')").run(bytes);
    await d.flush();
    const back = freshDisk();
    const e = await server(back, t);
    assert.equal(e.stats.restored, 0);
    await e.fetchRow('client_files', ['nobody', 7]);
    assert.equal(back.prepare('SELECT 1 FROM client_files').get(), undefined);
    await e.fetchRow('client_files', ['p', 7]);
    assert.deepEqual((back.prepare("SELECT data FROM client_files WHERE account_id = 'p'").get() as any).data, bytes);
    assert.equal(await e.flush() && e.stats.rowsSent, 0, 'reading a file back counted as changing it');
  });

  test('doctor history: new lines never reuse the number of one still in the copy', async () => {
    const t = table();
    const make = () => { const x = new Database(':memory:'); x.exec('CREATE TABLE players (account_id TEXT PRIMARY KEY); CREATE TABLE lines (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT); CREATE TABLE reports (id INTEGER PRIMARY KEY AUTOINCREMENT, full_gz BLOB)'); return x; };
    const a = make(); const d = await server(a, t, query, DOCTOR_TABLES);
    a.exec("INSERT INTO lines (text) VALUES ('one'),('two'),('three')");
    await d.flush();
    const b = make(); const e = await server(b, t, query, DOCTOR_TABLES);
    assert.equal(e.stats.restored, 0);
    b.exec("INSERT INTO lines (text) VALUES ('four')");
    await e.ensure('lines'); await e.ensure('lines');
    assert.deepEqual(b.prepare('SELECT text FROM lines ORDER BY id').all().map((r: any) => r.text), ['one', 'two', 'three', 'four']);
    await e.flush();
    assert.equal((await query(`SELECT count(*)::int c FROM ${t}`, []))[0].c, 4);
  });

  test('important things go within seconds; unimportant ones wait for company', async () => {
    const t = table(); const disk = freshDisk();
    const d = await server(disk, t);
    disk.exec("INSERT INTO player_stats (account_id, stat_name) VALUES ('p', 'kills')");
    await new Promise((r) => setTimeout(r, 3200));
    assert.equal(d.stats.flushes, 0, 'a lone stat woke the database');
    disk.exec("INSERT INTO accounts (id, display_name) VALUES ('1', 'now')");
    await new Promise((r) => setTimeout(r, 3200));
    assert.equal(d.stats.flushes, 1);
    assert.equal(d.stats.rowsSent, 2, 'the waiting stat should have gone along');
  });
});

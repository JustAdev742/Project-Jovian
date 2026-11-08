/**
 * The locker grants what 7.40 actually has.
 *
 * Research report 01 §B: 237 of the 335 hand-listed cosmetics did not exist in 7.40, the default
 * pickaxe and glider were not assets either, and Random came back to the gameserver as nothing.
 * The owned set is now generated from the 7.40 pak index (version/locker-740.ts); these pin the
 * seed, the one-time migration of stored profiles, and Random.
 *
 * Run: npm test
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DB = path.join(os.tmpdir(), `nova-locker740-${process.pid}.db`);
process.env.NOVA_DB_PATH = DB;

let athena: any;
let db: any;
let LOCKER_740: readonly string[];

before(async () => {
  db = await import('../../../database');
  await db.initDatabase();
  athena = await import('./athena');
  ({ LOCKER_740 } = await import('../../../version/locker-740'));
});

after(() => {
  for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) { try { fs.unlinkSync(f); } catch { /* fine */ } }
});

/** A profile in the shape the OLD seed wrote, with the kinds of entries real accounts hold. */
function oldStyleProfile(accountId: string) {
  const seed = athena.buildSeedProfile(accountId);
  const item = (t: string, extra: object = {}) => ({ templateId: t, attributes: { favorite: false, item_seen: true, variants: [], ...extra }, quantity: 1 });
  const items: Record<string, any> = {
    sandbox_loadout: seed.items.sandbox_loadout,
    // Real 7.40 items, one with a capitalisation the asset does not use, one favourited with a style.
    'AthenaCharacter:cid_175_athena_commando_m_celestial': item('AthenaCharacter:cid_175_athena_commando_m_celestial', { favorite: true }),
    'AthenaBackpack:BID_003_RedKnight': item('AthenaBackpack:BID_003_RedKnight', { variants: [{ channel: 'Material', active: 'Mat2', owned: [] }] }),
    // Invented / nonexistent in 7.40 (all from the old list).
    'AthenaCharacter:CID_053_Athena_Commando_M_SkullTrooper': item('AthenaCharacter:CID_053_Athena_Commando_M_SkullTrooper'),
    'AthenaPickaxe:Pickaxe_ID_001_Default': item('AthenaPickaxe:Pickaxe_ID_001_Default'),
    'AthenaGlider:Glider_ID_001_Default': item('AthenaGlider:Glider_ID_001_Default'),
    'AthenaItemWrap:Wrap_002_Flames': item('AthenaItemWrap:Wrap_002_Flames'),
    'AthenaDance:EID_Conga': item('AthenaDance:EID_Conga'),
  };
  const a = seed.stats.attributes;
  a.favorite_character = 'AthenaCharacter:cid_175_athena_commando_m_celestial';
  a.favorite_backpack = 'AthenaBackpack:cid_random'.replace('cid', 'bid');
  a.favorite_pickaxe = 'AthenaPickaxe:Pickaxe_ID_001_Default';
  a.favorite_glider = 'AthenaGlider:Glider_ID_001_Default';
  a.favorite_dance = ['AthenaDance:EID_Conga', '', '', '', '', ''];
  a.favorite_itemwraps = Array(7).fill('AthenaItemWrap:Wrap_002_Flames');
  const slots = items.sandbox_loadout.attributes.locker_slots_data.slots;
  slots.Pickaxe.items = ['AthenaPickaxe:Pickaxe_ID_001_Default'];
  slots.Glider.items = ['AthenaGlider:Glider_ID_001_Default'];
  slots.Dance.items = ['AthenaDance:EID_Conga', '', '', '', '', ''];
  slots.ItemWrap.items = Array(7).fill('AthenaItemWrap:Wrap_002_Flames');
  return { ...seed, version: 'nova_lawin_ch1s7', items };
}

describe('the generated 7.40 set', () => {
  test('is the size of 7.40\'s cosmetics, holds the real defaults, and none of the invented ids', () => {
    assert.ok(LOCKER_740.length > 1300, `only ${LOCKER_740.length}`);
    for (const t of ['AthenaPickaxe:DefaultPickaxe', 'AthenaGlider:DefaultGlider', 'AthenaCharacter:CID_030_Athena_Commando_M_Halloween']) {
      assert.ok(LOCKER_740.includes(t), `${t} missing`);
    }
    for (const t of ['AthenaCharacter:CID_053_Athena_Commando_M_SkullTrooper', 'AthenaPickaxe:Pickaxe_ID_001_Default',
      'AthenaGlider:Glider_ID_001_Default', 'AthenaItemWrap:Wrap_002_Flames', 'AthenaDance:EID_Conga']) {
      assert.ok(!LOCKER_740.includes(t), `${t} does not exist in 7.40 but is granted`);
    }
    assert.equal(new Set(LOCKER_740.map((t) => t.toLowerCase())).size, LOCKER_740.length, 'duplicate ids');
    assert.ok(!LOCKER_740.some((t) => /random/i.test(t)), 'the Random tile is not an item to own');
  });

  test('fills every locker tab the old list left empty', () => {
    for (const type of ['AthenaItemWrap', 'AthenaLoadingScreen', 'AthenaSkyDiveContrail', 'AthenaMusicPack']) {
      assert.ok(LOCKER_740.some((t) => t.startsWith(`${type}:`)), `${type} tab is empty`);
    }
  });
});

describe('a new account', () => {
  test('owns exactly the 7.40 set, with the real default pickaxe and glider equipped', () => {
    const p = athena.buildSeedProfile('seed-acct');
    const keys = Object.keys(p.items).filter((k) => k !== 'sandbox_loadout');
    assert.equal(keys.length, LOCKER_740.length);
    const a = p.stats.attributes;
    assert.equal(a.favorite_pickaxe, 'AthenaPickaxe:DefaultPickaxe');
    assert.equal(a.favorite_glider, 'AthenaGlider:DefaultGlider');
    const slots = p.items.sandbox_loadout.attributes.locker_slots_data.slots;
    assert.deepEqual(slots.Pickaxe.items, ['AthenaPickaxe:DefaultPickaxe']);
    assert.deepEqual(slots.Glider.items, ['AthenaGlider:DefaultGlider']);
    assert.ok(p.items[a.favorite_character], 'the equipped character is not owned');
    assert.equal(athena.migrateLocker(p), null, 'a fresh seed must not need migrating');
  });
});

describe('an existing account is migrated once', () => {
  test('nonexistent items go, real ones stay with their state, and the whole set is added', () => {
    const p = oldStyleProfile('mig-acct');
    const m = athena.migrateLocker(p);
    assert.ok(m, 'an old profile was not migrated');
    assert.equal(m.dropped, 5);
    for (const gone of ['AthenaCharacter:CID_053_Athena_Commando_M_SkullTrooper', 'AthenaPickaxe:Pickaxe_ID_001_Default',
      'AthenaItemWrap:Wrap_002_Flames', 'AthenaDance:EID_Conga']) {
      assert.equal(p.items[gone], undefined, `${gone} survived`);
    }
    // Real items keep their key (even in the wrong case), favourite and styles, and are not duplicated.
    assert.equal(p.items['AthenaCharacter:cid_175_athena_commando_m_celestial']?.attributes.favorite, true);
    assert.equal(p.items['AthenaCharacter:CID_175_Athena_Commando_M_Celestial'], undefined, 'a real item was duplicated');
    assert.equal(p.items['AthenaBackpack:BID_003_RedKnight'].attributes.variants[0].active, 'Mat2');
    assert.equal(Object.keys(p.items).length - 1, LOCKER_740.length);
  });

  test('anything equipped that was dropped falls back to the slot default, in stats AND the locker', () => {
    const p = oldStyleProfile('mig-equip');
    const m = athena.migrateLocker(p);
    const a = p.stats.attributes;
    assert.equal(a.favorite_pickaxe, 'AthenaPickaxe:DefaultPickaxe');
    assert.equal(a.favorite_glider, 'AthenaGlider:DefaultGlider');
    assert.deepEqual(a.favorite_dance, ['', '', '', '', '', '']);
    assert.deepEqual(a.favorite_itemwraps, Array(7).fill(''));
    assert.equal(a.favorite_character, 'AthenaCharacter:cid_175_athena_commando_m_celestial', 'a real equipped skin was unequipped');
    assert.match(a.favorite_backpack, /random/i, 'a Random selection was unequipped');
    const slots = p.items.sandbox_loadout.attributes.locker_slots_data.slots;
    assert.deepEqual(slots.Pickaxe.items, ['AthenaPickaxe:DefaultPickaxe']);
    assert.deepEqual(slots.Glider.items, ['AthenaGlider:DefaultGlider']);
    assert.equal(slots.Dance.items[0], '');
    assert.ok(m.remapped.some((r: string) => r.startsWith('favorite_pickaxe')));
  });

  test('a second pass changes nothing', () => {
    const p = oldStyleProfile('mig-twice');
    athena.migrateLocker(p);
    const snapshot = JSON.stringify(p);
    assert.equal(athena.migrateLocker(p), null);
    assert.equal(JSON.stringify(p), snapshot);
  });

  test('through the real load path: stored once, rvn bumped so the client resyncs', () => {
    const acct = 'mig-stored';
    const old = oldStyleProfile(acct);
    db.saveAthenaProfileJson(acct, JSON.stringify(old));
    const res = athena.queryAthenaProfile(acct, -1);
    const full = res.profileChanges.find((c: any) => c.changeType === 'fullProfileUpdate')?.profile;
    assert.ok(full, 'no full profile in the response');
    assert.ok(full.items['AthenaPickaxe:DefaultPickaxe'], 'the stored profile was not migrated');
    assert.ok(full.rvn > old.rvn, 'rvn not bumped');
    const stored = JSON.parse(db.getAthenaProfileJson(acct));
    assert.equal(stored.items['AthenaDance:EID_Conga'], undefined, 'the migration was not persisted');
  });
});

describe('Random', () => {
  test('THE REGRESSION: the gameserver gets a real owned item, not nothing', () => {
    const acct = 'random-acct';
    athena.queryAthenaProfile(acct, -1); // seed
    athena.equipBattleRoyaleCustomization(acct, -1, { slotName: 'Character', itemToSlot: 'AthenaCharacter:cid_random' });
    athena.equipBattleRoyaleCustomization(acct, -1, { slotName: 'Pickaxe', itemToSlot: 'AthenaPickaxe:pickaxe_random' });
    const owned = new Set(Object.keys(athena.buildAthenaProfile(acct).items).map((k) => k.split(':')[1]));
    for (let i = 0; i < 5; i++) {
      const eq = athena.getEquippedCosmetics(acct);
      assert.match(eq.character, /^CID_\d{3}_/, `Random skin resolved to "${eq.character}"`);
      assert.ok(owned.has(eq.character), `${eq.character} is not owned`);
      assert.ok(owned.has(eq.pickaxe) && !/random/i.test(eq.pickaxe), `Random pickaxe resolved to "${eq.pickaxe}"`);
    }
    assert.match(athena.getEquippedCharacterId(acct), /^CID_\d{3}_/);
  });

  test('a normal selection is passed through unchanged', () => {
    const acct = 'plain-acct';
    athena.queryAthenaProfile(acct, -1);
    athena.equipBattleRoyaleCustomization(acct, -1, { slotName: 'Character', itemToSlot: 'AthenaCharacter:CID_030_Athena_Commando_M_Halloween' });
    assert.equal(athena.getEquippedCosmetics(acct).character, 'CID_030_Athena_Commando_M_Halloween');
    assert.equal(athena.getEquippedCosmetics(acct).pickaxe, 'DefaultPickaxe');
  });
});

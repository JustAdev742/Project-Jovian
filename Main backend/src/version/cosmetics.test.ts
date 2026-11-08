/**
 * Era filtering of cosmetics.
 *
 * The defect this was written for: Nova granted one hand-written list to every build, and EID_Conga
 * — a Chapter 1 Season 8 emote — was being handed to 7.40, a Season 7 build with no assets for it.
 *
 * The grant set is now generated from 7.40's own pak index (version/locker-740.ts), so NOTHING in it
 * post-dates 7.40 and EID_Conga is not granted at all. What the filter still does is keep a build
 * OLDER than 7.40 from being shown Season 7 items, so the canonical example is now Ice King
 * (CID_288, the Season 7 battle pass's tier-100 skin).
 *
 * Run: npm test
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { COSMETIC_ERA, existsByEra } from './cosmetics';

const S7 = 'CID_288_Athena_Commando_M_IceKing';
/** How many granted items the corpus places in Season 7: what a Season 6 build must lose. */
const S7_COUNT = [...COSMETIC_ERA.values()].filter((e) => e.chapter === 1 && e.season === 7).length;

describe('cosmetic era data', () => {
  test('knows the era of nearly everything Nova grants', () => {
    assert.ok(COSMETIC_ERA.size > 1200, `only ${COSMETIC_ERA.size} ids have an era`);
  });

  test('nothing granted post-dates 7.40 — every id is an asset in its paks', () => {
    for (const [id, era] of COSMETIC_ERA) {
      assert.ok(era.season !== null && era.chapter === 1 && era.season <= 7, `${id}: C${era.chapter}S${era.season}`);
    }
  });

  test('has no entry outside Chapters 1-7 or Seasons 1-12', () => {
    for (const [id, era] of COSMETIC_ERA) {
      assert.ok(era.chapter >= 1 && era.chapter <= 7, `${id}: chapter ${era.chapter}`);
      if (era.season !== null) {
        assert.ok(era.season >= 1 && era.season <= 12, `${id}: season ${era.season}`);
      }
    }
  });
});

describe('existsByEra', () => {
  test('does not give a Season 7 skin to a Season 6 client', () => {
    assert.deepEqual(COSMETIC_ERA.get(S7), { chapter: 1, season: 7 });
    assert.equal(existsByEra(S7, 1, 6), false);
  });

  test('does give it to Season 7 and later', () => {
    assert.equal(existsByEra(S7, 1, 7), true);
    assert.equal(existsByEra(S7, 1, 9), true);
    assert.equal(existsByEra(S7, 2, 1), true);
  });

  test('keeps a launch skin available in every later era', () => {
    // CID_001 is a Chapter 1 Season 1 default and is the seed profile's equipped character.
    for (const [ch, sn] of [[1, 1], [1, 7], [2, 1], [3, 4], [4, 5]] as const) {
      assert.equal(existsByEra('CID_001_Athena_Commando_F_Default', ch, sn), true, `C${ch}S${sn}`);
    }
  });

  test('compares chapter before season, so C2S1 beats C1S7', () => {
    assert.equal(existsByEra(S7, 2, 1), true);   // later chapter, lower season number
  });

  test('treats an id it has never seen as always available', () => {
    // Preserves the previous behaviour for the granted ids the corpus does not cover. The filter's
    // job is to remove what provably post-dates a build, not everything unvouched-for.
    assert.equal(existsByEra('CID_NOT_IN_ANY_CORPUS', 1, 7), true);
    // The CosmeticLocker item's key must survive the filter or the locker itself disappears.
    assert.equal(existsByEra('sandbox_loadout', 1, 7), true);
  });

  test('never grants a special season, whose ordinal is not established', () => {
    for (const [id, era] of COSMETIC_ERA) {
      if (era.season === null) assert.equal(existsByEra(id, 7, 12), false, id);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
//  END TO END. The unit tests above prove the predicate; this proves the WIRING — that a real
//  QueryProfile over HTTP, identified only by its User-Agent, actually gets an era-correct locker.
//  Without this the filter could be perfect and never called.
// ─────────────────────────────────────────────────────────────────────────────────────────────────
import os from 'node:os';
import path from 'node:path';
import { before } from 'node:test';

process.env.NOVA_DB_PATH = path.join(os.tmpdir(), `nova-cosmetics-${process.pid}.db`);

let app: any;

before(async () => {
  const Fastify = (await import('fastify')).default;
  const formbody = (await import('@fastify/formbody')).default;
  const dbm = await import('../database');
  const { mcpRoutes } = (await import('../services/mcp/mcp.routes')) as any;
  const { versionRouter } = (await import('../middleware/version-router')) as any;

  await dbm.initDatabase();
  app = Fastify({ logger: false });
  await app.register(formbody);
  app.addHook('onRequest', versionRouter);
  await app.register(mcpRoutes);
  await app.ready();
});

/** The unauthenticated read-only route: enough for QueryProfile, and needs no token to drive. */
const lockerFor = async (build: string): Promise<string[]> => {
  const res = await app.inject({
    method: 'POST',
    url: `/fortnite/api/game/v2/profile/e2e-${build.replace('.', '')}/public/QueryProfile?profileId=athena&rvn=-1`,
    headers: {
      'user-agent': `Fortnite/++Fortnite+Release-${build}-CL-9999999 Windows/10.0.17763`,
      'content-type': 'application/json',
    },
    payload: {},
  });
  assert.equal(res.statusCode, 200, `${build} -> HTTP ${res.statusCode}`);
  const full = res.json().profileChanges.find((c: any) => c.changeType === 'fullProfileUpdate');
  assert.ok(full, `${build}: no fullProfileUpdate in the response`);
  return Object.keys(full.profile.items);
};

describe('QueryProfile over HTTP serves an era-correct locker', () => {
  const ICE_KING = `AthenaCharacter:${S7}`;

  test('a 6.31 client is not sent a Season 7 skin', async () => {
    const items = await lockerFor('6.31');
    assert.ok(!items.includes(ICE_KING), 'a Season 7 skin leaked into a Season 6 locker');
  });

  test('a 7.40 client IS sent it — the filter removes, it does not just delete', async () => {
    assert.ok((await lockerFor('7.40')).includes(ICE_KING), 'Ice King missing from a Season 7 locker');
  });

  test('a Chapter 2 client is sent it too — chapter outranks season number', async () => {
    assert.ok((await lockerFor('11.31')).includes(ICE_KING));
  });

  test('the locker item itself survives every era', async () => {
    for (const build of ['6.31', '7.40', '8.30', '11.31', '19.01']) {
      assert.ok((await lockerFor(build)).includes('sandbox_loadout'), `${build} lost its locker`);
    }
  });

  test('7.40 loses NOTHING: its locker came from its own paks', async () => {
    // Guards the direction of the comparison too. An inverted operator would empty the locker
    // instead, and every "is X absent" assertion above would still pass.
    const s7 = await lockerFor('7.40');
    const s8 = await lockerFor('8.30');
    assert.equal(s8.length, s7.length, `7.40 lost ${s8.length - s7.length} items to the era filter`);
    assert.ok(s7.length > 1300, `7.40 locker collapsed to ${s7.length} items`);
  });

  test('6.31 loses exactly the Season 7 items, and nothing else', async () => {
    const s6 = await lockerFor('6.31');
    const s7 = await lockerFor('7.40');
    assert.equal(s7.length - s6.length, S7_COUNT);
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
//  enabled_features — the one endpoint the corpus documents with both an old and a current response.
//  See the comment on the route in social.routes.ts for the evidence and for why the boundary is
//  INFERRED rather than measured.
// ─────────────────────────────────────────────────────────────────────────────────────────────────
describe('enabled_features follows the calling build', () => {
  let social: any;

  const featuresFor = async (build?: string) => {
    const res = await social.inject({
      method: 'GET',
      url: '/fortnite/api/game/v2/enabled_features',
      headers: build
        ? { 'user-agent': `Fortnite/++Fortnite+Release-${build}-CL-9999999 Windows/10.0.17763` }
        : {},
    });
    assert.equal(res.statusCode, 200);
    return res.json();
  };

  before(async () => {
    const Fastify = (await import('fastify')).default;
    const { socialRoutes } = (await import('../services/social/social.routes')) as any;
    const { versionRouter } = (await import('../middleware/version-router')) as any;
    social = Fastify({ logger: false });
    social.addHook('onRequest', versionRouter);
    await social.register(socialRoutes);
    await social.ready();
  });

  test('a 2017 build gets ["store"]', async () => {
    assert.deepEqual(await featuresFor('1.11'), ['store']);
    assert.deepEqual(await featuresFor('2.50'), ['store']);
  });

  test('every later build gets [] — including the protected 7.40 baseline', async () => {
    for (const build of ['3.00', '7.40', '8.30', '11.31', '19.01', '27.11']) {
      assert.deepEqual(await featuresFor(build), [], build);
    }
  });

  test('an unidentifiable request gets [], not the 2017 shape', async () => {
    // The fallback major is configured, so this must not be allowed to trip the 2017 branch by
    // accident. [] is the safe direction: it is what every build since 2018 expects.
    assert.deepEqual(await featuresFor(undefined), []);
  });
});

describe('an era that was GUESSED must not filter anything', () => {
  // THE BUG THIS PINS, found 2026-09-06 against a real pre-Chapter-1 binary
  // (++Fortnite+Release-Live-CL-3240987, UE 4.14, Dec 2016 — no Athena, no BattleRoyale).
  //
  // identifyVersion fills in chapter and season even when it parses nothing, taking them from the
  // CONFIGURED FALLBACK and marking the result UNKNOWN. The first version of the era filter checked
  // only that chapter/season were numbers, so a build it could not identify — and a bare curl
  // request — were both served a Chapter 1 Season 7 locker as though that had been measured.
  //
  // Null-checking the fields is not enough. The confidence is the only honest signal.
  // The configured fallback is Season 7, which filters nothing from a pak-derived 7.40 locker, so
  // "was it filtered" can no longer be seen from what is ABSENT. Count instead: an unidentified
  // build must get the whole stored locker, exactly what an 8.30 client (which filters nothing) gets.
  test('a Release-Live build is not filtered on a fallback guess', async () => {
    const live = await lockerFor('Live');
    assert.equal(live.length, (await lockerFor('8.30')).length, 'an unidentifiable build had its locker filtered');
  });

  test('a request with no version at all is not filtered either', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/fortnite/api/game/v2/profile/e2e-noua/public/QueryProfile?profileId=athena&rvn=-1',
      headers: { 'content-type': 'application/json' },
      payload: {},
    });
    assert.equal(res.statusCode, 200);
    const full = res.json().profileChanges.find((c: any) => c.changeType === 'fullProfileUpdate');
    assert.ok(full.profile.items[`AthenaCharacter:${S7}`], 'no-UA request was filtered on a guess');
    assert.ok(Object.keys(full.profile.items).length > 1300, 'no-UA request got a filtered locker');
  });

  test('but a build it CAN identify is still filtered', () => {
    // The guard must not have been bought by disabling the feature.
    assert.equal(existsByEra(S7, 1, 6), false);
  });
});

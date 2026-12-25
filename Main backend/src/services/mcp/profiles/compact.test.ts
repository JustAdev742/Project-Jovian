/**
 * The compact profile must be lossless. Everything else about it is an optimisation; this is not.
 *
 * Run: npm test
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';

process.env.NOVA_DB_PATH = path.join(os.tmpdir(), `nova-compact-${process.pid}.db`);
const { buildSeedProfile } = require('./athena');
const { compactProfile, hydrateProfile, compactEnvelope } = require('./compact');
const clone = (o: any) => JSON.parse(JSON.stringify(o));
const roundTrip = (p: any) => hydrateProfile(clone(compactProfile(p)));

describe('hydrate(compact(profile)) is the profile', () => {
  const variants: Record<string, (p: any) => void> = {
    'a new account': () => {},
    'favourites, unseen items and styles': (p) => {
      const k = Object.keys(p.items).filter((x) => x.startsWith('Athena'));
      p.items[k[0]].attributes.favorite = true;
      p.items[k[1]].attributes.item_seen = false;
      p.items[k[2]].attributes.variants = [{ channel: 'Material', active: 'Mat2', owned: [] }];
      p.items[k[3]].quantity = 2;
      p.items[k[4]].attributes.extra = 1;
      p.items[k[5]].note = 'x';
    },
    'items outside the set, and the same skin in another capitalisation': (p) => {
      p.items['Quest:quest_s7_x'] = { templateId: 'Quest:quest_s7_x', attributes: { quest_state: 'Active' }, quantity: 1 };
      const k = 'AthenaCharacter:CID_175_Athena_Commando_M_Celestial';
      p.items[k.toLowerCase()] = { ...p.items[k], templateId: k.toLowerCase() };
      delete p.items[k];
    },
    'set items the account does not own': (p) => {
      for (const k of Object.keys(p.items).filter((x) => x.startsWith('AthenaDance')).slice(0, 100)) delete p.items[k];
    },
    'almost nothing owned': (p) => { for (const k of Object.keys(p.items).slice(40)) delete p.items[k]; },
    'no items at all': (p) => { p.items = {}; },
  };
  for (const [name, change] of Object.entries(variants)) {
    test(name, () => {
      const p = clone(buildSeedProfile('acct'));
      change(p);
      const before = clone(p);
      assert.deepEqual(roundTrip(p), before);
      assert.deepEqual(p, before, 'compacting changed the live profile');
    });
  }

  test('an old row stored in full still loads, and is untouched by hydrate', () => {
    const p = clone(buildSeedProfile('acct'));
    assert.equal(hydrateProfile(p), p);
  });

  test('hydrated items are separate objects: changing one must not change them all', () => {
    const p = roundTrip(buildSeedProfile('acct'));
    const [a, b] = Object.keys(p.items).filter((k) => k.startsWith('Athena'));
    p.items[a].attributes.variants.push({ channel: 'x' });
    assert.equal(p.items[b].attributes.variants.length, 0);
  });

  test('a row made with a different base set is refused, never silently mis-read', () => {
    const c = clone(compactProfile(buildSeedProfile('acct')));
    c._nova.base = 'something_else';
    assert.throws(() => hydrateProfile(c), /something_else/);
  });
});

test('it is worth it: a new account is a few KB, not 300', () => {
  const p = buildSeedProfile('acct');
  const size = JSON.stringify(compactProfile(p)).length;
  assert.ok(size < 6000, `${size} bytes`);
  assert.ok(JSON.stringify(p).length > 250_000);
});

test('an envelope with no full profile is left alone', () => {
  assert.equal(compactEnvelope({ profileChanges: [{ changeType: 'statModified', name: 'x', value: 1 }] }), null);
  assert.equal(compactEnvelope({ profileChanges: [] }), null);
});

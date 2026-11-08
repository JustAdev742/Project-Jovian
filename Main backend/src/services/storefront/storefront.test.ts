/**
 * The item shop sells only what 7.40 sold, rotates daily, and does not lie.
 *
 * Research report 01 §C: the shop was ten fixed skins, three of which (CID_053_…_SkullTrooper,
 * CID_082_…_Vampire, CID_207_…_BuffCat) do not exist in 7.40; it advertised gifting while
 * GiftCatalogEntry did nothing; and RefundMtxPurchase credited whatever amount the client named.
 *
 * Run: npm test
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify, { FastifyInstance } from 'fastify';
import formbody from '@fastify/formbody';

const DB = path.join(os.tmpdir(), `nova-storefront-${process.pid}.db`);
process.env.NOVA_DB_PATH = DB;

let shop: any;
let LOCKER_740: readonly string[];
let SHOP_740: ReadonlyArray<readonly [string, string]>;
let app: FastifyInstance;
let db: any;
let token = '';
let acct = '';

before(async () => {
  shop = await import('./storefront.routes');
  ({ LOCKER_740 } = await import('../../version/locker-740'));
  ({ SHOP_740 } = await import('../../version/shop-740'));
  db = await import('../../database');
  await db.initDatabase();
  const { authRoutes } = (await import('../auth/auth.routes')) as any;
  const { mcpRoutes } = (await import('../mcp/mcp.routes')) as any;
  app = Fastify({ logger: false });
  await app.register(formbody);
  await app.register(authRoutes);
  await app.register(mcpRoutes);
  await app.register(shop.storefrontRoutes);
  await app.ready();
  const res = await app.inject({
    method: 'POST', url: '/account/api/oauth/token',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: 'grant_type=password&username=shopper&password=x',
  });
  ({ access_token: token, account_id: acct } = res.json());
  assert.ok(token && acct, 'test setup needs a token');
});

after(async () => {
  await app?.close();
  for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) { try { fs.unlinkSync(f); } catch { /* fine */ } }
});

const offersOf = (cat: any) => [...cat.daily, ...cat.featured];
const grantOf = (e: any) => e.itemGrants[0].templateId as string;

describe('what the shop sells', () => {
  test('every offer on every day of a year is a real 7.40 item that was sold in the shop', () => {
    const owned = new Set(LOCKER_740);
    const sold = new Set(SHOP_740.map(([t]) => t));
    const today = shop.shopDay();
    for (let d = today - 180; d <= today + 180; d++) {
      for (const e of offersOf(shop.catalogForDay(d))) {
        assert.ok(owned.has(grantOf(e)), `day ${d}: ${grantOf(e)} does not exist in 7.40`);
        assert.ok(sold.has(grantOf(e)), `day ${d}: ${grantOf(e)} was not a shop item`);
      }
    }
  });

  test('the three phantom skins are gone', () => {
    const sold = SHOP_740.map(([t]) => t);
    for (const id of ['CID_053_Athena_Commando_M_SkullTrooper', 'CID_082_Athena_Commando_M_Vampire', 'CID_207_Athena_Commando_M_BuffCat']) {
      assert.ok(!sold.includes(`AthenaCharacter:${id}`), `${id} is still sellable`);
    }
  });

  test('battle-pass rewards are not sold', () => {
    const sold = new Set(SHOP_740.map(([t]) => t));
    assert.ok(!sold.has('AthenaCharacter:CID_288_Athena_Commando_M_IceKing'), 'Ice King is the S7 tier-100 reward');
  });

  test('each day has a full daily and featured section with no repeats', () => {
    const cat = shop.catalogForDay(shop.shopDay());
    assert.equal(cat.daily.length, 6);
    assert.equal(cat.featured.length, 4);
    const grants = offersOf(cat).map(grantOf);
    assert.equal(new Set(grants).size, grants.length, 'an item appears twice on one day');
    assert.equal(new Set(offersOf(cat).map((e: any) => e.offerId)).size, grants.length, 'duplicate offerIds');
  });
});

describe('the rotation', () => {
  test('is the same for everyone on a given day, and changes between days', () => {
    const d = shop.shopDay();
    assert.deepEqual(offersOf(shop.catalogForDay(d)).map(grantOf), offersOf(shop.catalogForDay(d)).map(grantOf));
    let changed = 0;
    for (let k = 1; k <= 7; k++) {
      if (offersOf(shop.catalogForDay(d + k)).map(grantOf).join() !== offersOf(shop.catalogForDay(d + k - 1)).map(grantOf).join()) changed++;
    }
    assert.ok(changed >= 6, `the shop changed on only ${changed} of 7 days`);
  });

  test('the catalog expires at the next 00:00 UTC', async () => {
    const body = (await app.inject({ method: 'GET', url: '/fortnite/api/storefront/v2/catalog' })).json();
    const exp = Date.parse(body.expiration);
    assert.equal(exp % 86_400_000, 0, 'expiration is not a UTC midnight');
    assert.ok(exp > Date.now() && exp - Date.now() <= 86_400_000);
    assert.equal(body.storefronts.length, 2);
  });

  test('yesterday\'s offers can still be bought; older ones cannot', () => {
    const now = Date.now();
    const d = shop.shopDay(now);
    const yesterday = shop.catalogForDay(d - 1).daily[0].offerId;
    const older = shop.catalogForDay(d - 2).daily[0].offerId;
    assert.ok(shop.findCatalogOffer(yesterday, now), 'a player who opened the shop before midnight cannot buy');
    assert.equal(shop.findCatalogOffer(older, now), null);
  });
});

describe('honesty', () => {
  test('prices follow the Chapter 1 scheme by type and rarity', () => {
    const rarity = new Map(SHOP_740);
    const expected: Record<string, Record<string, number>> = {
      AthenaCharacter: { Uncommon: 800, Rare: 1200, Epic: 1500, Legendary: 2000 },
      AthenaDance: { Uncommon: 200, Rare: 500, Epic: 800, Legendary: 800 },
    };
    for (const e of offersOf(shop.catalogForDay(shop.shopDay()))) {
      const t = grantOf(e);
      const want = expected[t.split(':')[0]]?.[rarity.get(t)!];
      if (want) assert.equal(e.prices[0].finalPrice, want, `${t} (${rarity.get(t)})`);
    }
  });

  test('gifting is not advertised and nothing is refundable', () => {
    for (const e of offersOf(shop.catalogForDay(shop.shopDay()))) {
      assert.equal(e.giftInfo.bIsEnabled, false, 'the gift button would say "sent" and deliver nothing');
      assert.equal(e.refundable, false);
    }
  });
});

describe('buying, refunding, gifting (through the MCP route)', () => {
  const mcp = (op: string, payload: object) => app.inject({
    method: 'POST',
    url: `/fortnite/api/game/v2/profile/${acct}/client/${op}?profileId=common_core&rvn=-1`,
    headers: { authorization: `bearer ${token}`, 'content-type': 'application/json' },
    payload,
  });
  const vbucks = () => { const c = db.getCurrency(acct); return c.mtx_purchased + c.mtx_earned; };

  test('a purchase of today\'s offer charges its price and grants its item', async () => {
    const offer = shop.catalogForDay(shop.shopDay()).daily[0];
    const before = vbucks();
    const res = await mcp('PurchaseCatalogEntry', { offerId: offer.offerId, purchaseQuantity: 1, currency: 'MtxCurrency', expectedTotalPrice: 1 });
    assert.equal(res.statusCode, 200, res.body.slice(0, 300));
    assert.equal(before - vbucks(), offer.prices[0].finalPrice, 'charged the client\'s number, not the offer\'s');
    const granted = res.json().multiUpdate?.[0]?.profileChanges?.map((c: any) => c.itemId) || [];
    assert.ok(granted.includes(grantOf(offer)));
  });

  test('an offer that is not in the shop is refused and charges nothing', async () => {
    const before = vbucks();
    const res = await mcp('PurchaseCatalogEntry', { offerId: 'nova-offer-daily-0', purchaseQuantity: 1, expectedTotalPrice: 500 });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().errorCode, 'errors.com.epicgames.modules.gamesubcatalog.catalog_out_of_date');
    assert.equal(vbucks(), before);
  });

  test('THE REGRESSION: a refund no longer mints the V-Bucks the client asks for', async () => {
    const before = vbucks();
    const res = await mcp('RefundMtxPurchase', { purchaseId: 'x', expectedTotalPrice: 100000 });
    assert.equal(res.statusCode, 400);
    assert.equal(vbucks(), before, 'a refund credited V-Bucks with nothing to refund');
  });

  test('a gift is refused, not answered with a fake success', async () => {
    const res = await mcp('GiftCatalogEntry', { offerId: 'x', receiverAccountIds: ['b'.repeat(32)] });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().errorCode, 'errors.com.epicgames.fortnite.gifting_disabled');
  });
});

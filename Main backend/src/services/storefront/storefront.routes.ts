import { FastifyInstance } from 'fastify';
import { keychainForBuild, buildString } from '../../version/keychain';
import { SHOP_740, ShopRarity } from '../../version/shop-740';

/**
 * THE ITEM SHOP: a daily rotation of items 7.40 really sold.
 *
 * It used to be the same ten skins forever, and three of them (CID_053_…_SkullTrooper,
 * CID_082_…_Vampire, CID_207_…_BuffCat) do not exist in 7.40 (research report 01 §C). Now each UTC
 * day draws from version/shop-740.ts — 7.40 cosmetics that were sold in the shop, not battle-pass
 * rewards — with a fixed seed per day, so every player and every backend restart sees the same
 * shop, and it changes at 00:00 UTC.
 *
 * Every account already owns the whole 7.40 set (profiles/athena.ts), so nothing here is a real
 * sale; the shop is there so the tab shows what 7.40's shop looked like. Purchases still work and
 * are server-authoritative: the offer's itemGrants/finalPrice are the truth, never the request body.
 */

/** Chapter 1 standard shop prices by type and rarity. Not from a capture; the well-known scheme. */
const PRICES: Record<string, Record<ShopRarity, number>> = {
  AthenaCharacter: { Uncommon: 800, Rare: 1200, Epic: 1500, Legendary: 2000 },
  AthenaPickaxe: { Uncommon: 500, Rare: 800, Epic: 1200, Legendary: 1500 },
  AthenaGlider: { Uncommon: 500, Rare: 800, Epic: 1200, Legendary: 2000 },
  AthenaDance: { Uncommon: 200, Rare: 500, Epic: 800, Legendary: 800 },
  AthenaItemWrap: { Uncommon: 300, Rare: 500, Epic: 700, Legendary: 700 },
};

/** What each storefront shows, slot by slot. Featured skins prefer Epic/Legendary, as the C1 shop did. */
const LAYOUT: Record<'daily' | 'featured', { type: string; premium?: boolean }[]> = {
  featured: [
    { type: 'AthenaCharacter', premium: true }, { type: 'AthenaCharacter', premium: true },
    { type: 'AthenaGlider' }, { type: 'AthenaPickaxe' },
  ],
  daily: [
    { type: 'AthenaCharacter' }, { type: 'AthenaCharacter' }, { type: 'AthenaPickaxe' },
    { type: 'AthenaGlider' }, { type: 'AthenaDance' }, { type: 'AthenaDance' },
  ],
};

const DAY_MS = 86_400_000;
export const shopDay = (now = Date.now()) => Math.floor(now / DAY_MS);

/** Small seeded PRNG (mulberry32), so a day's shop is the same everywhere. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface DayCatalog { daily: any[]; featured: any[]; byId: Map<string, any> }
const catalogCache = new Map<number, DayCatalog>();

/** The shop for one UTC day. Pure function of the day number (cached; two days are kept). */
export function catalogForDay(day: number): DayCatalog {
  const hit = catalogCache.get(day);
  if (hit) return hit;
  const rand = rng(day * 2654435761);
  const taken = new Set<string>();
  const pick = (type: string, premium?: boolean): [string, ShopRarity] | null => {
    let pool = SHOP_740.filter(([t, r]) => t.startsWith(`${type}:`) && !taken.has(t) && (!premium || r === 'Epic' || r === 'Legendary'));
    if (pool.length === 0) pool = SHOP_740.filter(([t]) => t.startsWith(`${type}:`) && !taken.has(t));
    if (pool.length === 0) return null;
    const chosen = pool[Math.floor(rand() * pool.length)];
    taken.add(chosen[0]);
    return chosen as [string, ShopRarity];
  };
  const build = (section: 'daily' | 'featured') =>
    LAYOUT[section].map((slot, i) => {
      const chosen = pick(slot.type, slot.premium);
      return chosen ? shopEntry(day, section, i, chosen[0], chosen[1]) : null;
    }).filter(Boolean) as any[];
  const daily = build('daily');
  const featured = build('featured');
  const cat = { daily, featured, byId: new Map([...daily, ...featured].map((e) => [e.offerId, e])) };
  catalogCache.set(day, cat);
  for (const k of catalogCache.keys()) if (k < day - 1) catalogCache.delete(k);
  return cat;
}

export interface CatalogOffer {
  offerId: string;
  finalPrice: number;
  itemGrants: { templateId: string; quantity: number }[];
}

/**
 * Look up a shop offer by its offerId (used by PurchaseCatalogEntry to grant the right items).
 * Today's shop, or yesterday's: a player who opened the shop just before 00:00 UTC can still buy
 * what they were shown.
 */
export function findCatalogOffer(offerId: string, now = Date.now()): CatalogOffer | null {
  const today = shopDay(now);
  const e = catalogForDay(today).byId.get(offerId) || catalogForDay(today - 1).byId.get(offerId);
  if (!e) return null;
  const finalPrice = Array.isArray(e.prices) && e.prices[0] ? Number(e.prices[0].finalPrice) || 0 : 0;
  return { offerId: e.offerId, finalPrice, itemGrants: e.itemGrants || [] };
}

export async function storefrontRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get('/fortnite/api/storefront/v2/catalog', async (request, reply) => {
    const day = shopDay();
    const cat = catalogForDay(day);
    return reply.send({
      refreshIntervalHrs: 24,
      dailyPurchaseHrs: 24,
      // The next 00:00 UTC, when the rotation changes; the client refreshes the shop then.
      expiration: new Date((day + 1) * DAY_MS).toISOString(),
      storefronts: [
        { name: 'BRDailyStorefront', catalogEntries: cat.daily },
        { name: 'BRWeeklyStorefront', catalogEntries: cat.featured },
      ],
    });
  });

  /**
   * Keychain — the AES keys that decrypt a build's encrypted cosmetic pak chunks.
   *
   * PER-BUILD, because the keys are. Chunk keys do not carry forward between builds: serving 7.40's
   * to an 8.00 client hands it keys for chunks that build does not have, which is worse than serving
   * none because it presents as a decryption failure rather than a missing key. So the lookup is
   * exact, and an unknown build gets an empty array — the same thing it got before this endpoint
   * knew about any build but 7.40.
   *
   * Data: `version/keychain.ts`, generated from the Fortnite-Aes-Keys-Archive corpus — 75 builds,
   * 634 keys, CONFIRMED. 66 chunks are recorded there as `???` and are omitted rather than guessed;
   * the cosmetics inside them stay undecryptable, which is an evidence gap and not a defect.
   *
   * This is the first endpoint in the project whose response genuinely differs by build. Before it,
   * every client got 7.40's two keys.
   */
  fastify.get('/fortnite/api/storefront/v2/keychain', async (request, reply) => {
    const v = (request as any).gameVersion as { major?: number; minor?: number } | undefined;
    const build =
      Number.isFinite(v?.major) && Number.isFinite(v?.minor)
        ? buildString(v!.major!, v!.minor!)
        : null;

    const chain = build ? keychainForBuild(build) : null;
    if (!chain) {
      // Unknown or unparseable build. An empty keychain means "no encrypted chunks I can help with",
      // which the client handles; a wrong key would not be.
      return reply.send([]);
    }
    return reply.send(chain.entries);
  });
}

function shopEntry(day: number, section: 'daily' | 'featured', i: number, templateId: string, rarity: ShopRarity): any {
  const type = templateId.split(':')[0];
  const price = PRICES[type]?.[rarity] ?? 1500;
  const daily = section === 'daily';
  return {
    offerId: `nova-d${day}-${section}-${i}`,
    devName: `[VIRTUAL]1 x ${templateId.split(':')[1]} for ${price} MtxCurrency`,
    offerType: 'StaticPrice',
    prices: [{ currencyType: 'MtxCurrency', currencySubType: '', regularPrice: price, finalPrice: price, saleExpiration: '9999-12-31T23:59:59.999Z', basePrice: price }],
    categories: [],
    dailyLimit: -1, weeklyLimit: -1, monthlyLimit: -1,
    // Not refundable: there is no purchase history to refund against (see RefundMtxPurchase).
    refundable: false,
    appStoreId: [],
    // NO DenyOnItemOwnership here. Every account owns the whole 7.40 set, so an ownership
    // requirement matches on every account and the client greys out the entire shop, every tile,
    // permanently. Re-granting is idempotent, so allowing the purchase is harmless.
    requirements: [],
    // TileSize drives the small-vs-large tile layout in the C1 shop panel; without it the
    // featured row loses its large tiles.
    metaInfo: [
      { key: 'SectionId', value: daily ? 'Daily' : 'Featured' },
      { key: 'TileSize', value: daily ? 'Small' : 'Normal' },
    ],
    meta: { SectionId: daily ? 'Daily' : 'Featured', TileSize: daily ? 'Small' : 'Normal' },
    catalogGroup: '',
    catalogGroupPriority: 0,
    sortPriority: LAYOUT[section].length - i,
    title: '',
    itemGrants: [{ templateId, quantity: 1 }],
    // GIFTING IS OFF. GiftCatalogEntry is not implemented (nothing reaches the recipient), and with
    // bIsEnabled true the client offered a gift button that reported "sent" and delivered nothing.
    giftInfo: { bIsEnabled: false, forcedGiftBoxTemplateId: '', purchaseRequirements: [], giftRecordIds: [] },
    fulfillmentIds: [],
    filterWeight: 0,
    displayAssetPath: '',
  };
}

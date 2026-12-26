import { Config } from '../../../config';
import { getAthenaProfileJson, saveAthenaProfileJson } from '../../../database';
import { existsByEra } from '../../../version/cosmetics';

import { LOCKER_740 } from '../../../version/locker-740';
import { BASE_VERSION, compactProfile, defaultItem, hydrateProfile } from './compact';

/**
 * THE OWNED SET: every cosmetic 7.40 has an asset for, generated from the build's own pak index
 * (version/locker-740.ts; regenerate with tools/locker-740.mjs).
 *
 * It replaced a hand-written list of 335 ids, 237 of which do not exist in 7.40 (research report 01
 * §B, CONFIRMED by a pak-index diff): invented names such as CID_053_…_SkullTrooper (Skull Trooper
 * is CID_030), wrap / loading-screen / contrail / music tabs holding nothing real, and a default
 * pickaxe and glider (Pickaxe_ID_001_Default, Glider_ID_001_Default) that are not assets either —
 * so every new account started with a phantom pickaxe and glider equipped. Meanwhile 1,121 real
 * 7.40 cosmetics were never granted.
 */
const OWNED: readonly string[] = LOCKER_740;
const OWNED_BY_LOWER = new Map(OWNED.map((t) => [t.toLowerCase(), t]));

/** The real 7.40 defaults (`Athena/Items/Cosmetics/Pickaxes/DefaultPickaxe`, `…/Gliders/DefaultGlider`). */
const DEFAULT_CHARACTER = 'AthenaCharacter:CID_001_Athena_Commando_F_Default';
const DEFAULT_PICKAXE = 'AthenaPickaxe:DefaultPickaxe';
const DEFAULT_GLIDER = 'AthenaGlider:DefaultGlider';

/**
 * Stored profiles older than this are migrated once on load (see migrateLocker). Bump it whenever
 * the owned set changes in a way existing accounts must pick up.
 */
const PROFILE_VERSION = BASE_VERSION;

/** Item types that are locker cosmetics. Anything else in the blob (the CosmeticLocker item, and
 *  later quests) is never touched by the migration. */
const COSMETIC_TYPES = new Set([
  'AthenaCharacter', 'AthenaBackpack', 'AthenaPickaxe', 'AthenaGlider', 'AthenaDance', 'AthenaItemWrap',
  'AthenaLoadingScreen', 'AthenaSkyDiveContrail', 'AthenaMusicPack', 'AthenaPetCarrier', 'AthenaPet',
  'AthenaSpray', 'AthenaEmoji', 'AthenaToy',
]);

function ownedItem(templateId: string, seen: boolean): any {
  const item = defaultItem(templateId);
  item.attributes.item_seen = seen;
  return item;
}

/**
 * Equipped-slot rules shared by the migration: the stat, the locker slot it mirrors, how many
 * entries it holds, and what an invalid entry falls back to. Character, pickaxe and glider can never
 * be empty on 7.40; the rest can.
 */
const EQUIP_SLOTS: { stat: string; slot: string; length: number; fallback: string }[] = [
  { stat: 'favorite_character', slot: 'Character', length: 1, fallback: DEFAULT_CHARACTER },
  { stat: 'favorite_backpack', slot: 'Backpack', length: 1, fallback: '' },
  { stat: 'favorite_pickaxe', slot: 'Pickaxe', length: 1, fallback: DEFAULT_PICKAXE },
  { stat: 'favorite_glider', slot: 'Glider', length: 1, fallback: DEFAULT_GLIDER },
  { stat: 'favorite_skydivecontrail', slot: 'SkyDiveContrail', length: 1, fallback: '' },
  { stat: 'favorite_loadingscreen', slot: 'LoadingScreen', length: 1, fallback: '' },
  { stat: 'favorite_musicpack', slot: 'MusicPack', length: 1, fallback: '' },
  { stat: 'favorite_dance', slot: 'Dance', length: 6, fallback: '' },
  { stat: 'favorite_itemwraps', slot: 'ItemWrap', length: 7, fallback: '' },
];

/**
 * Bring a stored profile onto the real 7.40 set, once. Returns what changed, or null if the profile
 * is already current.
 *
 *   - Every 7.40 cosmetic the account does not own is added (seen, so 1,000+ "new" flashes don't
 *     appear at once).
 *   - Cosmetic items 7.40 has no asset for are dropped: they can only ever be blank tiles, and the
 *     account owns the real set anyway. An item that IS real keeps its key, attributes, favourite
 *     and styles, even where its capitalisation differs from the asset's.
 *   - Anything equipped that was dropped falls back to the slot's default, in both the favorite_*
 *     stats and the locker item, so the client is never handed an equipped item it does not own.
 *     Random selections are kept.
 */
export function migrateLocker(profile: any): { added: number; dropped: number; remapped: string[] } | null {
  if (profile?.version === PROFILE_VERSION) return null;
  const items: Record<string, any> = profile.items || (profile.items = {});
  const present = new Set<string>();
  let added = 0;
  let dropped = 0;
  for (const key of Object.keys(items)) {
    if (!COSMETIC_TYPES.has(key.split(':')[0])) continue;
    if (OWNED_BY_LOWER.has(key.toLowerCase())) { present.add(key.toLowerCase()); continue; }
    delete items[key];
    dropped++;
  }
  for (const t of OWNED) {
    if (present.has(t.toLowerCase())) continue;
    items[t] = ownedItem(t, true);
    added++;
  }

  const ownedKeys = new Set(Object.keys(items).map((k) => k.toLowerCase()));
  const valid = (v: unknown) => typeof v === 'string' && (v === '' || /random/i.test(v) || ownedKeys.has(v.toLowerCase()));
  const remapped: string[] = [];
  const attrs = profile.stats?.attributes || {};
  const lockerKey = attrs.loadouts?.[attrs.active_loadout_index ?? 0];
  const slots = items[lockerKey]?.attributes?.locker_slots_data?.slots || {};
  for (const { stat, slot, length, fallback } of EQUIP_SLOTS) {
    if (length === 1) {
      if (!valid(attrs[stat]) || (fallback && !attrs[stat])) { remapped.push(`${stat}:${attrs[stat]}`); attrs[stat] = fallback; }
    } else {
      const arr: any[] = Array.isArray(attrs[stat]) ? attrs[stat] : [];
      for (let i = 0; i < length; i++) {
        if (!valid(arr[i] ?? '')) { remapped.push(`${stat}[${i}]:${arr[i]}`); arr[i] = fallback; }
        else if (arr[i] === undefined) arr[i] = '';
      }
      attrs[stat] = arr.slice(0, length);
    }
    const s = slots[slot];
    if (s && Array.isArray(s.items)) {
      s.items = s.items.map((v: any) => (valid(v ?? '') ? v : fallback));
      if (length === 1 && fallback && !s.items[0]) s.items = [fallback];
    }
  }

  profile.version = PROFILE_VERSION;
  return { added, dropped, remapped };
}

/** The type each gameserver slot draws from when the player picked Random. */
const RANDOM_POOL: Record<string, string> = {
  character: 'AthenaCharacter', backpack: 'AthenaBackpack', pickaxe: 'AthenaPickaxe',
  glider: 'AthenaGlider', contrail: 'AthenaSkyDiveContrail',
};

/**
 * What the gameserver should actually put on the pawn for one equipped slot. A Random selection is
 * resolved here to a real owned item of that type; it used to come back as '' (report 01 §B), so
 * "Random" meant the default skin in every match.
 */
function resolveForMatch(profile: any, value: string, slot: keyof typeof RANDOM_POOL): string {
  if (!value) return '';
  if (!/random/i.test(value)) return bareId(value);
  const type = RANDOM_POOL[slot];
  const pool = Object.keys(profile.items || {}).filter((k) => k.startsWith(`${type}:`) && !/random/i.test(k));
  return pool.length ? bareId(pool[Math.floor(Math.random() * pool.length)]) : '';
}

// ─────────────────────────────────────────────────────────────────────────────
//  LAWINSERVER-STYLE BLOB STORE
//  The athena profile is ONE JSON object per account. Ops mutate it in place and
//  persist it; QueryProfile hands the exact same object back. Items are keyed by
//  their templateId (LawinServer's convention), so the client sends templateIds as
//  `itemToSlot` and there is zero GUID<->templateId translation anywhere. This
//  replaces the old dynamic-rebuild model that caused the locker not to save.
// ─────────────────────────────────────────────────────────────────────────────

/** Bare cosmetic id from a templateId ("AthenaCharacter:CID_035_x" -> "CID_035_x"). */
function bareId(templateOrId: string): string {
  if (!templateOrId) return '';
  return templateOrId.includes(':') ? templateOrId.split(':')[1] : templateOrId;
}

/** Load the account's athena profile, seeding it on first access and migrating it once if stale. */
function loadProfile(accountId: string): any {
  const json = getAthenaProfileJson(accountId);
  if (json) {
    let profile: any = null;
    try { profile = hydrateProfile(JSON.parse(json)); } catch { /* corrupt — reseed below */ }
    if (profile) {
      const m = migrateLocker(profile);
      if (m) {
        // A full resync is what the client needs after this; bumping rvn makes its next
        // QueryProfile mismatch and get a fullProfileUpdate.
        profile.rvn = (profile.rvn || 0) + 1;
        profile.commandRevision = (profile.commandRevision || 0) + 1;
        profile.updated = new Date().toISOString();
        persist(accountId, profile);
        console.log(`[Locker] ${accountId} moved to the real 7.40 set: +${m.added} items, -${m.dropped} that 7.40 has no asset for` +
          (m.remapped.length ? `; unequipped ${m.remapped.join(', ')}` : ''));
      }
      return profile;
    }
  }
  const seed = buildSeedProfile(accountId);
  persist(accountId, seed);
  return seed;
}

/** Persist the whole profile blob (debounced atomic write in the DB layer). */
function persist(accountId: string, profile: any): void {
  // Only what differs from the shared 7.40 set: a few KB per account instead of ~303 KB (compact.ts).
  saveAthenaProfileJson(accountId, JSON.stringify(compactProfile(profile)));
}

/** The level the launcher shows, without building or sending a whole profile. */
export function getAthenaLevel(accountId: string): number {
  const a = loadProfile(accountId).stats?.attributes || {};
  return Number(a.level) || Number(a.accountLevel) || 0;
}

export function getEquippedCharacterId(accountId: string): string {
  const profile = loadProfile(accountId);
  return resolveForMatch(profile, profile.stats?.attributes?.favorite_character || '', 'character');
}

/**
 * Every equipped cosmetic the gameserver can apply, as bare ids, read straight out of the stored
 * profile's favorite_* stats. The gameserver can't load a player's AthenaProfile itself, so this is
 * how it learns the FULL loadout. Emote/wrap/loadingscreen/musicpack are omitted — not shown on the
 * pawn. Random selections come back as a real owned item, picked per call.
 */
export function getEquippedCosmetics(accountId: string): Record<string, string> {
  const profile = loadProfile(accountId);
  const a = profile.stats?.attributes || {};
  return {
    character: resolveForMatch(profile, a.favorite_character || '', 'character'),
    backpack: resolveForMatch(profile, a.favorite_backpack || '', 'backpack'),
    pickaxe: resolveForMatch(profile, a.favorite_pickaxe || '', 'pickaxe'),
    glider: resolveForMatch(profile, a.favorite_glider || '', 'glider'),
    contrail: resolveForMatch(profile, a.favorite_skydivecontrail || '', 'contrail'),
  };
}

/** Build past_seasons data for seasons before the current one — client expects this for XP/level display. */
function buildPastSeasons(): any[] {
  const seasons = [];
  for (let s = 1; s < Config.SEASON_NUMBER; s++) {
    seasons.push({
      seasonNumber: s, numWins: 50, numHighBracket: 500, numLowBracket: 500,
      seasonXp: 999999, seasonLevel: 100, bookXp: 999999, bookLevel: 100,
      purchasedVIP: true, numRoyalRoyales: 0, survivorTier: 0, survivorPrestige: 0,
    });
  }
  return seasons;
}

const LOCKER_ID = 'sandbox_loadout';                     // the CosmeticLocker item's key

/**
 * Build the initial athena blob (LawinServer template shape): every cosmetic owned and keyed by its
 * templateId, plus one CosmeticLocker item holding the equipped slots, plus the lobby-critical stats.
 * Written once on first access; after that the stored blob is the source of truth.
 */
export function buildSeedProfile(accountId: string): any {
  const now = new Date().toISOString();
  const items: Record<string, any> = {};
  for (const templateId of OWNED) items[templateId] = ownedItem(templateId, true);
  // The CosmeticLocker item — SetCosmeticLockerSlot/EquipBattleRoyaleCustomization write locker_slots_data here.
  items[LOCKER_ID] = {
    templateId: 'CosmeticLocker:cosmeticlocker_athena',
    attributes: {
      locker_slots_data: {
        slots: {
          Pickaxe:         { items: [DEFAULT_PICKAXE], activeVariants: [null] },
          Dance:           { items: ['', '', '', '', '', ''], activeVariants: [] },
          Glider:          { items: [DEFAULT_GLIDER], activeVariants: [null] },
          Character:       { items: [DEFAULT_CHARACTER], activeVariants: [null] },
          Backpack:        { items: [''], activeVariants: [null] },
          ItemWrap:        { items: ['', '', '', '', '', '', ''], activeVariants: [null, null, null, null, null, null, null] },
          LoadingScreen:   { items: [''], activeVariants: [null] },
          MusicPack:       { items: [''], activeVariants: [null] },
          SkyDiveContrail: { items: [''], activeVariants: [null] },
        },
      },
      use_count: 0,
      banner_icon_template: 'BRSeason01',
      banner_color_template: 'DefaultColor1',
      locker_name: '',
      item_seen: true,
      favorite: false,
    },
    quantity: 1,
  };

  return {
    _id: accountId,
    accountId,
    profileId: 'athena',
    version: PROFILE_VERSION,
    created: now,
    updated: now,
    rvn: 1,
    wipeNumber: 1,
    items,
    stats: {
      attributes: {
        past_seasons: buildPastSeasons(),
        season_match_boost: 999,
        loadouts: [LOCKER_ID],
        mfa_reward_claimed: true,
        rested_xp_overflow: 0,
        current_mtx_platform: 'EpicPC',
        last_xp_interaction: now,
        quest_manager: { dailyLoginInterval: now, dailyQuestRerolls: 1 },
        book_level: Config.BATTLE_PASS_LEVEL,
        season_num: Config.SEASON_NUMBER,
        book_xp: 0,
        creative_dynamic_xp: {},
        season: { numWins: 999, numHighBracket: 999, numLowBracket: 999 },
        lifetime_wins: 999,
        book_purchased: true,
        purchased_battle_pass_tier_offers: [],
        rested_xp_exchange: 1,
        level: Config.BATTLE_PASS_LEVEL,
        xp_overflow: 0,
        rested_xp: 204800,
        rested_xp_mult: 4.55,
        accountLevel: Config.ACCOUNT_LEVEL,
        competitive_identity: {},
        inventory_limit_bonus: 0,
        last_applied_loadout: LOCKER_ID,
        active_loadout_index: 0,
        daily_rewards: { nextDefaultReward: 365, totalDaysLoggedIn: 365, lastClaimDate: now },
        xp: 0,
        season_friend_match_boost: 0,
        // Equipped selections as templateIds, matching the item keys and locker_slots_data.
        // Exact array lengths are load-bearing (client crashes otherwise): dance 6, wraps 7.
        favorite_character: DEFAULT_CHARACTER,
        favorite_backpack: '',
        favorite_pickaxe: DEFAULT_PICKAXE,
        favorite_glider: DEFAULT_GLIDER,
        favorite_skydivecontrail: '',
        favorite_dance: ['', '', '', '', '', ''],
        favorite_itemwraps: ['', '', '', '', '', '', ''],
        favorite_loadingscreen: '',
        favorite_musicpack: '',
        banner_icon: 'BRSeason01',
        banner_color: 'DefaultColor1',
        party_assist_quest: '',
        purchased_bp_offers: [],
        last_match_end_datetime: '',
        mtx_purchase_history_copy: [],
        permissions: [],
        season_update: 1,
      },
    },
    commandRevision: 0,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  MCP OPERATION HANDLERS (ported from LawinServer v1/v3)
//  7.40 is engine build < 12.20, so the revision the client sends in ?rvn is the
//  profile rvn. A change is delivered as a granular delta only when the client is
//  exactly in sync; otherwise it gets a fullProfileUpdate (self-healing resync).
// ─────────────────────────────────────────────────────────────────────────────

function envelope(profile: any, baseRevision: number, queryRevision: number, changes: any[]): any {
  const applyChanges = queryRevision !== baseRevision
    ? [{ changeType: 'fullProfileUpdate', profile }]
    : changes;
  return {
    profileRevision: profile.rvn || 0,
    profileId: 'athena',
    profileChangesBaseRevision: baseRevision,
    profileChanges: applyChanges,
    profileCommandRevision: profile.commandRevision || 0,
    serverTime: new Date().toISOString(),
    responseVersion: 1,
  };
}

/** Run a mutation against the account's profile, bump rvn/commandRevision if it changed, persist. */
function runOp(accountId: string, queryRevision: number, mutate: (p: any) => any[]): any {
  const profile = loadProfile(accountId);
  const baseRevision = profile.rvn;            // client's pre-op revision (7.40 build)
  const changes = mutate(profile) || [];
  if (changes.length > 0) {
    profile.rvn += 1;
    profile.commandRevision += 1;
    profile.updated = new Date().toISOString();
    persist(accountId, profile);
  }
  return envelope(profile, baseRevision, queryRevision, changes);
}

/**
 * The era of the build that is asking, as identify.ts reports it.
 *
 * `confidence` is NOT optional decoration. When nothing usable can be parsed out of a request,
 * identifyVersion still fills in chapter and season — from the CONFIGURED FALLBACK — and marks the
 * result UNKNOWN. So null fields are not the way an unidentified build announces itself; the
 * confidence is. Reading only chapter/season means treating a guess as a measurement.
 */
export interface ProfileEra {
  chapter: number | null;
  season: number | null;
  confidence?: string;
  major?: number | null;
  minor?: number | null;
}

/**
 * An answer as the asking version should see it: only items it has, and its own season number (the stored profile says 7
 * for everybody, which gives another season the wrong Battle Pass and level). The stored profile is not touched.
 */
export function fitEnvelope(response: any, era?: ProfileEra | null): any {
  const major = Number(era?.major);
  if (!era?.confidence || era.confidence === 'UNKNOWN' || !major || !Array.isArray(response?.profileChanges)) return response;
  return {
    ...response,
    profileChanges: response.profileChanges.map((c: any) => {
      if (c?.changeType !== 'fullProfileUpdate' || c.profile?.profileId !== 'athena') return c;
      const p = filterItemsByEra(c.profile, era);
      const attributes = p.stats?.attributes;
      if (!attributes || attributes.season_num === major) return { ...c, profile: p };
      return { ...c, profile: { ...p, stats: { ...p.stats, attributes: { ...attributes, season_num: major } } } };
    }),
  };
}

/**
 * From 12.20 a client counts commands, not profile revisions, and asks with that number (LawinServer, Reload). Everything
 * here compares profile revisions, so its number is turned into the matching one; -1, "send it all", when it is behind.
 */
export function profileRevisionOf(accountId: string, asked: number, era?: ProfileEra | null): number {
  if (!era?.confidence || era.confidence === 'UNKNOWN' || Number(era.major) * 100 + Number(era.minor) < 1220) return asked;
  const profile = loadProfile(accountId);
  return asked === profile.commandRevision ? profile.rvn : -1;
}

/**
 * Hide cosmetics that did not exist yet in the build doing the asking.
 *
 * WHY. The seed grants one fixed set to every account: 7.40's own (version/locker-740.ts). An
 * item introduced AFTER the client's build has no assets in that build, so the client draws it as a
 * blank locker tile. For 7.40 and later nothing is removed; a Season 6 build loses the Season 7
 * items. (Originally measured with EID_Conga, a Season 8 emote the old hand-written list handed to
 * 7.40.) See version/cosmetics.ts for the era data.
 *
 * Filtering happens HERE, on read, rather than in buildSeedProfile, for two reasons:
 *   - the stored profile stays complete, so nothing is destroyed and no migration is needed;
 *   - one account can connect from more than one build, and each build gets the right view.
 *
 * AN UNKNOWN ERA FILTERS NOTHING. identifyVersion reports UNKNOWN when it could not read a build
 * out of the request; taking a player-s items away on a guess is worse than one blank tile.
 */
function filterItemsByEra(profile: any, era?: ProfileEra | null): any {
  // An UNKNOWN identification carries a chapter and season anyway — the configured fallback — so
  // checking them for null is not enough and was the bug here: a Release-Live build and a bare
  // curl request were both being served a Chapter 1 Season 7 locker, filtered as though that had
  // been measured. Found 2026-09-06 against a real pre-Chapter-1 binary.
  if (!era || era.confidence === 'UNKNOWN' || !era.confidence) return profile;
  const chapter = era.chapter;
  const season = era.season;
  if (typeof chapter !== 'number' || typeof season !== 'number') return profile;

  const items: Record<string, any> = {};
  let removed = 0;
  for (const [key, item] of Object.entries(profile.items || {})) {
    if (existsByEra(bareId(key), chapter, season)) items[key] = item;
    else removed++;
  }
  // The common case: nothing to hide. Return the original so no clone is made per request.
  if (removed === 0) return profile;
  return { ...profile, items };
}

export function queryAthenaProfile(accountId: string, queryRevision: number, era?: ProfileEra | null): any {
  const profile = loadProfile(accountId);
  // Safety guard (LawinServer v3): if rvn ever equals commandRevision, nudge rvn so the client
  // re-syncs. After seeding they differ by 1 and each op bumps both, so this rarely fires.
  if (profile.rvn === profile.commandRevision) {
    profile.rvn += 1;
    const a = profile.stats.attributes;
    if (!a.last_applied_loadout && a.loadouts?.length) a.last_applied_loadout = a.loadouts[0];
    persist(accountId, profile);
  }
  return envelope(filterItemsByEra(profile, era), profile.rvn, queryRevision, []);
}

/** Apply variantUpdates to an owned item, returning the itemAttrChanged change (or null). */
function applyVariants(profile: any, itemKey: string, variantUpdates: any[]): any | null {
  if (!Array.isArray(variantUpdates) || variantUpdates.length === 0) return null;
  const item = profile.items[itemKey];
  if (!item) return null;
  const vs = item.attributes.variants || (item.attributes.variants = []);
  for (const u of variantUpdates) {
    if (!u || !u.channel) continue;
    const ex = vs.find((v: any) => (v.channel || '').toLowerCase() === u.channel.toLowerCase());
    if (ex) ex.active = u.active;
    else vs.push({ channel: u.channel, active: u.active, owned: [] });
  }
  return { changeType: 'itemAttrChanged', itemId: itemKey, attributeName: 'variants', attributeValue: vs };
}

/** EquipBattleRoyaleCustomization — the Chapter 1 / 7.40 equip path. Writes favorite_* (statModified). */
export function equipBattleRoyaleCustomization(accountId: string, queryRevision: number, body: any): any {
  return runOp(accountId, queryRevision, (profile) => {
    const changes: any[] = [];
    const slotName: string = body.slotName;
    if (!slotName) return changes;
    const itemToSlot: string = body.itemToSlot || '';
    const index: number = typeof body.indexWithinSlot === 'number' ? body.indexWithinSlot : -1;
    const attrs = profile.stats.attributes;
    const locker = profile.items[attrs.loadouts[attrs.active_loadout_index]];
    const slots = locker?.attributes?.locker_slots_data?.slots || {};
    // Items are keyed by templateId, so itemToSlot IS the templateId.
    const templateId = profile.items[itemToSlot]?.templateId ?? itemToSlot;

    const v = applyVariants(profile, itemToSlot, body.variantUpdates);
    if (v) changes.push(v);

    if (slotName === 'Dance') {
      if (index >= 0 && index <= 5) {
        attrs.favorite_dance[index] = itemToSlot;
        if (slots.Dance) slots.Dance.items[index] = templateId;
      }
      changes.push({ changeType: 'statModified', name: 'favorite_dance', value: attrs.favorite_dance });
    } else if (slotName === 'ItemWrap') {
      if (index === -1) {
        for (let i = 0; i < 7; i++) { attrs.favorite_itemwraps[i] = itemToSlot; if (slots.ItemWrap) slots.ItemWrap.items[i] = templateId; }
      } else if (index >= 0 && index <= 7) {
        attrs.favorite_itemwraps[index] = itemToSlot;
        if (slots.ItemWrap) slots.ItemWrap.items[index] = templateId;
      }
      changes.push({ changeType: 'statModified', name: 'favorite_itemwraps', value: attrs.favorite_itemwraps });
    } else {
      const key = `favorite_${slotName.toLowerCase()}`;
      attrs[key] = itemToSlot;
      if (slots[slotName]) slots[slotName].items = [templateId];
      changes.push({ changeType: 'statModified', name: key, value: attrs[key] });
    }
    return changes;
  });
}

/** SetCosmeticLockerSlot — Chapter 2+ locker path. Writes locker_slots_data (itemAttrChanged). */
export function setCosmeticLockerSlot(accountId: string, queryRevision: number, body: any): any {
  return runOp(accountId, queryRevision, (profile) => {
    const changes: any[] = [];
    const category: string = body.category;
    const lockerItem: string = body.lockerItem;
    if (!category || !lockerItem) return changes;
    const locker = profile.items[lockerItem];
    if (!locker?.attributes?.locker_slots_data) return changes;
    const slots = locker.attributes.locker_slots_data.slots;
    const itemToSlot: string = body.itemToSlot || '';          // templateId
    const index: number = typeof body.slotIndex === 'number' ? body.slotIndex : -1;
    const attrs = profile.stats.attributes;

    const v = applyVariants(profile, itemToSlot, body.variantUpdates);
    if (v) changes.push(v);

    if (category === 'Dance') {
      if (index >= 0 && index <= 5) { if (slots.Dance) slots.Dance.items[index] = itemToSlot; attrs.favorite_dance[index] = itemToSlot; }
    } else if (category === 'ItemWrap') {
      if (index === -1) {
        for (let i = 0; i < 7; i++) { if (slots.ItemWrap) slots.ItemWrap.items[i] = itemToSlot; attrs.favorite_itemwraps[i] = itemToSlot; }
      } else if (index >= 0 && index <= 7) {
        if (slots.ItemWrap) slots.ItemWrap.items[index] = itemToSlot;
        attrs.favorite_itemwraps[index] = itemToSlot;
      }
    } else {
      if (slots[category]) slots[category].items = [itemToSlot];
      attrs[`favorite_${category.toLowerCase()}`] = itemToSlot;
    }
    changes.push({ changeType: 'itemAttrChanged', itemId: lockerItem, attributeName: 'locker_slots_data', attributeValue: locker.attributes.locker_slots_data });
    return changes;
  });
}

/** SetItemFavoriteStatus / ...Batch — mark owned items favorite. */
export function setItemFavorite(accountId: string, queryRevision: number, body: any): any {
  return runOp(accountId, queryRevision, (profile) => {
    const changes: any[] = [];
    const ids: string[] = Array.isArray(body.itemIds) ? body.itemIds : (body.targetItemId ? [body.targetItemId] : []);
    const statuses: any[] = Array.isArray(body.itemFavStatus) ? body.itemFavStatus : [body.bFavorite !== undefined ? body.bFavorite : body.favorite];
    for (let i = 0; i < ids.length; i++) {
      const item = profile.items[ids[i]];
      if (!item) continue;
      const fav = typeof statuses[i] === 'boolean' ? statuses[i] : !!statuses[0];
      item.attributes.favorite = fav;
      changes.push({ changeType: 'itemAttrChanged', itemId: ids[i], attributeName: 'favorite', attributeValue: fav });
    }
    return changes;
  });
}

/** SetItemArchivedStatusBatch — hide owned items from the locker, or bring them back. */
export function setItemsArchived(accountId: string, queryRevision: number, body: any): any {
  return runOp(accountId, queryRevision, (profile) => {
    const changes: any[] = [];
    const archived = body.archived === true;
    for (const id of (Array.isArray(body.itemIds) ? body.itemIds : [])) {
      const item = profile.items[id];
      if (!item) continue;
      if (archived) item.attributes.archived = true; else delete item.attributes.archived; // no mark means not hidden
      changes.push({ changeType: 'itemAttrChanged', itemId: id, attributeName: 'archived', attributeValue: archived });
    }
    return changes;
  });
}

/** MarkItemSeen — clear the "new" flash on owned items. */
export function markItemSeen(accountId: string, queryRevision: number, body: any): any {
  return runOp(accountId, queryRevision, (profile) => {
    const changes: any[] = [];
    const ids: string[] = Array.isArray(body.itemIds) ? body.itemIds : [];
    for (const id of ids) {
      const item = profile.items[id];
      if (!item) continue;
      item.attributes.item_seen = true;
      changes.push({ changeType: 'itemAttrChanged', itemId: id, attributeName: 'item_seen', attributeValue: true });
    }
    return changes;
  });
}

/** SetBattleRoyaleBanner — old stats-based banner (writes banner_icon/banner_color stats). */
export function setBattleRoyaleBanner(accountId: string, queryRevision: number, body: any): any {
  return runOp(accountId, queryRevision, (profile) => {
    const attrs = profile.stats.attributes;
    attrs.banner_icon = body.homebaseBannerIconId || attrs.banner_icon;
    attrs.banner_color = body.homebaseBannerColorId || attrs.banner_color;
    const locker = profile.items[attrs.loadouts[attrs.active_loadout_index]];
    if (locker) { locker.attributes.banner_icon_template = attrs.banner_icon; locker.attributes.banner_color_template = attrs.banner_color; }
    return [
      { changeType: 'statModified', name: 'banner_icon', value: attrs.banner_icon },
      { changeType: 'statModified', name: 'banner_color', value: attrs.banner_color },
    ];
  });
}

/** SetCosmeticLockerBanner — Chapter 2+ per-locker-item banner (itemAttrChanged). */
export function setCosmeticLockerBanner(accountId: string, queryRevision: number, body: any): any {
  return runOp(accountId, queryRevision, (profile) => {
    const lockerItem: string = body.lockerItem;
    const locker = lockerItem ? profile.items[lockerItem] : null;
    if (!locker) return [];
    locker.attributes.banner_icon_template = body.bannerIconTemplateName || locker.attributes.banner_icon_template;
    locker.attributes.banner_color_template = body.bannerColorTemplateName || locker.attributes.banner_color_template;
    profile.stats.attributes.banner_icon = body.bannerIconTemplateName || profile.stats.attributes.banner_icon;
    profile.stats.attributes.banner_color = body.bannerColorTemplateName || profile.stats.attributes.banner_color;
    return [
      { changeType: 'itemAttrChanged', itemId: lockerItem, attributeName: 'banner_icon_template', attributeValue: locker.attributes.banner_icon_template },
      { changeType: 'itemAttrChanged', itemId: lockerItem, attributeName: 'banner_color_template', attributeValue: locker.attributes.banner_color_template },
    ];
  });
}

/**
 * Grant cosmetic items into the athena blob (the locker's source of truth) — used by
 * PurchaseCatalogEntry / gifting. Idempotent: an already-owned item is left in place but still
 * reported so the client renders the reward. Returns the itemAdded deltas plus the post-grant
 * revisions so the MCP layer can build the `multiUpdate` athena entry alongside the common_core
 * (currency) response.
 */
export function grantAthenaItems(accountId: string, templateIds: string[]): {
  changes: any[]; profileRevision: number; commandRevision: number; baseRevision: number;
} {
  const profile = loadProfile(accountId);
  const baseRevision = profile.rvn;
  const changes: any[] = [];
  let mutated = false;
  for (const raw of templateIds) {
    const templateId = String(raw || '');
    if (!templateId) continue;
    if (!profile.items[templateId]) {
      profile.items[templateId] = {
        templateId,
        attributes: { favorite: false, item_seen: false, level: 1, max_level_bonus: 0, rnd_sel_cnt: 0, variants: [], xp: 0 },
        quantity: 1,
      };
      mutated = true;
    }
    changes.push({ changeType: 'itemAdded', itemId: templateId, item: profile.items[templateId] });
  }
  if (mutated) {
    profile.rvn += 1;
    profile.commandRevision += 1;
    profile.updated = new Date().toISOString();
    persist(accountId, profile);
  }
  return { changes, profileRevision: profile.rvn, commandRevision: profile.commandRevision, baseRevision };
}

/** Back-compat wrapper: the non-athena QueryProfile path and anything importing buildAthenaProfile. */
export function buildAthenaProfile(accountId: string): any {
  return loadProfile(accountId);
}

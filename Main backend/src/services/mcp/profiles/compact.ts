/**
 * Athena profiles without the 1,365 identical items.
 *
 * WHY. Every account owns the whole 7.40 set (version/locker-740.ts), so a full profile is ~303 KB of
 * which all but a few KB is the same default item repeated. That was stored per account, rewritten on
 * every equip, and sent several times per login. The compact form keeps only what is different about
 * THIS player: items whose attributes changed, items outside the set, and set items they lack.
 *
 *   stored:   database rows hold the compact form (hydrated on load)
 *   on the wire: nova-proxy, on the player's PC, holds the base list and rebuilds the full profile, so
 *             the game receives exactly what it always did. Only a proxy that says which base it has
 *             (`x-nova-edge: <version>`) is ever sent the compact form; anything else gets the full one.
 *
 * LOSSLESS BY CONSTRUCTION: hydrate(compact(p)) deep-equals p for any profile, which compact.test.ts
 * checks on real shapes. A profile that is not in this form (no `_nova`) passes through untouched.
 */
import { LOCKER_740 } from '../../../version/locker-740';

/** Names the base list + default item. Must change if either does, or old rows would hydrate wrongly. */
export const BASE_VERSION = 'nova_740_paks_v1';

const DEFAULT_ATTRIBUTES = { favorite: false, item_seen: true, level: 1, max_level_bonus: 0, rnd_sel_cnt: 0, variants: [] as any[], xp: 0 };
const ATTR_COUNT = Object.keys(DEFAULT_ATTRIBUTES).length;

/** What nova-proxy downloads once. */
export const EDGE_BASE = { version: BASE_VERSION, item: { attributes: DEFAULT_ATTRIBUTES, quantity: 1 }, ids: LOCKER_740 };

export function defaultItem(templateId: string): any {
  return { templateId, attributes: { ...DEFAULT_ATTRIBUTES, variants: [] }, quantity: 1 };
}

function isDefault(key: string, item: any): boolean {
  const a = item?.attributes;
  if (!a || item.templateId !== key || item.quantity !== 1 || Object.keys(item).length !== 3) return false;
  return a.favorite === false && a.item_seen === true && a.level === 1 && a.max_level_bonus === 0
    && a.rnd_sel_cnt === 0 && a.xp === 0 && Array.isArray(a.variants) && a.variants.length === 0
    && Object.keys(a).length === ATTR_COUNT;
}

/** The compact form. Never mutates its input. */
export function compactProfile(profile: any): any {
  if (!profile?.items || profile._nova) return profile;
  const items: Record<string, any> = {};
  const missing: string[] = [];
  let defaults = 0;
  for (const id of LOCKER_740) {
    const item = profile.items[id];
    if (item === undefined) missing.push(id);
    else if (isDefault(id, item)) defaults++;
    else items[id] = item;
  }
  // Hardly any of the set is owned (an era-filtered or foreign profile): the full form is smaller.
  if (defaults < missing.length) return profile;
  const inSet = new Set(LOCKER_740);
  for (const [k, v] of Object.entries(profile.items)) if (!inSet.has(k)) items[k] = v;
  return { ...profile, items, _nova: { base: BASE_VERSION, missing } };
}

/** Rebuild the full profile. Never mutates its input; returns non-compact profiles as they are. */
export function hydrateProfile(profile: any): any {
  const meta = profile?._nova;
  if (!meta) return profile;
  if (meta.base !== BASE_VERSION) throw new Error(`profile needs base ${meta.base}, this build has ${BASE_VERSION}`);
  const missing = new Set<string>(meta.missing);
  const items: Record<string, any> = {};
  for (const id of LOCKER_740) if (!missing.has(id)) items[id] = profile.items[id] ?? defaultItem(id);
  for (const [k, v] of Object.entries(profile.items)) if (!(k in items)) items[k] = v;
  const { _nova, ...rest } = profile;
  return { ...rest, items };
}

/** Compact every full profile inside an MCP response. Returns null if there was nothing to compact. */
export function compactEnvelope(res: any): any | null {
  let changed = false;
  const one = (changes: any) => (Array.isArray(changes) ? changes.map((c) => {
    if (c?.changeType !== 'fullProfileUpdate' || c.profile?.profileId !== 'athena') return c;
    const profile = compactProfile(c.profile);
    if (profile === c.profile) return c;
    changed = true;
    return { ...c, profile };
  }) : changes);
  const out = { ...res, profileChanges: one(res?.profileChanges) };
  if (Array.isArray(res?.multiUpdate)) out.multiUpdate = res.multiUpdate.map((m: any) => ({ ...m, profileChanges: one(m.profileChanges) }));
  return changed ? out : null;
}

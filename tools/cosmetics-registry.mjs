#!/usr/bin/env node
/**
 * Generate `Main backend/src/version/cosmetics.ts` — when each cosmetic entered the game.
 *
 * WHY. Nova granted the same 335 cosmetics to every account regardless of build. That is wrong in
 * one direction and merely stingy in the other:
 *
 *   - An item introduced AFTER the client's build does not exist in that build's assets, so it
 *     renders as a blank tile in the locker. Real and found by this data: `EID_Conga` is a Chapter 1
 *     Season 8 emote and was being granted to 7.40, a Season 7 build.
 *   - An item introduced before the client's build is fine, just not everything that era had.
 *
 * Only the first is a defect, so the backend filters rather than expands (see cosmetics.ts).
 *
 * SOURCE AND ITS TRAPS. `Fortnite-Datamining data/items/registry.json`, field
 * `introduction: { chapter, season }`. 15,025 of 23,532 records carry it, spanning C1S1 to C7S4.
 *
 * Two sibling fields in the same file are DECOYS and are deliberately not used here:
 *   - `first_seen` — 22,198 of 23,532 records say `2026-05-02`, the day the scraper started. It is
 *     an ingest date, not a game date.
 *   - `added` (in the sibling br.json) — ranges back to 2019 and looks like history, but 2,722
 *     records collapse onto a single 2019-11 bulk backfill.
 * `introduction` is the only trustworthy era field.
 *
 * SEASON IS NOT ALWAYS A NUMBER. Special seasons appear as `"X"` (Chapter 1 Season X), `"OG"`,
 * `"Remix"`. Those are emitted with a null ordinal and are never granted by an era filter, because
 * placing them in sequence would be a guess.
 *
 * USAGE
 *   node tools/cosmetics-registry.mjs --registry <path to registry.json>
 *   node tools/cosmetics-registry.mjs --check --registry <path>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = path.join(ROOT, 'Main backend', 'src', 'version', 'cosmetics.ts');

const argv = process.argv.slice(2);
const checkOnly = argv.includes('--check');
const regPath = argv.includes('--registry') ? argv[argv.indexOf('--registry') + 1] : null;
if (!regPath || !fs.existsSync(regPath)) {
  console.error('[cosmetics-registry] pass --registry <path to Fortnite-Datamining data/items/registry.json>');
  process.exit(1);
}

const reg = JSON.parse(fs.readFileSync(regPath, 'utf8'));

/**
 * Which cosmetic ids the backend actually grants: the generated 7.40 locker (tools/locker-740.mjs).
 * Only those need an era, so only those are emitted.
 */
function novaGrantedIds() {
  const src = fs.readFileSync(path.join(ROOT, 'Main backend', 'src', 'version', 'locker-740.ts'), 'utf8');
  const out = [];
  for (const m of src.matchAll(/"Athena[A-Za-z]+:([^"]+)"/g)) out.push(m[1]);
  return [...new Set(out)];
}

const granted = novaGrantedIds();
if (granted.length < 1000) {
  console.error(`[cosmetics-registry] REFUSING — only found ${granted.length} granted ids; the parser is probably broken`);
  process.exit(1);
}

// The corpus's keys do not always share the asset's capitalisation; the profile uses the asset's.
const regByLower = new Map(Object.entries(reg).map(([k, v]) => [k.toLowerCase(), v]));

const rows = [];
let known = 0;
let unknown = 0;
let special = 0;
let clamped = 0;

for (const id of granted.sort()) {
  const intro = (reg[id] || regByLower.get(id.toLowerCase()))?.introduction;
  if (!intro?.chapter) {
    // Not in the corpus at all. Common for very early or never-released ids, and NOT an error: the
    // filter treats an unknown era as "always available", which preserves current behaviour.
    unknown++;
    continue;
  }
  let chapter = Number(intro.chapter);
  let seasonRaw = String(intro.season);
  let season = /^\d+$/.test(seasonRaw) ? Number(seasonRaw) : null;
  // EVERY GRANTED ID IS AN ASSET IN THE 7.40 PAKS, so it existed by Chapter 1 Season 7 at the
  // latest, whatever the corpus says. The corpus dates an item by its RELEASE, which can be later
  // than the build that shipped its asset: Pickaxe_ID_114_BadassCowboyCowSkull is dated Season "X"
  // and is in 7.40's paks. Without this the era filter would hide a real item from everyone.
  if (season === null || chapter > 1 || (chapter === 1 && season > 7)) {
    chapter = 1; season = 7; seasonRaw = '7'; clamped++;
  }
  if (season === null) special++;
  known++;
  rows.push({ id, chapter, season, seasonRaw });
}

console.log(`[cosmetics-registry] ${granted.length} granted ids · ${known} with a known era · ${unknown} not in the corpus · ${special} special seasons · ${clamped} clamped to C1S7 (in 7.40's paks)`);

const body = rows
  .map((r) =>
    r.season === null
      ? `  ["${r.id}", { chapter: ${r.chapter}, season: null, label: ${JSON.stringify(r.seasonRaw)} }],`
      : `  ["${r.id}", { chapter: ${r.chapter}, season: ${r.season} }],`,
  )
  .join('\n');

const out = `/**
 * When each cosmetic Nova grants first entered the game.
 *
 * GENERATED — do not edit by hand. Regenerate with:
 *   node tools/cosmetics-registry.mjs --registry <Fortnite-Datamining data/items/registry.json>
 *
 * Source: that corpus's \`introduction: { chapter, season }\` field. CONFIRMED — 15,025 of its
 * 23,532 records carry it, spanning Chapter 1 Season 1 to Chapter 7 Season 4.
 *
 * Covers only the ids the backend actually grants (${granted.length}); ${known} of them are in the corpus and
 * ${unknown} are not. An id with no entry here is treated as ALWAYS AVAILABLE, which preserves the
 * previous behaviour for anything the corpus does not know about — the filter's job is to remove
 * items that provably post-date a build, not to remove everything it cannot vouch for.
 *
 * Special seasons ("X", "OG", "Remix") carry \`season: null\`. They are never granted by an era
 * filter, because placing them in a numeric sequence would be a guess.
 */

export interface CosmeticEra {
  chapter: number;
  /** Season within the chapter, or null for a special season that has no ordinal. */
  season: number | null;
  /** The corpus's own spelling, when it is not a number. */
  label?: string;
}

/** id → when it was introduced. */
export const COSMETIC_ERA = new Map<string, CosmeticEra>([
${body}
]);

/**
 * Could a build at (chapter, season) have this cosmetic?
 *
 * Unknown ids return true — see the module comment. Special seasons return false, because their
 * position in the sequence is not established.
 */
export function existsByEra(id: string, chapter: number, season: number): boolean {
  const era = COSMETIC_ERA.get(id);
  if (!era) return true;
  if (era.season === null) return false;
  if (era.chapter !== chapter) return era.chapter < chapter;
  return era.season <= season;
}
`;

// ── The shop: which granted items were SOLD (not battle-pass rewards), and at what rarity ──────────
//
// `shop_appearances` lists the item-shop dates the corpus recorded. A battle-pass reward never
// appears there (Ice King and Lynx: 0; Skull Trooper: 10), so a non-empty list is the shop signal.
// The window is recent, so a 2018 shop item that never returned is missed — the shop just has fewer
// to rotate, it never sells something that was not a shop item. Rarity drives the price. The corpus
// also has later "Series" labels (Icon, DARK, Frozen…), which are re-skins of the rarity display, not
// Chapter 1 rarities; they price as Epic. Backpacks are left out (they shipped bundled with skins).
const SHOP_TARGET = path.join(ROOT, 'Main backend', 'src', 'version', 'shop-740.ts');
const SHOP_TYPES = /^(AthenaCharacter|AthenaPickaxe|AthenaGlider|AthenaItemWrap):|^AthenaDance:EID_/;
const lockerSrc = fs.readFileSync(path.join(ROOT, 'Main backend', 'src', 'version', 'locker-740.ts'), 'utf8');
const shopRows = [];
for (const m of lockerSrc.matchAll(/"(Athena[A-Za-z]+:[^"]+)"/g)) {
  const templateId = m[1];
  if (!SHOP_TYPES.test(templateId)) continue;
  const id = templateId.split(':')[1];
  const r = reg[id] || regByLower.get(id.toLowerCase());
  if (!r || !Array.isArray(r.shop_appearances) || r.shop_appearances.length === 0) continue;
  const raw = String(r.rarity || '');
  const rarity = raw === 'Common' ? 'Uncommon' : ['Uncommon', 'Rare', 'Epic', 'Legendary'].includes(raw) ? raw : 'Epic';
  shopRows.push([templateId, rarity]);
}
const shopCounts = {};
for (const [t] of shopRows) shopCounts[t.split(':')[0]] = (shopCounts[t.split(':')[0]] || 0) + 1;
console.log(`[cosmetics-registry] shop: ${shopRows.length} sold items ${JSON.stringify(shopCounts)}`);

const shopOut = `/**
 * The 7.40 cosmetics that were SOLD in the item shop (not battle-pass rewards), with their rarity.
 *
 * GENERATED — do not edit by hand. Regenerate with tools/cosmetics-registry.mjs (same run as
 * cosmetics.ts). Every id is also in locker-740.ts, so everything the shop shows exists in the build.
 * Source: the Fortnite-Datamining corpus's \`shop_appearances\` (non-empty = sold) and \`rarity\`.
 *
 * ${shopRows.length} items: ${Object.entries(shopCounts).map(([k, v]) => `${k} ${v}`).join(', ')}.
 */
export type ShopRarity = 'Uncommon' | 'Rare' | 'Epic' | 'Legendary';

export const SHOP_740: ReadonlyArray<readonly [string, ShopRarity]> = [
${shopRows.map(([t, r]) => `  [${JSON.stringify(t)}, ${JSON.stringify(r)}],`).join('\n')}
];
`;

if (checkOnly) {
  let stale = false;
  for (const [file, want] of [[TARGET, out], [SHOP_TARGET, shopOut]]) {
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : '';
    if (current !== want) { console.error(`[cosmetics-registry] ${path.basename(file)} is OUT OF DATE. Run without --check.`); stale = true; }
  }
  if (stale) process.exit(1);
  console.log('[cosmetics-registry] cosmetics.ts and shop-740.ts match the corpus');
  process.exit(0);
}

fs.writeFileSync(TARGET, out);
fs.writeFileSync(SHOP_TARGET, shopOut);
console.log(`[cosmetics-registry] wrote ${path.relative(ROOT, TARGET).replace(/\\/g, '/')} and ${path.relative(ROOT, SHOP_TARGET).replace(/\\/g, '/')}`);

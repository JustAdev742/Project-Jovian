#!/usr/bin/env node
/**
 * Generate `Main backend/src/version/locker-740.ts`: every cosmetic 7.40 can actually show, as the
 * athena-profile templateIds the locker grants.
 *
 * WHY. The owned set was a hand-written list of 335 ids, and 237 of them do not exist in 7.40
 * (research report 01 §B, CONFIRMED by a pak-index diff): invented names like
 * `CID_053_Athena_Commando_M_SkullTrooper` (Skull Trooper is CID_030), whole tabs (wraps, loading
 * screens, contrails, music) of nothing, and a default pickaxe and glider that are not assets
 * either. Meanwhile 1,121 real 7.40 cosmetics were never granted. The source of truth is the
 * build's own pak index, so the list is generated from it.
 *
 * TWO STEPS, BOTH REPRODUCIBLE:
 *
 *   1. Index the paks (reads only the footer + index, never the payload):
 *        OUT_DIR=<dir> node tools/paklist.mjs <7.40 Paks dir> <7.40 key> 'Athena/Items/Cosmetics/.*\.uasset$' 0
 *      The key is the 7.40 line of the README in Fortnite-Aes-Keys-Archive-main.zip. The five
 *      `pakchunk1000-1004` use secondary keys and are skipped; they hold items that were encrypted
 *      at release and are not needed for anything Nova grants.
 *   2. node tools/locker-740.mjs --paklist <dir>/paklist-matches.txt
 *      node tools/locker-740.mjs --check --paklist <dir>/paklist-matches.txt
 *
 * WHAT MAPS TO WHAT. Folder → profile type, following LawinServer's Season 7 battle-pass data,
 * which shipped to real 7.40 clients: emoticons, sprays and toys are all `AthenaDance`, pet
 * carriers are `AthenaBackpack`, umbrellas are `AthenaGlider`, and the defaults are
 * `AthenaPickaxe:DefaultPickaxe` / `AthenaGlider:DefaultGlider`.
 *
 * WHAT IS LEFT OUT, AND WHY:
 *   - `*_Random` (CID_Random, BID_Random, …): the client's own Random tile, not an item to own.
 *   - dev/test assets: Dev_*, DynamicsTestGlider, Glider_ProxyTest, Glider_TestStaticParts,
 *     SPID_000_TestSpray, Emoji_Placeholder.
 *   - Pets/PetID_*: the creature a pet carrier spawns, not a locker item.
 *   - BattleBuses, Metadata, ConsumableEmotes, VictoryPoses: no locker slot on 7.40.
 *   - Contrails/DefaultContrail: the contrail slot may be empty; Lawin does not grant it either.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = path.join(ROOT, 'Main backend', 'src', 'version', 'locker-740.ts');

const argv = process.argv.slice(2);
const checkOnly = argv.includes('--check');
const listPath = argv.includes('--paklist') ? argv[argv.indexOf('--paklist') + 1] : null;
if (!listPath || !fs.existsSync(listPath)) {
  console.error('[locker-740] pass --paklist <paklist-matches.txt from tools/paklist.mjs>');
  process.exit(1);
}

/** [folder, name test, profile type]. First match wins; order is the locker's tab order. */
const RULES = [
  ['Characters', /^CID_\d{3}_/, 'AthenaCharacter'],
  ['Backpacks', /^BID_\d{3}_/, 'AthenaBackpack'],
  ['PetCarriers', /^PetCarrier_/, 'AthenaBackpack'],
  ['Pickaxes', /./, 'AthenaPickaxe'],
  ['Gliders', /./, 'AthenaGlider'],
  ['Contrails', /^Trails_/, 'AthenaSkyDiveContrail'],
  ['Dances', /^EID_/, 'AthenaDance'],
  ['Dances/Emoji', /^Emoji_/, 'AthenaDance'],
  ['Sprays', /^SPID_/, 'AthenaDance'],
  ['Toys', /^TOY_/, 'AthenaDance'],
  ['ItemWraps', /^Wrap_/, 'AthenaItemWrap'],
  ['LoadingScreens', /^LSID_/, 'AthenaLoadingScreen'],
  ['MusicPacks', /^MusicPack_/, 'AthenaMusicPack'],
];
const EXCLUDE = /(_Random$|^Dev_|^DynamicsTestGlider$|^Glider_ProxyTest$|^Glider_TestStaticParts$|^SPID_000_TestSpray$|^Emoji_Placeholder$)/;

const lines = fs.readFileSync(listPath, 'utf8').split(/\r?\n/).filter(Boolean);
const rels = lines
  .map((l) => /\/Athena\/Items\/Cosmetics\/(.+)\.uasset$/i.exec(l.replace(/\\/g, '/'))?.[1])
  .filter(Boolean);
if (rels.length < 1000) {
  console.error(`[locker-740] only ${rels.length} cosmetic assets in ${listPath}; expected ~1,400. Wrong pattern or wrong paks?`);
  process.exit(1);
}

const out = [];
const counts = {};
const skipped = {};
for (const [folder, test, type] of RULES) {
  const names = rels
    .filter((r) => path.posix.dirname(r) === folder)
    .map((r) => path.posix.basename(r))
    .sort((a, b) => a.localeCompare(b, 'en'));
  for (const name of names) {
    if (EXCLUDE.test(name) || !test.test(name)) { skipped[folder] = (skipped[folder] || 0) + 1; continue; }
    out.push(`${type}:${name}`);
    counts[folder] = (counts[folder] || 0) + 1;
  }
}
for (const required of ['AthenaPickaxe:DefaultPickaxe', 'AthenaGlider:DefaultGlider', 'AthenaCharacter:CID_001_Athena_Commando_F_Default']) {
  if (!out.includes(required)) { console.error(`[locker-740] ${required} missing from the index — refusing to write`); process.exit(1); }
}

const countLines = Object.entries(counts).map(([k, v]) => ` *   ${k.padEnd(16)} ${v}`).join('\n');
const src = `/**
 * Every cosmetic Fortnite 7.40 can show, as the athena-profile templateIds the locker grants.
 *
 * GENERATED — do not edit by hand. Regenerate with tools/locker-740.mjs (its header has both steps).
 * Source: the 7.40 (CL-5046157) pak index, \`FortniteGame/Content/Athena/Items/Cosmetics/\`,
 * ${rels.length} assets, 15 main paks. CONFIRMED by construction: every id here is an asset in the build.
 *
 * ${out.length} items:
${countLines}
 */
export const LOCKER_740: readonly string[] = [
${out.map((t) => `  ${JSON.stringify(t)},`).join('\n')}
];
`;

if (checkOnly) {
  const cur = fs.existsSync(TARGET) ? fs.readFileSync(TARGET, 'utf8').replace(/\r\n/g, '\n') : '';
  if (cur !== src) { console.error('[locker-740] locker-740.ts is out of date — regenerate it'); process.exit(1); }
  console.log(`[locker-740] up to date (${out.length} items)`);
} else {
  fs.writeFileSync(TARGET, src);
  console.log(`[locker-740] wrote ${out.length} items to ${path.relative(ROOT, TARGET)}`);
  console.log(`  by folder: ${JSON.stringify(counts)}`);
  console.log(`  skipped:   ${JSON.stringify(skipped)}`);
}

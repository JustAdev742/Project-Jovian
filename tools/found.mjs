// node tools/found.mjs <file written with NOVA_WRITE_FOUND> [version]
// Makes Project-Reboot-DLL/Project Reboot/found.h: what the match server's searches give in a version of the game, so that
// it does not have to search in a browser tab. The file comes from a run on real Windows; other versions are kept.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const out = fileURLToPath(new URL('../Project-Reboot-DLL/Project Reboot/found.h', import.meta.url)), [file, version = ''] = process.argv.slice(2);
const old = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '', all = new Map(), names = new Map();
for (const [, made, name] of old.matchAll(/^\t\/\/ ([0-9a-f]{8}): (.*)$/gm)) names.set(made, name);
for (const [, made, number, at] of old.matchAll(/\{ 0x([0-9a-f]+), 0x([0-9a-f]+), 0x([0-9a-f]+) \}/g)) all.set(made + number, [made, number, at]);
const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => l.split(' ')), fresh = new Map();
for (const [made, number, at] of lines) {
  if (fresh.has(made + number) && fresh.get(made + number)[2] !== at) throw new Error(`search ${number} gave two answers: ${fresh.get(made + number)[2]} and ${at}`);
  fresh.set(made + number, [made, number, at]); if (version) names.set(made, version);
}
for (const [k, v] of fresh) all.set(k, v);
const by = new Map(); for (const v of all.values()) { if (!by.has(v[0])) by.set(v[0], []); by.get(v[0]).push(v); }
let text = '#pragma once\n\n// Made by tools/found.mjs. Which version, by the moment it was made; the number of a search (mem.cpp); where it was found,\n// counted from where the game begins. 0: this version does not have it.\nstruct FoundOne { unsigned Made, Number, At; };\n\ninline constexpr FoundOne Found[] = {\n';
for (const [made, list] of by) text += `\t// ${made}: ${names.get(made) ?? 'unnamed'}\n` + list.map((v) => `\t{ 0x${v[0]}, 0x${v[1]}, 0x${v[2]} },\n`).join('');
fs.writeFileSync(out, text + '};\n');
console.log(`${fresh.size} searches from this run, ${[...fresh.values()].filter((v) => v[2] !== '0').length} of them found something; ${all.size} in the file`);

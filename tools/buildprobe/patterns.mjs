#!/usr/bin/env node
/**
 * Which of the match server's and the redirect's patterns exist in a build, by name.
 *
 *   node tools/buildprobe/patterns.mjs <dump from buildprobe> <engine, e.g. 419> [changelist]
 *
 * sigcheck.mjs only sees patterns passed straight to FindPattern. Reboot keeps its real set as named
 * strings, one block per engine in patterns.h, so this reads that block (and a matching "CL ==" block).
 * Where the engine's own pattern misses, it tries every other engine's pattern for the same function:
 * a neighbour's often fits.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const [, , file, engine, cl] = process.argv;
if (!file || !engine) { console.error('usage: patterns.mjs <dump> <engine> [changelist]'); process.exit(2); }
const image = readFileSync(file);

// Only the code section, read from the dump's own section table.
const nt = image.readUInt32LE(0x3c);
const table = nt + 24 + image.readUInt16LE(nt + 20);
const code = [];
for (let i = 0; i < image.readUInt16LE(nt + 6); i++) {
  const h = table + i * 40;
  if (image.toString('latin1', h, h + 5) === '.text') code.push([image.readUInt32LE(h + 12), image.readUInt32LE(h + 8)]);
}

/** Offsets of the first `max` matches. Searches for the longest fixed run, then checks the rest. */
export function find(pattern, max = 3) {
  const p = pattern.trim().split(/\s+/).map((b) => (b[0] === '?' ? -1 : parseInt(b, 16)));
  let best = [0, 0];
  for (let i = 0, s = 0; i <= p.length; i++) {
    if (i === p.length || p[i] < 0) { if (i - s > best[1]) best = [s, i - s]; s = i + 1; }
  }
  const run = Buffer.from(p.slice(best[0], best[0] + best[1]));
  const hits = [];
  for (const [at, size] of code) {
    for (let i = image.indexOf(run, at); i >= 0 && i < at + size && hits.length < max; i = image.indexOf(run, i + 1)) {
      const start = i - best[0];
      if (start >= at && p.every((b, k) => b < 0 || image[start + k] === b)) hits.push(start);
    }
  }
  return hits;
}

const src = readFileSync(join(root, 'Project-Reboot-DLL/Project Reboot/patterns.h'), 'utf8').replace(/\r/g, '');
const sets = new Map(); // "419" -> Map(name -> pattern), with "419/CL" for changelist blocks
for (const m of src.matchAll(/\n\tif \(Engine_Version == (\d+)\)\n\t\{([\s\S]*?)\n\t\}/g)) {
  const own = new Map();
  let body = m[2];
  for (const c of body.matchAll(/\n\t\tif \((CL == [^)]*)\)[^\n]*\n\t\t\{([\s\S]*?)\n\t\t\}/g)) {
    for (const one of c[1].match(/\d+/g)) sets.set(`${m[1]}/${one}`, new Map([...c[2].matchAll(/^\s*(\w+)Pattern = "([^"]+)"/gm)].map((x) => [x[1], x[2]])));
    body = body.replace(c[0], '');
  }
  for (const x of body.matchAll(/^\t\t(\w+)Pattern = "([^"]+)"/gm)) own.set(x[1], x[2]);
  sets.set(m[1], own);
}

const mine = new Map([...(sets.get(engine) ?? []), ...(sets.get(`${engine}/${cl}`) ?? [])]);
if (!mine.size) { console.error(`patterns.h has no block for engine ${engine}`); process.exit(1); }
const say = (h) => (h.length === 0 ? 'missing  ' : h.length === 1 ? 'found    ' : 'AMBIGUOUS');
let ok = 0;
console.log(`match server, engine ${engine}: ${mine.size} functions`);
for (const [name, pattern] of mine) {
  const hits = find(pattern);
  if (hits.length === 1) ok++;
  let extra = hits.map((h) => '0x' + h.toString(16)).join(' ');
  if (hits.length !== 1) {
    const other = [...sets].filter(([k, s]) => s.get(name) && s.get(name) !== pattern && find(s.get(name)).length === 1);
    if (other.length) extra += `  <- the ${other.map(([k]) => k).join(', ')} pattern fits, at 0x${find(other[0][1].get(name))[0].toString(16)}`;
  }
  console.log(`  ${say(hits)} ${name.padEnd(28)} ${extra}`);
}
console.log(`  ${ok} of ${mine.size} resolve to exactly one place`);

const cobalt = readFileSync(join(root, 'Launcher/cobalt/Cobalt/signatures.h'), 'utf8').replace(/\r/g, '');
console.log('redirect');
for (const m of cobalt.matchAll(/\{ "(\w+)",\s*"([0-9A-F? ]+)",\s*"([^"]+)"/g)) {
  const hits = find(m[2]);
  console.log(`  ${say(hits)} ${m[1].padEnd(28)} [${m[3].slice(0, 40)}] ${hits.map((h) => '0x' + h.toString(16)).join(' ')}`);
}

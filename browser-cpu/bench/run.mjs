// node bench/run.mjs [test] : the same machine code on the real processor and through the layer.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Machine } from '../machine.mjs';

const here = (p) => fileURLToPath(new URL(p, import.meta.url)), dll = here('out/kernels.dll');
const tests = { primes: 60, mixing: 60, sorting: 12, calling: 20, matrices: 20, physics: 5, objects: 60, blocks: 40 };
const file = new Uint8Array(fs.readFileSync(dll)), rows = [];
for (const [name, rounds] of Object.entries(tests)) {
  if (process.argv[2] && process.argv[2] !== name) continue;
  const [want, ms] = execFileSync(here('out/native.exe'), [dll, name, String(rounds)], { encoding: 'utf8' }).trim().split(' ');
  const m = new Machine({ megabytes: 64 }), { names } = m.load(file);
  let best = Infinity, first = 0, got;
  for (let k = 0; k < 7; k++) { const t = performance.now(); got = BigInt.asUintN(64, m.call(names[name], rounds)); const took = performance.now() - t; first ||= took; best = Math.min(best, took); }
  const right = String(got) === want;
  rows.push(Number(ms) / best);
  console.log(`${name.padEnd(9)} real ${Number(ms).toFixed(1).padStart(7)} ms | layer ${best.toFixed(1).padStart(7)} ms, first time ${first.toFixed(0).padStart(5)} | ${(100 * ms / best).toFixed(0).padStart(4)} % of full speed | ${right ? 'same answer' : `WRONG ANSWER ${got} instead of ${want}`} | ${m.stats.functions} functions, ${m.stats.instructions} instructions, translated in ${m.stats.ms.toFixed(0)} ms`);
}
if (rows.length > 1) console.log(`together: ${(100 * Math.exp(rows.reduce((a, r) => a + Math.log(r), 0) / rows.length)).toFixed(0)} % of full speed`);

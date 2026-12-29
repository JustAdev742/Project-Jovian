// In which order the game reads its files, so that a device that plays while the game still arrives gets each piece before
// it is asked for. The result is a list of numbers, with nothing of the game in it.
//
//   node tools/reading-order.mjs seen.json [more.json ...] > browser-cpu/page/order-1.10.json
//
// seen.json: ["path|piece", ...] in the order a real session read them (the tab writes it down when it is told to watch).
// The first file gives the order; what only the others have comes after it. Result: the names of the files, and runs of
// [file, first piece, how many] as one list of numbers.
import fs from 'node:fs';
import { PIECE } from '../browser-cpu/pack.mjs';

const files = [], runs = [], seen = new Set(); let pieces = 0;
for (const f of process.argv.slice(2)) for (const s of JSON.parse(fs.readFileSync(f, 'utf8'))) {
  const i = s.lastIndexOf('|'); if (i < 0 || seen.has(s) || s.startsWith('NovaMatch')) continue; seen.add(s); pieces++;
  const name = s.slice(0, i).split('/').pop(), n = Number(s.slice(i + 1)); let k = files.indexOf(name); if (k < 0) k = files.push(name) - 1;
  const at = runs.length - 3; if (at >= 0 && runs[at] === k && runs[at + 1] + runs[at + 2] === n) runs[at + 2]++; else runs.push(k, n, 1);
}
process.stdout.write(JSON.stringify({ piece: PIECE, files, runs })); console.error(`${pieces} pieces of ${files.length} files in ${runs.length / 3} runs`);

// node test/windows.mjs [program.exe args...] | tight
// Runs whole Windows programs through the layer. Without arguments: the example programs, whose output must be exactly
// what the same file prints on Windows. With one: that program, with the DLLs beside it, and where it stopped if it did.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Machine } from '../machine.mjs';
import { room } from '../mixer.mjs';
import { Disk, Windows } from '../windows.mjs';

// Threads need a program that can be paused, which Node 24 has behind a switch.
if (typeof WebAssembly.Suspending !== 'function') process.exit(spawnSync(process.execPath, ['--experimental-wasm-jspi', ...process.argv.slice(1)], { stdio: 'inherit' }).status);
const tight = process.argv[2] === 'tight', only = tight ? undefined : process.argv[2]; // tight: the memory grows each time the program needs more, and every old view of it is gone then
const out = fileURLToPath(new URL('../bench/out/', import.meta.url)), sleeper = new Int32Array(new SharedArrayBuffer(4));
const offered = (exe) => Object.entries(exe.names).filter(([n, a]) => n[0] !== '#' && typeof a === 'number').map(([, a]) => a); // turns.exe offers the functions that it redirects
async function layer(file, args) {
  let turn = 0; const slow = (from, n) => [() => null, () => new Promise((r) => { setTimeout(r, 1, null); })][turn++ % 2]();
  let text = ''; const disk = new Disk(), folder = path.dirname(path.resolve(file));
  if (only) for (const name of fs.readdirSync(folder).filter((n) => /\.dll$/i.test(n))) {
    const at = path.join(folder, name);
    disk.add('C:\\nova\\' + name, fs.statSync(at).size, (from, to) => { const h = fs.openSync(at, 'r'); try { return fs.readSync(h, to, 0, to.length, from); } finally { fs.closeSync(h); } }, slow); // as in the browser: sometimes at hand, sometimes on its way, sometimes the bytes themselves
  }
  const m = new Machine({ megabytes: tight ? 8 : 64 }); if (tight) m.memory.grow = (n) => WebAssembly.Memory.prototype.grow.call(m.memory, n === 1024 ? 1 : n);
  const w = new Windows(m, { disk, print: (s) => { text += s; }, sound: new SharedArrayBuffer(room(8)), wait: (ms) => { Atomics.wait(sleeper, 0, 0, ms); }, turns: file.endsWith('turns.exe') ? offered : undefined });
  const t = performance.now(); let code, error;
  try { code = await w.run(new Uint8Array(fs.readFileSync(file)), { name: path.basename(file), args: args.join(' ') }); } catch (e) { error = e; }
  return { text: text.replace(/\r\n/g, '\n'), code, error, ms: performance.now() - t, m, w };
}
const real = (file, args) => { const t = performance.now(), r = spawnSync(file, args, { encoding: 'utf8', cwd: out }); return { text: r.stdout.replace(/\r\n/g, '\n'), code: r.status, ms: performance.now() - t }; };
const about = (r) => `${r.m.stats.functions} functions, ${r.m.stats.instructions} instructions, translated in ${r.m.stats.ms.toFixed(0)} ms, ${[...r.w.used.values()].filter((u) => u.calls).length} Windows functions used`;

if (only) {
  const r = await layer(only, process.argv.slice(3));
  console.log(r.text); console.log(r.error ? `STOPPED: ${r.error.stack.split('\n').slice(0, 6).join('\n')}` : `ended with ${r.code}`, `after ${r.ms.toFixed(0)} ms | ${about(r)}`);
} else {
  let wrong = 0;
  const strip = { probe: (s) => s, crowd: (s) => s, faults: (s) => s, places: (s) => s, regions: (s) => s, grow: (s) => s, sounds: (s) => s, turns: (s) => s, hills: (s) => s.replace(/[\d.]+ ms|[\d.]+ a second/g, '#') };
  for (const [name, args] of [['probe', ['one', 'two']], ['crowd', []], ['faults', []], ['places', []], ['regions', []], ['grow', []], ['sounds', []], ['turns', []], ['hills', ['--bench', '120']]]) {
    const file = path.join(out, name + '.exe'), a = real(file, args), b = await layer(file, args), same = !b.error && a.code === b.code && strip[name](a.text) === strip[name](b.text);
    console.log(`${name}: ${same ? 'the same as on Windows' : 'DIFFERENT'} | ${about(b)}`);
    if (name === 'hills') console.log(`  Windows: ${a.text.trim()}\n  layer:   ${b.text.trim()}`);
    if (!same) {
      wrong++;
      if (b.error) console.log('  STOPPED:', b.error.stack.split('\n').slice(0, 5).join('\n  '));
      const [x, y] = [a.text.split('\n'), b.text.split('\n')]; console.log(`  ended with ${b.code} instead of ${a.code}`);
      x.forEach((line, k) => { if (line !== y[k]) console.log(`  line ${k + 1}\n    Windows: ${line}\n    layer:   ${y[k]}`); });
    }
  }
  console.log(wrong ? `${wrong} programs differ` : 'every program did the same as on Windows');
  process.exit(wrong ? 1 : 0);
}

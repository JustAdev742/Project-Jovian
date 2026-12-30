// Translated code that is kept: a program must do the same when its functions are translated one by one and merged (as for
// programs that unpack themselves), when it is read back from the file, when that file is damaged, and when code that nobody has
// called for a while goes and comes back (here: all of it, all the time, and the browser clears up in between). Run: node test/saved.mjs
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Machine } from '../machine.mjs';
import { Saved } from '../saved.mjs';
import { Disk, Windows } from '../windows.mjs';

if (typeof WebAssembly.Suspending !== 'function') process.exit(spawnSync(process.execPath, ['--experimental-wasm-jspi', ...process.argv.slice(1)], { stdio: 'inherit' }).status);
const out = fileURLToPath(new URL('../bench/out/', import.meta.url)), sleeper = new Int32Array(new SharedArrayBuffer(4));
class Box { // a file in memory
  bytes = new Uint8Array(0); reads = 0;
  size() { return this.bytes.length; } cut(n) { this.bytes = this.bytes.slice(0, n); }
  read(at, n) { this.reads += n; if (at + n > this.bytes.length) throw new Error('past the end'); return this.bytes.slice(at, at + n); }
  write(at, b) { const all = new Uint8Array(Math.max(this.bytes.length, at + b.length)); all.set(this.bytes); all.set(b, at); this.bytes = all; }
}
v8.setFlagsFromString('--expose-gc'); const clear = vm.runInNewContext('gc');
async function run(name, args, box, alone, leave) {
  let text = ''; const m = new Machine({ megabytes: 64 }), saved = new Saved(m, box), w = new Windows(m, { disk: new Disk(), print: (s) => { text += s; }, wait: (ms) => { Atomics.wait(sleeper, 0, 0, ms); } });
  if (alone) m.isWary = () => true;
  if (leave) { let n = 0, count = 0; const real = m.resolve; saved.wait = 0; m.resolve = function (a) { if (saved.left < 1500 || !(++n % 50)) { saved.next = 0; saved.round(); } if (!(++count % 3000)) clear(); return real.call(this, a); }; }
  let code, error; try { code = await w.run(new Uint8Array(fs.readFileSync(path.join(out, name + '.exe'))), { name: name + '.exe', args: args.join(' ') }); m.gather(); } catch (e) { error = e; }
  return { text: text.replace(/\r\n/g, '\n').replace(/[\d.]+ ms|[\d.]+ a second/g, '#'), code, error, made: m.stats.functions, modules: m.stats.modules, used: saved.used, ms: m.stats.ms, left: saved.left, again: saved.again };
}
let wrong = 0; const same = (what, a, b) => { const ok = !b.error && a.code === b.code && a.text === b.text; if (!ok) wrong++; console.log(`${what}: ${ok ? 'the same as on Windows' : 'DIFFERENT'} | ${b.made} functions translated, ${b.used} read back, ${b.modules} modules, ${b.ms.toFixed(0)} ms`); if (b.error) console.log(b.error.stack.split('\n').slice(0, 5).join('\n')); };
for (const [name, args] of [['probe', ['one', 'two']], ['crowd', []], ['faults', []], ['hills', ['--bench', '60']]]) {
  const r = spawnSync(path.join(out, name + '.exe'), args, { encoding: 'utf8', cwd: out }), real = { code: r.status, text: r.stdout.replace(/\r\n/g, '\n').replace(/[\d.]+ ms|[\d.]+ a second/g, '#') };
  for (const alone of [false, true]) {
    const box = new Box(), how = alone ? 'one by one' : 'together';
    same(`${name}, ${how}, the first time`, real, await run(name, args, box, alone));
    const size = box.size(), again = await run(name, args, box, alone); same(`${name}, ${how}, from the file (${(size / 1024).toFixed(0)} KB)`, real, again);
    if (again.made > 0) { wrong++; console.log(`  WRONG: ${again.made} functions were translated again`); }
    { const gone = await run(name, args, box, alone, true); same(`${name}, ${how}, while code goes and comes back`, real, gone); console.log(`  ${gone.left} times a module went, ${gone.again} times one came back`); if (!gone.left || !gone.again || gone.made > 8) { wrong++; console.log('  WRONG: that is not what this was about'); } }
    box.cut(size - 5); same(`${name}, ${how}, from a file that ends too early`, real, await run(name, args, box, alone));
    box.bytes.fill(0x7f, 0, 64); same(`${name}, ${how}, from a damaged file`, real, await run(name, args, box, alone));
  }
}
console.log(wrong ? `${wrong} WRONG` : 'saved code works'); process.exit(wrong ? 1 : 0);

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
import { CACHE } from '../translate.mjs';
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
const offered = (exe) => Object.entries(exe.names).filter(([n, a]) => n[0] !== '#' && typeof a === 'number').map(([, a]) => a); // the functions that turns.exe redirects
function astray(m, s) { // how many of the places that callers look in lead to a function that has gone, or past one that is about to
  let n = 0; const see = (at) => { const slot = m.view.getUint32(at, true), u = s.units[s.owner[slot]]; if (slot && (m.table.get(slot) === null || (u?.out && !u.used[slot - u.first]))) n++; };
  for (const a of m.far.keys()) see(m.cell(a)); for (const at of m.places.values()) see(at); for (let k = 0; k < 1024; k++) if (m.view.getUint32(CACHE + k * 8, true)) see(CACHE + k * 8 + 4); return n;
}
async function run(name, args, box, alone, leave) {
  let text = ''; const m = new Machine({ megabytes: 64 }), saved = new Saved(m, box), w = new Windows(m, { disk: new Disk(), print: (s) => { text += s; }, wait: (ms) => { Atomics.wait(sleeper, 0, 0, ms); }, turns: name === 'turns' ? offered : undefined });
  if (alone) m.isWary = () => true;
  const all = new Set(), about = saved.about; saved.about = function (f, ...o) { all.add(f.address); return about.call(this, f, ...o); }; // every function that was translated
  let lost = 0; if (leave) { let n = 0, count = 0; const real = m.resolve; saved.wait = 0; m.resolve = function (a) { if (saved.stats.left < 700 || !(++n % 50)) { saved.next = 0; saved.round(); if (count < 3000) lost += astray(m, saved); } if (!(++count % 3000)) clear(); return real.call(this, a); }; }
  let code, error; try { code = await w.run(new Uint8Array(fs.readFileSync(path.join(out, name + '.exe'))), { name: name + '.exe', args: args.join(' ') }); m.gather(); } catch (e) { error = e; }
  return { text: text.replace(/\r\n/g, '\n').replace(/[\d.]+ ms|[\d.]+ a second/g, '#'), code, error, made: m.stats.functions, modules: m.stats.modules, used: saved.used, ms: m.stats.ms, all, lost, facts: new Map([...m.facts.keys()].map((a) => [a, m.facts.get(a)])), ...saved.stats };
}
// Nothing that the first start translated may be translated again when it is in the file. crowd's threads may call something for the first time,
// though: its try_lock_for(4 ms) only gets as far as waiting when nothing had to be translated within those 4 ms.
const again = (first, r, name) => { const n = [...r.all].filter((a) => first.all.has(a)).length; if (n || (r.made && name !== 'crowd')) { wrong++; console.log(`  WRONG: ${r.made} functions were translated, ${n} of them for the second time`); } };
let wrong = 0; const same = (what, a, b) => { const ok = !b.error && a.code === b.code && a.text === b.text; if (!ok) wrong++; console.log(`${what}: ${ok ? 'the same as on Windows' : 'DIFFERENT'} | ${b.made} functions translated, ${b.used} read back, ${b.modules} modules, ${b.ms.toFixed(0)} ms`); if (b.error) console.log(b.error.stack.split('\n').slice(0, 5).join('\n')); };
// What callers know about a function (which registers it reads and changes, how it ends) must come out of the file as it went in: a caller
// that is translated later leaves out whatever this says nobody needs, and the result would be wrong without a word.
const kinds = { closed: 0, ruled: 0, open: 0 }; function facts(what, before, after) {
  let differ = 0, n = 0; for (const [a, f] of after) { const o = before.get(a); if (!o) continue; n++; kinds[f.ruled ? 'ruled' : f.open ? 'open' : 'closed']++; if (['reads', 'writes'].some((k) => o[k] >>> 0 !== f[k] >>> 0) || !!o.open !== !!f.open || !!o.ruled !== !!f.ruled) differ++; }
  if (differ || !n) { wrong++; console.log(`  WRONG: ${what}: of ${n} functions, ${differ} came back from the file with something else for their callers to know`); }
}
for (const [name, args] of [['probe', ['one', 'two']], ['crowd', []], ['faults', []], ['turns', []], ['hills', ['--bench', '60']]].filter(([n]) => !process.argv[2] || n === process.argv[2])) {
  const r = spawnSync(path.join(out, name + '.exe'), args, { encoding: 'utf8', cwd: out }), real = { code: r.status, text: r.stdout.replace(/\r\n/g, '\n').replace(/[\d.]+ ms|[\d.]+ a second/g, '#') };
  for (const alone of [false, true]) {
    const box = new Box(), how = alone ? 'one by one' : 'together';
    const first = await run(name, args, box, alone); same(`${name}, ${how}, the first time`, real, first);
    const size = box.size(), next = await run(name, args, box, alone); same(`${name}, ${how}, from the file (${(size / 1024).toFixed(0)} KB)`, real, next); again(first, next, name); facts(`${name}, ${how}`, first.facts, next.facts);
    { const gone = await run(name, args, box, alone, true); same(`${name}, ${how}, while code goes and comes back`, real, gone); again(first, gone, name); console.log(`  ${gone.left} times a module went, ${gone.parted} times what was in use moved to a new one; back came ${gone.again} modules and ${gone.picked} groups`); if (gone.lost || !gone.left || !gone.again || !gone.picked) { wrong++; console.log('  WRONG: that is not what this was about'); } }
    same(`${name}, ${how}, without a file`, real, await run(name, args, null, alone));
    box.cut(size - 5); same(`${name}, ${how}, from a file that ends too early`, real, await run(name, args, box, alone));
    box.bytes.fill(0x7f, 0, 64); same(`${name}, ${how}, from a damaged file`, real, await run(name, args, box, alone));
  }
}
for (const box of [null, new Box()]) { // a function that is forgotten because its code may have changed, and is called again
  const m = new Machine({ megabytes: 16 }), a = (new Saved(m, box), m.reserve(4096)), call = () => { try { return Number(m.call(a)); } catch (e) { return e.message; } }; m.bytes.set([0xb8, 7, 0, 0, 0, 0xc3], a);
  const all = [call(), (m.gather(), m.forget(a, a + 6), call()), (m.bytes.set([8], a + 1), m.forget(a, a + 6), call()), (m.bytes.set([7], a + 1), m.gather(), m.forget(a, a + 6), call())].join();
  if (all !== '7,7,8,7') { wrong++; console.log(`WRONG: a function that changed gave ${all} ${box ? 'with' : 'without'} a file`); }
}
if (!process.argv[2] && Object.values(kinds).some((n) => !n)) { wrong++; console.log('  WRONG: one kind of function never came back from the file, so nothing was tested', kinds); }
console.log(wrong ? `${wrong} WRONG` : 'saved code works'); process.exit(wrong ? 1 : 0);

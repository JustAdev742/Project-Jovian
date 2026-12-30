// node test/cores.mjs [how many cores] [how many times] [program] [tight]
// Runs the example programs with their threads on several cores at once, each core a worker with the same memory. The
// output must be exactly what the same file prints on Windows, every time. tight: the memory never has more than the program
// asked for, so it grows at every step on some core while the others are in the middle of something.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const self = fileURLToPath(import.meta.url), out = fileURLToPath(new URL('../bench/out/', import.meta.url));
if (typeof WebAssembly.Suspending !== 'function') process.exit(spawnSync(process.execPath, ['--experimental-wasm-jspi', ...process.argv.slice(1)], { stdio: 'inherit' }).status);

if (!isMainThread) {
  const { index, count, origin, memory, file, args, tight } = workerData; globalThis.novaCore = { index, count, origin };
  const { Machine } = await import('../machine.mjs'), { Windows } = await import('../windows.mjs'), narrow = (m) => { const { grow } = WebAssembly.Memory.prototype; if (tight) m.memory.grow = (n) => grow.call(m.memory, n === 1024 ? 1 : n); return m; };
  if (index) {
    const m = narrow(new Machine({ memory })), w = new Windows(m, {}); parentPort.postMessage({ ready: index });
    try { await w.help(); } catch (e) { parentPort.postMessage({ error: `core ${index}: ${e.stack}` }); }
  } else {
    const m = narrow(new Machine({ megabytes: tight ? 8 : 64 })); let text = '', turn = 0;
    const w = new Windows(m, { print: (s) => { text += s; }, seat: () => turn++ % count, turns: file.endsWith('turns.exe') ? (exe) => Object.entries(exe.names).filter(([n, a]) => n[0] !== '#' && typeof a === 'number').map(([, a]) => a) : undefined }); parentPort.postMessage({ memory: count > 1 ? m.memory : 'its own' });
    await new Promise((go) => { parentPort.once('message', go); });
    const from = performance.now(); let code, error;
    try { code = await w.run(new Uint8Array(fs.readFileSync(file)), { name: path.basename(file), args }); } catch (e) { error = e.stack; }
    parentPort.postMessage({ done: true, code, error, text: text.replace(/\r\n/g, '\n'), ms: performance.now() - from });
  }
} else {
  const count = Number(process.argv[2] ?? 4), times = Number(process.argv[3] ?? 3), only = process.argv[4], tight = process.argv.includes('tight'); let wrong = 0;
  const layer = (file, args) => new Promise((give) => {
    const all = [], origin = performance.timeOrigin, end = (r) => { clearTimeout(late); for (const w of all) w.terminate(); give(r); }; let ready = 1;
    const late = setTimeout(() => end({ error: 'nothing happened for 30 seconds', text: '' }), 30000);
    const start = (index, memory) => { const w = new Worker(self, { workerData: { index, count, origin, memory, file, args, tight } }); all[index] = w; w.on('message', heard); w.on('error', (e) => end({ error: e.stack, text: '' })); };
    const heard = (m) => {
      if (m.memory) { for (let k = 1; k < count; k++) start(k, m.memory); if (count === 1) setTimeout(() => all[0].postMessage('go')); }
      if (m.ready && ++ready === count) all[0].postMessage('go');
      if (m.error || m.done) end(m);
    };
    start(0);
  });
  const strip = { race: (s) => s.replace(/^.*[\d.]+ ms.*$/gm, '#') }; // how long something took is not compared
  for (const [name, args] of [['probe', 'one two'], ['crowd', ''], ['faults', ''], ['places', ''], ['regions', ''], ['grow', ''], ['race', ''], ['turns', '']]) {
    const file = path.join(out, name + '.exe'); if ((only && only !== 'tight' && only !== name) || !fs.existsSync(file)) continue;
    const r = spawnSync(file, args.split(' ').filter(Boolean), { encoding: 'utf8', cwd: out }), a = { text: r.stdout.replace(/\r\n/g, '\n'), code: r.status }; let bad = 0, ms = [];
    for (let n = 0; n < times; n++) {
      const b = await layer(file, args), fix = strip[name] ?? ((s) => s); ms.push(Math.round(b.ms)); if (name === 'race' && !n) console.log(`  Windows: ${(a.text.match(/^.* ms.*$/gm) ?? []).join(' |')}\n  layer:   ${(b.text.match(/^.* ms.*$/gm) ?? []).join(' |')}`); if (!b.error && a.code === b.code && fix(a.text) === fix(b.text)) continue;
      if (!bad++) { if (b.error) console.log('  STOPPED:', b.error.split('\n').slice(0, 9).join('\n  ')); else console.log(`  ended with ${b.code} instead of ${a.code}`); const [x, y] = [a.text.split('\n'), (b.text ?? '').split('\n')]; x.forEach((l, k) => { if (l !== y[k]) console.log(`  line ${k + 1}\n    Windows: ${l}\n    layer:   ${y[k]}`); }); }
    }
    console.log(`${name}: ${bad ? `DIFFERENT ${bad} of ${times} times` : `the same as on Windows, ${times} times`} | ${ms.join(' ')} ms`); wrong += bad;
  }
  console.log(wrong ? `${wrong} runs differ` : `every program did the same as on Windows, on ${count} cores`); process.exit(wrong ? 1 : 0);
}

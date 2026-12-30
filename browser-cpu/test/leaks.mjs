// node --experimental-wasm-jspi test/leaks.mjs [rounds]
// Does a program get back everything it gives back? The same program makes and ends threads, windows, timers, connections and
// so on a few times and then many times, and afterwards the layer must hold no more of anything.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { room } from '../mixer.mjs';
import { Machine } from '../machine.mjs';
import { Windows } from '../windows.mjs';

const file = fileURLToPath(new URL('../bench/out/leaks.exe', import.meta.url)), code = new Uint8Array(fs.readFileSync(file)), many = Number(process.argv[2] ?? 200), sleeper = new Int32Array(new SharedArrayBuffer(4)); let wrong = 0;
async function left(rounds) {
  let text = '', error; const m = new Machine({ megabytes: 64 }), w = new Windows(m, { sound: new SharedArrayBuffer(room(1)), print: (s) => { text += s; }, wait: (ms) => { Atomics.wait(sleeper, 0, 0, Math.min(ms, 50)); } });
  const { threads } = w, before = threads.turn; let looked = 0, astray = 0; // the page tells what each thread is doing (worker.mjs), and looks for that at its stack
  threads.turn = () => { before?.call(threads); for (const t of threads.all) if (!t.over && t.stack && !(t.held() > 0) && !t.body) { const p = threads.top(t); if (t !== threads.now) looked++; if (!(p > t.low && p <= t.stack + 4096)) astray++; } };
  const from = performance.now(); let end; try { end = await w.run(code, { name: 'leaks.exe', args: String(rounds) }); } catch (e) { error = e; } const ms = performance.now() - from;
  const { common: c } = w, seen = new Set(), size = (x) => x?.size ?? x?.length ?? 0; let things = 0, lives = 0, free = 0; for (let k = 1; k <= m.cells[8 * 0 + CELL.HANDLE]; k++) if (m.cells[c.things + k * 8]) things++; for (const _ of c.living()) lives++; for (const [n, l] of c.pools) free += n * l.length; for (const l of c.pools.values()) for (const p of l) { if (seen.has(p)) error ??= new Error('a block was given back twice'); seen.add(p); }
  if (error) console.log(error.stack); if (error || end !== 0) { wrong++; console.log('WRONG', text.trim(), 'ended with', end); }
  if (astray || !looked) { wrong++; console.log(`WRONG ${astray} of ${looked} looks at a waiting thread's stack were beside it`); } else console.log(`ok    ${looked} looks at a waiting thread's stack`);
  const counts = { 'things to wait for': things, threads: lives, 'threads that take turns': size(w.threads.all), handles: size(w.handles), windows: size(w.windows), timers: size(w.timers), messages: size(w.queue), 'raw inputs': size(w.inputs), sockets: size(w.net?.open), 'regions of memory': [...Array(65536).keys()].filter((k) => { const v = m.cells[c.pages + k * 2]; return v >>> 20 === USE.REGION && (v & 0xffff) === k; }).length };
  const bytes = { 'memory in small blocks': (c.fresh ? c.limit - c.fresh : 0) * -1 + [...Array(65536).keys()].filter((k) => m.cells[c.pages + k * 2] >>> 20 === USE.SMALL).length * 65536 - free, 'all memory': m.bytes.length };
  return { counts, bytes, ms, text };
}
import { CELL } from '../core.mjs';
import { USE } from '../common.mjs';

if (process.platform === 'win32') { const r = spawnSync(file, ['5'], { encoding: 'utf8' }); console.log('Windows:', r.stdout.trim()); if (r.status) wrong++; }
const few = await left(10), lot = await left(many); console.log('layer:  ', lot.text.trim(), `| ${(lot.ms / many).toFixed(2)} ms a round`);
for (const k in few.counts) { const ok = lot.counts[k] <= few.counts[k]; if (!ok) wrong++; console.log(`${ok ? 'ok   ' : 'WRONG'} ${k}: ${few.counts[k]} after 10 rounds, ${lot.counts[k]} after ${many}`); }
for (const k in few.bytes) { const more = lot.bytes[k] - few.bytes[k], ok = more / (many - 10) < 64; if (!ok) wrong++; console.log(`${ok ? 'ok   ' : 'WRONG'} ${k}: ${(few.bytes[k] / 1024).toFixed(0)} KB after 10 rounds, ${(more / (many - 10)).toFixed(0)} bytes more with each`); }
console.log(wrong ? `${wrong} WRONG` : 'ALL RIGHT'); process.exit(wrong ? 1 : 0);

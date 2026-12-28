// node test/network.mjs : the network, on Windows and through the layer. The same program talks to the same small server,
// here through the carrier and the go-between, and must print the same.
import udp from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { between, direct } from '../between.mjs';
import { Machine } from '../machine.mjs';
import { Windows } from '../windows.mjs';
import { Ring } from '../wire.mjs';

if (process.argv[2] !== '--server' && typeof WebAssembly.Suspending !== 'function') process.exit(spawnSync(process.execPath, ['--experimental-wasm-jspi', ...process.argv.slice(1)], { stdio: 'inherit' }).status);
const here = fileURLToPath(new URL('.', import.meta.url)), file = path.join(here, '../bench/out/wire.exe');

// The server and the go-between live in a process of their own, because the layer keeps this one busy.
if (process.argv[2] === '--server') {
  process.on('disconnect', () => process.exit());
  const match = udp.createSocket('udp4'); match.on('message', (d, r) => match.send(Buffer.from(d).reverse(), r.port, r.address)); await new Promise((r) => match.bind(0, '127.0.0.1', r)); const there = match.address().port;
  const web = http.createServer((q, r) => {
    if (q.url === '/slow') { setTimeout(() => r.end('slow'), 300); return; }
    if (q.url === '/back') { r.setHeader('content-length', q.headers['content-length']); q.pipe(r); return; }
    r.end('hello from the server');
  }).listen(0, '127.0.0.1', () => {
    const port = web.address().port, line = http.createServer((q, r) => r.writeHead(404).end()).listen(0, '127.0.0.1', () => process.send({ port, there, line: line.address().port }));
    between(line, { origins: [undefined], doors: new Map([[port, { host: '127.0.0.1', port }]]), datagrams: direct((ip, p) => ip === '127.0.0.1' && p === there) }); // Node's own WebSocket names no page
  });
} else {
  const server = spawn(process.execPath, [fileURLToPath(import.meta.url), '--server'], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] }), { port, there, line } = await new Promise((r) => server.once('message', r));
  const args = [String(port), '1', String(there)]; // port 1: nobody is there
  const real = await new Promise((r) => { let text = ''; const p = spawn(file, args); p.stdout.on('data', (d) => { text += d; }); p.on('exit', (code) => r({ code, text })); });

  const bell = new Int32Array(new SharedArrayBuffer(4)), out = Ring.make(), back = Ring.make(), carrier = new Worker(new URL('../carrier.mjs', import.meta.url));
  carrier.postMessage({ out: out.buffer, back: back.buffer, bell: bell.buffer, at: 0, url: `ws://127.0.0.1:${line}/net` });
  let text = '', code, error; const m = new Machine({ megabytes: 64 });
  const w = new Windows(m, { print: (s) => { text += s; }, wire: { out: out.buffer, back: back.buffer, bell: { cells: bell, at: 0 } }, wait: (ms) => { if (performance.now() - t > 25000) throw new Error('it hangs: ' + w.threads.all.filter((o) => !o.over).map((o) => `thread ${o.id} waits for ${o.why}`).join(', ')); Atomics.wait(bell, 0, w.net?.heard ?? 0, ms); } });
  const t = performance.now(); try { code = await w.run(new Uint8Array(fs.readFileSync(file)), { name: 'wire.exe', args: args.join(' ') }); } catch (e) { error = e; }
  const [x, y] = [real.text, text].map((s) => s.replace(/\r\n/g, '\n').split('\n')), wrong = x.filter((l, k) => l !== y[k]).length + Math.abs(x.length - y.length);
  if (error) console.log('STOPPED:', error.stack.split('\n').slice(0, 6).join('\n'));
  x.forEach((l, k) => { if (l !== y[k]) console.log(`line ${k + 1}\n  Windows: ${l}\n  layer:   ${y[k]}`); });
  console.log(`${x.length} lines, ${wrong} differ, ended with ${code} (Windows: ${real.code}), ${(performance.now() - t).toFixed(0)} ms`);
  server.kill(); await carrier.terminate(); process.exit(wrong || error || code !== real.code ? 1 : 0);
}

// node serve.mjs [port] [folder of a game] : the page, on this PC only. Shared memory in a browser needs the two
// "cross-origin" lines below. A game's folder is read from this PC's disk, piece by piece, and never leaves the PC.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), fonts = path.join(here, '../Launcher/node_modules/@fontsource-variable'), port = Number(process.argv[2] ?? 3572), folder = process.argv[3];
const FILES = {
  '/page/': 'page/index.html', '/page/worker.mjs': 'page/worker.mjs', '/page/ring.mjs': 'page/ring.mjs', '/programs/hills.exe': 'bench/out/hills.exe',
  '/programs/lanterns.exe': 'bench/out/lanterns.exe', '/programs/lanterns-windows.txt': 'bench/out/lanterns-windows.txt', '/test/graphics.mjs': 'test/graphics.mjs',
  ...Object.fromEntries(fs.readdirSync(here).filter((f) => f.endsWith('.mjs') && f !== 'serve.mjs').map((f) => ['/' + f, f])),
  '/fonts/archivo.woff2': path.join(fonts, 'archivo/files/archivo-latin-wdth-normal.woff2'), '/fonts/plex.woff2': path.join(fonts, 'ibm-plex-sans/files/ibm-plex-sans-latin-wght-normal.woff2'),
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.woff2': 'font/woff2' };
const HEAD = { 'cache-control': 'no-store', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'same-origin' };

const game = new Map(); // address -> file, size. Only what is listed here can be asked for.
if (folder) (function list(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const f = path.join(d, e.name);
    if (e.isDirectory()) list(f); else if (e.isFile()) game.set('/game/' + path.relative(folder, f).split(path.sep).map(encodeURIComponent).join('/'), { f, size: fs.statSync(f).size });
  }
})(folder);

http.createServer((q, r) => {
  if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(q.headers.host)) { r.writeHead(403).end('Not here'); return; } // another site's name that points at this PC
  const at = new URL(q.url, 'http://x').pathname;
  if (at === '/') { r.writeHead(302, { location: '/page/' }).end(); return; }
  if (at === '/game/') { r.writeHead(200, { ...HEAD, 'content-type': 'application/json' }).end(JSON.stringify([...game].map(([url, { size }]) => ({ url, size })))); return; }
  const part = game.get(at);
  if (part) {
    const range = /^bytes=(\d+)-(\d+)$/.exec(q.headers.range ?? ''), from = range ? Number(range[1]) : 0, to = Math.min(range ? Number(range[2]) : Infinity, part.size - 1);
    if (from > to) { r.writeHead(part.size ? 416 : 200, HEAD).end(); return; }
    r.writeHead(range ? 206 : 200, { ...HEAD, 'content-type': 'application/octet-stream', 'content-length': to - from + 1, ...(range && { 'content-range': `bytes ${from}-${to}/${part.size}` }) });
    fs.createReadStream(part.f, { start: from, end: to }).on('error', () => r.destroy()).pipe(r); return;
  }
  const file = Object.hasOwn(FILES, at) ? path.resolve(here, FILES[at]) : null;
  if (!file || !fs.existsSync(file)) { r.writeHead(404).end('Not found'); return; }
  r.writeHead(200, { ...HEAD, 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(r);
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/page/${folder ? `  (${game.size} files of a game)` : ''}`));

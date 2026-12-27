// node serve.mjs [port] : the page, on this PC only. Shared memory in a browser needs the two "cross-origin" lines below.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), fonts = path.join(here, '../Launcher/node_modules/@fontsource-variable'), port = Number(process.argv[2] ?? 3572);
const FILES = {
  '/': 'page/index.html', '/page/': 'page/index.html', '/page/worker.mjs': 'page/worker.mjs', '/page/ring.mjs': 'page/ring.mjs', '/programs/hills.exe': 'bench/out/hills.exe',
  ...Object.fromEntries(['machine', 'windows', 'decode', 'flow', 'translate', 'wasm'].map((f) => [`/${f}.mjs`, `${f}.mjs`])),
  '/fonts/archivo.woff2': path.join(fonts, 'archivo/files/archivo-latin-wdth-normal.woff2'), '/fonts/plex.woff2': path.join(fonts, 'ibm-plex-sans/files/ibm-plex-sans-latin-wght-normal.woff2'),
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.woff2': 'font/woff2', '.exe': 'application/octet-stream' };
http.createServer((q, r) => {
  const at = new URL(q.url, 'http://x').pathname, file = Object.hasOwn(FILES, at) ? path.resolve(here, FILES[at]) : null;
  if (at === '/') { r.writeHead(302, { location: '/page/' }).end(); return; }
  if (!file || !fs.existsSync(file)) { r.writeHead(404).end('Not found'); return; }
  r.writeHead(200, { 'content-type': TYPES[path.extname(file)], 'cache-control': 'no-store', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'same-origin' });
  fs.createReadStream(file).pipe(r);
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/page/`));

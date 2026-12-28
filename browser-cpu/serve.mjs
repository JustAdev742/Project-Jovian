// node serve.mjs [port] [folder of a game] [Nova's server] : the page, on this PC only. Shared memory in a browser needs the two
// "cross-origin" lines below. A game's folder is read from this PC's disk, piece by piece, and never leaves the PC.
// With a game, the launcher's own proxy (nova-proxy) runs beside it, and the tab's connections go through that to Nova.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { between, direct } from './between.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), fonts = path.join(here, '../Launcher/node_modules/@fontsource-variable'), port = Number(process.argv[2] ?? 3572), folder = process.argv[3], nova = process.argv[4] ?? 'https://project-nova-4doh.onrender.com';
const PROXY = port + 1, CHAT = port + 2, pages = [`http://127.0.0.1:${port}`, `http://localhost:${port}`]; // the proxy's own doors, beside the ones a launcher may be using
const FILES = {
  '/page/': 'page/index.html', '/page/worker.mjs': 'page/worker.mjs', '/page/ring.mjs': 'page/ring.mjs', '/page/folder.mjs': 'page/folder.mjs', '/programs/hills.exe': 'bench/out/hills.exe',
  '/programs/lanterns.exe': 'bench/out/lanterns.exe', '/programs/lanterns-windows.txt': 'bench/out/lanterns-windows.txt', '/test/graphics.mjs': 'test/graphics.mjs',
  ...Object.fromEntries(fs.readdirSync(here).filter((f) => f.endsWith('.mjs') && f !== 'serve.mjs').map((f) => ['/' + f, f])),
  '/fonts/archivo.woff2': path.join(fonts, 'archivo/files/archivo-latin-wdth-normal.woff2'), '/fonts/plex.woff2': path.join(fonts, 'ibm-plex-sans/files/ibm-plex-sans-latin-wght-normal.woff2'),
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.woff2': 'font/woff2' };
const HEAD = { 'cache-control': 'no-store', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'same-origin' };

const game = new Map(); // address -> file, size. Only what is listed here can be asked for.
function list(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const f = path.join(d, e.name);
    if (e.isDirectory()) list(f); else if (e.isFile()) game.set('/game/' + path.relative(folder, f).split(path.sep).map(encodeURIComponent).join('/'), { f, size: fs.statSync(f).size });
  }
}
if (folder) list(folder);

const answer = (r, status, what) => r.writeHead(status, { ...HEAD, 'content-type': 'application/json' }).end(JSON.stringify(what));
// Signing in, with the same account as in the launcher. The password goes on to Nova's server and is not kept or written down.
function signIn(q, r) {
  if (!pages.includes(q.headers.origin)) { r.writeHead(403).end('Not here'); return; }
  let body = ''; q.setEncoding('utf8'); q.on('data', (d) => { body += d; if (body.length > 4096) q.destroy(); });
  q.on('end', () => fetch(`http://127.0.0.1:${PROXY}/nova/api/launcher/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body }).then(async (a) => answer(r, a.status, await a.json())).catch(() => answer(r, 502, { ok: false, message: '' })));
}

const server = http.createServer((q, r) => {
  if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(q.headers.host)) { r.writeHead(403).end('Not here'); return; } // another site's name that points at this PC
  const at = new URL(q.url, 'http://x').pathname;
  if (at === '/') { r.writeHead(302, { location: '/page/' }).end(); return; }
  if (folder && at === '/sign-in' && q.method === 'POST') { signIn(q, r); return; }
  if (at === '/game/') { game.clear(); if (folder) list(folder); /* the launcher may have changed some since */ r.writeHead(200, { ...HEAD, 'content-type': 'application/json' }).end(JSON.stringify({ nova, files: [...game].map(([url, { size }]) => ({ url, size })) })); return; }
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
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/page/${folder ? `  (${game.size} files of a game, playing on ${nova})` : ''}`));

// The matches that Nova lists now: the only places a tab's datagrams go. Asked again when one is not on the list, so a match that has just begun is found.
let matches = new Set(), asked = 0, asking = null;
const known = async (address, at) => {
  const key = `${address} ${at}`; if (matches.has(key)) return true;
  if (!asking && Date.now() - asked > 3000) asking = fetch(`${nova}/nova/api/gameservers`, { signal: AbortSignal.timeout(8000) }).then((a) => a.json()).then(({ servers }) => { matches = new Set(servers.map((s) => `${s.address} ${s.port}`)); }).catch(() => {}).finally(() => { asking = null; asked = Date.now(); });
  await asking; return matches.has(key);
};

if (folder) {
  // The game asks for the ports it knows from the launcher: 3551 for everything, 3553 for the chat of old versions.
  between(server, { origins: pages, doors: new Map([[3551, { host: '127.0.0.1', port: PROXY }], [3553, { host: '127.0.0.1', port: CHAT }]]), datagrams: direct(known) });
  const env = { ...process.env, NOVA_PROXY_PORT: String(PROXY), NOVA_OLD_CHAT_PORT: String(CHAT), NOVA_COORDINATOR: nova, NOVA_LOCAL_AGENT: 'http://127.0.0.1:1' }; // a tab hosts no matches
  const proxy = spawn(process.execPath, [path.join(here, '../nova-proxy/proxy.js')], { env, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
  proxy.on('exit', (code) => console.error(`The connection to Nova has ended (${code}). Start this again.`));
  process.on('exit', () => proxy.kill()); for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(s, () => process.exit());
}

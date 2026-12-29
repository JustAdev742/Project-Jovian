// node tools/stage-play.mjs [--check] : copies the browser version (browser-cpu/) into "Main backend/play", from where
// Nova's server hands it out. Render only sees the "Main backend" folder, so it needs a copy of its own.
// Only the page, the layer, two fonts and Nova's own match server (match/*.dll, built from Project-Reboot-DLL). Never a game: the player's own copy stays on the player's PC.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), from = path.join(root, 'browser-cpu'), to = path.join(root, 'Main backend/play'), fonts = path.join(root, 'Launcher/node_modules/@fontsource-variable');
const here = new Set(['serve.mjs', 'between.mjs']); // what only the page's own server on a PC uses
const want = new Map([
  ...fs.readdirSync(from).filter((f) => f.endsWith('.mjs') && !here.has(f)).map((f) => [f, path.join(from, f)]),
  ...fs.readdirSync(path.join(from, 'page')).filter((f) => /\.(html|mjs|json)$/.test(f)).map((f) => [`page/${f}`, path.join(from, 'page', f)]),
  ...fs.readdirSync(path.join(from, 'match')).filter((f) => /\.(dll|txt)$/.test(f)).map((f) => [`match/${f}`, path.join(from, 'match', f)]),
  ['fonts/archivo.woff2', path.join(fonts, 'archivo/files/archivo-latin-wdth-normal.woff2')], ['fonts/plex.woff2', path.join(fonts, 'ibm-plex-sans/files/ibm-plex-sans-latin-wght-normal.woff2')],
]);
const read = (f) => { const b = fs.readFileSync(f); return /\.(mjs|html)$/.test(f) ? Buffer.from(b.toString('utf8').replace(/\r\n/g, '\n')) : b; };
const list = (d, at = '') => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(path.join(d, e.name), `${at}${e.name}/`) : [at + e.name])) : []);
const old = list(to).filter((f) => !want.has(f)), changed = [...want].filter(([f, src]) => !fs.existsSync(path.join(to, f)) || !read(path.join(to, f)).equals(read(src)));
if (process.argv.includes('--check')) { if (old.length || changed.length) { console.error(`"Main backend/play" is out of date (${[...old, ...changed.map((c) => c[0])].join(', ')}). Run: node tools/stage-play.mjs`); process.exit(1); } console.log(`up to date: ${want.size} files`); process.exit(0); }
for (const f of old) fs.unlinkSync(path.join(to, f));
for (const [f, src] of changed) { fs.mkdirSync(path.dirname(path.join(to, f)), { recursive: true }); fs.writeFileSync(path.join(to, f), read(src)); }
console.log(`${changed.length} files copied, ${old.length} removed, ${want.size} in all, ${(([...want.keys()].reduce((s, f) => s + fs.statSync(path.join(to, f)).size, 0)) / 1024).toFixed(0)} KB`);

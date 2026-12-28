// node test/fort.mjs [a game's program] : the version check and the live reports of a tab.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { BRANCH_BUILDS, PLAYED, check, profile, versionsIn, warning } from '../fort.mjs';
import { Report, clean } from '../report.mjs';

const rust = fs.readFileSync(new URL('../../Launcher/src-tauri/src/fort_version.rs', import.meta.url), 'utf8');
assert.deepEqual(PLAYED, /PLAYED: &\[&str\] = &\[([^\]]*)\]/.exec(rust)[1].split(',').map((s) => s.trim().slice(1, -1)));
assert.deepEqual(Object.entries(BRANCH_BUILDS), [.../BRANCH_BUILDS[^=]*= &\[([\s\S]*?)\n\];/.exec(rust)[1].matchAll(/\("(\d+)", "([\d.]+)"\)/g)].map((m) => [m[1], m[2]]));
const wide = (s) => Buffer.from(s, 'utf16le'), from = (b) => check(b.length, async (a, z) => new Uint8Array(b.subarray(a, z)));
let n = 0; // the launcher's own table of versions
for (const [, text, version, chapter, season, played, host] of rust.matchAll(/\("([^"]+-CL-\d+)", "([\d.]+)", (\d+), (\d+), (true|false), (true|false)\)/g)) { const { profile: p } = await from(Buffer.concat([Buffer.alloc(9), wide(`++Fortnite+Release-${text}`), Buffer.alloc(4)])); assert.deepEqual([p.version, p.chapter, p.season, p.played, p.canHost], [version, Number(chapter), Number(season), played === 'true', host === 'true'], text); n++; }
assert.ok(n >= 15);
for (const v of ['28.00', '44.00', '0.6', '7.401']) assert.match((await from(wide(`++Fortnite+Release-${v}`))).refused, /leaves other versions alone/);
assert.deepEqual(await from(Buffer.from('nothing here')), { profile: null });
for (const lead of [(4 << 20) - 60, (4 << 20) - 20, (4 << 20) - 1, 4 << 20]) { const b = Buffer.concat([Buffer.alloc(lead, 43), wide('++Fortnite+Release-7.40\0'), Buffer.alloc(300)]); assert.deepEqual(await versionsIn(b.length, async (a, z) => new Uint8Array(b.subarray(a, z))), ['7.40'], `split at ${lead}`); }
assert.equal(warning(profile('1.10')), ''); assert.match(warning(profile('4.5')), /4\.5/);

const sent = []; let status = 200; const r = new Report({ nova: 'http://x/', token: 'T', every: 1e6, fetch: async (url, o) => { sent.push([url, o]); return { status }; } });
r.log('[1][0]LogNet: Error: lost\r\n[2][0]LogNet: all is well\n[3][0]LogNet: Error: lost\n'); r.add('P1', 'tab-stopped', 'at eg1~abc.def with ASID=123, in C:\\Users\\Somebody\\x'); status = 503; await r.send(); await r.send(); assert.equal(sent.length, 1, 'it waits after a failure'); status = 200; await r.close();
const { lines, launcher } = JSON.parse(sent[1][1].body); assert.equal(sent[1][0], 'http://x/nova/api/doctor/ingest'); assert.equal(launcher, 'tab'); assert.deepEqual(lines.map((l) => [l.sev, l.count]), [['P3', 2], ['P1', 1]]); assert.equal(lines[1].text, 'at (hidden) with ASID=(hidden), in C:\\Users\\(hidden)\\x'); assert.equal(clean(undefined), '');
if (process.argv[2]) { const fd = fs.openSync(process.argv[2], 'r'), t = performance.now(), b = Buffer.alloc((4 << 20) + 128); console.log(JSON.stringify(await check(fs.fstatSync(fd).size, async (a, z) => b.subarray(0, fs.readSync(fd, b, 0, z - a, a)))), `${(performance.now() - t).toFixed(0)} ms`); }
console.log(`${n} versions as in the launcher, and the reports: all right`);

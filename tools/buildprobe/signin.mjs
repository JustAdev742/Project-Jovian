#!/usr/bin/env node
/**
 * Does a Fortnite build sign in to Nova, and what does it ask for that Nova doesn't answer?
 *
 *   node tools/buildprobe/signin.mjs <build folder> [seconds, default 45] [--host | --agent] [-options for the game...]
 *
 * Starts a throwaway server on 3551 (temp database, one new account), then the build with no sound and
 * on a hidden desktop (1.10 ignores -nullrhi), signed in as that account the way the launcher does it. Prints every kind of request
 * it made, then ends it. The Cobalt that was last built takes the build's Aftermath slot for the run;
 * whatever was there is put back.
 *
 * With --host it also loads the match server that was last built, once the game has signed in, and
 * reports whether a match opened on UDP 7777. Give that about 110 seconds.
 *
 * With --agent the whole hosting chain runs instead: the launcher's proxy on 3551 and a real host agent
 * on 3552, taking orders from a throwaway server on 3560; one player of the build's version and one 7.40 player queue, and the agent has to
 * start the build by itself. Only the first player may be let in. NOVA_TEST_LAUNCHER=<launcher exe> uses
 * the real launcher as the hidden runner. NOVA_TEST_UA names the build (default: 1.10's).
 *
 * Every version shares %LOCALAPPDATA%\FortniteGame\Saved, so Config and Logs are put back afterwards.
 * The game's own log of the run is kept beside the temp database; its path is printed.
 */
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const agentMode = process.argv.includes('--agent');
const hosting = agentMode || process.argv.includes('--host');
const flags = ['--host', '--agent'];
const [, , build, secs = '45'] = process.argv.filter((a) => !a.startsWith('-'));
// Anything else starting with a dash goes to the game: -UserDir=C:/somewhere/ -windowed ...
const extra = process.argv.slice(2).filter((a) => a.startsWith('-') && !flags.includes(a));
if (!build) { console.error('usage: signin.mjs <build folder> [seconds]'); process.exit(2); }
const win64 = path.join(build, 'FortniteGame/Binaries/Win64');
const exe = path.join(win64, 'FortniteClient-Win64-Shipping.exe');
if (!fs.existsSync(exe)) { console.error(`no Fortnite in ${build}`); process.exit(2); }
const running = (name) => execFileSync('tasklist', ['/FI', `IMAGENAME eq ${name}`, '/NH'], { encoding: 'utf8' }).includes(name);
if (running('FortniteClient-Win64-Shipping.exe')) { console.error('Fortnite is already running; not touching it.'); process.exit(1); }
const answers = (p) => fetch(`http://127.0.0.1:${p}/nova/api/info`).then(() => true, () => false);
if (await answers(3551)) { console.error('something is already serving port 3551; close the Nova launcher first.'); process.exit(1); }

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const be = path.join(root, 'Main backend');
const slot = path.join(build, 'Engine/Binaries/ThirdParty/NVIDIA/NVaftermath/Win64/GFSDK_Aftermath_Lib.x64.dll');
const cobalt = path.join(root, 'Launcher/cobalt/x64/Release/Cobalt.dll');
if (!fs.existsSync(slot) || !fs.existsSync(cobalt)) { console.error('needs a built Cobalt, and a build with an Aftermath slot'); process.exit(2); }
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-signin-'));
const saved = path.join(process.env.LOCALAPPDATA, 'FortniteGame/Saved');
for (const d of ['Config', 'Logs']) if (fs.existsSync(path.join(saved, d))) fs.cpSync(path.join(saved, d), path.join(work, d), { recursive: true, preserveTimestamps: true });

fs.copyFileSync(slot, path.join(work, 'slot.dll'));

let game; let done = false;
const kill = (p) => p && p.exitCode === null && spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
const runner = path.join(work, 'hidden.exe');
const compile = (name, out) => execFileSync('rustc', ['--edition', '2021', '-O', '-o', out, fileURLToPath(new URL(name, import.meta.url))], { stdio: 'inherit' });
compile('hidden.rs', runner);
if (hosting) compile('inject.rs', path.join(work, 'inject.exe'));
const reboot = path.join(root, 'Project-Reboot-DLL/x64/Release/Project Reboot.dll');
if (hosting && !fs.existsSync(reboot)) { console.error('no built match server'); process.exit(2); }
const cobaltLog = path.join(process.env.LOCALAPPDATA, 'ProjectNova/Logs/cobalt.log');
const cobaltFrom = fs.existsSync(cobaltLog) ? fs.statSync(cobaltLog).size : 0;
const before = new Set(fs.readdirSync(win64));
const lines = [];
const env = { ...process.env, NOVA_PORT: '3551', NOVA_DB_PATH: path.join(work, 'test.db'), NOVA_DOCTOR_DB: path.join(work, 'doctor.db'), NOVA_COORDINATOR: '', NOVA_DATABASE_URL: '', NOVA_HOST_ELECTION: agentMode ? '1' : '' };
const backend = (vars, into) => {
  const p = spawn(process.execPath, [path.join(be, 'node_modules/tsx/dist/cli.mjs'), 'src/index.ts'], { cwd: be, env: { ...env, ...vars }, windowsHide: true });
  for (const s of [p.stdout, p.stderr]) { let rest = ''; s.on('data', (d) => { const parts = (rest + d).split(/\r?\n/); rest = parts.pop(); into.push(...parts); }); }
  return p;
};
const hub = agentMode ? '3560' : '3551'; // in agent mode the launcher's own proxy sits on 3551, as on a player's PC
const server = backend({ NOVA_PORT: hub, ...(agentMode ? { NOVA_DISABLE_STANDALONE_XMPP: '1' } : {}) }, lines);
let proxy;
if (agentMode) {
  proxy = spawn(process.execPath, [path.join(root, 'nova-proxy/proxy.js')], { cwd: work, env: { ...env, NOVA_COORDINATOR: `http://127.0.0.1:${hub}`, NOVA_LOCAL_AGENT: 'http://127.0.0.1:3552' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [proxy.stdout, proxy.stderr]) s.on('data', (d) => fs.appendFileSync(path.join(work, 'proxy.log'), d));
}

function restore() {
  if (done) return; done = true;
  kill(game); kill(proxy); kill(server);
  const log = path.join(saved, 'Logs/FortniteGame.log');
  if (game && fs.existsSync(log)) fs.copyFileSync(log, path.join(work, 'game.log'));
  const back = (from, to) => { for (const e of fs.readdirSync(from, { withFileTypes: true })) { const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) { fs.mkdirSync(b, { recursive: true }); back(a, b); continue; }
    try { if (!fs.existsSync(b) || !fs.readFileSync(a).equals(fs.readFileSync(b))) { fs.copyFileSync(a, b); fs.utimesSync(b, fs.statSync(a).atime, fs.statSync(a).mtime); } } catch (x) { console.error(`could not restore ${b}: ${x.code}`); } } };
  if (fs.existsSync(cobaltLog)) fs.writeFileSync(path.join(work, 'cobalt.log'), fs.readFileSync(cobaltLog).subarray(cobaltFrom));
  // Anything the run left in the build's folder goes with the logs.
  if (game) for (const f of fs.readdirSync(win64)) if (!before.has(f)) { try { fs.cpSync(path.join(win64, f), path.join(work, f), { recursive: true }); fs.rmSync(path.join(win64, f), { recursive: true }); } catch (x) { console.error(`left behind ${f}: ${x.code}`); } }
  // Windows holds a DLL for a moment after its program has ended.
  for (let i = 0; game; i++) { try { fs.copyFileSync(path.join(work, 'slot.dll'), slot); break; } catch (x) { if (i > 40) { console.error(`could not put back ${slot}: ${x.code}`); break; } Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); } }
  if (game) for (const d of ['Config', 'Logs']) if (fs.existsSync(path.join(work, d))) back(path.join(work, d), path.join(saved, d));
}
process.on('exit', restore);
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(s, () => process.exit(1));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; !(await answers(3551)); i++) { if (i > 80) { console.error(lines.slice(-8).join('\n')); process.exit(1); } await wait(250); }
const r = await fetch('http://127.0.0.1:3551/nova/api/launcher/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'probe', email: 'probe@example.com', password: 'correct-horse-9' }) });
const me = await r.json();
if (!r.ok || !me.token) { console.error('could not register:', r.status, Object.keys(me)); process.exit(1); }

const from = lines.length;
const t0 = Date.now();
let signedIn = 0; let loaded = false; let open = false;
const at = () => `[${((Date.now() - t0) / 1000).toFixed(0)}s]`;
fs.copyFileSync(cobalt, slot);
const gameArgs = ['-AUTH_TYPE=epic', `-AUTH_LOGIN=${me.accountId ?? me.account_id ?? me.user?.accountId}`, `-AUTH_PASSWORD=${me.token}`,
  '-epicapp=Fortnite', '-epicenv=Prod', '-epiclocale=en-us', '-epicportal', '-nobe', '-fromfl=eac', '-fltoken=nova-anticheat-bypass', '-skippatchcheck', '-noeac', '-nosplash',
  '-nullrhi', '-nosound', '-unattended', '-stdout', '-AllowStdOutLogVerbosity', ...extra];
const agentLines = []; const played = {};
const api = (port, url, body, headers = {}) => fetch(`http://127.0.0.1:${port}${url}`, { method: body ? 'POST' : 'GET', headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body && JSON.stringify(body) }).then((x) => x.json(), () => null);
if (agentMode) {
  game = backend({ NOVA_PORT: '3552', NOVA_DB_PATH: path.join(work, 'agent.db'), NOVA_COORDINATOR: `http://127.0.0.1:${hub}`, NOVA_DISABLE_STANDALONE_XMPP: '1', NOVA_HIDDEN_RUNNER: process.env.NOVA_TEST_LAUNCHER || runner }, agentLines);
  while (!(await answers(3552))) await wait(250);
  const { WebSocket } = createRequire(path.join(be, 'package.json'))('ws');
  const ua = process.env.NOVA_TEST_UA || 'Fortnite/++Fortnite+Release-Cert-CL-3790078 Windows/10.0.26100.1.768.64bit';
  const tag = process.env.NOVA_TEST_TAG || '1.10';
  const accountId = me.accountId ?? me.account_id ?? me.user?.accountId;
  console.log('agent takes the job:', JSON.stringify(await api(3552, '/nova/api/host/config', { exe, cwd: win64, args: gameArgs, env: [['OPENSSL_ia32cap', '~0x20000000']], hidden: true, port: 7777, playlist: `Playlist_DefaultSolo@${tag}`, region: 'OCE', address: '127.0.0.1', accountId })).slice(0, 60));
  for (const [who, agentName, net] of [[tag, ua, '3785908'], ['7.40', 'Fortnite/++Fortnite+Release-7.40-CL-5046157 Windows/10.0.26100.1.768.64bit', '5046157']]) {
    const t = await api(3551, `/fortnite/api/game/v2/matchmakingservice/ticket/player/${accountId}?bucketId=${net}:0:OCE:playlist_defaultsolo`, null, { authorization: `bearer ${me.token}`, 'user-agent': agentName });
    const ws = new WebSocket('ws://127.0.0.1:3551', { headers: { authorization: `Epic-Signed ${t.ticketType} ${t.payload} ${t.signature}` } });
    ws.on('error', (e) => console.log(who, 'queue error', e.message));
    ws.on('message', async (d) => {
      const m = JSON.parse(d); if (m.name !== 'Play') return;
      const s = await api(3551, `/fortnite/api/matchmaking/session/${m.payload.sessionId}`, null, { 'user-agent': agentName });
      played[who] = s; console.log(`${at()} the ${who} player is sent to ${s.serverAddress}:${s.serverPort}, build id ${s.buildUniqueId}`);
    });
  }
} else {
  game = spawn(runner, [win64, exe, ...gameArgs], { cwd: win64, env: { ...process.env, OPENSSL_ia32cap: '~0x20000000' }, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] });
}
let quit = null; let least = Infinity;
game.on('exit', (c) => { quit = `${((Date.now() - t0) / 1000).toFixed(1)}s, code ${c}`; });
while (!quit && Date.now() - t0 < Number(secs) * 1000) {
  least = Math.min(least, os.freemem());
  const st = agentMode && !loaded ? await api(3552, '/nova/api/host/status') : null;
  if (st?.injectable) { console.log(`${at()} the agent says its server (process ${st.pid}) is at the menu`); signedIn = 1; }
  if (hosting && !agentMode && !signedIn && lines.slice(from).some((l) => l.includes('/storefront/v2/catalog'))) signedIn = Date.now();
  // The launcher waits for "CreatingParty" in the game's log; that is a few seconds after the shop.
  if (signedIn && !loaded && Date.now() - signedIn > 8000) {
    loaded = true;
    if (agentMode) await wait(1500);
    const pid = /"(\d+)"/.exec(execFileSync('tasklist', ['/FI', 'IMAGENAME eq FortniteClient-Win64-Shipping.exe', '/NH', '/FO', 'CSV'], { encoding: 'utf8' }).split(',')[1] ?? '')?.[1];
    console.log(`${at()}`, spawnSync(path.join(work, 'inject.exe'), [pid, reboot], { encoding: 'utf8', windowsHide: true }).stdout.trim());
    if (st && String(st.pid) !== pid) console.log(`WRONG PROCESS: the agent named ${st.pid}, the game is ${pid}`);
    if (agentMode) await api(3552, '/nova/api/host/ready', {});
  }
  if (loaded && !open && execFileSync('netstat', ['-an', '-p', 'udp'], { encoding: 'utf8' }).includes(':7777 ')) { open = true; console.log(`${at()} a match is open on UDP 7777`); }
  if (os.freemem() < 700 * 2 ** 20) { console.log('stopped early: this PC is almost out of memory'); break; }
  await wait(500);
}
console.log(quit ? `the game quit by itself after ${quit}` : `still running after ${((Date.now() - t0) / 1000).toFixed(0)}s`, `(least free memory ${(least / 2 ** 30).toFixed(1)} GB)`);
const seen = new Map();
for (const l of lines.slice(from)) {
  const m = l.match(/\[(HTTP|UNHANDLED|ERROR \d+)\] (\S+) (\S+)/);
  if (!m) continue;
  const key = `${m[1].padEnd(9)} ${m[2]} ${m[3].split('?')[0].replace(/[0-9a-f]{32}/g, '{id}')}${/profileId=\w+/.exec(m[3])?.[0].replace(/^/, ' ') ?? ''}`;
  seen.set(key, (seen.get(key) ?? 0) + 1);
}
console.log(`${[...seen.values()].reduce((a, b) => a + b, 0)} requests, ${seen.size} kinds, in the order they first came`);
for (const [k, n] of seen) console.log(`  ${String(n).padStart(3)}  ${k}`);
if (agentMode) {
  console.log(played['7.40'] ? 'WRONG: the 7.40 player was let into this match' : 'the 7.40 player is still waiting, as it should be');
  await api(3552, '/nova/api/host/config', { clear: true });
  let gone = 0; while (running('FortniteClient-Win64-Shipping.exe') && gone < 40) { gone++; await wait(250); }
  console.log(gone < 40 ? `told to stop, the server was gone within ${(gone * 0.25 + 0.25).toFixed(1)}s` : 'WRONG: told to stop, the server kept running');
}
fs.writeFileSync(path.join(work, 'server.log'), lines.join('\n'));
fs.writeFileSync(path.join(work, 'agent.log'), agentLines.join('\n'));
restore();
if (hosting && !open) console.log('NO match opened');
console.log(`logs: ${work}`);
process.exit(0);

#!/usr/bin/env node
/**
 * Does a Fortnite build sign in to Nova, and what does it ask for that Nova doesn't answer?
 *
 *   node tools/buildprobe/signin.mjs <build folder> [seconds, default 45] [--host | --agent | --join] [-options for the game...]
 *
 * Starts a throwaway server on 3551 (temp database, one new account), then the build with no sound and
 * on a hidden desktop (1.10 ignores -nullrhi), signed in as that account the way the launcher does it.
 * Prints every kind of request it made, then ends it. The Cobalt that was last built takes the build's Aftermath slot for the run;
 * whatever was there is put back.
 *
 * With --inject Cobalt is loaded into the running game instead, as for the versions whose folder Nova leaves alone.
 *
 * With --host it also loads the match server that was last built, once the game has signed in, and
 * reports whether a match opened on UDP 7777. 60 seconds is enough.
 *
 * With --agent the whole hosting chain runs instead: the launcher's proxy on 3551 and a real host agent
 * on 3552, taking orders from a throwaway server on 3560. One player of the build's version and one 7.40
 * player queue, and the agent has to start the build by itself. Only the first player may be let in. NOVA_TEST_LAUNCHER=<launcher exe> uses
 * the real launcher as the hidden runner. NOVA_TEST_UA names the build (default: 1.10's).
 *
 * With --join a second, real copy of the game then signs in and joins that match, and both sides' logs of the
 * join are printed. It needs the test-only DLL: the match server built with NOVA_TEST_JOIN defined, copied to
 * Project-Reboot-DLL/x64/Release/nova-join-test.dll. 200 seconds, and about 5 GB of free memory.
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

const joining = process.argv.includes('--join');
const agentMode = joining || process.argv.includes('--agent');
const hosting = agentMode || process.argv.includes('--host');
const flags = ['--host', '--agent', '--join', '--inject'];
const injecting = process.argv.includes('--inject');
const [, , build, secs = '45'] = process.argv.filter((a) => !a.startsWith('-'));
// Anything else starting with a dash goes to the game: -UserDir=C:/somewhere/ -windowed ...
const extra = process.argv.slice(2).filter((a) => a.startsWith('-') && !flags.includes(a));
if (!build) { console.error('usage: signin.mjs <build folder> [seconds]'); process.exit(2); }
const win64 = path.join(build, 'FortniteGame/Binaries/Win64');
const exe = path.join(win64, 'FortniteClient-Win64-Shipping.exe');
if (!fs.existsSync(exe)) { console.error(`no Fortnite in ${build}`); process.exit(2); }
// As CSV: the plain table cuts long names short, and then nothing ever seems to be running.
const running = (name) => execFileSync('tasklist', ['/FI', `IMAGENAME eq ${name}`, '/NH', '/FO', 'CSV'], { encoding: 'utf8' }).split(`"${name}"`).length - 1;
if (running('FortniteClient-Win64-Shipping.exe')) { console.error('Fortnite is already running; not touching it.'); process.exit(1); }
const answers = (p) => fetch(`http://127.0.0.1:${p}/nova/api/info`).then(() => true, () => false);
if (await answers(3551)) { console.error('something is already serving port 3551; close the Nova launcher first.'); process.exit(1); }

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const be = path.join(root, 'Main backend');
const slot = path.join(build, 'Engine/Binaries/ThirdParty/NVIDIA/NVaftermath/Win64/GFSDK_Aftermath_Lib.x64.dll');
const cobalt = process.env.NOVA_TEST_COBALT || path.join(root, 'Launcher/cobalt/x64/Release/Cobalt.dll'); // another one: a build for a test
const slotted = fs.existsSync(slot); // some versions come without that library
if ((!slotted && !injecting) || !fs.existsSync(cobalt)) { console.error('needs a built Cobalt, and a build with an Aftermath slot (or --inject)'); process.exit(2); }
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-signin-'));
const saved = path.join(process.env.LOCALAPPDATA, 'FortniteGame/Saved');
for (const d of ['Config', 'Logs']) if (fs.existsSync(path.join(saved, d))) fs.cpSync(path.join(saved, d), path.join(work, d), { recursive: true, preserveTimestamps: true });

if (slotted) fs.copyFileSync(slot, path.join(work, 'slot.dll'));

let game; let player; let done = false;
const kill = (p) => p && p.exitCode === null && spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
const runner = path.join(work, 'hidden.exe');
// What the launcher tells the game's Cobalt (carter.rs, game_env). --inject: load it instead of using the Aftermath slot.
const version = process.env.NOVA_TEST_TAG || '1.10';
const gameEnv = { OPENSSL_ia32cap: '~0x20000000', NOVA_FORTNITE: version, ...(Number(version.split('.')[0]) < 7 ? { NOVA_OLD_CHAT: '1' } : {}) };
for (const name of (process.env.NOVA_TEST_WITHOUT || '').split(',')) delete gameEnv[name]; // to try Cobalt without one of them
process.env.NOVA_TEST_COBALT = cobalt;
const withCobalt = injecting ? ['--with-cobalt'] : [];
const compile = (name, out) => execFileSync('rustc', ['--edition', '2021', '-O', '-o', out, fileURLToPath(new URL(name, import.meta.url))], { stdio: 'inherit' });
compile('hidden.rs', runner);
if (hosting) compile('inject.rs', path.join(work, 'inject.exe'));
const reboot = process.env.NOVA_TEST_REBOOT || path.join(root, 'Project-Reboot-DLL/x64/Release/Project Reboot.dll'); // another one: a build for a test
if (hosting && !fs.existsSync(reboot)) { console.error('no built match server'); process.exit(2); }
const joinDll = path.join(path.dirname(reboot), 'nova-join-test.dll');
if (joining && !fs.existsSync(joinDll)) { console.error('no test-only DLL to join with'); process.exit(2); }
const playerLog = path.join(saved, 'Logs/FortniteGame_2.log'); // the second copy running
const cobaltLog = path.join(process.env.LOCALAPPDATA, 'ProjectNova/Logs/cobalt.log');
const cobaltFrom = fs.existsSync(cobaltLog) ? fs.statSync(cobaltLog).size : 0;
const before = new Set(fs.readdirSync(win64));
const lines = [];
const env = { ...process.env, NOVA_PORT: '3551', NOVA_DB_PATH: path.join(work, 'test.db'), NOVA_DOCTOR_DB: path.join(work, 'doctor.db'), NOVA_COORDINATOR: '', NOVA_DATABASE_URL: '', NOVA_CLOUDSTORAGE_DIR: path.join(work, 'cloudstorage'), NOVA_HOST_ELECTION: agentMode ? '1' : '' };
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
  kill(player); kill(game); kill(proxy); kill(server);
  for (let i = 0; (game || player) && i < 240 && running('FortniteClient-Win64-Shipping.exe'); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
  const log = path.join(saved, 'Logs/FortniteGame.log');
  if (game && fs.existsSync(log)) fs.copyFileSync(log, path.join(work, 'game.log'));
  if (player && fs.existsSync(playerLog)) fs.copyFileSync(playerLog, path.join(work, 'player.log'));
  const back = (from, to) => { for (const e of fs.readdirSync(from, { withFileTypes: true })) { const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) { fs.mkdirSync(b, { recursive: true }); back(a, b); continue; }
    try { if (!fs.existsSync(b) || !fs.readFileSync(a).equals(fs.readFileSync(b))) { fs.copyFileSync(a, b); fs.utimesSync(b, fs.statSync(a).atime, fs.statSync(a).mtime); } } catch (x) { console.error(`could not restore ${b}: ${x.code}`); } } };
  if (fs.existsSync(cobaltLog)) fs.writeFileSync(path.join(work, 'cobalt.log'), fs.readFileSync(cobaltLog).subarray(cobaltFrom));
  // How well the server kept up, and how often the walking player was put back.
  if (joining && fs.existsSync(path.join(work, 'cobalt.log'))) for (const l of fs.readFileSync(path.join(work, 'cobalt.log'), 'utf8').split(/\r?\n/)) if (/\[(Perf|Walk|See)\]|skipped a game function/.test(l)) console.log(l);
  // Anything the run left in the build's folder goes with the logs.
  if (game) for (const f of fs.readdirSync(win64)) if (!before.has(f)) { try { fs.cpSync(path.join(win64, f), path.join(work, f), { recursive: true }); fs.rmSync(path.join(win64, f), { recursive: true }); } catch (x) { console.error(`left behind ${f}: ${x.code}`); } }
  // Windows holds a DLL for a moment after its program has ended.
  for (let i = 0; game && slotted; i++) { try { fs.copyFileSync(path.join(work, 'slot.dll'), slot); break; } catch (x) { if (i > 240) { console.error(`could not put back ${slot}: ${x.code}`); break; } Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); } }
  if (game) for (const d of ['Config', 'Logs']) if (fs.existsSync(path.join(work, d))) back(path.join(work, d), path.join(saved, d));
}
process.on('exit', restore);
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(s, () => process.exit(1));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// The proxy answers (with a 502) before the server behind it does.
const serving = () => fetch('http://127.0.0.1:3551/nova/api/info').then((x) => x.ok, () => false);
for (let i = 0; !(await serving()); i++) { if (i > 80) { console.error(lines.slice(-8).join('\n')); process.exit(1); } await wait(250); }
const r = await fetch('http://127.0.0.1:3551/nova/api/launcher/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'probe', email: 'probe@example.com', password: 'correct-horse-9' }) });
const me = await r.json();
if (!r.ok || !me.token) { console.error('could not register:', r.status, Object.keys(me)); process.exit(1); }

const from = lines.length;
const t0 = Date.now();
let signedIn = 0; let loaded = false; let open = false;
const at = () => `[${((Date.now() - t0) / 1000).toFixed(0)}s]`;
if (injecting) compile('noaftermath.rs', path.join(work, 'noaftermath.dll'));
if (slotted) fs.copyFileSync(injecting ? path.join(work, 'noaftermath.dll') : cobalt, slot);
const gameArgs = ['-AUTH_TYPE=epic', `-AUTH_LOGIN=${me.accountId ?? me.account_id ?? me.user?.accountId}`, `-AUTH_PASSWORD=${me.token}`,
  '-epicapp=Fortnite', '-epicenv=Prod', '-epiclocale=en-us', '-epicportal', '-nobe', '-fromfl=eac', '-fltoken=nova-anticheat-bypass', '-skippatchcheck', '-noeac', '-nosplash',
  '-forcelogflush', ...extra];
// The match server gets exactly what the launcher gives one that draws, so this can't pass on arguments nobody uses.
const serverArgs = [...gameArgs, ...[...fs.readFileSync(path.join(root, 'Launcher/src-tauri/src/carter.rs'), 'utf8').match(/const SERVER_ARGS[^;]*?= &\[([\s\S]*?)\n\];/)[1].matchAll(/^\s*"(-\w+)"/gm)].map((m) => m[1])];
if (serverArgs.length < gameArgs.length + 4) throw new Error('could not read SERVER_ARGS from carter.rs');
const agentLines = []; const played = {};
const api = (port, url, body, headers = {}) => fetch(`http://127.0.0.1:${port}${url}`, { method: body ? 'POST' : 'GET', headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body && JSON.stringify(body) }).then((x) => x.json(), () => null);
if (agentMode) {
  game = backend({ NOVA_PORT: '3552', NOVA_DB_PATH: path.join(work, 'agent.db'), NOVA_COORDINATOR: `http://127.0.0.1:${hub}`, NOVA_DISABLE_STANDALONE_XMPP: '1', NOVA_HIDDEN_RUNNER: process.env.NOVA_TEST_LAUNCHER || runner }, agentLines);
  while (!(await answers(3552))) await wait(250);
  const { WebSocket } = createRequire(path.join(be, 'package.json'))('ws');
  const ua = process.env.NOVA_TEST_UA || 'Fortnite/++Fortnite+Release-Cert-CL-3790078 Windows/10.0.26100.1.768.64bit';
  const tag = process.env.NOVA_TEST_TAG || '1.10';
  const accountId = me.accountId ?? me.account_id ?? me.user?.accountId;
  console.log('agent takes the job:', JSON.stringify(await api(3552, '/nova/api/host/config', { exe, cwd: win64, args: serverArgs, env: Object.entries(gameEnv), hidden: true, inject: injecting, port: 7777, playlist: `Playlist_DefaultSolo@${tag}`, region: 'OCE', address: '127.0.0.1', accountId })).slice(0, 60));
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
  game = spawn(runner, [...withCobalt, win64, exe, ...gameArgs], { cwd: win64, env: { ...process.env, ...gameEnv }, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] });
}
let quit = null; let least = Infinity;
game.on('exit', (c) => { quit = `${((Date.now() - t0) / 1000).toFixed(1)}s, code ${c}`; });
// Once the player's island has loaded, watch for a while longer: that is when a match goes wrong. The bus leaves
// after 45 s and has crossed the island about 90 s later. NOVA_TEST_WATCH: how long, in seconds.
const watch = Number(process.env.NOVA_TEST_WATCH || 60) * 1000;
while (!quit && (Date.now() - t0 < Number(secs) * 1000 || (player?.end && Date.now() - player.end < watch + 30000))) {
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
  if (joining && open && played[process.env.NOVA_TEST_TAG || '1.10'] && !player) {
    const s = played[process.env.NOVA_TEST_TAG || '1.10'];
    const url = `${s.serverAddress}:${s.serverPort}?EncryptionToken=${me.accountId ?? me.account_id ?? me.user?.accountId}:${s.id}`; // as 1.10 builds it itself; it adds the map
    console.log(`${at()} starting the player's game`);
    if (fs.existsSync(playerLog)) fs.rmSync(playerLog); // a copy is in the work folder, and goes back at the end
    player = spawn(runner, [...withCobalt, win64, exe, ...gameArgs], { cwd: win64, env: { ...process.env, ...gameEnv, NOVA_TEST_JOIN_URL: url }, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] });
    player.hostPid = (await api(3552, '/nova/api/host/status'))?.pid;
  }
  if (player && !player.sent && fs.existsSync(playerLog) && fs.readFileSync(playerLog, 'utf8').includes('(CreatingParty)')) {
    await wait(8000);
    player.sent = true;
    const pids = [...execFileSync('tasklist', ['/FI', 'IMAGENAME eq FortniteClient-Win64-Shipping.exe', '/NH', '/FO', 'CSV'], { encoding: 'utf8' }).matchAll(/exe","(\d+)"/g)].map((m) => m[1]).filter((p) => p !== String(player.hostPid));
    if (pids.length !== 1) console.log('cannot tell which game is the player\'s:', pids, player.hostPid);
    else console.log(`${at()} the player joins:`, spawnSync(path.join(work, 'inject.exe'), [pids[0], joinDll], { encoding: 'utf8', windowsHide: true }).stdout.trim().replace('match server', 'test DLL'));
  }
  // The redirect now and then lets one request through to Epic, and the game then stays at the sign-in screen.
  if (agentMode && !loaded && Date.now() - t0 > 130000) { console.log(`${at()} the host never got past signing in: run this again`); break; }
  if (player?.sent && !player.end) {
    const log = fs.readFileSync(playerLog, 'utf8');
    const how = /from NMT_Failure.*|Network Failure: .*|Critical error.*/i.exec(log.slice(log.lastIndexOf('EncryptionToken')))?.[0] ?? (/LoadMap\(\/Game\/Athena\/Maps\/Athena_Terrain/.test(log) && 'the island has loaded for the player');
    if (how) { player.end = Date.now(); console.log(`${at()} ${how.slice(0, 160)}`); }
  }
  if (player?.end && !player.spawned && fs.readFileSync(cobaltLog).subarray(cobaltFrom).includes('Spawn Loc')) { player.spawned = true; console.log(`${at()} the match server gives the player a character`); }
  if (!before.has('crash.log') && fs.existsSync(path.join(win64, 'crash.log'))) { await wait(3000); console.log(`${at()} THE MATCH SERVER CRASHED\n${fs.readFileSync(path.join(win64, 'crash.log'), 'utf8').trim()}`); break; }
  if (player?.end && Date.now() - player.end > watch) {
    console.log(`${at()} ${watch / 1000} s after the island loaded, the player's game is ${player.exitCode === null ? 'still running' : 'gone'}`);
    // A player who leaves counts as a death. On 1.10 that once closed the match for everybody.
    const left = Date.now();
    kill(player);
    await wait(15000);
    const crashLog = path.join(win64, 'crash.log'); // may be there from an earlier run
    const crashed = (fs.existsSync(crashLog) && fs.statSync(crashLog).mtimeMs > left) || !running('FortniteClient-Win64-Shipping.exe');
    console.log(`${at()} 15 s after the player left, ${crashed ? 'THE MATCH SERVER IS GONE' : 'the match server is still running'}`);
    break;
  }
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
  const others = player && player.exitCode === null ? 1 : 0;
  let gone = 0; while (running('FortniteClient-Win64-Shipping.exe') > others && gone < 40) { gone++; await wait(250); }
  console.log(gone < 40 ? `told to stop, the server was gone within ${(gone * 0.25 + 0.25).toFixed(1)}s` : 'WRONG: told to stop, the server kept running');
}
if (player) {
  const tidy = (l) => l.replace(/eg1~[\w.-]*/g, '***').slice(0, 230);
  const show = (title, file, want, from = 0) => { if (!fs.existsSync(file)) return; const all = fs.readFileSync(file).subarray(from).toString('utf8').split(/\r?\n/).filter((l) => want.test(l)); console.log(`--- ${title}`); for (const l of all.slice(0, 45)) console.log(tidy(l)); };
  show('the player\'s game', playerLog, /LogNet: (Browse|Welcomed|Join|UPending)|LoadMap|Network ?Failure|from NMT_|Match State Changed|Critical error|LogSpawn|Possess|encrypt/i);
  show('the match', path.join(saved, 'Logs/FortniteGame.log'), /post-challenge|Login request|Join (request|succeeded)|PostLogin|PreLogin|encryption failure|Critical error|Close: .*Name: IpConn|Kick|LogFort: .*(spawn|pawn)/i);
  show('what the match server says', cobaltLog, /\[Nova\]|\[Nova test\]|KickPlayer|ValidationFailure|NoReserv|spawn|\[Exception\]|HandleStartingNewPlayer|\[Locker\]/i, cobaltFrom);
}
fs.writeFileSync(path.join(work, 'server.log'), lines.join('\n'));
fs.writeFileSync(path.join(work, 'agent.log'), agentLines.join('\n'));
restore();
if (hosting && !open) console.log('NO match opened');
console.log(`logs: ${work}`);
process.exit(0);

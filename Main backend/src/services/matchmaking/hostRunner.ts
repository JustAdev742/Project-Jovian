import { spawn, ChildProcess } from 'child_process';
import { constants, setPriority } from 'os';
import path from 'path';
import { Config } from '../../config';
import { buildOf, forBuild, getHostDemand, registerDynamicServer, unregisterDynamicServer } from './matchmaking.routes';
import { modeOf } from '../community/store';
import { RelayHost } from './relayHost';

//==================================================================================================
//  HOST RUNNER — the backend owns the gameserver process.
//
//  Hosting is driven by the IN-GAME Play (ready up) press, not by the launcher starting up. The
//  sequence is:
//
//    1. The launcher starts the game and hands us a launch SPEC (POST /nova/api/host/config) — the
//       exact command line for a headless server on this machine. It does not start one.
//    2. The player presses Play in game. That opens the MMS websocket, which is counted as demand
//       (see matchmakingStarted in matchmaking.routes).
//    3. If someone is waiting and there is no live server, we spawn the server ourselves and
//       register it, so matchmaking releases the player into it.
//    4. When nobody is waiting any more — or the host's game has gone — we kill it.
//
//  WHERE STEP 3'S DECISION COMES FROM depends on how this backend was started:
//
//    STANDALONE (no NOVA_COORDINATOR) — single PC or LAN. The game talks to this backend, so this
//    backend sees the demand and decides for itself. Unchanged behaviour.
//
//    HOST AGENT (NOVA_COORDINATOR set) — global P2P. The game talks to the shared coordinator via
//    nova-proxy, so ALL demand and the host election live there and this process cannot see any of
//    it. It asks the coordinator instead, on a loop, and acts on the answer. This is the piece that
//    makes global play work: the coordinator knows who is waiting and picks the host, but it runs on
//    Linux and cannot run Fortnite — so the decision has to be carried back to a Windows machine
//    that can.
//
//  Why the launcher sends the argv instead of us building it: Fortnite's argument list is fiddly and
//  has broken this setup more than once. It is built in Rust (build_fortnite_args) and stays there;
//  duplicating it here would guarantee the two drift apart.
//==================================================================================================

export interface HostSpec {
  exe: string;
  cwd: string;
  args: string[];
  env?: [string, string][];
  port: number;
  playlist: string;
  region: string;
  /** Address other machines should use (tailnet IP); the local matchmaker always uses loopback. */
  address?: string;
  /** Who this machine is, so the coordinator's election can identify it among the mesh candidates. */
  accountId?: string;
  /** Shown to other players in the server list. */
  name?: string;
  /** This version ignores -nullrhi and would open a second game window: start it where nobody sees it. */
  hidden?: boolean;
  /** The hidden runner also has to load Cobalt into it: this version's own folder is left alone. */
  inject?: boolean;
}

/** The launcher itself, run as `--run-hidden`. Only ever from our environment, never from a request. */
const HIDDEN_RUNNER = process.env.NOVA_HIDDEN_RUNNER || '';
/** The game's process id. Not `child.pid` when it runs under the hidden runner, which prints it first. */
let gamePid: number | null = null;

let spec: HostSpec | null = null;
/** The mode the running (or starting) server plays. Registered under it, so only its players come. */
let mode = '';
/** The coordinator said nobody has ever been sent to our server, so it may be restarted in another. */
let idle = false;
let leaving: Promise<void> = Promise.resolve();
/** When the launcher handed us the spec — i.e. when this player's game was launched. */
let specSetAt = 0;

/**
 * PRE-WARM: tell the coordinator this player is in the lobby, so a server can be brought up BEFORE
 * anyone presses Play. A cold server takes ~45-60s to become joinable, and that whole time used to be
 * spent in the matchmaking queue (62s measured 2026-11-08) even though the player had been sitting
 * in the lobby for over a minute first. Not sent until the game has had this long to boot, so a warm
 * server never competes with the player's own client for CPU and disk while it loads. Not sent while
 * this machine is already hosting. The coordinator decides whether to act on it (Config.PREWARM).
 */
const PREWARM_AFTER_MS = parseInt(process.env.NOVA_PREWARM_AFTER_MS || '30000', 10);
let child: ChildProcess | null = null;
let startedAt = 0;
let lastError: string | null = null;
let lastVerdict = '';

/**
 * A spawned process is NOT yet a game server.
 *
 * It boots as an ordinary Fortnite client — logging in, loading its profile, reaching the menu —
 * and only becomes a server about a minute later, when the launcher injects the Reboot DLL and it
 * travels to the map and starts listening on 7777. Advertising it as ready the moment it spawns
 * sends waiting players at a port with nothing behind it; they were being released into a match
 * that did not exist yet. So it is published as 'starting' (live, but not joinable) until the
 * launcher confirms the injection worked.
 */
let serverReady = false;
/** When the launcher told us the DLL went in, so a missing readiness marker can't strand everyone. */
let injectedAt = 0;

/**
 * When the spawned process reached its main menu — the moment Reboot can safely go in.
 *
 * The launcher used to wait a flat 45s after spawn before injecting, because injecting before the
 * menu crashes the game and it had no way to see the menu arrive: we spawned the server with stdout
 * ignored. Measured 2026-11-08 on a Ryzen 5 5600, the server printed its menu marker 27s after spawn,
 * so 18s of every cold match start was a sleep. The server is launched with -stdout (Rust
 * HEADLESS_SERVER_ARGS), so we read that pipe for the same marker the launcher's own watcher uses
 * ("CreatingParty", where Phoenix injects too) and report it in host/status as `injectable`.
 */
let bootedAt = 0;
const BOOT_MARKER = 'CreatingParty';

/** Calls onFound once when `marker` appears in the stream (even split across chunks), then keeps
 *  draining. The pipe MUST keep being read: a full pipe buffer blocks the game's logging thread, and
 *  with it the game. Exported for the test. */
export function watchForMarker(stream: NodeJS.ReadableStream | null, marker: string, onFound: () => void): void {
  if (!stream) return;
  let tail = '';
  const onData = (chunk: Buffer | string) => {
    const text = tail + chunk.toString();
    if (text.includes(marker)) {
      onFound();
      // Found it: stop scanning. resume() with no listener keeps draining the pipe for free.
      stream.removeListener('data', onData);
      stream.resume();
      return;
    }
    tail = text.slice(-(marker.length + 8)); // the marker can straddle two chunks
  };
  stream.on('data', onData);
  stream.on('error', () => { /* the process went away; exit handling covers it */ });
}

function watchBoot(stream: NodeJS.ReadableStream | null): void {
  watchForMarker(stream, BOOT_MARKER, () => {
    if (!bootedAt && startedAt) {
      bootedAt = Date.now();
      console.log(`[HostRunner] Gameserver reached its menu after ${Math.round((bootedAt - startedAt) / 1000)}s — ready for Reboot`);
    }
  });
}

/**
 * The gameserver announces itself when it is genuinely accepting players. Injection is NOT that
 * moment: loading the DLL only starts the work. It then scans signatures, sets the playlist, brings
 * up the beacon and calls InitListen — about thirteen seconds during which nothing is listening on
 * 7777 and the map's PlayerStarts do not exist yet.
 *
 * Releasing players on "injected" is what put someone into a match before the world was there. The
 * server logged it plainly — "Player joined too early or unable to find playerstart!" — and dropped
 * them at hardcoded fallback coordinates on the main island instead of the pre-match spawn island.
 */
// ONLY this line. "Ready to start match!" looks equally good and is NOT: it prints while the join
// beacon is still paused, so releasing on it sent the player at a server that was actively refusing
// connections. This is the one line printed immediately after the beacon is opened.
const READY_MARKERS = ['Players may join now!'];

/** How long after injection to give up waiting for the marker and advertise anyway. Generous: a real
 *  run reaches it in ~13s. Better a late join than a lobby that never opens on an unfamiliar build. */
const READY_FALLBACK_MS = 60 * 1000;

/** Every line the gameserver prints reaches us through /nova/api/logs/ingest. Watch for the marker. */
export function noteServerOutput(message: string): void {
  if (!isHosting() || serverReady || !message) return;
  if (READY_MARKERS.some(m => message.includes(m))) {
    markServerReady('the gameserver reported it is accepting players');
  }
}

/** The launcher calls this once it has injected the Reboot DLL. The process is a server-in-progress
 *  from here — not yet joinable. */
export function markServerInjected(): { ok: boolean; hosting: boolean } {
  if (!isHosting()) return { ok: false, hosting: false };
  if (!injectedAt) {
    injectedAt = Date.now();
    console.log(`[HostRunner] Reboot injected — waiting for the gameserver to open its lobby`);
  }
  return { ok: true, hosting: true };
}

export function markServerReady(why: string): { ok: boolean; hosting: boolean } {
  if (!isHosting()) return { ok: false, hosting: false };
  if (!serverReady) {
    serverReady = true;
    console.log(`[HostRunner] Gameserver is READY — now joinable (${why})`);
    void register();
  }
  return { ok: true, hosting: true };
}

/** Only ever launch the Fortnite client binary. This endpoint takes a path from a local caller, so
 *  it must not become a way to run something arbitrary. */
const ALLOWED_EXE = 'fortniteclient-win64-shipping.exe';

/** Set when NOVA_COORDINATOR points us at a shared coordinator (see the header). */
const COORDINATOR = Config.COORDINATOR_URL;
const AGENT_MODE = !!COORDINATOR;
/** How players whose game runs in a browser tab get into this machine's match. */
const relay = AGENT_MODE ? new RelayHost(COORDINATOR) : null;

export function setHostSpec(next: HostSpec | null): { ok: boolean; error?: string } {
  if (next === null) {
    spec = null;
    specSetAt = 0;
    askAgain();
    // Otherwise the launcher keeps showing the last thing the coordinator said, long after this
    // machine stopped taking part.
    lastVerdict = '';
    return { ok: true };
  }
  const base = path.basename(String(next.exe || '')).toLowerCase();
  if (base !== ALLOWED_EXE) {
    return { ok: false, error: `refusing to host with '${base}' — only ${ALLOWED_EXE} is allowed` };
  }
  if (!Array.isArray(next.args)) return { ok: false, error: 'args must be an array' };
  if (next.inject && !next.hidden) return { ok: false, error: 'only a hidden server can have Cobalt loaded into it' };
  if (next.hidden && !HIDDEN_RUNNER) return { ok: false, error: 'this version can only be hosted from the launcher' };

  if (!spec) specSetAt = Date.now();
  spec = {
    ...next,
    port: Number(next.port) || 7777,
    playlist: (next.playlist || '*').toLowerCase(),
    region: (next.region || '*').toUpperCase(),
  };
  askAgain();
  console.log(
    `[HostRunner] Ready to host on demand (${spec.exe}, port ${spec.port})` +
    (AGENT_MODE ? ` — taking orders from ${COORDINATOR}` : ' — deciding locally')
  );
  return { ok: true };
}

export function isHosting(): boolean {
  return !!child && child.exitCode === null && !child.killed;
}

/**
 * Contract version between the launcher and this agent. BUMP IT whenever the launcher needs
 * behaviour an older agent does not have.
 *
 * The agent outlives the launcher — it keeps running after the window closes — so after an update you
 * get a new launcher talking to an old agent that answers every health check perfectly while missing
 * the thing that was just fixed. Sniffing for individual fields caught that once and then missed it
 * the next time; a number the launcher can compare against does not have that failure mode.
 *
 * 2 = waits for the gameserver's own readiness marker before advertising it as joinable.
 * 3 = asks with a held question (askCoordinator), and serves nova-proxy's fixed answers and locker set.
 *     Also the first one started against the server at its new address: an agent left over from 1.9.7
 *     is still asking the old one, and reusing it would mean never hosting, with nothing to show why.
 * 4 = starts the server in the mode the coordinator names, and restarts an empty one in another.
 * 5 = starts a version that draws where nobody sees it (`hidden`).
 * 6 = loads Cobalt into a version whose folder is left alone (`inject`). An older agent would start it without.
 * 7 = takes players whose game runs in a browser tab (relayHost.ts).
 */
export const AGENT_PROTOCOL = 7;

export function hostStatus() {
  return {
    agentProtocol: AGENT_PROTOCOL,
    configured: !!spec,
    hosting: isHosting(),
    pid: isHosting() ? gamePid : null,
    upSeconds: isHosting() ? Math.round((Date.now() - startedAt) / 1000) : 0,
    lastError,
    /** 'standalone' = decides from its own demand; 'agent' = obeys the coordinator. */
    mode: AGENT_MODE ? 'agent' : 'standalone',
    /** False while the process is still booting to the menu — live, but not yet joinable. */
    ready: serverReady,
    /** The server reached its menu, so Reboot can go in now (see bootedAt). Older launchers ignore it. */
    injectable: isHosting() && bootedAt > 0,
    bootSeconds: isHosting() && bootedAt ? Math.round((bootedAt - startedAt) / 1000) : null,
    coordinator: COORDINATOR || null,
    /** The coordinator's most recent answer, so the launcher can show WHY it is or isn't hosting. */
    verdict: lastVerdict,
  };
}

/** The address OTHER machines must use to reach a server on this box. Loopback only works for the
 *  host's own client, so a tailnet address is what makes a match joinable from anywhere. */
function publicAddress(): string {
  return (spec?.address || '').trim() || '127.0.0.1';
}

/**
 * What the game server is told about the match, as environment variables Reboot reads.
 * The coordinator names a mode; the asset path comes from this build's own list, never from the network.
 */
export function modeEnv(name: string, options: { teams?: unknown; teamEnd?: unknown } = {}): Record<string, string> {
  const m = modeOf(name);
  const env: Record<string, string> = { NOVA_PLAYLIST: '', NOVA_TEAMS: options.teams === true ? '1' : '', NOVA_TEAM_END: options.teamEnd === true ? '1' : '' };
  if (m && !m.blocked) env.NOVA_PLAYLIST = `${m.path}.${m.path.split('/').pop()}`;
  return env;
}

function startServer(as?: { mode?: unknown; options?: any }): void {
  if (!spec || isHosting()) return;
  mode = modeOf(String(as?.mode || ''))?.name || '';
  idle = false;

  try {
    const env = { ...process.env };
    for (const [k, v] of spec.env || []) env[k] = v;
    Object.assign(env, modeEnv(mode, as?.options));

    console.log(`[HostRunner] Demand with no server — starting the gameserver${mode ? ` (${mode})` : ''}...`);
    const [exe, args] = spec.hidden ? [HIDDEN_RUNNER, ['--run-hidden', ...(spec.inject ? ['--with-cobalt'] : []), spec.cwd, spec.exe, ...spec.args]] : [spec.exe, spec.args];
    const proc = child = spawn(exe, args, {
      cwd: spec.cwd,
      env,
      windowsHide: true,
      // Detached so a backend restart doesn't take the running match down with it. We still hold the
      // handle for the normal stop path.
      detached: false,
      // stdout piped for the boot marker (watchBoot); stdin/stderr unused.
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    startedAt = Date.now();
    lastError = null;
    serverReady = false; // a brand new process is a client until the DLL goes in
    injectedAt = 0;
    bootedAt = 0;
    gamePid = spec.hidden ? null : proc.pid ?? null;
    // A busy PC must not starve the match. The hidden runner does this itself (keep_up.rs).
    if (gamePid) try { setPriority(gamePid, constants.priority.PRIORITY_ABOVE_NORMAL); } catch { /* it runs as before */ }
    if (spec.hidden) {
      proc.stdout?.once('data', (chunk) => {
        const pid = Number(/^NOVA_GAME_PID=(\d+)/.exec(String(chunk))?.[1]);
        if (child === proc && pid) gamePid = pid;
      });
    }
    watchBoot(child.stdout);

    // `proc`, not `child`: after a restart in another mode, the OLD process's exit arrives while the new
    // one is starting, and must not clear it.
    proc.on('error', (e) => {
      if (child !== proc) return;
      lastError = String(e?.message || e);
      console.error(`[HostRunner] Failed to start the gameserver: ${lastError}`);
      child = null;
      void deregister();
    });

    proc.on('exit', (code, signal) => {
      console.log(`[HostRunner] Gameserver exited (code=${code} signal=${signal})`);
      if (child !== proc) return;
      child = null;
      serverReady = false;
      injectedAt = 0;
      bootedAt = 0;
      void deregister();
    });

    console.log(`[HostRunner] Gameserver started (pid ${child.pid}) — registering it`);
    void register();
  } catch (e: any) {
    lastError = String(e?.message || e);
    console.error(`[HostRunner] Could not start the gameserver: ${lastError}`);
    child = null;
  }
}

export function stopServer(reason: string): void {
  if (!isHosting()) return;
  console.log(`[HostRunner] Stopping the gameserver (${reason})`);
  leaving = deregister();
  try { child!.kill(); } catch { /* already gone */ }
  child = null;
  bootedAt = 0;
  serverReady = false;
}

// ── Publishing this machine's server ────────────────────────────────────────────────────────────
// Standalone: write straight into our own registry — the game asks THIS backend for an address.
// Agent: POST to the coordinator, which is the only registry anyone else reads. The address must be
// the tailnet one; publishing 127.0.0.1 globally would send every joiner to their own machine.

/**
 * The secret to send the coordinator. NOVA_COORDINATOR_REGISTER_SECRET is what a current launcher
 * passes; NOVA_REGISTER_SECRET is what 1.6.5–1.9.2 passed, kept as a fallback so an agent started
 * either way still signs its registrations.
 */
function coordinatorSecret(): string | undefined {
  return Config.COORDINATOR_REGISTER_SECRET || Config.REGISTER_SECRET || undefined;
}

/** Resolves false when the coordinator did not accept it, so the caller can try again sooner. */
async function register(): Promise<boolean> {
  if (!spec) return true;
  const name = spec.name || 'Nova (auto-host)';
  const status = serverReady ? 'ready' : 'starting';
  if (!AGENT_MODE) {
    registerDynamicServer('127.0.0.1', spec.port, spec.playlist, spec.region, name, status);
    return true;
  }
  try {
    const res = await fetch(`${COORDINATOR}/nova/api/gameserver/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        address: publicAddress(),
        port: spec.port,
        playlist: forBuild(mode || spec.playlist, buildOf(spec.playlist)),
        region: spec.region,
        name,
        status,
        secret: coordinatorSecret(),
        relay: relay?.key,
      }),
      signal: AbortSignal.timeout(8000),
    });
    return res.ok;
  } catch (e: any) {
    console.warn(`[HostRunner] Could not publish this server to the coordinator: ${e?.message || e}`);
    return false;
  }
}

async function deregister(): Promise<void> {
  if (!spec) return;
  if (!AGENT_MODE) {
    unregisterDynamicServer('127.0.0.1', spec.port, spec.playlist);
    return;
  }
  try {
    await fetch(`${COORDINATOR}/nova/api/gameserver/unregister`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // '*' removes every entry for this address:port whatever playlist it went in under. A stale
      // registration is expensive: joiners keep being routed to a server that has gone.
      body: JSON.stringify({
        address: publicAddress(), port: spec.port, playlist: '*',
        secret: coordinatorSecret(),
      }),
      signal: AbortSignal.timeout(8000),
    });
  } catch { /* the coordinator also expires us after 60s of no heartbeat */ }
}

/**
 * WHY THERE IS NO "nobody is waiting, so shut down" TIMER.
 *
 * It is tempting, and it was wrong twice over:
 *
 *  1. A player stops counting as "waiting" the moment they join — the client withdraws its
 *     matchmaking ticket as part of joining, so demand AND occupancy both read zero seconds into a
 *     perfectly healthy match.
 *  2. The server is not even a server yet. It boots as an ordinary Fortnite client and only becomes
 *     one when the Reboot DLL is injected ~45s later. An idle timer measured from spawn expires
 *     while the thing it is judging is still starting up, and kills it just before it works.
 *
 * So the server's life is tied to things that are actually observable: the process exiting (match
 * over, or a crash), the launcher clearing the host config (the player closed their game or the
 * launcher), and a long backstop for a process that has wedged. Nothing else.
 */
const MAX_SERVER_AGE_MS = parseInt(process.env.NOVA_MAX_SERVER_AGE_MS || String(3 * 60 * 60 * 1000), 10);

function overstayed(): boolean {
  return isHosting() && Date.now() - startedAt > MAX_SERVER_AGE_MS;
}

/** Standalone tick — this backend can see the demand itself. */
function tickLocal(): void {
  if (!spec) return;

  if (!isHosting()) {
    // Only act on REAL demand: somebody pressed Play in game and has nothing to join.
    if (getHostDemand(spec.playlist, spec.region).needsHost) startServer();
    return;
  }

  // We are hosting. Keep the registration fresh so the matchmaker keeps routing to us.
  checkReadyFallback();
  void register();
  if (overstayed()) stopServer(`running for over ${Math.round(MAX_SERVER_AGE_MS / 60000)} minutes`);
}

/** Open the lobby anyway if the gameserver never printed a marker we recognise. */
function checkReadyFallback(): void {
  if (serverReady || !injectedAt) return;
  if (Date.now() - injectedAt >= READY_FALLBACK_MS) {
    markServerReady(`no readiness marker after ${Math.round(READY_FALLBACK_MS / 1000)}s — opening anyway`);
  }
}

/**
 * AGENT: ask the coordinator, once, and wait for the answer to CHANGE.
 *
 * The coordinator holds the demand and runs the election. This used to ask every 3s for as long as
 * the game ran. It now sends the last answer it saw and lets the coordinator hold the question open
 * until something differs (matchmaking.routes.ts), so an idle hour is ~150 small requests instead of
 * 1,200, and "start a server" arrives within a second.
 *
 * While hosting the verdict is only status text — nothing is ever stopped on it (see
 * MAX_SERVER_AGE_MS) — so it is refreshed now and then, not held. The heartbeat is separate: beat().
 */
const HOLD_SECONDS = 25;
const HOSTING_ASK_MS = 30_000;
/** The coordinator drops a server after 60s of silence, so this allows two lost heartbeats. */
const HEARTBEAT_MS = 20_000;
let seenKey = '';
let askAt = 0;
let asking: AbortController | null = null;

async function askCoordinator(): Promise<void> {
  const asked = spec;
  if (!asked) return;
  const hosting = isHosting();
  // Tell the coordinator the player is in their lobby once the game has had time to boot. If that is
  // still ahead, hold only until then, so the next question can carry it.
  const lobbyIn = PREWARM_AFTER_MS >= 0 && specSetAt ? specSetAt + PREWARM_AFTER_MS - Date.now() : Infinity;
  const lobby = !hosting && lobbyIn <= 0;
  // While hosting, only an empty server has anything to be told at once ("restart in another mode").
  const wait = hosting && !idle ? 0 : Math.max(1, Math.min(HOLD_SECONDS, lobbyIn > 0 ? Math.ceil(lobbyIn / 1000) : HOLD_SECONDS));

  const url =
    `${COORDINATOR}/nova/api/host/should-i-serve` +
    `?accountId=${encodeURIComponent(asked.accountId || 'anon')}` +
    `&playlist=${encodeURIComponent(asked.playlist)}` +
    `&region=${encodeURIComponent(asked.region)}` +
    `&address=${encodeURIComponent(publicAddress())}` +
    `&port=${asked.port}&wait=${wait}&seen=${encodeURIComponent(seenKey)}&modes=1&relay=1` +
    (hosting ? `&up=${Math.round((Date.now() - startedAt) / 1000)}` : '') +
    (lobby ? '&lobby=1' : '');

  let verdict: any;
  try {
    asking = new AbortController();
    const res = await fetch(url, { signal: AbortSignal.any([asking.signal, AbortSignal.timeout(wait * 1000 + 8000)]) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    verdict = await res.json();
  } catch (e: any) {
    // The coordinator is unreachable. Do NOT act on that: starting a server would be guessing, and
    // stopping one would kill a match in progress over what may be a two-second network blip.
    if (spec === asked) lastVerdict = `coordinator unreachable (${e?.message || e})`;
    askAt = Date.now() + Config.HOST_AGENT_POLL_MS;
    return;
  } finally {
    asking = null;
  }
  if (spec !== asked) return; // the launcher changed its mind while we were waiting

  const line = `${verdict.serve ? 'serve' : 'stand down'} — ${verdict.reason}${verdict.serve && verdict.mode ? ` ${verdict.mode}` : ''} (waiting ${verdict.waiting}, in match ${verdict.occupancy})`;
  if (line !== lastVerdict) {
    console.log(`[HostRunner] Coordinator says: ${line}`);
    lastVerdict = line;
  }

  // A coordinator that sends no `key` answers immediately, so keep the old pace with it. Likewise a
  // "serve" is never held: if this machine fails to start, it must hear it again in a few seconds.
  const held = typeof verdict.key === 'string' && !verdict.serve;
  seenKey = held ? verdict.key : '';
  idle = isHosting() && held && verdict.idle === true;
  askAt = Date.now() + (isHosting() ? (idle ? 0 : HOSTING_ASK_MS) : held ? 0 : Config.HOST_AGENT_POLL_MS);

  if (!isHosting() && verdict.serve) {
    console.log(`[HostRunner] Coordinator elected this machine as host — starting the gameserver`);
    startServer(verdict);
  } else if (isHosting() && verdict.switchMode === true && modeOf(String(verdict.mode))) {
    stopServer(`nobody is in it, and players are waiting for ${verdict.mode}`);
    await leaving; // or the goodbye could land after the new server's hello and remove it
    if (spec === asked) startServer(verdict);
  }
}

/** Drop a question that is being held, because what it asked about just changed. */
function askAgain(): void {
  seenKey = '';
  askAt = 0;
  asking?.abort();
}

let beatStatus = '';
let beatAt = 0;

/** AGENT, hosting: keep the registration alive, and publish a status change at once. */
function beat(): void {
  if (!spec || !isHosting()) { beatStatus = ''; relay?.stop(); return; }
  relay?.start(spec.port);
  checkReadyFallback();
  const status = serverReady ? 'ready' : 'starting';
  if (status !== beatStatus || Date.now() - beatAt >= HEARTBEAT_MS) {
    beatStatus = status;
    beatAt = Date.now();
    // A heartbeat that did not land is retried on the next tick, not in 20s.
    void register().then((ok) => { if (!ok) beatStatus = ''; });
  }
  if (overstayed()) stopServer(`running for over ${Math.round(MAX_SERVER_AGE_MS / 60000)} minutes`);
}

/** Guards against a slow coordinator letting two questions overlap. */
let ticking = false;

const timer = setInterval(() => {
  if (!AGENT_MODE) { tickLocal(); return; }
  beat();
  if (ticking || Date.now() < askAt) return;
  ticking = true;
  void askCoordinator().finally(() => { ticking = false; });
}, AGENT_MODE ? 1000 : 3000);
timer.unref();

/** Called when the backend shuts down, so a match doesn't outlive it as an orphan. */
export function shutdownHostRunner(): void {
  stopServer('backend shutting down');
}

// Actually run it. Without this the gameserver survives a backend restart as an orphan process that
// still holds port 7777, so the next elected host silently fails to bind and nobody can join.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  // index.ts also handles these: it has to finish saving before the process ends, so it does the exiting.
  process.on(sig, () => { shutdownHostRunner(); if (process.listenerCount(sig) === 1) process.exit(0); });
}
process.on('exit', () => { try { child?.kill(); } catch { /* best effort */ } });

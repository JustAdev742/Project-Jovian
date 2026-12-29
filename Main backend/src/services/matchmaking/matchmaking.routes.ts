import { FastifyInstance } from 'fastify';
import { promises as dns } from 'dns';
import { requireAuth } from '../../middleware/auth.middleware';
import { generateUUID } from '../../utils/uuid';
import { Config } from '../../config';
import { setHostSpec, hostStatus, stopServer, markServerInjected } from './hostRunner';
import { lobbyProximityScore, regionLabel } from './regions';
import { classifyRegistration, issuedRegisterSecret, registerGateRefuses } from './registerSecret';
import { refuseOnPublicBackend } from '../nova/diagnostics.routes';
import { verifyToken } from '../auth/token.service';
import { getCurrency } from '../../database';
import { getAthenaLevel } from '../mcp/profiles/athena';
import { SOLO, hostSwitches, modeOf, notePlayed, offeredModes } from '../community/store';
import { identifyVersion } from '../../version/identify';
import { isTab } from '../../middleware/tab';
import { KEY, placeOf, reachable } from '../relay/relay';

// ═══════════════════════════════════════════════════════════════════════════
//  NOVA MATCHMAKING  —  gameserver routing table + P2P host registry
// ───────────────────────────────────────────────────────────────────────────
//  The client can't host a match; a real Fortnite server (Project Reboot game-
//  server DLL) hosts it. This module's job is to hand every player a *reachable
//  gameserver address* for their playlist. Servers come from three sources, in
//  priority order:
//    1. LIVE registrations  — a running host announces itself via
//       POST /nova/api/gameserver/register  (+ heartbeats). This is the global
//       path: the host runs behind a free playit.gg tunnel and registers that
//       public address, so friends anywhere can connect.
//    2. STATIC table        — Config.GAME_SERVERS ("addr:port:playlist,…").
//    3. CONFIG fallback     — Config.GAME_SERVER_IP/PORT (defaults 127.0.0.1:7777),
//       which guarantees single-machine / LAN testing always resolves to *something*.
// ═══════════════════════════════════════════════════════════════════════════

interface GameServerEntry {
  /** A player has been sent to it at least once. Such a server is never restarted in another mode. */
  used?: boolean;
  address: string;              // what the client connects to (IP or tunnel host)
  port: number;
  playlist: string;             // lowercased playlist id, or '*' for any
  region: string;               // region code, or '*' for any
  source: 'static' | 'dynamic'; // static = from config, dynamic = live registration
  name: string;
  players: number;
  maxPlayers: number;
  status: 'ready' | 'starting';
  lastSeen: number;             // ms epoch of last heartbeat/registration
  /** Its agent's key for the relay. A secret between that agent and this server: never listed anywhere. */
  relayKey?: string;
  /** The match runs in somebody's browser tab, next to the game they play it with. Only the relay reaches it, so only
   *  players in tabs can join. It says itself when its bus has left, instead of the clock (see matchInProgress). */
  tab?: boolean;
  closed?: boolean;
}

/** Registered gameservers, keyed by `address:port:playlist`. */
const gameServers = new Map<string, GameServerEntry>();

/** A live (dynamic) server is dropped if it hasn't heartbeat within this window. */
const DYNAMIC_TTL_MS = 60 * 1000;

/**
 * Mint a single-use Tailscale auth key, one per machine that asks.
 *
 * Replaces handing out one static key forever. Keys are created:
 *   • single-use   — each machine gets its own, so there is no shared secret to leak or exhaust
 *   • pre-approved — the device joins without an admin clicking Approve, which is the whole point
 *                    of the launcher doing this silently
 *   • NOT ephemeral — an ephemeral node is removed when it goes offline, which would drop a host
 *                    from the tailnet the moment it closed the launcher
 *   • 90 minutes   — long enough to cover a slow install-and-reboot, short enough that a key
 *                    captured in a log is worthless by the time anyone reads it
 *
 * Accepts either a `tskey-api-…` access token or an OAuth client secret; both are Bearer tokens
 * against the same endpoint. Tailnet "-" means "whichever tailnet owns this token".
 */
async function mintTailnetKey(): Promise<string> {
  const url = `https://api.tailscale.com/api/v2/tailnet/${encodeURIComponent(Config.TS_TAILNET)}/keys`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${Config.TS_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      capabilities: { devices: { create: { reusable: false, ephemeral: false, preauthorized: true, tags: [] } } },
      expirySeconds: 5400,
      description: 'Project Nova launcher (auto-minted)',
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    // Read the body: Tailscale explains refusals properly (bad scope, unknown tailnet, tag policy),
    // and "HTTP 403" on its own sends you looking in the wrong place.
    const detail = await res.text().catch(() => '');
    throw new Error(`Tailscale API ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`);
  }
  const body: any = await res.json();
  const key = body?.key;
  if (typeof key !== 'string' || !key) throw new Error('Tailscale API returned no key');
  return key;
}

/** Every address belonging to a device in OUR tailnet, cached. `null` = we cannot know right now.
 *
 *  WHY THIS EXISTS. The launcher decides it is "on the mesh" by testing whether its own Tailscale
 *  address starts with "100." (tailscale.rs:162). 100.64.0.0/10 is shared CGNAT space and EVERY
 *  tailnet allocates out of it, so that test also passes for a machine signed in to somebody else's
 *  tailnet. Such a machine announces itself here, is scored, gets elected, and registers a
 *  gameserver address that no other player can route to — while its own control traffic keeps
 *  working, because that arrives over the public Funnel rather than the mesh.
 *
 *  Observed 2026-08-15: a candidate announced 4,588 times from 100.88.226.108 (8c/7.6GB) and was
 *  elected 4 times, while `tailscale ping 100.88.226.108` from this box returns "no matching peer"
 *  and `tailscale ping 100.99.211.58` (the other real player) returns a pong in 1ms.
 *
 *  The device list is the authority; a self-reported address is not. */
let tailnetIpCache: { ips: Set<string>; at: number } | null = null;
const TAILNET_IP_CACHE_MS = 60_000;

let warnedNoTailnetVerification = false;

async function tailnetMemberIps(): Promise<Set<string> | null> {
  if (!Config.TS_API_KEY) {
    // Say this ONCE. A log that is silent when the check is switched off reads exactly like a log
    // where every candidate passed, and "the gate did not run" is not "the gate passed".
    if (!warnedNoTailnetVerification) {
      warnedNoTailnetVerification = true;
      console.warn('[Mesh] tailnet membership is NOT being verified (NOVA_TS_API_KEY unset) — candidates are accepted on their self-reported address');
    }
    return null; // not configured — we cannot verify, so we must not judge
  }
  const cached = tailnetIpCache;
  if (cached && Date.now() - cached.at < TAILNET_IP_CACHE_MS) return cached.ips;

  const url = `https://api.tailscale.com/api/v2/tailnet/${encodeURIComponent(Config.TS_TAILNET)}/devices`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${Config.TS_API_KEY}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Tailscale API ${res.status}`);
  const body: any = await res.json();

  const ips = new Set<string>();
  for (const d of body?.devices || []) {
    for (const a of d?.addresses || []) ips.add(String(a).trim());
  }
  // An empty list means the token lost its scope or the tailnet name is wrong — NOT that the tailnet
  // is empty (this very process is a device in it). Treating it as truth would reject every
  // candidate and stop all hosting, so raise instead and let the caller fall back to accepting.
  if (ips.size === 0) throw new Error('device list came back empty');

  tailnetIpCache = { ips, at: Date.now() };
  return ips;
}

function serverKey(address: string, port: number, playlist: string): string {
  return `${address}:${port}:${playlist}`;
}

/** Load the static "addr:port:playlist" routing table from config (once, at startup). */
function loadStaticServers(): void {
  const raw = (Config.GAME_SERVERS || '').trim();
  if (!raw) return;
  for (const part of raw.split(',')) {
    const seg = part.trim();
    if (!seg) continue;
    const bits = seg.split(':');
    const address = (bits[0] || '').trim();
    if (!address) continue;
    const port = parseInt(bits[1] || '7777', 10);
    const playlist = (bits[2] || '*').trim().toLowerCase();
    const key = serverKey(address, port, playlist);
    gameServers.set(key, {
      address, port, playlist, region: '*', source: 'static',
      name: 'Nova (static)', players: 0, maxPlayers: 100, status: 'ready', lastSeen: Date.now(),
    });
    console.log(`[Matchmaking] Static gameserver: ${address}:${port} playlist=${playlist}`);
  }
}
loadStaticServers();

/**
 * Register (or heartbeat) a dynamic gameserver programmatically.
 *
 * The HTTP endpoint is for hosts announcing themselves over the network; this is the same operation
 * for a server THIS backend started itself (see hostRunner), where going out over HTTP to our own
 * port would be pointless indirection.
 */
export function registerDynamicServer(
  address: string, port: number, playlist: string, region: string, name: string,
  status: 'ready' | 'starting' = 'ready',
): void {
  const pl = (playlist || '*').toLowerCase();
  const key = serverKey(address, port, pl);
  const existing = gameServers.get(key);
  gameServers.set(key, {
    address, port, playlist: pl,
    region: (region || '*').toUpperCase(),
    source: 'dynamic',
    name,
    players: existing?.players ?? 0,
    maxPlayers: existing?.maxPlayers ?? 100,
    used: existing?.used,
    status,
    lastSeen: Date.now(),
  });
  if (!existing) {
    console.log(`[Matchmaking] Registered gameserver ${address}:${port} playlist=${pl} status=${status}`);
  }
  // Same rule as the HTTP registration path: a server that is still booting has NOT satisfied the
  // host election, so it must not release the reservation. See the note there.
  if (status === 'ready') clearPendingForServer(pl);
}

/** Remove a dynamic server this backend registered. */
export function unregisterDynamicServer(address: string, port: number, playlist: string): void {
  const key = serverKey(address, port, (playlist || '*').toLowerCase());
  if (gameServers.delete(key)) {
    forgetServer(key);
    console.log(`[Matchmaking] Unregistered gameserver ${address}:${port}`);
  }
}

// ───────────────────────────────────────────────────────────────────────────
//  MODES
//
//  A game server plays one mode, chosen when it starts. So "is there a server for this player" has to
//  mean "for this mode", or someone who picked Blitz is dropped into Solo.
//
//  Everything that is not a hostable 7.40 mode counts as Solo: '*' and unknown names from hosts that
//  predate this (they only ever ran Solo), and any mode nobody offers. With no extra modes on offer
//  that is every server and every player, and matching works exactly as it did before.
// ───────────────────────────────────────────────────────────────────────────

const SOLO_KEY = SOLO.toLowerCase();

/* GAME VERSIONS. A 1.10 player cannot join a 7.40 match, so a match of any other version carries the
 * version in its name: "playlist_defaultsolo@1.10". Everything below compares those names (servers,
 * queues, reservations, sessions), so versions stay apart everywhere modes do. 7.40 carries no version:
 * it is what every host and player without one is, and its matching is exactly what it was. Other
 * versions play Solo only; the list of modes is 7.40's. */
const HOME_BUILD = '7.40';
const BUILD_TAG = /@(\d{1,2}(?:\.\d{1,2}){1,2})$/;
/** The version a name carries; '' means 7.40. */
export const buildOf = (playlist?: string): string => BUILD_TAG.exec(playlist || '')?.[1] ?? '';
const bareMode = (playlist: string): string => playlist.replace(BUILD_TAG, '');
export function forBuild(playlist: string, build?: string): string {
  const named = `${bareMode(playlist)}@${build}`;
  return build && build !== HOME_BUILD && BUILD_TAG.test(named) ? named : bareMode(playlist);
}
/** The version a player's game says it is. One that cannot be read counts as 7.40, as it always did. */
function buildOfRequest(request: { headers: Record<string, unknown> }): string {
  const v = identifyVersion(request.headers, 7);
  return v.confidence === 'UNKNOWN' ? '' : buildOf(forBuild(SOLO, v.id));
}

export function modeKey(playlist?: string): string {
  const build = buildOf(playlist);
  if (build) return forBuild(SOLO_KEY, build);
  const m = modeOf(playlist || '');
  return m && !m.blocked ? m.name.toLowerCase() : SOLO_KEY;
}
const modeName = (key: string): string => modeOf(bareMode(key))?.name ?? SOLO;

/** Agents that can start a server in a chosen mode (they say modes=1), and when each last asked. */
const modeAgents = new Map<string, number>();
const MODE_AGENT_TTL_MS = 90_000;

/** PCs whose launcher asked "should I serve?" lately: what version they have, and whether players in a browser tab can reach them. */
const agentsSeen = new Map<string, { at: number; build: string; relay: boolean }>();
const AGENT_SEEN_MS = 20_000; // they ask every 3 seconds

/** For somebody who cannot host themselves, such as a player on a phone: can a match start right now, and is one open? */
export function hostsFor(build: string, relay: boolean): { ready: number; open: number; joinable: number } {
  const now = Date.now();
  for (const [id, a] of agentsSeen) if (now - a.at > AGENT_SEEN_MS) agentsSeen.delete(id);
  return {
    ready: [...agentsSeen.values()].filter((a) => a.build === build && (a.relay || !relay)).length,
    open: [...gameServers.values()].filter((e) => isLive(e) && buildOf(e.playlist) === build && (!!e.relayKey || !relay)).length,
    // A tab asks this when its player presses Play: join one of these, or run a match of its own?
    joinable: [...gameServers.values()].filter((e) => isJoinable(e) && buildOf(e.playlist) === build && (relay ? reachable(e.relayKey) : !e.tab)).length,
  };
}

/** What this player will really get. A mode nobody can run right now becomes Solo instead of a queue
 *  that can only time out: a menu can be a minute old, and older launchers cannot host other modes. */
function playableMode(playlist: string, now = Date.now()): string {
  const key = modeKey(playlist);
  if (key === SOLO_KEY) return SOLO;
  if (buildOf(key)) return forBuild(SOLO, buildOf(key));
  if (!offeredModes(now).some((m) => m.toLowerCase() === key)) return SOLO;
  const running = [...gameServers.values()].some((e) => isLive(e) && modeKey(e.playlist) === key);
  const canStart = [...modeAgents.values()].some((t) => now - t < MODE_AGENT_TTL_MS);
  if (!running && !canStart) {
    console.log(`[Matchmaking] nobody online can host ${modeName(key)}: playing Solo instead`);
    return SOLO;
  }
  return modeName(key);
}

/** Tickets not yet used to join the queue. The queue is a bare socket that does not say which mode it
 *  is for, except by repeating the ticket it was given. */
const openTickets: { nonce: string; mode: string; at: number }[] = [];
/** Queue session id → mode, so "where do I connect" is answered with a server of that mode. */
const queueModes = new Map<string, string>();
/** What each player last queued for: the mode worth warming up for them. */
const lastMode = new Map<string, string>();

/** The mode a queue socket is for. `header` is the ticket it carries; if it cannot be read, the
 *  oldest unused ticket is the one that has just been acted on. */
export function claimTicket(header: string | undefined, sessionId: string): string {
  const now = Date.now();
  while (openTickets.length && now - openTickets[0].at > 60_000) openTickets.shift();
  const nonce = /nonce\\?"\s*:\s*\\?"([0-9a-f-]{32,36})/i.exec(String(header || ''))?.[1];
  let i = nonce ? openTickets.findIndex((t) => t.nonce === nonce) : -1;
  if (i < 0) i = 0;
  const mode = openTickets.splice(i, 1)[0]?.mode ?? SOLO;
  queueModes.set(sessionId, mode);
  if (queueModes.size > 1000) queueModes.delete(queueModes.keys().next().value as string);
  return mode;
}

/** A server is usable if static, or dynamic and not expired. */
function isLive(e: GameServerEntry): boolean {
  return e.source === 'static' || (Date.now() - e.lastSeen) < DYNAMIC_TTL_MS;
}

// ───────────────────────────────────────────────────────────────────────────
//  JOINABILITY — "is there a server I can actually get into right now?"
//  A server being ALIVE is not the same as being JOINABLE. If it's full, or its match already
//  started, sending another player there means they load in and sit there broken. In that case the
//  right answer is for a new host to spin up a fresh match instead.
// ───────────────────────────────────────────────────────────────────────────

/** serverKey → when a player was first given its address, so when its match effectively began. Not when they pressed Play:
 *  one who drops out in between never arrives, and the match they were meant for would be closed with nobody in it. */
const matchOpenedAt = new Map<string, number>();

/** Start the join window the first time a player is given this server's address. */
function markMatchOpened(e?: GameServerEntry): void {
  if (!e) return;
  const key = serverKey(e.address, e.port, e.playlist);
  if (!matchOpenedAt.has(key)) {
    matchOpenedAt.set(key, Date.now());
    console.log(`[Matchmaking] Match opened on ${e.address}:${e.port} — joinable for ${Math.round(Config.JOIN_WINDOW_MS / 1000)}s`);
  }
}

/* WHO IS IN A MATCH. A server stops taking players a minute after its first one. If that player never got in,
 * or has left, they press Play again and wait for a match that is "already being hosted", by an empty
 * server, for good. So: note who was handed each server's address, and take them off when they ask to
 * queue again, which they can only do from the menu. A server whose last player did that is empty. */
const sentTo = new Map<string, Set<string>>();
const emptied = new Set<string>();

function noteSent(sessionId: string, accountId: string, relay: boolean): void {
  const mode = queueModes.get(sessionId);
  const e = mode && accountId ? resolveGameServer(mode, undefined, false, false, relay).entry : undefined;
  if (!e) return;
  const key = serverKey(e.address, e.port, e.playlist);
  if (!sentTo.has(key)) sentTo.set(key, new Set());
  sentTo.get(key)!.add(accountId);
  emptied.delete(key);
}

function noteBackAtMenu(accountId: string): void {
  for (const [key, who] of sentTo) if (who.delete(accountId) && who.size === 0) emptied.add(key);
}

function forgetServer(key: string): void {
  matchOpenedAt.delete(key);
  sentTo.delete(key);
  emptied.delete(key);
}

/** How many players we've actually routed to this server (sessions are per playlist/region, and a
 *  server serves a playlist/region — so the session player count IS its occupancy). Falls back to
 *  whatever the host self-reported, whichever is higher. */
function occupancyFor(e: GameServerEntry): number {
  let n = 0;
  for (const s of activeSessions.values()) {
    const plOk = modeKey(s.playlistId) === modeKey(e.playlist);
    const rgOk = e.region === '*' || (s.region || '').toUpperCase() === e.region;
    if (plOk && rgOk) n += s.players.length;
  }
  return Math.max(n, e.players || 0);
}

/** Has this server's match been running long enough that new players can no longer join it?
 *  Time-based on purpose: the game server doesn't report "the bus has flown", and a wrong guess
 *  here only costs an extra host, whereas routing someone into a started match strands them. */
function matchInProgress(e: GameServerEntry): boolean {
  const opened = matchOpenedAt.get(serverKey(e.address, e.port, e.playlist));
  return !!opened && (Date.now() - opened) > Config.JOIN_WINDOW_MS;
}

function isJoinable(e: GameServerEntry): boolean {
  if (!isLive(e) || e.status !== 'ready') return false;
  // `|| 100` would be wrong here: a server reporting maxPlayers = 0 is FULL, not unconfigured.
  const max = Number.isFinite(e.maxPlayers) ? e.maxPlayers : 100;
  if (occupancyFor(e) >= max) return false;
  if (e.tab ? e.closed : matchInProgress(e)) return false;
  return true;
}

/** Rank candidates: open slots first, then live/dynamic over static, then freshest. */
function pickBest(list: GameServerEntry[]): GameServerEntry | undefined {
  if (list.length === 0) return undefined;
  return [...list].sort((a, b) => {
    const aOpen = a.players < a.maxPlayers ? 0 : 1;
    const bOpen = b.players < b.maxPlayers ? 0 : 1;
    if (aOpen !== bOpen) return aOpen - bOpen;
    if (a.source !== b.source) return a.source === 'dynamic' ? -1 : 1;
    return b.lastSeen - a.lastSeen;
  })[0];
}

/**
 * Resolve the gameserver a player should be sent to.
 * @param playlist optional playlist id (matched case-insensitively; '*' servers match anything)
 * Always returns a connectable address — never null — falling back to the config server so a
 * fresh single-machine setup still works with zero registration.
 */
function resolveGameServer(
  playlist?: string,
  region?: string,
  requireJoinable = false,
  regionStrict = false,
  relay = false, // the player's game runs in a browser tab: only a host the relay reaches will do
): { address: string; port: number; entry?: GameServerEntry } {
  const pl = (playlist || '').toLowerCase();
  const rg = (region || '').toUpperCase();
  // requireJoinable = "I'm placing a NEW player" → full / already-started servers don't count.
  // Otherwise = "where does this already-placed player connect?" → any live server is fine.
  const want = playlist ? modeKey(playlist) : '';
  const ready = (requireJoinable
    ? [...gameServers.values()].filter(isJoinable)
    : [...gameServers.values()].filter(isLive).filter(e => e.status === 'ready')
  ).filter(e => (want ? modeKey(e.playlist) === want : !buildOf(e.playlist)) && (relay ? reachable(e.relayKey) : !e.tab));

  const regionOk = (e: GameServerEntry) => e.region === '*' || !rg || e.region === rg;
  const byPlaylist = pl ? ready.filter(e => e.playlist === pl && regionOk(e)) : [];
  const anyPlaylist = ready.filter(e => e.playlist === '*' && regionOk(e));

  /* ── THE LAST FALLBACK IGNORES REGION, AND WHO ASKS DECIDES WHETHER THAT IS RIGHT ────────────────
   *
   * Routing an ALREADY-PLACED player must never come back empty, so for them the final fallback
   * takes any ready server at all — a 300ms match beats a dead connect.
   *
   * Asking "do we already have a server for these players?" is the opposite question, and answering
   * it region-blind broke global self-hosting outright: hasLiveGameServer feeds getHostDemand, so a
   * single joinable server ANYWHERE made needsHost false for EVERY region. No second host was ever
   * elected, every distant player was routed across the planet, and the election's 65% proximity
   * weighting never got a say — the demand it reacts to had already been answered.
   *
   * So a strict caller still falls back past the playlist, but only within the region.
   */
  const lastResort = regionStrict ? ready.filter(regionOk) : ready;
  const pick = pickBest(byPlaylist) || pickBest(anyPlaylist) || pickBest(lastResort);
  if (pick) return { address: pick.address, port: pick.port, entry: pick };

  // No registered server → config single-server fallback (localhost by default).
  return { address: Config.GAME_SERVER_IP, port: Config.GAME_SERVER_PORT };
}

/** Purge expired dynamic servers. */
function reapDeadServers(): void {
  for (const [key, e] of gameServers) {
    if (e.source === 'dynamic' && (Date.now() - e.lastSeen) >= DYNAMIC_TTL_MS) {
      gameServers.delete(key);
      // Drop its join window too — otherwise the map grows forever, and if the same
      // address:port hosts again it would be born already "in progress".
      forgetServer(key);
      // And release the host-election reservation this server satisfied. Without this, a host that
      // dies WITHOUT unregistering (crash, power cut, killed process) keeps every other machine
      // answered with 'another-host-pending' for the full HOST_ELECTION_WAIT_MS — 150 seconds during
      // which nobody can be elected and every waiting player times out of matchmaking.
      clearPendingForServer(e.playlist);
      console.log(`[Matchmaking] Dropped stale gameserver ${e.address}:${e.port} (no heartbeat)`);
    }
  }
}
// .unref(): a module-level timer must not keep a process alive merely because this file was
// imported — see the note on the EOS session reaper in eos.routes.ts.
setInterval(reapDeadServers, 30 * 1000).unref?.();

// ───────────────────────────────────────────────────────────────────────────
//  P2P HOST ELECTION
//  The LAUNCHER (not the game) decides host-vs-join at launch by calling
//  GET /nova/api/matchmaking/should-i-host. If no live server exists for a playlist, the first
//  caller is elected host (its launcher spins up the Reboot gameserver + playit + registers).
//  A short-lived "pending host" reservation stops a second launcher from also hosting during the
//  boot window; it clears when a server registers or after HOST_ELECTION_WAIT_MS.
// ───────────────────────────────────────────────────────────────────────────

/** `since` = when the slot was claimed (absolute cap). `lastSeen` = when the holder last asked,
 *  which is what detects a holder that has crashed or been closed. See decideHost. */
interface PendingHost { accountId: string; since: number; lastSeen: number; }
/** How long a reservation survives without its holder polling. The host agent polls every
 *  HOST_AGENT_POLL_MS (3s), so 15s is five missed polls — long enough to ride out a hiccup, short
 *  enough that a crashed host does not strand everyone else in matchmaking. */
const RESERVATION_IDLE_MS = 15_000;
const pendingHosts = new Map<string, PendingHost>(); // key: `${playlist}:${region}`

function playlistKey(playlist: string, region: string): string {
  return `${modeKey(playlist)}:${(region || '').toUpperCase()}`;
}

/** True if a real (registered/static) gameserver is live for this playlist — not just the config
 *  fallback. The MMS handler uses this to gate the Play frame while the host's server boots. */
// ───────────────────────────────────────────────────────────────────────────
//  LIVE MATCHMAKING DEMAND
//
//  "Demand" = players sitting in matchmaking RIGHT NOW, i.e. someone has pressed Play in-game. The
//  MMS websocket is an exact signal for this: it opens when the client enters matchmaking and closes
//  when it leaves, so the count is always the number of players actually waiting.
//
//  This exists so the launcher can start a gameserver in response to a real in-game Play press, and
//  shut it down once nobody is waiting and the host has left — instead of starting one eagerly at
//  launcher-Play time and keeping it alive for the launcher's whole lifetime.
// ───────────────────────────────────────────────────────────────────────────

interface Waiter { since: number; playlist: string; region: string; relay: boolean; }
const waitingPlayers = new Map<number, Waiter>();
let waiterSeq = 0;

/** A client entered matchmaking (MMS websocket opened). Returns a handle for matchmakingEnded(). */
export function matchmakingStarted(playlist?: string, region?: string, relay = false): number {
  const id = ++waiterSeq;
  waitingPlayers.set(id, {
    since: Date.now(),
    playlist: modeKey(playlist),
    region: (region || '').toUpperCase(),
    relay,
  });
  console.log(`[Matchmaking] player entered matchmaking (${waitingPlayers.size} waiting)`);
  return id;
}

/** A client left matchmaking (MMS websocket closed, joined, or timed out). */
export function matchmakingEnded(id: number): void {
  if (waitingPlayers.delete(id)) {
    console.log(`[Matchmaking] player left matchmaking (${waitingPlayers.size} waiting)`);
  }
}

/**
 * A waiter is only ever removed when its websocket closes — so a HALF-OPEN socket (the machine slept,
 * the network dropped, the game crashed without a FIN) leaves one behind forever. That single ghost
 * makes `needsHost` permanently true, which means a host is elected for nobody and the gameserver
 * never reaches its idle path and never shuts down.
 *
 * Nothing legitimately waits longer than the matchmaker's own timeout — it closes the socket at
 * HOST_ELECTION_WAIT_MS — so anything past that plus a generous margin is a leak, not a player.
 */
const WAITER_MAX_AGE_MS = Config.HOST_ELECTION_WAIT_MS + 90 * 1000;

function reapStaleWaiters(): void {
  const now = Date.now();
  for (const [id, w] of waitingPlayers) {
    if (now - w.since > WAITER_MAX_AGE_MS) {
      waitingPlayers.delete(id);
      console.log(`[Matchmaking] Dropped a stale matchmaking waiter (socket never closed; ${waitingPlayers.size} left)`);
    }
  }
}
setInterval(reapStaleWaiters, 30 * 1000).unref?.();

/**
 * What the launcher polls. `needsHost` is the actionable bit: somebody is waiting to play and there
 * is no live server for them, so this machine should start one.
 *
 * `relay`: can the machine that asks take players from a browser tab? One that cannot is not told about them,
 * and for one that can, a match those players cannot reach is no match.
 */
export function getHostDemand(playlist?: string, region?: string, relay = true): {
  waiting: number; needsHost: boolean; oldestWaitMs: number; hasServer: boolean;
} {
  const now = Date.now();
  const waiters = [...waitingPlayers.values()].filter((w) => (relay || !w.relay) && (playlist ? w.playlist === modeKey(playlist) : !buildOf(w.playlist)));
  const oldest = waiters.reduce((acc, w) => Math.min(acc, w.since), now);
  const hasServer = hasLiveGameServer(playlist, region, waiters.some((w) => w.relay));
  return {
    waiting: waiters.length,
    hasServer,
    needsHost: waiters.length > 0 && !hasServer,
    oldestWaitMs: waiters.length ? now - oldest : 0,
  };
}

/** Modes people are queued for with no server to join in this region, longest wait first. */
function unservedModes(region: string, relay: boolean): string[] {
  const oldest = new Map<string, number>();
  for (const w of waitingPlayers.values()) {
    if ((w.relay && !relay) || hasLiveGameServer(w.playlist, region, w.relay)) continue;
    oldest.set(w.playlist, Math.min(w.since, oldest.get(w.playlist) ?? Infinity));
  }
  return [...oldest].sort((a, b) => a[1] - b[1]).map(([m]) => m);
}

/**
 * Is there a live server at this exact address:port, whatever playlist it registered under?
 *
 * Distinct from hasLiveGameServer on purpose: that one asks "can a NEW player join something?", which
 * goes false the moment a match starts. A host asking "am I still the one serving?" must get yes for
 * as long as its process is up — otherwise the coordinator would tell it to stand down mid-match and
 * elect a second host for the players already in it.
 */
function findServerAt(address: string, port: number): GameServerEntry | undefined {
  for (const e of gameServers.values()) {
    if (e.address === address && e.port === port) return e;
  }
  return undefined;
}

export function hasLiveGameServer(playlist?: string, region?: string, relay = false): boolean {
  // Deliberately JOINABLE, not merely live. The MMS handler uses this to decide when to release a
  // waiting player into the match — releasing them into a full or already-started server is exactly
  // the case we're trying to avoid. When this is false, decideHost() elects a new host instead.
  //
  // And deliberately REGION-STRICT: this is the "do we need a host here?" question, so a server on
  // another continent must not answer it. See the fallback note in resolveGameServer. A caller that
  // passes no region is unaffected — regionOk waves everything through when there is nothing to
  // match against, which is exactly what older launchers send.
  return !!resolveGameServer(playlist, region, true, true, relay).entry;
}

// ───────────────────────────────────────────────────────────────────────────
//  TAILSCALE AUTO-MESH — candidate registry + capability-based host selection
//  Every launcher announces itself on login with its Tailscale IP and machine specs. When a match
//  needs a host we pick the BEST-SUITED announced machine rather than simply whoever pressed Play
//  first — and if that better machine never steps up, the grace timer lets the caller host anyway
//  so a match can never stall.
// ───────────────────────────────────────────────────────────────────────────

interface MeshCandidate {
  accountId: string;
  tsIp: string;      // 100.x Tailscale IP — numeric, so the game can always parse it
  cpuCores: number;
  ramGB: number;
  netScore: number;  // 0-100, measured launcher-side
  /** Where this machine is. Drives proximity in the election — see electionScore. Older launchers
   *  don't send it; those candidates score neutrally rather than being excluded. */
  region: string;
  score: number;     // hardware only; the election combines this with proximity
  lastSeen: number;
}

const meshCandidates = new Map<string, MeshCandidate>(); // key: accountId
/** When we first deferred an election for a playlist (so a better machine can take the host role). */
const electionDeferredSince = new Map<string, number>();

/** Weighted capability score. CPU and RAM dominate — they decide whether a Reboot server can
 *  actually hold a lobby — with network quality as a modifier. */
function scoreCandidate(cpuCores: number, ramGB: number, netScore: number): number {
  const cpu = Math.min(Math.max(cpuCores, 0), 16) / 16;
  const ram = Math.min(Math.max(ramGB, 0), 32) / 32;
  const net = Math.min(Math.max(netScore, 0), 100) / 100;
  return Math.round((cpu * 45 + ram * 35 + net * 20) * 100) / 100;
}

/** The regions of everyone currently waiting for this playlist — the people a host has to serve. */
function waitingRegions(playlist: string, region: string): string[] {
  const pl = playlist ? modeKey(playlist) : '';
  const rg = (region || '').toUpperCase();
  return [...waitingPlayers.values()]
    .filter((w) => (!pl || !w.playlist || w.playlist === pl) && (!rg || !w.region || w.region === rg))
    .map((w) => w.region)
    .filter(Boolean);
}

/**
 * What the election actually ranks on: can this machine run a server, AND will it feel good to play on.
 *
 * PROXIMITY DOMINATES, AND THAT IS THE POINT. Hardware decides whether a Reboot server can hold a
 * lobby at all, which is a threshold rather than a gradient — past "enough", more RAM buys nothing a
 * player can feel. Distance is the opposite: it is felt continuously and cannot be compensated for.
 * A mid-range PC two hops away beats a monster on another continent every time, so the weights say
 * so — 65% proximity, 35% hardware.
 *
 * Worked example. A 4-core/8GB machine in-region scores ~0.35×30 + 0.65×100 = 75. A 16-core/32GB
 * machine 250ms away scores ~0.35×95 + 0.65×0 = 33. The local mid-range machine wins decisively,
 * which is the correct answer and the opposite of what the old hardware-only score returned.
 *
 * WHEN EVERYONE IS IN ONE REGION — the normal case today — every candidate gets proximity 100 and
 * this collapses to the old hardware ranking, scaled. Existing single-country setups are unaffected.
 */
export function electionScore(c: MeshCandidate, waiterRegions: string[]): number {
  const prox = lobbyProximityScore(c.region, waiterRegions);
  const base = usefulHardware(c.score) * 0.35 + prox * 0.65;
  return Math.round(base * failurePenalty(c.accountId) * 100) / 100;
}

/* ── A MACHINE THAT KEEPS FAILING TO HOST MUST STOP BEING PICKED ──────────────────────────────────
 *
 * Hardware and proximity describe what a machine SHOULD be able to do. They say nothing about what it
 * has actually managed, and the difference is not academic — it is the failure we kept hitting:
 *
 *   01:59:54  laptop elected (waiting 1)          <- first to queue, nothing else running
 *   02:00:56  laptop's gameserver died on startup
 *   02:02:00  the PC, which was perfectly capable, joins a session with nothing behind it
 *
 * The election is effectively first-come while no server exists: scores only break ties between
 * candidates that are all announcing, so the machine that queues first gets the job even if it has
 * failed the last five times. Then everyone waits on it.
 *
 * So: remember. A machine that wins an election and never delivers a listening server gets its score
 * multiplied down for a while, and the next election prefers someone else.
 *
 * Three properties this deliberately has:
 *
 *   • It NEVER excludes. The penalty is a multiplier, never zero, so a solo player on a flaky machine
 *     still hosts for themselves — they just lose to a healthy peer when there is one. Excluding
 *     outright would turn "slow to host" into "cannot play", which is a worse bug than the one being
 *     fixed.
 *   • It FORGETS. Failures decay after FAILURE_DECAY_MS, so a transient problem — a bad launch, a
 *     reboot mid-election — does not follow a machine around for the rest of the session.
 *   • It is EARNED BACK IMMEDIATELY. One successful hand-off clears the record outright (see
 *     clearPendingForServer). A machine that gets fixed is trusted again on its next success, not
 *     after a timeout.
 */
interface HostFailure { count: number; lastAt: number; }
const hostFailures = new Map<string, HostFailure>();

/** How long a failure counts against a machine. Long enough to matter across a few retries, short
 *  enough that fixing the machine does not mean waiting out a penalty box. */
const FAILURE_DECAY_MS = 10 * 60 * 1000;

/** Cap the count so an all-night failure streak cannot drive the score to effectively zero. */
const MAX_TRACKED_FAILURES = 3;

/** 0.45^n — one failure roughly halves a machine's score, three all but rule it out while a healthy
 *  peer exists. Chosen so a single failure is enough to lose to an otherwise-comparable machine, but
 *  not enough to lose to one that is markedly worse or further away. */
const FAILURE_PENALTY_BASE = 0.45;

function recentFailures(accountId: string): number {
  const f = hostFailures.get(accountId);
  if (!f) return 0;
  if (Date.now() - f.lastAt > FAILURE_DECAY_MS) {
    hostFailures.delete(accountId);
    return 0;
  }
  return Math.min(f.count, MAX_TRACKED_FAILURES);
}

function failurePenalty(accountId: string): number {
  return Math.pow(FAILURE_PENALTY_BASE, recentFailures(accountId));
}

/** Elected, then never produced a listening server. */
function noteHostFailure(accountId: string, why: string): void {
  const prev = hostFailures.get(accountId);
  const fresh = prev && Date.now() - prev.lastAt <= FAILURE_DECAY_MS;
  const count = (fresh ? prev!.count : 0) + 1;
  hostFailures.set(accountId, { count, lastAt: Date.now() });
  console.log(
    `[Mesh] ${accountId} failed to host (${why}) — strike ${count}. ` +
    `Election score x${Math.pow(FAILURE_PENALTY_BASE, Math.min(count, MAX_TRACKED_FAILURES)).toFixed(2)} ` +
    `for the next ${Math.round(FAILURE_DECAY_MS / 60000)} min unless it hosts successfully.`,
  );
}

/** Delivered a live server. Wipe the slate — see the "earned back immediately" note above. */
function noteHostSuccess(accountId: string): void {
  if (hostFailures.delete(accountId)) {
    console.log(`[Mesh] ${accountId} hosted successfully — cleared its failure record.`);
  }
}

/**
 * Hardware SATURATES. Weighting the raw score linearly was wrong, and testing caught it.
 *
 * With a linear weight, a lobby of three Europeans and one Australian elected the AUSTRALIAN host,
 * because its 16-core/32GB machine outscored a European 4-core/8GB box by ~3× on hardware and that
 * swamped the proximity gap. Three players were being given 206ms so one could have a beefier host.
 * That is exactly the failure this whole change exists to prevent.
 *
 * The mistake was treating hardware as a gradient when it is really a threshold: a machine either
 * can carry a 100-player Reboot server or it cannot, and above that line more RAM buys nothing any
 * player can perceive. h/(h+15) encodes that — a modest 4c/8GB machine already reaches ~70, a
 * top-end one ~87. Better hardware still wins between equally-placed candidates, but it can no
 * longer purchase its way past a continent.
 */
function usefulHardware(hwScore: number): number {
  const h = Math.max(0, hwScore);
  return Math.round((100 * h) / (h + 15) * 100) / 100;
}

/* ── COMPARING THE ACTUAL SPECS ───────────────────────────────────────────────────────────────────
 *
 * usefulHardware saturates on purpose, so within one region it barely separates anything: 12c/15.9GB
 * scores 93.86 against 8c/7.6GB's 90.59. Three and a half percent, for a machine with 50% more cores
 * and twice the RAM. That is the right answer when the question is "is this worth 200ms of extra
 * ping" and the wrong answer when both machines are in the same city.
 *
 * So when distance is not the deciding factor, compare what a person would: cores and gigabytes.
 *
 * BOTH must be clearly ahead. Requiring both is what stops a machine with many weak cores and little
 * RAM — or lots of RAM and few cores — from claiming to be "better". A Reboot server needs both, and
 * a split decision means they are close enough that the existing score should decide instead.
 */
const SPEC_MARGIN = 1.2; // 20% clear on cores AND RAM, so near-identical machines don't ping-pong

function clearlyBetterSpecs(a: MeshCandidate, b: MeshCandidate): boolean {
  if (!a.cpuCores || !a.ramGB || !b.cpuCores || !b.ramGB) return false; // older launcher, no specs
  return a.cpuCores >= b.cpuCores * SPEC_MARGIN && a.ramGB >= b.ramGB * SPEC_MARGIN;
}

/** How long to wait for a better-specced machine in the SAME region to claim the host role.
 *
 *  Both machines' agents poll should-i-serve every HOST_AGENT_POLL_MS (3s) whenever their launcher is
 *  open, so two polls is all a same-region hand-off can legitimately need. This is deliberately much
 *  shorter than MESH_ELECTION_GRACE_MS: that one covers a cross-region machine that may still be
 *  starting up, whereas this is pure dead time in matchmaking if the other machine is not there. */
const SPEC_DEFER_GRACE_MS = 6_000;

/** Announced recently enough to believe it is still sitting there ready to host.
 *
 *  Deliberately derived from the TTL rather than a fixed number: a candidate is only reaped at
 *  MESH_CANDIDATE_TTL_MS, so anything inside half of that has certainly re-announced at least once.
 *  A hardcoded threshold risks being tighter than the announce interval, in which case this would
 *  silently never fire and the whole spec comparison would be dead code. */
function isFreshCandidate(c: MeshCandidate): boolean {
  return Date.now() - c.lastSeen < Config.MESH_CANDIDATE_TTL_MS / 2;
}

/** Announced machines that are still within their TTL (expired ones are reaped here). */
function liveCandidates(): MeshCandidate[] {
  const now = Date.now();
  for (const [k, c] of meshCandidates) {
    if (now - c.lastSeen > Config.MESH_CANDIDATE_TTL_MS) meshCandidates.delete(k);
  }
  return [...meshCandidates.values()];
}

/** The Tailscale IP a given account announced (used so a host registers its 100.x address). */
export function meshIpFor(accountId: string): string | null {
  const c = meshCandidates.get(accountId);
  return c && c.tsIp ? c.tsIp : null;
}

/** Decide whether the caller should host or join, reserving a pending-host slot if it hosts.
 *  Capability-aware: if a materially better machine is announced and available, defer briefly so it
 *  can take the host role — but never longer than MESH_ELECTION_GRACE_MS, so a match can't stall. */
function decideHost(
  accountId: string,
  playlist: string,
  region: string,
  relay = false, // this machine can take players from a browser tab
): { host: boolean; reason: string; betterHost?: string; retryMs?: number; score?: number } {
  const forTabs = relay && [...waitingPlayers.values()].some((w) => w.relay && w.playlist === modeKey(playlist));
  if (hasLiveGameServer(playlist, region, forTabs)) return { host: false, reason: 'live-server-exists' };

  const key = playlistKey(playlist, region);
  const pending = pendingHosts.get(key);

  /* A RESERVATION MUST DIE WHEN ITS HOLDER STOPS ASKING.
   *
   * This used to expire only on a fixed 150s timer from the moment it was made. A machine that won
   * the election and then never delivered — crashed on load, was closed, failed to launch — kept the
   * slot locked for the full 150 seconds, and every other player was told "another-host-pending" and
   * sat in matchmaking watching nothing happen. Seen exactly that: one PC pressed Play at 05:47:51
   * and was blocked until 05:50:21 by a laptop that had been crashing all afternoon.
   *
   * The holder polls should-i-serve every 3s while it is genuinely working on it (HOST_AGENT_POLL_MS),
   * so silence is a reliable signal that it is gone. Two conditions now, and either frees the slot:
   *
   *   • IDLE  — no poll from the holder for RESERVATION_IDLE_MS. Catches the crash case in seconds
   *             instead of minutes, which is the whole point.
   *   • TOTAL — the original absolute cap, kept so a machine that keeps polling forever while stuck
   *             "booting" cannot hold the slot indefinitely.
   */
  const now = Date.now();
  const idleFor = pending ? now - (pending.lastSeen ?? pending.since) : 0;
  const expired = !!pending && (
    idleFor > RESERVATION_IDLE_MS ||
    (now - pending.since) > Config.HOST_ELECTION_WAIT_MS
  );

  if (pending && expired && pending.accountId !== accountId) {
    console.log(
      `[Mesh] Releasing stale host reservation for ${key} held by ${pending.accountId} ` +
      `(idle ${Math.round(idleFor / 1000)}s) — it never delivered a server.`,
    );
    // This is the signal. The machine won the election and did not produce a listening server, which
    // is exactly what "should not have been picked" looks like from here — regardless of WHY it
    // failed (crashed, closed, too slow, never travelled). Count it against the next election.
    noteHostFailure(pending.accountId, `no server after ${Math.round(idleFor / 1000)}s idle`);
    pendingHosts.delete(key);
  }

  // Someone else is genuinely bringing a server up for this playlist.
  if (pending && !expired && pending.accountId !== accountId) {
    return { host: false, reason: 'another-host-pending' };
  }

  // The holder is still asking — keep its claim alive.
  if (pending && pending.accountId === accountId) {
    pending.lastSeen = now;
  }

  // Belt and braces: a server that has REGISTERED but is still booting is also "someone bringing a
  // server up", even if its reservation has since expired. Without this, a host that takes longer
  // than HOST_ELECTION_WAIT_MS to reach the lobby loses its claim and a second machine is elected
  // on top of it — the same double-host, just via a slower route.
  // Same playlist/region semantics resolveGameServer uses: '*' matches anything.
  const pl = modeKey(playlist);
  const rg = (region || '').toUpperCase();
  const booting = [...gameServers.values()].some(
    (e) =>
      isLive(e) &&
      e.status === 'starting' &&
      (forTabs ? !!e.relayKey : !e.tab) &&
      modeKey(e.playlist) === pl &&
      (e.region === '*' || !rg || e.region === rg),
  );
  if (booting) {
    return { host: false, reason: 'another-host-pending' };
  }

  // Selection among announced mesh machines — capability AND proximity, see electionScore.
  const candidates = liveCandidates();
  const waiters = waitingRegions(playlist, region);
  const me = candidates.find(c => c.accountId === accountId);
  const scored = candidates.map(c => ({ c, s: electionScore(c, waiters) }));
  const bestEntry = scored.reduce<{ c: MeshCandidate; s: number } | null>(
    (b, e) => (!b || e.s > b.s ? e : b), null);
  const best = bestEntry?.c ?? null;
  const myScore = me ? electionScore(me, waiters) : undefined;

  /* ── RAW SPECS DECIDE WHEN DISTANCE DOES NOT ────────────────────────────────────────────────────
   *
   * The composite score deliberately saturates hardware (see usefulHardware) so a beefy machine
   * cannot buy its way past a continent. Correct across regions — and useless within one, which is
   * the only case we actually have. Real announced numbers:
   *
   *     pc      12 cores / 15.9GB -> hw 70.54 -> score 93.86
   *     laptop   8 cores /  7.6GB -> hw 40.81 -> score 90.59
   *
   * The PC has 50% more cores and more than double the RAM, and comes out 3.6% ahead — under the
   * 1.15 margin below. So the laptop, which could not host at all, won every election simply by
   * asking first.
   *
   * When proximity does not separate two machines, compare the numbers a person would compare:
   * cores and RAM. If one is clearly ahead on BOTH, it hosts.
   */
  const specBetter = (best && me && best.accountId !== accountId
    && clearlyBetterSpecs(best, me)
    && lobbyProximityScore(best.region, waiters) >= lobbyProximityScore(me.region, waiters)
    && recentFailures(best.accountId) === 0
    && isFreshCandidate(best)) ? best : null;

  const scoreBetter = !!(best && me && myScore !== undefined && bestEntry
    && best.accountId !== accountId && bestEntry.s > myScore * 1.15);

  if (best && me && myScore !== undefined && bestEntry && (specBetter || scoreBetter)) {
    const since = electionDeferredSince.get(key) ?? Date.now();
    electionDeferredSince.set(key, since);

    /* AND KEEP IT FAST. The grace is how long we stall hoping the better machine steps up, so it is
     * pure added wait whenever it does not. A spec-based hand-off is between two machines that are
     * both sitting in the launcher polling every HOST_AGENT_POLL_MS (3s), so one or two polls is all
     * it should ever need — not the 20s the cross-region case allows for. If the better machine has
     * not claimed it by then it is not coming, and waiting longer just makes matchmaking slower for
     * no gain. */
    const graceMs = specBetter ? SPEC_DEFER_GRACE_MS : Config.MESH_ELECTION_GRACE_MS;

    if (Date.now() - since < graceMs) {
      console.log(
        specBetter
          ? `[Mesh] Deferring to ${best.accountId} on specs — ` +
            `${best.cpuCores}c/${best.ramGB}GB vs mine ${me.cpuCores}c/${me.ramGB}GB ` +
            `(same region, up to ${Math.round(graceMs / 1000)}s)`
          : `[Mesh] Deferring to ${best.accountId} (${regionLabel(best.region)}) — ` +
            `score ${bestEntry.s} vs ${myScore} for ${waiters.length} waiter(s)`,
      );
      return { host: false, reason: 'better-host-available', betterHost: best.accountId, retryMs: 2000, score: myScore };
    }
    // Grace elapsed and the better machine never stepped up — host here rather than stall.
    console.log(
      `[Mesh] ${best.accountId} did not claim the host role in ${Math.round(graceMs / 1000)}s — ` +
      `hosting on ${accountId} instead.`,
    );
  }

  electionDeferredSince.delete(key);
  // Preserve `since` when the SAME machine re-reserves. The holder polls every 3s, so overwriting it
  // each time would push the absolute cap forward forever and it would never fire — the very thing it
  // exists to prevent. Only `lastSeen` moves on a re-poll.
  const prev = pendingHosts.get(key);
  pendingHosts.set(key, {
    accountId,
    since: prev && prev.accountId === accountId ? prev.since : Date.now(),
    lastSeen: Date.now(),
  });
  return { host: true, reason: 'elected', score: myScore };
}

/** Clear pending-host reservations satisfied by a newly-registered server.
 *
 * Only called with a READY server (both callers gate on status === 'ready'), so reaching here means
 * the reservation holder actually delivered — the one unambiguous success signal available. Credit it
 * before dropping the reservation, or a machine could never work off a strike. */
function clearPendingForServer(playlist: string): void {
  const pl = modeKey(playlist);
  for (const [k, p] of pendingHosts) {
    if (k.startsWith(pl + ':')) {
      noteHostSuccess(p.accountId);
      pendingHosts.delete(k);
    }
  }
}

// ───────────────────────────────────────────────────────────────────────────
//  Lightweight session tracking (for the admin list / player counts). The
//  address the client actually uses is always resolved live from the registry.
// ───────────────────────────────────────────────────────────────────────────

interface GameSession {
  sessionId: string;
  playlistId: string;
  region: string;
  players: string[];
  createdAt: Date;
}

const activeSessions = new Map<string, GameSession>();
const playerSessionMap = new Map<string, string>();

/** Version → its client's build id (bucketId[0]); echoed back so the client accepts the session. */
const buildUniqueIds = new Map<string, string>();
/** What a version's client sends there, seen in its own log. The map above is empty after this server
 *  restarts, and a player already in the queue then turned their match down ("invalid build id … != 0"). */
const KNOWN_BUILD_IDS: Record<string, string> = { '1.10': '2078489595' };

/** From 5.x on that number is the changelist, which every request of the client names (7.40 sends 5046157). */
function changelistId(headers: Record<string, unknown>): string {
  const v = identifyVersion(headers, 7);
  return v.confidence !== 'UNKNOWN' && Number(v.major) >= 5 && v.changelist ? String(v.changelist) : '0';
}

/**
 * Chapter 1-era clients can put a NUMERIC playlist id in the bucketId instead of a name — 7.40 is
 * in that band. Left unmapped, a ticket for "2" never matches a gameserver registered as
 * "Playlist_DefaultSolo", so the player sits on the matchmaking screen while a perfectly good
 * server is sitting idle. Names are passed through untouched.
 */
const NUMERIC_PLAYLISTS: Record<string, string> = {
  '2': 'Playlist_DefaultSolo',
  '10': 'Playlist_DefaultDuo',
  '9': 'Playlist_DefaultSquad',
  '11': 'Playlist_Fill_Squads',
  '50': 'Playlist_50v50',
};

function normalisePlaylist(playlist: string): string {
  return NUMERIC_PLAYLISTS[playlist.trim()] || playlist;
}

function findSessionForPlaylist(playlistId: string, region: string): GameSession | undefined {
  for (const [, s] of activeSessions) {
    if (s.playlistId === playlistId && s.region === region) return s;
  }
  return undefined;
}

function cleanupStaleSessions(): void {
  const now = Date.now();
  for (const [id, s] of activeSessions) {
    if (now - s.createdAt.getTime() > 30 * 60 * 1000) {
      for (const p of s.players) playerSessionMap.delete(p);
      activeSessions.delete(id);
    }
  }
}
setInterval(cleanupStaleSessions, 5 * 60 * 1000).unref?.();

export async function matchmakingRoutes(fastify: FastifyInstance): Promise<void> {

  // ═══════════════════════════════════════════════
  //  MATCHMAKING TICKET (queue entry point)
  // ═══════════════════════════════════════════════

  fastify.get('/fortnite/api/matchmaking/session/findPlayer/:accountId', async (_req, reply) => {
    return reply.send([]);
  });

  /**
   * GET /fortnite/api/game/v2/matchmakingservice/ticket/player/:accountId
   * The player asks for a matchmaking ticket. We resolve the gameserver for their
   * playlist and hand back the MMS websocket URL; the MMS state machine then walks
   * the client Connecting → … → Play, after which it fetches session info below.
   */
  fastify.get('/fortnite/api/game/v2/matchmakingservice/ticket/player/:accountId', {
    preHandler: requireAuth,
  }, async (request, reply) => {
    const accountId = (request as any).accountId;
    const displayName = (request as any).displayName || 'NovaPlayer';
    const query = request.query as Record<string, string>;
    const bucketParts = (query['bucketId'] || '').split(':');
    const region = bucketParts[2] || query['player.option.preferredRegion'] || 'NAE';
    const build = buildOfRequest(request);
    const playlistId = playableMode(forBuild(normalisePlaylist(bucketParts[3] || query.playlistId || SOLO), build));
    const nonce = generateUUID();
    noteBackAtMenu(accountId);
    openTickets.push({ nonce, mode: playlistId, at: Date.now() });
    if (openTickets.length > 500) openTickets.shift();
    lastMode.set(accountId, playlistId);
    if (lastMode.size > 2000) lastMode.delete(lastMode.keys().next().value as string);
    // Who has played, for votes and events. It must never be the reason someone cannot play.
    try { notePlayed(accountId, bareMode(playlistId)); } catch (e: any) { console.warn(`[Community] could not note a queue: ${e?.message || e}`); }
    // Remember the client's build id (bucketId[0]); a missing/mismatched buildUniqueId
    // in the session response makes the client discard the session before connecting.
    if (bucketParts[0]) buildUniqueIds.set(build, bucketParts[0]);

    // Drop the player from any previous session.
    const prev = playerSessionMap.get(accountId);
    if (prev) {
      const s = activeSessions.get(prev);
      if (s) {
        s.players = s.players.filter(p => p !== accountId);
        if (s.players.length === 0) activeSessions.delete(prev);
      }
      playerSessionMap.delete(accountId);
    }

    // Resolve which gameserver this player will be sent to.
    const gs = resolveGameServer(playlistId, region, false, false, isTab(request.headers));

    // Track the session (grouped by playlist/region) for the admin list & counts.
    let session = findSessionForPlaylist(playlistId, region);
    if (!session) {
      session = {
        sessionId: `nova-session-${generateUUID()}`,
        playlistId, region, players: [], createdAt: new Date(),
      };
      activeSessions.set(session.sessionId, session);
    }
    if (!session.players.includes(accountId)) session.players.push(accountId);
    playerSessionMap.set(accountId, session.sessionId);

    if (gs.entry) gs.entry.used = true;

    console.log(`[Matchmaking] ${displayName} → ${gs.address}:${gs.port} (${playlistId}/${region}) via ${gs.entry ? gs.entry.source : 'config-fallback'}`);

    return reply.send({
      serviceUrl: Config.MMS_URL,
      ticketType: 'mms-player',
      payload: JSON.stringify({
        playerId: accountId,
        partyPlayerIds: [accountId],
        bucketId: query['bucketId'] || '',
        attributes: { 'player.option.partyId': generateUUID() },
        expiresAt: new Date(Date.now() + 60 * 1000).toISOString(),
        nonce,
        sessionId: session.sessionId,
        serverAddress: gs.address,
        serverPort: gs.port,
        playlistId: bareMode(playlistId),
        region,
      }),
      signature: generateUUID(),
    });
  });

  // ═══════════════════════════════════════════════
  //  SESSION INFO
  // ═══════════════════════════════════════════════

  // The client hits this to obtain the session JOIN KEY (not the server address);
  // it expects exactly { accountId, sessionId, key }.
  fastify.get('/fortnite/api/game/v2/matchmaking/account/:accountId/session/:sessionId', async (request, reply) => {
    const { accountId, sessionId } = request.params as { accountId: string; sessionId: string };
    noteSent(sessionId, accountId, isTab(request.headers)); // asked just before connecting
    return reply.send({ accountId, sessionId, key: 'none' });
  });

  // The client fetches the actual server address + settings here. The sessionId is
  // minted by the MMS handler, so it usually isn't in activeSessions — we resolve the
  // gameserver live from the registry regardless.
  fastify.get('/fortnite/api/matchmaking/session/:sessionId', async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };
    const s = activeSessions.get(sessionId);
    return reply.send(buildSessionResponse(sessionId, s, buildOfRequest(request), changelistId(request.headers), isTab(request.headers)));
  });

  fastify.post('/fortnite/api/matchmaking/session/:sessionId/join', async (_req, reply) => {
    return reply.status(204).send();
  });

  // ═══════════════════════════════════════════════
  //  GAMESERVER REGISTRY  (the P2P host announces itself here)
  // ═══════════════════════════════════════════════

  /**
   * POST /nova/api/gameserver/register
   * A running gameserver (or the launcher's host helper) announces a connectable
   * address. For LOCAL: { address:"127.0.0.1", port:7777 }. For GLOBAL via playit.gg:
   * { address:"your-tunnel.playit.gg", port:45678 }. Call again periodically to
   * heartbeat (or it expires after 60s). playlist defaults to '*' (serves everything).
   */
  fastify.post('/nova/api/gameserver/register', async (request, reply) => {
    const b = (request.body || {}) as any;
    // Enforced only when NOVA_REGISTER_SECRET is set — unchanged. `auth` is recorded either way:
    // it is the evidence step two of `gameserver-register-unauthenticated` waits on.
    const auth = classifyRegistration(b.secret);
    if (registerGateRefuses(b.secret)) {
      return reply.status(403).send({ error: 'invalid or missing registration secret' });
    }
    const port = parseInt(String(b.port ?? 7777), 10);
    const relayKey = KEY.test(String(b.relay || '')) ? String(b.relay) : undefined;
    // A match in a browser tab has no address of its own. It goes by the one the relay gives it, so its connection to
    // the relay comes first: without one nobody could reach it.
    const tab = b.tab === true;
    if (tab && !reachable(relayKey)) return reply.status(409).send({ error: 'connect to the relay first' });
    let address = tab ? placeOf(relayKey!, port).address : String(b.address || '').trim();
    if (!address) return reply.status(400).send({ error: 'address required' });
    // Fortnite parses serverAddress as a NUMERIC IP — it won't resolve/parse a hostname (e.g. a
    // playit *.ply.gg address → "Failed to parse ip address" / FindSessionFailure). Resolve
    // hostnames to an IPv4 here so the client always gets an IP it can connect to (this also
    // sidesteps any client-side DNS blocking).
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(address) && !address.includes(':')) {
      try {
        const ips = await dns.resolve4(address);
        if (ips && ips[0]) { console.log(`[Matchmaking] Resolved host ${address} → ${ips[0]}`); address = ips[0]; }
      } catch (e: any) {
        console.warn(`[Matchmaking] Could not resolve ${address}: ${e?.message}`);
      }
    }
    const playlist = String(b.playlist || '*').trim().toLowerCase();
    const region = String(b.region || '*').trim().toUpperCase();
    const key = serverKey(address, port, playlist);
    const existing = gameServers.get(key);
    const entry: GameServerEntry = {
      address, port, playlist, region,
      source: 'dynamic',
      name: String(b.name || existing?.name || 'Nova host'),
      players: Number.isFinite(+b.players) ? +b.players : (existing?.players || 0),
      maxPlayers: Number.isFinite(+b.maxPlayers) ? +b.maxPlayers : (existing?.maxPlayers || 100),
      used: existing?.used,
      status: b.status === 'starting' ? 'starting' : 'ready',
      lastSeen: Date.now(),
      relayKey,
      tab: tab || undefined,
      closed: (tab && b.closed === true) || undefined,
    };
    gameServers.set(key, entry);
    // Only a READY server releases the host reservation.
    //
    // This used to clear on any registration, including `starting`. That opened a window nobody
    // was guarding: the reservation was gone, but joinability requires status 'ready', and a
    // Fortnite server takes 60-90 seconds to get there. Any second machine polling in between saw
    // "someone is waiting, no joinable server, nobody reserved" and was elected too — so one
    // waiting player produced two servers, and the second machine started hosting the moment its
    // launcher opened, before its own player had finished loading.
    if (entry.status === 'ready') clearPendingForServer(playlist);
    if (!existing) console.log(`[Matchmaking] Gameserver registered: ${address}:${port} playlist=${playlist} region=${region} status=${entry.status} auth=${auth}`);
    return reply.send({ success: true, key, ttlMs: DYNAMIC_TTL_MS });
  });

  /** POST /nova/api/gameserver/unregister  { address, port, playlist? } */
  fastify.post('/nova/api/gameserver/unregister', async (request, reply) => {
    const b = (request.body || {}) as any;
    if (registerGateRefuses(b.secret)) {
      return reply.status(403).send({ error: 'invalid or missing registration secret' });
    }
    const port = parseInt(String(b.port ?? 7777), 10);
    const address = b.tab === true && KEY.test(String(b.relay || '')) ? placeOf(String(b.relay), port).address : String(b.address || '').trim();
    const playlist = String(b.playlist || '*').trim().toLowerCase();

    // "*" means "this machine is no longer hosting ANYTHING" — remove every entry for that
    // address:port whatever playlist it registered under. A leaving host does not know (and should
    // not have to remember) which playlist keys it created, and a failed unregister is expensive:
    // the dead server lingers in the registry and should-i-host keeps routing players to it until
    // the 60s TTL expires, so they sit on the matchmaking screen and time out.
    let removed = 0;
    const affectedPlaylists: string[] = [];
    if (playlist === '*') {
      for (const [key, entry] of [...gameServers.entries()]) {
        if (entry.address === address && entry.port === port) {
          gameServers.delete(key);
          forgetServer(key);
          affectedPlaylists.push(entry.playlist);
          removed++;
        }
      }
    } else {
      const key = serverKey(address, port, playlist);
      if (gameServers.delete(key)) {
        forgetServer(key);
        affectedPlaylists.push(playlist);
        removed++;
      }
    }

    // Also drop any pending-host reservation for those playlists, so the next player to press Play
    // is elected immediately instead of waiting on a host that has gone.
    for (const pl of affectedPlaylists) clearPendingForServer(pl);

    if (removed > 0) {
      console.log(`[Matchmaker] Unregistered ${address}:${port} (${removed} entr${removed === 1 ? 'y' : 'ies'})`);
    }
    return reply.send({ success: removed > 0, removed });
  });

  /** GET /nova/api/gameservers  — list the routing table (for the launcher/admin UI). */
  fastify.get('/nova/api/gameservers', async (_request, reply) => {
    const servers = [...gameServers.values()]
      .filter(isLive)
      .map(e => ({
        address: e.address, port: e.port, playlist: e.playlist, region: e.region,
        source: e.source, name: e.name, players: e.players, maxPlayers: e.maxPlayers, relay: reachable(e.relayKey),
        status: e.status, ageSec: Math.round((Date.now() - e.lastSeen) / 1000),
      }));
    const active = resolveGameServer();
    return reply.send({ servers, count: servers.length, resolvedDefault: active });
  });

  /**
   * GET /nova/api/matchmaking/should-i-host?accountId=&playlist=&region=
   * The LAUNCHER calls this at launch to decide whether to spin up the Reboot gameserver (host)
   * or just launch the player's client (join). Reserves a pending-host slot on election.
   */
  /**
   * GET /nova/api/matchmaking/host-demand?playlist=&region=
   * Live count of players sitting in matchmaking, and whether one of them needs a server started.
   * The launcher polls this so hosting follows the in-game Play press.
   */
  /**
   * POST /nova/api/host/config
   * The launcher hands over the exact command for a headless server on this machine, and the
   * backend takes over the server's lifecycle from there: started when the in-game Play press
   * creates demand and there is nothing to join, stopped when nobody is matchmaking any more.
   * Body: { exe, cwd, args[], env?[], port?, playlist?, region?, address? }  — send null to clear.
   */
  fastify.post('/nova/api/host/config', async (request, reply) => {
    // Host-agent controls are for the launcher on THIS machine (it calls its agent on :3552). On the
    // coordinator they were open to the internet: host/config sets the command a host spawns.
    if (refuseOnPublicBackend(request, reply)) return reply;
    const body = request.body as any;
    if (body === null || body?.clear === true) {
      // Stop BEFORE clearing. The spec holds the address and port this machine published, so
      // clearing it first left the shutdown path with nothing to unregister — the server was killed
      // but stayed advertised on the coordinator until its 60s heartbeat TTL expired, and every
      // player who matchmade in that window was routed to an address with nothing behind it.
      stopServer('launcher cleared the host config');
      setHostSpec(null);
      return reply.send({ ok: true, cleared: true });
    }
    const res = setHostSpec(body);
    if (!res.ok) return reply.status(400).send({ ok: false, error: res.error });
    return reply.send({ ok: true, ...hostStatus() });
  });

  /** GET /nova/api/host/status — is this machine hosting, and since when. */
  fastify.get('/nova/api/host/status', async (request, reply) => {
    if (refuseOnPublicBackend(request, reply)) return reply;
    return reply.send(hostStatus());
  });

  /**
   * POST /nova/api/host/ready
   * The launcher has injected the Reboot DLL. That does NOT make the process joinable — it has to
   * scan signatures, set the playlist and call InitListen first, which takes another ~13 seconds. The
   * server is advertised as 'starting' until it says so itself in its own output (see READY_MARKERS
   * in hostRunner); treating injection as readiness dropped players into a world that did not exist
   * yet, at hardcoded fallback coordinates on the main island.
   */
  fastify.post('/nova/api/host/ready', async (request, reply) => {
    if (refuseOnPublicBackend(request, reply)) return reply;
    return reply.send(markServerInjected());
  });

  fastify.get('/nova/api/matchmaking/host-demand', async (request, reply) => {
    const q = request.query as Record<string, string>;
    return reply.send(getHostDemand(q.playlist, q.region));
  });

  fastify.get('/nova/api/matchmaking/should-i-host', async (request, reply) => {
    const q = request.query as Record<string, string>;
    const accountId = q.accountId || q.account || 'anon';
    const playlist = q.playlist || 'Playlist_DefaultSolo';
    const region = q.region || 'NAE';
    const gs = resolveGameServer(playlist, region);

    if (!Config.HOST_ELECTION) {
      // Host-election off → launcher should not auto-host; use whatever server is configured/live.
      return reply.send({ host: false, reason: 'host-election-disabled', playlist, region, server: `${gs.address}:${gs.port}` });
    }

    const decision = decideHost(accountId, playlist, region);
    return reply.send({
      ...decision,
      playlist, region,
      server: gs.entry ? `${gs.address}:${gs.port}` : null,
      waitMs: Config.HOST_ELECTION_WAIT_MS,
      tsIp: meshIpFor(accountId), // the address this machine should register if it hosts
    });
  });

  /**
   * GET /nova/api/host/should-i-serve?accountId=&playlist=&region=&address=&port=
   *
   * The single question a HOST AGENT asks the coordinator, on a loop: "should this machine be
   * running a gameserver right now?" It is the join between two things that used to be answered in
   * different places — live demand (who has pressed Play) and the host election (whose machine
   * should carry it) — which is why hosting could not work globally: the machine that could run a
   * server decided from its own local view, and the coordinator that had the full picture had no way
   * to act on it, being a Linux box that cannot run Fortnite.
   *
   * `address`/`port` are how the caller identifies the server it already has up. Without them a host
   * mid-match reads as "some other machine is serving", and the coordinator would answer stand-down
   * to the very machine holding the match together.
   */
  /** Last [Serve] line logged per account, so only changes are logged (see below). Bounded. */
  const lastServeLog = new Map<string, string>();
  const serveVerdict = (q: Record<string, string>): any => {
    const accountId = q.accountId || q.account || 'anon';
    const region = q.region || 'NAE';
    const address = (q.address || '').trim();
    const port = parseInt(q.port || '7777', 10);
    // An agent that says modes=1 can start a server in any mode; an older one only in Solo, so it is
    // only ever told about people waiting for Solo.
    const anyMode = q.modes === '1';
    const relay = q.relay === '1'; // likewise for players in a browser tab
    if (anyMode) {
      modeAgents.set(accountId, Date.now());
      for (const [id, t] of modeAgents) if (Date.now() - t > MODE_AGENT_TTL_MS) modeAgents.delete(id);
    }

    const mineEntry = address ? findServerAt(address, port) : undefined;
    // Which mode this answer is about: the one being served, else the one waited for longest.
    // It can only run the version it has, which it names in `playlist`.
    const build = buildOf(q.playlist);
    if (accountId !== 'anon') agentsSeen.set(accountId, { at: Date.now(), build, relay });
    const targets = unservedModes(region, relay).filter((m) => buildOf(m) === build && (build || anyMode || m === SOLO_KEY));
    const last = lastMode.get(accountId);
    const warm = build ? forBuild(SOLO_KEY, build) : anyMode ? modeKey(playableMode(last && !buildOf(last) ? last : SOLO)) : SOLO_KEY;
    let playlist = mineEntry ? modeKey(mineEntry.playlist) : targets[0] ?? warm;
    const demand = getHostDemand(playlist, region, relay);
    const mine = !!mineEntry && isLive(mineEntry);
    const occupancy = mineEntry ? occupancyFor(mineEntry) : 0;
    // A settings read must never be the reason a match cannot be hosted.
    let options = { teams: false, teamEnd: false };
    try { options = hostSwitches(); } catch { /* everything unproven stays off */ }
    const about = (mode: string) => ({ playlist: modeName(mode), mode: modeName(mode), options });
    const base = { waiting: demand.waiting, hasServer: demand.hasServer, occupancy, mine, region, ...about(playlist) };

    if (!Config.HOST_ELECTION) {
      return ({ ...base, serve: false, reason: 'host-election-disabled' });
    }

    // Already serving. Keep going while anyone is waiting OR anyone is in the match.
    //
    // This DOES go false for a few seconds while a player loads in: their matchmaking ticket is gone
    // (waiting 0) but their session isn't counted yet (occupancy 0). That is a known blind spot and it
    // is deliberately harmless — the host agent NEVER stops a server on this verdict. Once hosting, it
    // only re-registers and checks MAX_SERVER_AGE_MS; see the comment in hostRunner.tickAgent(). The
    // verdict here feeds the launcher's status text and nothing else.
    //
    // An earlier note claimed the agent "applies its own grace period on top". It does not, and there
    // is nothing to grace. Do NOT add a stop-on-stand-down here or in the agent to "make this matter":
    // it would kill a live server out from under a player who is mid-join, which is exactly the bug we
    // spent a session chasing before the crash log proved the shutdown was never ours.
    if (mine) {
      const stillNeeded = demand.waiting > 0 || occupancy > 0;
      /* WRONG MODE, NOBODY IN IT. A server warmed up for Solo cannot take the player who then picks
       * Blitz, and this PC cannot run two. So a server that no player has EVER been sent to, and that
       * nobody is waiting for, may be restarted in the mode someone is waiting for.
       *
       * Getting this wrong ends a match with people in it, so both halves must be certain: `used` is
       * set before the first player connects, and it only counts if this coordinator has been running
       * for longer than that server (`up`, its age). After a restart here we would not remember. */
      const seenAllItsLife = q.up !== undefined && Number(q.up) >= 0 && Number(q.up) + 5 < process.uptime();
      const idle = anyMode && !stillNeeded && !mineEntry!.used && seenAllItsLife;
      if (idle) {
        for (const other of targets) {
          if (other === playlist || !decideHost(accountId, other, region, relay).host) continue;
          console.log(`[Serve] ${accountId.slice(0, 8)} -> restart its empty ${modeName(playlist)} server as ${modeName(other)}`);
          return ({ ...base, ...about(other), serve: true, idle, switchMode: true, reason: 'switch-mode' });
        }
      }
      // Their match is over or never began, nobody is in it, and it takes nobody new: start a fresh one.
      const key = serverKey(mineEntry!.address, mineEntry!.port, mineEntry!.playlist);
      if (anyMode && seenAllItsLife && emptied.has(key) && matchInProgress(mineEntry!) && targets.includes(playlist)
          && decideHost(accountId, playlist, region, relay).host) {
        console.log(`[Serve] ${accountId.slice(0, 8)} -> restart its server: everyone it had is back at the menu`);
        return ({ ...base, serve: true, idle: false, switchMode: true, reason: 'everyone-left' });
      }
      return ({
        ...base,
        idle,
        serve: stillNeeded,
        reason: stillNeeded ? 'already-serving' : 'no-demand',
      });
    }

    /* PRE-WARM. A cold server takes ~45-60s to become joinable, and that used to be spent entirely in
     * the matchmaking queue: 2026-11-08, a player sat in the lobby for 64s, pressed Play, then waited
     * 62s more while a server was started for them. The agent now says "my player is in the lobby"
     * (lobby=1, sent only once their game has had time to boot and while that machine is not hosting),
     * and a lobby player counts as demand — so the server is usually joinable by the time they queue.
     *
     * Only for a player who is NOT already in a match: electing a machine whose player is mid-game
     * would start a server on top of their running game. The usual election (reservation, booting
     * check, best machine) still decides who hosts, so one lobby never produces two servers. */
    const prewarm = demand.waiting === 0 && Config.PREWARM && q.lobby === '1' && !playerSessionMap.has(accountId);

    // Nobody has pressed Play, and this player is not waiting in a lobby either.
    if (demand.waiting === 0 && !prewarm) {
      return ({ ...base, serve: false, reason: 'no-demand' });
    }

    // Somebody else already has a joinable match up — this player joins it instead of hosting.
    if (demand.hasServer) {
      return ({ ...base, serve: false, reason: 'live-server-exists' });
    }

    // Real demand and nothing to join: run the election. If another machine is already bringing up the
    // mode waited for longest, this one can take the next.
    let decision = decideHost(accountId, playlist, region, relay);
    for (const next of targets.slice(1)) {
      if (decision.host) break;
      const d = decideHost(accountId, next, region, relay);
      if (d.host) { decision = d; playlist = next; }
    }
    // Log the verdict, not just the request. Two machines sat in matchmaking for over a minute each
    // while every agent poll came back "stand down", and the coordinator's log recorded only that the
    // question was asked — never the answer or the state behind it. Without this the only way to tell
    // "nobody was elected" from "someone was elected and never delivered" is to guess.
    const holder = pendingHosts.get(playlistKey(playlist, region));
    const reason = prewarm ? `prewarm:${decision.reason}` : decision.reason;
    // Logged when the verdict CHANGES, not on every 3s poll: with lobby players also asking, the
    // identical line every few seconds buried the ones that mattered.
    const liveServers = [...gameServers.values()].filter(isLive).map(e => `${e.address}:${e.port}/${e.status}`).join(',') || 'none';
    const logKey = `${decision.host}|${reason}|${demand.waiting}|${demand.hasServer}|${holder?.accountId ?? ''}|${liveServers}`;
    if (lastServeLog.get(accountId) !== logKey) {
      lastServeLog.set(accountId, logKey);
      if (lastServeLog.size > 500) lastServeLog.delete(lastServeLog.keys().next().value as string);
      console.log(
        `[Serve] ${accountId.slice(0, 8)} -> ${decision.host ? 'SERVE' : 'stand down'} (${reason})` +
        ` | waiting=${demand.waiting} hasServer=${demand.hasServer}` +
        ` | reservation=${holder ? holder.accountId.slice(0, 8) + ' idle ' + Math.round((Date.now() - holder.lastSeen) / 1000) + 's' : 'none'}` +
        ` | servers=${liveServers}`,
      );
    }
    return ({
      ...base,
      ...about(playlist),
      serve: decision.host,
      reason,
      prewarm,
      betterHost: decision.betterHost,
      retryMs: decision.retryMs,
      score: decision.score,
    });
  };

  /**
   * HOLDING THE QUESTION OPEN. An agent used to ask every 3s for as long as the game ran: 1,200
   * requests an hour per player, nearly all answered "nothing changed". It now sends the last answer
   * it saw (`seen`) and how long it will wait (`wait`, seconds); the reply comes back the moment the
   * verdict differs, or when the wait runs out. Fewer requests, and a host is told within a second
   * instead of up to three.
   *
   * The verdict is re-evaluated every second while held, exactly as polling did, so an agent waiting
   * on a reservation keeps it, and one that disappears (socket closed) lets it lapse as before.
   * Agents that send no `wait` get an immediate answer.
   */
  const MAX_HOLD_S = 25;
  const verdictKey = (v: any) => `${v.serve ? 1 : 0}:${v.reason}:${v.waiting}:${v.occupancy}:${v.mode}`;
  fastify.get('/nova/api/host/should-i-serve', async (request, reply) => {
    const q = request.query as Record<string, string>;
    const until = Date.now() + Math.min(MAX_HOLD_S, Math.max(0, Number(q.wait) || 0)) * 1000;
    let verdict = serveVerdict(q);
    while (verdictKey(verdict) === q.seen && Date.now() < until && !request.raw.socket?.destroyed) {
      await new Promise((r) => setTimeout(r, Math.min(1000, Math.max(50, until - Date.now()))));
      verdict = serveVerdict(q);
    }
    return reply.send({ ...verdict, key: verdictKey(verdict) });
  });

  // ── Tailscale auto-mesh ────────────────────────────────────────────────────

  /**
   * POST /nova/api/mesh/announce
   * A launcher announces it is online and available to host, with its Tailscale IP and specs.
   * Re-post every ~30s to stay "available" (entries expire after MESH_CANDIDATE_TTL_MS).
   * Body: { accountId, tsIp, cpuCores, ramGB, netScore }
   */
  fastify.post('/nova/api/mesh/announce', async (request, reply) => {
    const b = (request.body || {}) as any;
    const accountId = String(b.accountId || '').trim();
    if (!accountId) return reply.status(400).send({ error: 'accountId required' });
    const tsIp = String(b.tsIp || '').trim();
    const cpuCores = Number(b.cpuCores) || 1;
    const ramGB = Number(b.ramGB) || 1;
    const netScore = Number(b.netScore) || 50;
    // Older launchers don't send a region. They score neutrally rather than being excluded — an
    // out-of-date client should still be able to host, just without proximity working in its favour.
    const region = String(b.region || '').trim().toUpperCase();

    // A candidate is only useful if the OTHER players can actually open a socket to it. Verify the
    // address it reported is a device in this tailnet before letting it compete to host — see
    // tailnetMemberIps() for what goes wrong otherwise.
    //
    // Deliberately fails OPEN. If NOVA_TS_API_KEY is unset, or the API is unreachable, or it answers
    // with something we don't trust, we accept exactly as before and say so in the log. Rejecting
    // everyone because an external API had a bad minute would take hosting down for the whole
    // server, which is far worse than the problem being fixed.
    if (tsIp) {
      try {
        const members = await tailnetMemberIps();
        if (members && !members.has(tsIp)) {
          console.warn(
            `[Mesh] REJECTED ${accountId} @ ${tsIp} — not a device in tailnet "${Config.TS_TAILNET}". ` +
            `It is signed in to a DIFFERENT tailnet, so no other player could connect to it. ` +
            `Fix: on that machine, tailscale logout && tailscale up (the launcher will fetch a key for this tailnet).`
          );
          meshCandidates.delete(accountId); // drop any earlier accepted entry for this machine
          return reply.status(409).send({
            success: false,
            reason: 'not-in-tailnet',
            error: `${tsIp} is not a device in this tailnet — sign this machine into the Nova tailnet and try again.`,
          });
        }
      } catch (e: any) {
        console.warn(`[Mesh] could not verify tailnet membership (${e?.message || e}) — accepting ${tsIp} as before`);
      }
    }

    const score = scoreCandidate(cpuCores, ramGB, netScore);
    const existed = meshCandidates.has(accountId);
    meshCandidates.set(accountId, { accountId, tsIp, cpuCores, ramGB, netScore, region, score, lastSeen: Date.now() });
    if (!existed) {
      console.log(`[Mesh] Candidate online: ${accountId} @ ${tsIp || 'no-ts-ip'} (${cpuCores}c/${ramGB}GB, ${regionLabel(region)}, hw score ${score})`);
    }
    return reply.send({ success: true, score, ttlMs: Config.MESH_CANDIDATE_TTL_MS });
  });

  /** GET /nova/api/mesh/candidates — who is available to host right now, best first. */
  fastify.get('/nova/api/mesh/candidates', async (_request, reply) => {
    const list = liveCandidates()
      .sort((a, b) => b.score - a.score)
      .map(c => ({ ...c, ageSec: Math.round((Date.now() - c.lastSeen) / 1000) }));
    return reply.send({ candidates: list, count: list.length });
  });

  /**
   * GET /nova/api/tailnet-authkey
   * Hands the tailnet auth key to an AUTHENTICATED launcher so it can join the mesh silently.
   * Requires NOVA_TS_AUTHKEY to be set on the coordinator; the value is never logged.
   */
  fastify.get('/nova/api/tailnet-authkey', { preHandler: requireAuth }, async (_request, reply) => {
    // MINT A FRESH KEY PER MACHINE when an API token is available.
    //
    // A static NOVA_TS_AUTHKEY is single-use unless it was created reusable, and the admin console
    // only offers that toggle when the key is generated. So the first PC to join consumes it and
    // every machine afterwards fails at `tailscale up` — with no error the player can act on. The
    // symptom is a launcher that works perfectly on one machine and cannot reach the mesh on any
    // other, which reads as the mesh being broken rather than a key that has been spent.
    //
    // Minting sidesteps the whole problem: each machine gets its own key, so there is nothing to
    // run out of and nothing to rotate by hand.
    if (Config.TS_API_KEY) {
      try {
        const key = await mintTailnetKey();
        return reply.send({ authKey: key, minted: true });
      } catch (e: any) {
        // Fall through to the static key rather than failing outright — a spent static key still
        // works for a machine already on the tailnet, and a broken API token should not take the
        // mesh down for everyone.
        console.warn(`[Tailnet] could not mint a key (${e?.message || e}) — falling back to NOVA_TS_AUTHKEY`);
      }
    }
    if (!Config.TS_AUTHKEY) {
      return reply.status(503).send({
        error: 'tailnet auth key not configured — set NOVA_TS_API_KEY (preferred: mints a fresh key per machine) or NOVA_TS_AUTHKEY on the coordinator',
      });
    }
    return reply.send({ authKey: Config.TS_AUTHKEY, minted: false });
  });

  /**
   * GET /nova/api/register-secret
   *
   * Hands the gameserver-registration secret to an AUTHENTICATED launcher, exactly as
   * `/nova/api/tailnet-authkey` above hands over the tailnet key.
   *
   * WHY THIS EXISTS — see `gameserver-register-unauthenticated` in KNOWN_ISSUES.md. The gate on
   * `POST /nova/api/gameserver/register` is `if (Config.REGISTER_SECRET && b.secret !== ...)`, and
   * the secret defaults to `''`, so an unset secret skips the gate entirely. That endpoint sets the
   * address every player is routed to, and the coordinator is publicly reachable through the
   * Tailscale Funnel. It has stayed open for one reason only: no launcher in the field sends a
   * credential, so closing the gate would break hosting for everyone until every launcher updated.
   *
   * THIS IS STEP ONE OF TWO, AND THE ORDER IS NOT OPTIONAL:
   *
   *   1. (this release)  ship a launcher that fetches this secret and sends it. Harmless on its own
   *      — the gate still lets unsigned registrations through, so nothing in the field breaks.
   *   2. (a LATER release, once the field has updated) make the gate fail closed.
   *
   * Doing both at once would lock every existing player out of hosting, which is why the issue was
   * left open rather than "fixed" in a way that shipped an outage.
   *
   * 2026-11-08 — STEP ONE WAS NEVER ACTUALLY RUNNING. This used to serve `Config.REGISTER_SECRET`
   * and answer 503 when it was unset — and it has to be unset on the coordinator, because setting it
   * also closes the gate. So every launcher got 503 and registered without a secret. The value served
   * now comes from registerSecret.ts, which ISSUES a secret without ENFORCING it; see that file.
   *
   * The value is never logged. A 503 now means only that the secret could not be stored, and a
   * launcher that gets one keeps registering without a secret, which the gate still allows.
   */
  fastify.get('/nova/api/register-secret', { preHandler: requireAuth }, async (_request, reply) => {
    let secret: string;
    try {
      secret = issuedRegisterSecret();
    } catch (e: any) {
      console.warn(`[Matchmaking] Could not create the registration secret: ${e?.code || e?.message || e}`);
      return reply.status(503).send({ error: 'registration secret unavailable on this coordinator' });
    }
    return reply.send({ secret });
  });
  // Back-compat: a listen-server that reports readiness maps onto a dynamic registration.
  fastify.post('/nova/api/session/:sessionId/host-ready', async (request, reply) => {
    const b = (request.body || {}) as any;
    if (b.hostAddress) {
      const address = String(b.hostAddress).trim();
      const port = parseInt(String(b.hostPort ?? 7777), 10);
      const key = serverKey(address, port, '*');
      gameServers.set(key, {
        address, port, playlist: '*', region: '*', source: 'dynamic',
        name: String(b.name || 'Nova host'), players: 0, maxPlayers: 100,
        status: 'ready', lastSeen: Date.now(),
      });
      console.log(`[Matchmaking] Host ready (via host-ready): ${address}:${port}`);
    }
    return reply.send({ success: true });
  });

  // ═══════════════════════════════════════════════
  //  CANCEL TICKET / LEAVE SESSION
  // ═══════════════════════════════════════════════

  fastify.delete('/fortnite/api/game/v2/matchmakingservice/ticket/player/:accountId', async (request, reply) => {
    const { accountId } = request.params as { accountId: string };
    const sessionId = playerSessionMap.get(accountId);
    if (sessionId) {
      const s = activeSessions.get(sessionId);
      if (s) {
        s.players = s.players.filter(p => p !== accountId);
        if (s.players.length === 0) activeSessions.delete(sessionId);
      }
      playerSessionMap.delete(accountId);
    }
    return reply.status(204).send();
  });

  // ═══════════════════════════════════════════════
  //  NOVA ADMIN: SESSION LIST
  // ═══════════════════════════════════════════════

  /**
   * GET /nova/api/pulse — everything the launcher's Home screen shows, in one ~100 byte answer.
   *
   * Home used to read the session list and then download the player's entire V-Bucks and locker
   * profiles (~340 KB) every 5 seconds, for two numbers. `me` is only the caller's own, from a valid
   * token; a missing or expired one still gets the server counts, because "is it up" must not depend
   * on being signed in.
   */
  fastify.get('/nova/api/pulse', async (request, reply) => {
    let players = 0;
    for (const s of activeSessions.values()) players += s.players.length;
    const bearer = /^bearer\s+(.+)$/i.exec(String(request.headers.authorization || ''))?.[1];
    const who = bearer ? verifyToken(bearer) : null;
    let me: { vbucks: number; level: number } | undefined;
    if (who?.sub && !who.ic) {
      const c = getCurrency(who.sub);
      me = { vbucks: c.mtx_purchased + c.mtx_earned, level: getAthenaLevel(who.sub) };
    }
    return reply.send({ players, matches: activeSessions.size, ...(me ? { me } : {}) });
  });

  fastify.get('/nova/api/sessions', async (_request, reply) => {
    const sessions: any[] = [];
    for (const [id, s] of activeSessions) {
      const gs = resolveGameServer(s.playlistId, s.region);
      sessions.push({
        sessionId: id,
        server: `${gs.address}:${gs.port}`,
        host: gs.entry?.name || 'config-fallback',
        playlist: s.playlistId,
        region: s.region,
        playerCount: s.players.length,
        createdAt: s.createdAt.toISOString(),
      });
    }
    return reply.send({ sessions, totalActive: sessions.length });
  });
}

function buildSessionResponse(sessionId: string, s: GameSession | undefined, build: string, changelist: string, relay = false): any {
  const mode = s?.playlistId || queueModes.get(sessionId) || (build ? forBuild(SOLO, build) : undefined);
  const gs = resolveGameServer(mode, s?.region, false, false, relay);
  const at = relay && gs.entry?.relayKey ? placeOf(gs.entry.relayKey, gs.port) : gs;
  // The client asks this immediately before it connects, so from here on somebody may be inside.
  markMatchOpened(gs.entry); // later arrivals are only accepted while its window is open (see matchInProgress)
  if (gs.entry) gs.entry.used = true;
  const max = gs.entry?.maxPlayers || 100;
  const count = s?.players?.length ?? gs.entry?.players ?? 0;
  return {
    id: sessionId,
    ownerId: 'nova',
    ownerName: gs.entry?.name || 'Nova',
    serverName: 'Nova',
    // Always hand the client a connectable address — resolved live from the gameserver
    // registry (registered host → static table → config fallback 127.0.0.1:7777).
    serverAddress: at.address,
    serverPort: at.port,
    totalPlayers: count,
    maxPublicPlayers: max,
    openPublicPlayers: Math.max(0, max - count),
    // The client reads BOTH public and private counts as numbers. A missing
    // openPrivatePlayers/maxPrivatePlayers fails with "Unable to read session settings".
    maxPrivatePlayers: 0,
    openPrivatePlayers: 0,
    attributes: {
      REGION_s: s?.region || 'NAE',
      GAMEMODE_s: 'FORTATHENA',
      ALLOWBROADCASTING_b: true,
      PLAYLISTNAME_s: bareMode(mode || SOLO),
      ALLOWJOININPROGRESS_b: true,
      SESSIONKEY_s: sessionId.replace(/-/g, ''),
      BEACONPORT_i: 15009,
    },
    publicPlayers: s?.players || [],
    privatePlayers: [],
    allowJoinInProgress: true,
    shouldAdvertise: false,
    isDedicated: false,
    usesStats: false,
    allowInvites: true,
    usesPresence: false,
    allowJoinViaPresence: true,
    allowJoinViaPresenceFriendsOnly: false,
    buildUniqueId: buildUniqueIds.get(build) || KNOWN_BUILD_IDS[build] || changelist,
    lastUpdated: new Date().toISOString(),
    started: true,
  };
}

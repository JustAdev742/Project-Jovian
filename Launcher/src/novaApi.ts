// src/novaApi.ts
// Small helper layer for talking to the Project Nova backend from the launcher UI.
import axios from "axios";
import { invoke } from "@tauri-apps/api/tauri";

/** What the GAME talks to. In P2P mode nova-proxy owns this port and forwards to the coordinator, so
 *  account, matchmaking and XMPP calls made here reach the shared world. */
export const BACKEND = "http://127.0.0.1:3551";

/** The local host agent — the backend running alongside the proxy on its own port.
 *
 *  Host control has to be addressed separately from BACKEND. They used to be the same address, which
 *  meant the launcher's "here is how to run a gameserver on this machine" went through the proxy to
 *  the coordinator — a Linux box that cannot run Fortnite — while this machine was never told
 *  anything. Two ports, two destinations, no ambiguity. */
export const AGENT = "http://127.0.0.1:3552";
export const AGENT_PORT = 3552;

/**
 * Is the launcher in shared-coordinator mode? Default yes; Settings can turn it off for single-PC.
 *
 * Anything that starts a backend has to know this. In P2P mode 3551 belongs to nova-proxy and the
 * backend must run as a host agent on AGENT_PORT — starting a standalone one there instead takes the
 * port the game needs and leaves the agent missing.
 */
export function p2pMode(): boolean {
  return localStorage.getItem("p2pMode") !== "false";
}

/** The global coordinator. In P2P mode the local proxy forwards BACKEND → here, so every backend
 *  call in the launcher and the game goes through one address. Single source of truth: change the
 *  deployment here, not in each screen. */
export const COORDINATOR =
  // A development build can be pointed at a test server (tools/community-demo.mjs). A release never can.
  (import.meta.env.DEV && import.meta.env.VITE_NOVA_COORDINATOR) || "https://project-nova-4doh.onrender.com";

export type ServerStats = {
  online: boolean;
  players: number;
  matches: number;
};

export type AccountSummary = {
  vbucks: number;
  level: number;
};

/**
 * Everything the Home screen shows, in one ~100 byte answer: is the server up, how many are on, and
 * (signed in) this player's V-Bucks and level.
 *
 * Those two numbers used to be read by downloading the player's whole V-Bucks and locker profiles,
 * ~340 KB, every 5 seconds.
 */
export async function getPulse(token?: string): Promise<{ stats: ServerStats; me: { vbucks: number; level: number } | null }> {
  try {
    const { data } = await axios.get(`${BACKEND}/nova/api/pulse`, {
      timeout: 5000,
      headers: token ? { Authorization: `bearer ${token}` } : undefined,
    });
    if (typeof data?.players !== "number") throw new Error("not the Nova server");
    return { stats: { online: true, players: data.players, matches: Number(data.matches) || 0 }, me: data.me ?? null };
  } catch {
    return { stats: { online: false, players: 0, matches: 0 }, me: null };
  }
}

/**
 * Ask the Tauri (Rust) side to start the Node backend.
 *
 * `agentFor` = the coordinator URL when this machine should run as a HOST AGENT: the game is served
 * by the coordinator (through nova-proxy on 3551), and the backend runs on AGENT_PORT purely to
 * spawn a gameserver here when the coordinator elects this machine. Omit it for a standalone backend
 * that serves the game itself on 3551.
 *
 * `registerSecret` is the coordinator's gameserver-registration secret, fetched by an authenticated
 * launcher. It is passed through to the agent's environment, where hostRunner.ts already knows to
 * send it. Optional, and omitting it is exactly what every launcher in the field does today — see
 * `gameserver-register-unauthenticated` in KNOWN_ISSUES.md for why that has to keep working.
 */
export async function startBackend(agentFor?: string, registerSecret?: string): Promise<string> {
  try {
    const args: Record<string, unknown> = agentFor
      ? { port: AGENT_PORT, coordinator: agentFor }
      : {};
    if (registerSecret) args.registerSecret = registerSecret;
    await invoke("start_backend", args);
    return "starting";
  } catch (e) {
    return `error: ${String(e)}`;
  }
}

/**
 * Fetch the gameserver-registration secret from the coordinator.
 *
 * Returns null when the coordinator has none configured, which is the live case today — that is not
 * an error and must not be surfaced as one. Hosting still works without it.
 */
export async function fetchRegisterSecret(coordinator: string, token: string): Promise<string | null> {
  try {
    const s = await invoke<string | null>("p2p_fetch_register_secret", { coordinator, token });
    return s ?? null;
  } catch {
    return null;
  }
}

/**
 * Is the local host agent up, answering, and running code this launcher can actually work with?
 *
 * The agent outlives the launcher — it keeps running after the window closes — so after an update
 * you get a NEW launcher talking to an OLD agent, which answers every health check perfectly while
 * missing the very fields the new flow depends on. `ready` is the marker: an agent that doesn't
 * report it can't gate a booting server, so it is stale and must be replaced, not reused.
 */
/** Lowest agent contract this launcher can work with — see AGENT_PROTOCOL in hostRunner.ts. */
export const REQUIRED_AGENT_PROTOCOL = 6;

export async function agentReady(): Promise<"ok" | "stale" | "down"> {
  try {
    const { data } = await axios.get(`${AGENT}/nova/api/host/status`, { timeout: 1500 });
    return Number(data?.agentProtocol ?? 0) >= REQUIRED_AGENT_PROTOCOL ? "ok" : "stale";
  } catch {
    return "down";
  }
}

/**
 * Can this machine reach the Nova coordinator at all?
 *
 * Exists so the launcher can tell the player WHICH side is broken. Every visible failure downstream
 * of a dead coordinator — "Login Failed / Profile Query Failed", a match that never loads, hosting
 * that never starts — looks identical to a broken launcher from the player's chair, and the natural
 * conclusion is that the app is at fault. It usually isn't: the coordinator is a single machine on a
 * home connection, and when its link drops every player sees it at once.
 *
 * SLOW IS NOT DOWN. The server sleeps when nobody is playing, and the first request is what wakes it,
 * which takes about a minute. So a first probe that gets no answer in time is not a verdict: say
 * "waking" (via `onWaking`) and wait it out before calling it unreachable.
 */
export type ServiceHealth = {
  /** `checking` only until the first probe lands, so the UI never accuses the servers on no evidence. */
  coordinator: "checking" | "ok" | "down" | "waking";
  detail: string;
};

/** Is this really Nova answering? A platform's own "starting up" page also answers 200. */
async function serverAnswers(timeout: number): Promise<boolean> {
  const { data } = await axios.get(`${COORDINATOR}/nova/api/info`, { timeout });
  return typeof data?.startedAt === "string";
}

const WAKE_LIMIT_MS = 120_000;

export async function coordinatorReachable(onWaking?: () => void): Promise<ServiceHealth> {
  let last: any;
  try {
    if (await serverAnswers(8000)) return { coordinator: "ok", detail: "" };
  } catch (e: any) {
    last = e;
    // No route to it at all (offline, or the name does not resolve) fails at once. That is not a
    // server waking up, and waiting two minutes to say so would help nobody.
    if (e?.code !== "ECONNABORTED" && !/timeout/i.test(String(e?.message)) && !e?.response) {
      return { coordinator: "down", detail: "this PC can’t reach the servers" };
    }
  }

  onWaking?.();
  const until = Date.now() + WAKE_LIMIT_MS;
  while (Date.now() < until) {
    try {
      if (await serverAnswers(Math.min(90_000, until - Date.now()))) return { coordinator: "ok", detail: "" };
    } catch (e: any) { last = e; }
    await new Promise((r) => setTimeout(r, 2000));
  }
  // Name the failure in the player's terms. "ECONNABORTED" tells them nothing; "took too long to
  // answer" tells them it is a connection problem and not a crash.
  return {
    coordinator: "down",
    detail: last?.response ? `the servers replied with an error (${last.response.status})` : "the servers took too long to answer",
  };
}

/**
 * Is ANYTHING listening on 3551 — the address Fortnite actually talks to?
 *
 * Cobalt redirects every Epic domain to 127.0.0.1:3551, so this is not a nicety. With nothing there
 * the game gets "connect to 127.0.0.1 port 3551 failed: Connection refused" on every call, the
 * hotfix stage never completes (it sits on "Patching"), auth ends in "No valid user", and the client
 * force-logs-out with "Fortnite was not started correctly" — which reads as a launcher bug.
 *
 * P2P mode already proves its proxy is forwarding before launching. Single-PC mode proved nothing,
 * so this is the equivalent guarantee for that path. It deliberately asks only "is someone home":
 * proxy or standalone backend are both fine here, because either one gives the game a working 3551.
 */
export async function localBackendReady(): Promise<boolean> {
  try {
    await axios.get(`${BACKEND}/nova/api/info`, { timeout: 1500 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Confirm that 3551 really is the proxy, and that it really is reaching the coordinator.
 *
 * "Did the proxy process start" is not the same question. If a standalone backend already holds
 * 3551 the proxy dies on EADDRINUSE, that backend keeps answering, and everything LOOKS fine — the
 * game connects, the launcher gets sensible replies — while the player is quietly alone on their own
 * machine with no shared matchmaking and no hosting. Both ends serve /nova/api/info, so the only
 * reliable test is whether the answer on 3551 is the SAME server as the coordinator.
 */
export type LinkCheck = {
  ok: boolean;
  /** `port-taken` is recoverable — a stale local backend can simply be stopped. */
  reason: "ok" | "no-coordinator" | "no-listener" | "port-taken";
  detail: string;
};

export async function proxyIsForwarding(coordinator: string): Promise<LinkCheck> {
  let upstream: any;
  try {
    ({ data: upstream } = await axios.get(`${coordinator}/nova/api/info`, { timeout: 8000 }));
  } catch {
    return { ok: false, reason: "no-coordinator", detail: "can't reach the Nova coordinator — check your internet connection" };
  }
  let local: any;
  try {
    ({ data: local } = await axios.get(`${BACKEND}/nova/api/info`, { timeout: 4000 }));
  } catch {
    return { ok: false, reason: "no-listener", detail: "nothing is answering on 127.0.0.1:3551 — the proxy didn’t start (is Node installed?)" };
  }
  if (local?.startedAt && local.startedAt === upstream?.startedAt) {
    return { ok: true, reason: "ok", detail: "connected to the shared Nova coordinator" };
  }
  return {
    ok: false,
    reason: "port-taken",
    detail: "another Nova backend is holding 127.0.0.1:3551, so the game would only see your own machine",
  };
}

/** Force-close the running game. */
export async function stopGame(): Promise<void> {
  try { await invoke("stop_game", {}); } catch { /* ignore */ }
}

/** `source` marks which component emitted the line: "backend", "cobalt", "reboot", ... */
export type LogEntry = { ts: string; level: string; msg: string; source?: string };

/** One-line health summary per component, shown above the log stream. */
export type ComponentStatus = { source: string; text: string; healthy: boolean; ts: string };

/** Live logs for the launcher's log viewer — the backend's own output plus anything the
 *  out-of-process components (Cobalt inside the game) have posted to the ingest endpoint. */
export async function getLogs(limit = 250): Promise<{ logs: LogEntry[]; statuses: ComponentStatus[] }> {
  // BACKEND first (the proxy keeps /nova/api/logs local, so this is still THIS machine's logs), then
  // the agent directly — which is what answers before the proxy has been started, i.e. every moment
  // between opening the launcher and pressing Play.
  for (const base of [BACKEND, AGENT]) {
    try {
      const { data } = await axios.get(`${base}/nova/api/logs?limit=${limit}`, { timeout: 2500 });
      return {
        logs: Array.isArray(data?.logs) ? data.logs : [],
        statuses: Array.isArray(data?.statuses) ? data.statuses : [],
      };
    } catch { /* try the next one */ }
  }
  // Nothing answered. An empty log panel reads as "nothing happened", when what it actually means is
  // that the service which COLLECTS the logs isn't running — which is also why hosting won't work.
  // Say that here rather than showing a blank screen with no explanation.
  return {
    logs: [{
      ts: new Date().toISOString(),
      level: "warn",
      source: "launcher",
      msg: "No log source is running. The local Nova host service (127.0.0.1:3552) isn't answering, " +
           "so this PC can’t host — press Play to start it, or check nova-agent.log next to the launcher.",
    }],
    statuses: [{
      source: "host service",
      text: "not running (127.0.0.1:3552)",
      healthy: false,
      ts: new Date().toISOString(),
    }],
  };
}

/**
 * What content the backend is currently serving.
 *
 * This is DATA, not chrome. The season and build used to be typed into the interface as a headline,
 * which meant a content update turned the launcher into a liar until someone remembered to edit a
 * JSX string. Asking the backend means the launcher describes whatever it is actually running.
 */
export type BuildInfo = { name: string; season: number; chapter: number; build: string; version: string };

export async function getBuildInfo(): Promise<BuildInfo | null> {
  try {
    const { data } = await axios.get(`${BACKEND}/nova/api/info`, { timeout: 3000 });
    if (!data?.build) return null;
    return data as BuildInfo;
  } catch {
    return null;
  }
}

/** Backend-served news feed (returns null when offline so the UI can fall back to defaults). */
export async function getNews(): Promise<any[] | null> {
  try {
    const { data } = await axios.get(`${BACKEND}/nova/api/news`, { timeout: 3000 });
    return Array.isArray(data?.news) ? data.news : null;
  } catch {
    return null;
  }
}

/**
 * Working out which build is talking to us.
 *
 * The old model was one regex over the User-Agent, and whatever it produced was treated as fact. It
 * had two failure modes that matter for a cross-version backend:
 *
 *   1. `season = major`, true only in Chapter 1 (see builds.ts).
 *   2. No notion of *how sure* it was. A parsed 7.40 and a fallback default were the same shape, so
 *      downstream code could not tell a measurement from a guess, and neither could a diagnostic.
 *
 * This module keeps the User-Agent as the primary signal — it is the only one 7.40 reliably provides
 * — but records corroboration and confidence explicitly, and refuses to invent a chapter for a
 * major it has no evidence for.
 */
import { eraForMajor, NEWEST_KNOWN_MAJOR } from './builds';
import { clientById, eraConflict } from './clients';

/** How much weight the identification carries. Mirrors the project-wide evidence grades. */
export type VersionConfidence =
  /** Named by the client's own User-Agent (version, or a listed changelist) AND in the build registry. */
  | 'CONFIRMED'
  /** Parsed, but the major is outside the registry — the numbers are real, the era is inferred. */
  | 'STRONGLY_SUPPORTED'
  /** Nothing usable in the request; this is the configured default. */
  | 'UNKNOWN';

export interface GameVersion {
  major: number;
  minor: number;
  /** Season WITHIN the chapter. Null when the major is not in the registry — never faked. */
  season: number | null;
  /** Chapter. Null when the major is not in the registry. */
  chapter: number | null;
  /** Epic changelist, when the client sent one. A second, independent signal. */
  changelist?: number;
  /** The raw User-Agent, kept for diagnostics. Never parsed downstream — parse here or nowhere. */
  buildString: string;
  confidence: VersionConfidence;
  /** Which signals actually contributed. Makes a wrong identification debuggable. */
  signals: string[];
  /** Stable id for keying compatibility profiles and diagnostics, e.g. "7.40" or "unknown". */
  id: string;
  /** Platform, when the OAuth client id identifies one. CONFIRMED from the client registry. */
  platform?: string;
  /**
   * Set when the client id and the parsed build cannot both be true — a PS5 client claiming a 2019
   * build. Advisory only: the underlying floor is INFERRED, so this raises a diagnostic and never
   * rejects a request.
   */
  eraConflict?: string;
}

/**
 * `Fortnite/++Fortnite+Release-7.40-CL-5046157 Windows/10.0.17763.1.256.64bit`
 *
 * Anchored on `Release-` because a bare `\d+\.\d+` also matches the Windows version that follows it,
 * and on some agents matches it FIRST.
 */
const RELEASE_RE = /Release-(\d+)\.(\d+)/;
/** `CL-3790078`, or the engine's own form that the oldest games use for plain web pages: `version=4.19.0-3790078+++Fortnite+Release-Cert`. */
const CL_RE = /(?:CL-|version=\d+\.\d+\.\d+-)(\d+)/;

/**
 * `++Fortnite+Release-Live-CL-3240987` — a branch name where a version number should be.
 *
 * CONFIRMED against a real binary on this machine (UE 4.14.0-3240987, December 2016; `Athena` and
 * `BattleRoyale` both absent, so pre-Battle-Royale). Epic shipped from a `Live` branch before the
 * numbered-release convention, and there is no major.minor to recover — the changelist is the only
 * version information such a build carries.
 *
 * Worth detecting rather than letting it fall through, because the fallback answer is actively
 * misleading: without this, a Release-Live request and a bare `curl` are indistinguishable, both
 * reported as the configured target with UNKNOWN confidence. They are not the same thing. One is a
 * Fortnite client whose era cannot be named; the other is not a game client at all. Confidence stays
 * UNKNOWN either way — this adds a SIGNAL, not certainty, and nothing downstream may treat it as an
 * era. See the era filter in mcp/profiles/athena.ts, which this distinction exists to protect.
 */
const LIVE_RE = /Release-Live/;

/**
 * Seasons 1 and 2 shipped from the `Cert`, `Next` and `Live` branches, so their clients name a
 * branch where later ones name a version: `++Fortnite+Release-Cert-CL-3790078` is 1.10. The
 * changelist is exact, so a hit here is an identification; anything not listed stays UNKNOWN rather
 * than being rounded to a neighbour.
 *
 * SOURCE: Reboot Launcher, common/lib/src/game/game_metadata.dart. Its rows for 1.10 and 7.40 agree
 * with the strings in the real binaries (engine 4.19.0-3790078, Release-7.40-CL-5046157).
 */
const BRANCH_BUILDS: Readonly<Record<number, string>> = {
  3700114: '1.7.2', 3724489: '1.8', 3729133: '1.8.1', 3741772: '1.8.2', 3757339: '1.9',
  3775276: '1.9.1', 3790078: '1.10', 3807424: '1.11', 3825894: '2.1', 3841827: '2.2',
  3847564: '2.3', 3858292: '2.4', 3870737: '2.4.2', 3889387: '2.5',
};
const BRANCH_RE = /Release-(Live|Cert|Next)\b/;

/**
 * Pull the client id out of `Authorization: basic base64(clientId:secret)`.
 *
 * Case-insensitive on the scheme because Fortnite sends a lowercase `basic`, which is legal and has
 * caught this project out before in auth.routes.ts.
 */
function basicAuthClientId(headers: Record<string, unknown>): string {
  const raw = String(headers['authorization'] ?? '');
  if (!/^basic\s+/i.test(raw)) return '';
  try {
    const decoded = Buffer.from(raw.replace(/^basic\s+/i, ''), 'base64').toString('utf-8');
    return decoded.split(':')[0] ?? '';
  } catch {
    return '';
  }
}

/**
 * Identify the client version from a request's headers.
 *
 * `fallbackMajor` is used only when nothing can be parsed, and the result is marked UNKNOWN so a
 * caller can tell the difference. It is deliberately a parameter rather than a Config import: this
 * module is pure, which is what makes it testable without booting the app.
 */
export function identifyVersion(
  headers: Record<string, unknown>,
  fallbackMajor: number,
): GameVersion {
  const ua = String(headers['user-agent'] ?? '');
  const signals: string[] = [];

  const cl = CL_RE.exec(ua);
  const changelistOnly = cl ? parseInt(cl[1], 10) : undefined;
  const branchBuild = BRANCH_RE.test(ua) ? BRANCH_BUILDS[changelistOnly ?? 0] : undefined;
  const release = branchBuild ? ['', ...branchBuild.split('.')] : RELEASE_RE.exec(ua);

  // SECOND SIGNAL: the OAuth client id, from the Basic auth header the client sends on its very
  // first request. It does not depend on the User-Agent being parseable, which is the point.
  //
  // It identifies the PLATFORM, not the era — Epic's client table is partitioned by platform and
  // region, and one PC id covers every Fortnite version there has ever been. See clients.ts. So it
  // corroborates and annotates; it never decides the build.
  const client = clientById(basicAuthClientId(headers));

  if (!release) {
    // No numbered version in the request. Two quite different cases, and collapsing them was a real
    // defect: a Release-Live client (a Fortnite build predating the numbered-release convention) and
    // a bare `curl` both came out identical here.
    //
    // Answer with the configured target and be honest that it is a default. Note season/chapter
    // still come from the registry — the fallback picks a MAJOR, it does not get to invent an era —
    // and confidence stays UNKNOWN in BOTH cases, because a changelist alone does not place a build
    // in a chapter. Callers that branch on era must key off the confidence, never the fields.
    const era = eraForMajor(fallbackMajor);
    const live = LIVE_RE.test(ua);
    if (live) signals.push('user-agent:Release-Live');
    if (changelistOnly !== undefined) signals.push('user-agent:CL');
    if (client) signals.push('client-id:platform');
    signals.push('fallback:configured-target');
    return {
      major: fallbackMajor,
      minor: 0,
      season: era?.season ?? null,
      chapter: era?.chapter ?? null,
      changelist: changelistOnly,
      buildString: ua || 'unknown',
      confidence: 'UNKNOWN',
      signals,
      // A distinct id so diagnostics can group these separately from "no version at all", which is
      // what makes an unexpected old client visible instead of silently counted as the default.
      id: live ? 'live' : 'unknown',
      platform: client?.platform,
    };
  }

  signals.push(branchBuild ? 'changelist:branch-build' : 'user-agent:Release');
  const major = parseInt(release[1], 10);
  const minor = parseInt(release[2], 10);

  const era = eraForMajor(major);
  if (era) signals.push('registry:chapter-season');

  const changelist = changelistOnly;
  if (changelist !== undefined) signals.push('user-agent:CL');
  if (client) signals.push('client-id:platform');

  const conflict = eraConflict(client?.clientId ?? '', major);
  if (conflict) signals.push('client-id:era-conflict');

  return {
    major,
    minor,
    season: era?.season ?? null,
    chapter: era?.chapter ?? null,
    changelist,
    buildString: ua,
    // A major beyond the registry is still a real, parsed version — we just cannot place it in a
    // chapter. Saying CONFIRMED there would be exactly the silent upgrade the project forbids.
    confidence: era ? 'CONFIRMED' : 'STRONGLY_SUPPORTED',
    signals,
    // As the game writes it. Padding made 4.5 "4.05", while the launcher, reading the same text from the program,
    // said "4.5": those players would never have been matched with their own host.
    id: branchBuild ?? `${major}.${release[2]}`,
    platform: client?.platform,
    eraConflict: conflict ?? undefined,
  };
}

/** True when `v` is at or after `major.minor`. The ordering used by every compatibility check. */
export function atOrAfter(v: { major: number; minor: number }, major: number, minor = 0): boolean {
  return v.major > major || (v.major === major && v.minor >= minor);
}

/** True when `v` is strictly before `major.minor`. */
export function before(v: { major: number; minor: number }, major: number, minor = 0): boolean {
  return !atOrAfter(v, major, minor);
}

/**
 * Is this a build the registry has never heard of?
 *
 * Worth surfacing rather than swallowing: a client newer than the registry is the signal that the
 * corpus needs refreshing, and it is the case most likely to be served wrong behaviour silently.
 */
export function isBeyondKnownBuilds(v: { major: number }): boolean {
  return v.major > NEWEST_KNOWN_MAJOR;
}

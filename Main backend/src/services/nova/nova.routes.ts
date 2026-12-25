import { FastifyInstance } from 'fastify';
import { FEATURES, getFeature, supportReport } from '../../version/features';
import { BUILD_ERAS } from '../../version/builds';
import { getLogs, clearLogs, ingestLogs, getComponentStatuses } from './logStore';
import { getDiagnostics, getDiagnosticsSummary, clearDiagnostics, type DiagnosticCategory } from './diagnostics';
import { getNews } from './news';
import { getLeaderboard, getAccount, getAccountIdByDisplayName } from '../../database';
import { getEquippedCharacterId, getEquippedCosmetics } from '../mcp/profiles/athena';
import { EDGE_BASE } from '../mcp/profiles/compact';
import { noteServerOutput } from '../matchmaking/hostRunner';
import { Config } from '../../config';
import { adminOk, refuseOnPublicBackend } from './diagnostics.routes';

/**
 * Destructive routes are admin-only. They used to be open on the theory that only the local machine
 * could reach them — true on a player's PC (nova-proxy keeps /nova/api/logs on loopback), false on
 * the coordinator, where Tailscale Funnel publishes every path and its traffic arrives FROM
 * 127.0.0.1. Nothing in the launcher calls either DELETE, so gating them breaks no client; where no
 * admin secret is set they simply refuse. KNOWN_ISSUES coordinator-local-control-routes-public.
 */
function refuseUnlessAdmin(request: any, reply: any): boolean {
  if (adminOk(request)) return false;
  reply.status(403).send({ error: 'admin secret required (x-nova-admin)' });
  return true;
}

const START_TIME = Date.now();

/**
 * Project Nova extra endpoints — launcher-facing helpers (logs, news, server info,
 * leaderboards) plus the plain /fortnite/api/version the client polls at startup.
 */
export async function novaRoutes(fastify: FastifyInstance): Promise<void> {
  // Live backend log stream for the launcher's log viewer.
  fastify.get('/nova/api/logs', async (request, reply) => {
    if (refuseOnPublicBackend(request, reply)) return reply;
    const limit = parseInt((request.query as any)?.limit || '250', 10);
    return reply.send({ logs: getLogs(isNaN(limit) ? 250 : limit), statuses: getComponentStatuses() });
  });

  /**
   * POST /nova/api/logs/ingest — log sink for Nova components that run in ANOTHER process.
   *
   * Cobalt lives inside the Fortnite client and used to AllocConsole() a second console window to
   * print to. It now batches its lines here instead, so everything shows up in the launcher's Logs
   * tab next to the backend's own output, tagged with its source.
   *
   * Unauthenticated on purpose: the game process holds no user token, and this is reachable only
   * from the local machine. logStore bounds everything it accepts (known sources only, capped batch
   * size, truncated messages) so it cannot be used to exhaust memory.
   */
  fastify.post('/nova/api/logs/ingest', async (request, reply) => {
    if (refuseOnPublicBackend(request, reply)) return reply;
    const body = (request.body || {}) as any;
    const entries = body.entries || [];
    const accepted = ingestLogs(body.source, entries, body.status);

    // This stream is also how we learn the gameserver has finished starting. Its output arrives here
    // because Cobalt forwards it, and one of those lines is the server announcing that its lobby is
    // open — a far better signal than assuming it was ready the moment the DLL loaded.
    if (Array.isArray(entries)) {
      for (const e of entries) {
        const msg = typeof e === 'string' ? e : e?.msg;
        if (typeof msg === 'string') noteServerOutput(msg);
      }
    }
    return reply.send({ accepted });
  });

  /** Current status line per component, so the launcher can show what is running. */
  /**
   * GET /nova/api/compatibility — the cross-version support table, as data.
   *
   * A compatibility table nobody can read is a document, not a system. This exposes what the backend
   * believes about each feature and, crucially, WHY — including the rows where the honest answer is
   * "we do not know". `?level=IMPLEMENTED` narrows it to the features that have code but have not
   * earned the word "supported".
   */
  fastify.get('/nova/api/compatibility', async (request, reply) => {
    const q = (request.query as any) || {};
    const level = q.level ? String(q.level).toUpperCase() : null;
    const rows = supportReport().filter((r) => !level || r.level === level);
    const counts = supportReport().reduce<Record<string, number>>((acc, r) => {
      acc[r.level] = (acc[r.level] || 0) + 1;
      return acc;
    }, {});
    return reply.send({
      summary: { total: FEATURES.length, byLevel: counts, knownBuildEras: BUILD_ERAS.length },
      features: rows.map((r) => {
        const rec = getFeature(r.feature)!;
        return {
          feature: r.feature,
          subsystem: r.subsystem,
          level: r.level,
          missing: r.missing,
          description: rec.description,
          timeline: rec.timeline,
          implementation: rec.implementation ?? null,
          tests: rec.tests ?? [],
        };
      }),
    });
  });

  fastify.get('/nova/api/components', async (request, reply) => {
    if (refuseOnPublicBackend(request, reply)) return reply;
    return reply.send({ components: getComponentStatuses() });
  });

  fastify.delete('/nova/api/logs', async (request, reply) => {
    if (refuseUnlessAdmin(request, reply)) return reply;
    clearLogs();
    return reply.send({ ok: true });
  });

  /**
   * GET /nova/api/diagnostics — the structured failure view, most severe first.
   *
   * This is the endpoint that answers the questions the raw log cannot: which endpoints are missing
   * for which build, how often, affecting how many distinct players, and whether it is getting
   * worse. Unlike /nova/api/logs it AGGREGATES, so a problem that happened 700 times is one row with
   * count=700 rather than 700 lines that push everything else out of the buffer.
   *
   * `?category=MISSING` filters to one failure class; `?summary=1` returns only the rollups.
   * Every value is already redacted at write time — no token or raw account id is stored, so this
   * response cannot leak one even though (like the rest of /nova/api/*) it carries no auth.
   */
  fastify.get('/nova/api/diagnostics', async (request, reply) => {
    // Cross-player failures on the coordinator: admin-only there ("a player may not read",
    // DIAGNOSTICS_ARCHITECTURE §3). The coordinator's own dashboard already uses the admin routes.
    if (refuseOnPublicBackend(request, reply)) return reply;
    const q = (request.query || {}) as Record<string, string>;
    const summary = getDiagnosticsSummary();
    if (q.summary === '1') return reply.send({ summary });

    const limit = parseInt(q.limit || '200', 10);
    return reply.send({
      summary,
      entries: getDiagnostics({
        category: q.category as DiagnosticCategory | undefined,
        limit: isNaN(limit) ? 200 : limit,
      }),
    });
  });

  fastify.delete('/nova/api/diagnostics', async (request, reply) => {
    if (refuseUnlessAdmin(request, reply)) return reply;
    clearDiagnostics();
    return reply.send({ ok: true });
  });

  // Editable news feed (data/news.json).
  fastify.get('/nova/api/news', async (_request, reply) => {
    return reply.send({ news: getNews() });
  });

  // Server info card for the launcher.
  /** The locker every account shares. nova-proxy downloads it once and rebuilds full profiles locally. */
  fastify.get('/nova/api/edge/base', async (_request, reply) => reply.send(EDGE_BASE));

  fastify.get('/nova/api/info', async (_request, reply) => {
    return reply.send({
      name: 'Project Nova',
      season: Config.SEASON_NUMBER,
      chapter: Config.CHAPTER_NUMBER,
      build: '7.40',
      version: '4.12.0-2870186',
      uptimeSeconds: Math.floor((Date.now() - START_TIME) / 1000),
      startedAt: new Date(START_TIME).toISOString(),
    });
  });

  // Simple leaderboard (default: wins). ?stat=br_placetop1_...&limit=100
  fastify.get('/nova/api/leaderboard', async (request, reply) => {
    const q = request.query as any;
    const stat = q?.stat || 'br_placetop1_keyboardmouse_m0_playlist_defaultsolo';
    const limit = Math.min(parseInt(q?.limit || '50', 10) || 50, 200);
    const rows = getLeaderboard(stat, limit).map((r, i) => ({
      rank: i + 1,
      accountId: r.accountId,
      displayName: getAccount(r.accountId)?.display_name || 'Player',
      value: r.value,
    }));
    return reply.send({ stat, entries: rows });
  });

  // ───────────────────────────────────────────────────────────────────────────
  //  LOCKER LOOKUP FOR THE GAMESERVER
  //  A private gameserver cannot resolve a player's cosmetics itself: the game's own
  //  AFortPlayerController::GetAthenaLoadoutWithOverrides() needs the player's AthenaProfile
  //  downloaded server-side, which never happens here, so CustomizationLoadout.Character stays
  //  null and Reboot falls back to a RANDOM skin. The Reboot DLL therefore asks us instead,
  //  keyed on the display name it reads out of the joining client's connect URL.
  //
  //  Plain text out, not JSON — the DLL has no parser on this path and one bare CID name
  //  ("CID_386_Athena_Commando_M_StreetOpsStealth") is all it needs to match against the
  //  AthenaCharacterItemDefinition objects already loaded in the game process.
  //  Empty body = "unknown player", which the DLL treats as "leave cosmetics alone".
  fastify.get('/nova/api/locker/character', async (request, reply) => {
    const name = String((request.query as any)?.name || '').trim();
    reply.type('text/plain; charset=utf-8');
    if (!name) return reply.send('');

    const accountId = getAccountIdByDisplayName(name);
    if (!accountId) return reply.send('');

    // Resolves both storage formats (templateId for untouched defaults, item GUID once the player
    // has equipped something) and always yields a real character, so someone who has never opened
    // the locker still gets the season default rather than a random skin.
    return reply.send(getEquippedCharacterId(accountId));
  });

  // FULL loadout for the gameserver: character + backpack + pickaxe + glider + contrail.
  // Plain-text `key=value` lines (the DLL parses without a JSON library). Empty value = that slot
  // has nothing to apply. Same display-name keying as the character endpoint, so it works for any
  // player in the match, not just the host.
  fastify.get('/nova/api/locker/loadout', async (request, reply) => {
    const name = String((request.query as any)?.name || '').trim();
    reply.type('text/plain; charset=utf-8');
    if (!name) return reply.send('');

    const accountId = getAccountIdByDisplayName(name);
    if (!accountId) return reply.send('');

    const c = getEquippedCosmetics(accountId);
    const body = Object.entries(c).map(([k, v]) => `${k}=${v}`).join('\n');
    return reply.send(body);
  });

  // Plain version endpoint (the reference serves this; Nova only had versioncheck).
  fastify.get('/fortnite/api/version', async (_request, reply) => {
    return reply.send({
      app: 'fortnite',
      serverDate: new Date().toISOString(),
      overridePropertiesVersion: 'unknown',
      cln: '5046157',
      build: '444',
      moduleName: 'Fortnite-Core',
      buildDate: '2019-02-14T00:00:00.000Z',
      version: '7.40',
      branch: 'Release-7.40',
      modules: {},
    });
  });
}

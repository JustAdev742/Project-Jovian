import Fastify from 'fastify';
import cors from '@fastify/cors';
import formbody from '@fastify/formbody';
import fs from 'fs';
import path from 'path';
import { Config } from './config';
import { initDatabase, rawDatabase } from './database';
import { durable, durableUrl, startDurable, stopDurable } from './durable';
import { initCommunity } from './services/community/store';
import { communityRoutes, startCommunityClock } from './services/community/community.routes';
import { initDiagnosticStore } from './services/nova/diagnostics.store';
import { doctorDb } from './services/doctor/doctor.store';
import { authMiddleware } from './middleware/auth.middleware';
import { versionRouter } from './middleware/version-router';
import { leanResponses } from './middleware/lean';
import { authRoutes } from './services/auth/auth.routes';
import { launcherAuthRoutes } from './services/auth/launcher.routes';
import { mcpRoutes } from './services/mcp/mcp.routes';
import { lightswitchRoutes } from './services/lightswitch/lightswitch.routes';
import { storefrontRoutes } from './services/storefront/storefront.routes';
import { cloudstorageRoutes } from './services/cloudstorage/cloudstorage.routes';
import { matchmakingRoutes } from './services/matchmaking/matchmaking.routes';
import { socialRoutes } from './services/social/social.routes';
import { entitlementRoutes } from './services/entitlement/entitlement.routes';
import { statsRoutes } from './services/stats/stats.routes';
import { eosRoutes } from './services/eos/eos.routes';
import { startXmppServer, attachXmppWebSocket } from './services/xmpp/xmpp.server';
import { restoreAgent } from './middleware/tab';
import { playRoutes } from './services/play/play.routes';
import { guestRoutes } from './services/play/guest.routes';
import { pairRoutes } from './services/play/pair.routes';
import { lockRoutes } from './services/play/lock';
import { myDriveRoutes } from './services/play/mydrive';
import { trailRoutes } from './services/play/trail.routes';
import { novaRoutes } from './services/nova/nova.routes';
import { diagnosticsRoutes } from './services/nova/diagnostics.routes';
import { doctorRoutes } from './services/doctor/doctor.routes';
import { anticheatRoutes } from './services/anticheat/anticheat.routes';
import { compatRoutes } from './services/compat/compat.routes';
import { discoveryRoutes } from './services/discovery/discovery.routes';
import { partyRoutes } from './services/party/party.routes';
import { latentRoutes } from './services/compat/latent.routes';
import { installLogCapture } from './services/nova/logStore';
import {
  recordDiagnostic, redactSecrets, startDiagnosticPersistence, flushDiagnosticsNow,
} from './services/nova/diagnostics';

// Capture console output into a ring buffer so the launcher can stream live logs.
installLogCapture();

const AGENT_MODE_LABEL = process.env.NOVA_COORDINATOR
  ? `host-agent -> ${process.env.NOVA_COORDINATOR}`
  : 'standalone';

async function main() {
  console.log('╔══════════════════════════════════════════╗');
  console.log('║       PROJECT NOVA — OGFN Backend        ║');
  console.log('║    Chapter 1 Season 7/8 Emulator         ║');
  console.log('║      Full EOS Translation Layer          ║');
  console.log('╚══════════════════════════════════════════╝');
  // Identify the build in the log itself.
  //
  // Every log shared for diagnosis so far has been silent about which launcher produced it, which
  // has meant repeatedly guessing whether a reported failure came from a build containing the
  // relevant fix. A log that cannot identify its own version wastes a round trip every time.
  console.log(`[Version] launcher ${process.env.NOVA_LAUNCHER_VERSION || '(unknown — started outside the launcher)'} · agent ${AGENT_MODE_LABEL}`);

  // Initialize directories and database
  Config.init();
  await initDatabase();
  initCommunity(); // before the restore below, which only fills tables that exist

  // On a host that wipes its disk: bring the saved players back before anything can ask for them.
  if (durableUrl()) {
    initDiagnosticStore(); // its table has to exist to be restored into
    await startDurable(rawDatabase(), doctorDb);
  }

  // Whatever fell due while the server slept happens now, before the first request is answered.
  if (!Config.COORDINATOR_URL) startCommunityClock();

  // Diagnostics become durable here, and only here — the store shares the backend's SQLite file, so
  // it cannot come up before the database does. Everything recorded before this line is still
  // captured in memory; it just is not written until the first flush after startup.
  if (!startDiagnosticPersistence()) {
    console.warn('[Diagnostics] running WITHOUT durable storage — a crash will lose the record of it');
  }

  // Load TLS certs if available
  let httpsOptions: { key: Buffer; cert: Buffer } | undefined;
  const keyPath = path.join(Config.CERTS_DIR, 'server.key');
  const certPath = path.join(Config.CERTS_DIR, 'server.cert');

  if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
    httpsOptions = {
      key: fs.readFileSync(keyPath),
      cert: fs.readFileSync(certPath),
    };
    console.log('[TLS] Self-signed certificates loaded.');
  } else {
    console.warn('[TLS] No certificates found. Run `npm run generate-certs` first.');
    console.warn('[TLS] Starting in HTTP-only mode on port', Config.HTTP_PORT);
  }

  async function buildApp(httpsOpts?: { key: Buffer; cert: Buffer }) {
    const app = Fastify({
      logger: false,
      ...(httpsOpts ? { https: httpsOpts } : {}),
      bodyLimit: 10 * 1024 * 1024, // 10MB
      trustProxy: true,
      maxParamLength: 10000,
      // The client sends several endpoints with a trailing slash (e.g.
      // /launcher/api/public/distributionpoints/). Express-based backends normalise these for free;
      // Fastify does not, so without this they fall through to the not-found handler and the client
      // gets {} where it expects a real payload.
      ignoreTrailingSlash: true,
    });

    // Fix Fastify's FST_ERR_CTP_EMPTY_JSON_BODY
    app.addContentTypeParser('application/json', { parseAs: 'string' }, function (req, body, done) {
      try {
        if (!body || body === '') return done(null, {});
        const json = JSON.parse(body as string);
        done(null, json);
      } catch (err: any) {
        err.statusCode = 400;
        done(err, undefined);
      }
    });

    app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, function (req, body, done) {
      done(null, body);
    });

    app.addContentTypeParser('*', { parseAs: 'buffer' }, function (req, body, done) {
      done(null, body);
    });

    // maxAge: without it the launcher's webview asks permission again before nearly every call.
    await app.register(cors, { origin: true, credentials: true, maxAge: 86400 });
    await app.register(formbody);
    app.addHook('onRequest', async (request) => { restoreAgent(request.raw.headers); }); // before anything asks which version this is
    app.addHook('onRequest', versionRouter);
    leanResponses(app);

    // Global request logger.
    //
    // Two things here are load-bearing and easy to undo by accident:
    //
    // 1. THE URL IS REDACTED. Fortnite 7.40 puts a live bearer token in the URL *path* — every
    //    session ends with `DELETE /account/api/oauth/sessions/kill/eg1~<jwt>`, 76 of them in the
    //    retained cobalt.log. This line used to log `request.url` verbatim into the ring buffer that
    //    GET /nova/api/logs then serves with no Authorization header required, so anyone who could
    //    reach the backend could harvest live session tokens. Verified by planting an `eg1~` canary
    //    and reading it back unauthenticated.
    //
    // 2. THE LOG READS ARE NOT LOGGED. The launcher's Logs tab polls /nova/api/logs every 2500 ms
    //    and each poll used to append its own line, so watching the log evicted the very evidence
    //    being watched for — the buffer's newest 800 entries became mostly the reader's own
    //    requests. Reading a diagnostic surface must not perturb it.
    const SELF_READ_PATHS = ['/nova/api/logs', '/nova/api/components', '/nova/api/diagnostics'];
    app.addHook('onRequest', async (request, reply) => {
      const path = request.url.split('?')[0];
      if (SELF_READ_PATHS.some((p) => path === p || path.startsWith(p + '/'))) return;
      // The host's own health check, every 5s: 17,000 identical lines a day hiding the real ones.
      if (String(request.headers['user-agent'] || '').startsWith('Render/')) return;
      console.log(`[HTTP] ${request.method} ${redactSecrets(request.url)}`);
    });

    // Register all route modules
    await app.register(authRoutes);
    await app.register(launcherAuthRoutes);
    await app.register(mcpRoutes);
    await app.register(lightswitchRoutes);
    await app.register(storefrontRoutes);
    await app.register(cloudstorageRoutes);
    await app.register(matchmakingRoutes);
    await app.register(socialRoutes);
    await app.register(entitlementRoutes);
    await app.register(statsRoutes);
    await app.register(eosRoutes);
    await app.register(novaRoutes);
    await app.register(diagnosticsRoutes);
    await app.register(playRoutes);
    await app.register(guestRoutes);
    await app.register(pairRoutes);
    await app.register(lockRoutes);
    await app.register(myDriveRoutes());
    await app.register(trailRoutes);
    await app.register(doctorRoutes);
    await app.register(communityRoutes);
    await app.register(anticheatRoutes);
    await app.register(compatRoutes);
    await app.register(discoveryRoutes);
    await app.register(partyRoutes);
    // Registered LAST on purpose. Every static route above is claimed first, so the parametric
    // service-prefix routes inside latentRoutes can only ever match what nothing else did.
    await app.register(latentRoutes);

    // Not-found handler — return proper empty responses.
    //
    // The RESPONSE SHAPE IS DELIBERATELY UNCHANGED. A `200 {}` for an unrouted GET is
    // indistinguishable from a real empty result, which is exactly the trap that has cost this
    // project so much time — but it is also what keeps a client that treats 404 as fatal working.
    // The fix is not to start erroring; it is to make the silence countable. Every unrouted call is
    // now recorded as a MISSING diagnostic, aggregated by normalised route so that repeats
    // increment a counter instead of evicting each other from the log buffer.
    app.setNotFoundHandler(async (request, reply) => {
      const safeUrl = redactSecrets(request.url);
      console.log(`[UNHANDLED] ${request.method} ${safeUrl}`);
      recordDiagnostic({
        category: 'MISSING',
        method: request.method,
        url: request.url,
        version: (request as any).gameVersion?.id,
        accountId: (request as any).accountId,
        status: request.method === 'GET' ? 200 : 204,
        detail: 'no route matched; answered by the catch-all',
      });
      if (request.method === 'GET') return reply.send({});
      return reply.status(204).send();
    });

    app.setErrorHandler((error, request, reply) => {
      // Respect an intended status code (e.g. 400/404) instead of masking everything as 500,
      // and don't leak internal error text on real server errors.
      const sc = (error as any).statusCode;
      const status = typeof sc === 'number' && sc >= 400 ? sc : 500;
      console.error(`[ERROR ${status}] ${request.method} ${redactSecrets(request.url)}:`, redactSecrets(error.message || ''));

      // Classify rather than lumping everything together. "500s went up" is not actionable;
      // "AUTH_FAILURE on /account/api/oauth/token for build 7.40 went up" is.
      recordDiagnostic({
        category: status === 401 || status === 403 ? 'AUTH_FAILURE'
          : status >= 500 ? 'INTERNAL_ERROR'
          : 'FAILED',
        method: request.method,
        url: request.url,
        version: (request as any).gameVersion?.id,
        accountId: (request as any).accountId,
        status,
        detail: error.message,
      });
      reply.status(status).send({
        errorCode: status < 500 ? 'errors.com.epicgames.common.bad_request' : 'errors.com.epicgames.common.server_error',
        errorMessage: status < 500 ? (error.message || 'Bad request') : 'Internal server error',
        messageVars: [],
        numericErrorCode: 1000,
        originatingService: 'nova-backend',
        intent: 'prod',
      });
      (request as any).__diagRecorded = true;
    });

    // ── EVERY OTHER FAILURE RESPONSE ─────────────────────────────────────────────────────────────
    //
    // setErrorHandler only fires for THROWN errors. Most of this backend does not throw — it sends:
    //
    //     Errors.unauthorized(reply, '...')   ->  sendEpicError(reply, 401, ...)
    //     return reply.status(403).send({ ... })
    //
    // 51 such sites in `services/` at the time of writing. None of them reached the error handler,
    // so none of them appeared in diagnostics: the dashboard showed unrouted paths and crashes while
    // being blind to every deliberate rejection — 401s from expired tokens, 403s from the admin and
    // ownership guards, 400s from malformed payloads. Those are the failures a player actually hits.
    //
    // onResponse sees the FINAL status whatever produced it, so it catches all three shapes at once.
    // The `__diagRecorded` flag stops the thrown ones being counted twice; their handler above has
    // richer detail (the exception message), so it wins where both would fire.
    //
    // Deliberately not rate-limited here: recordDiagnostic already aggregates by normalised route
    // and increments a counter for repeats, so a client retrying a bad token 200 times is one row
    // with count=200 rather than 200 rows.
    app.addHook('onResponse', async (request, reply) => {
      if ((request as any).__diagRecorded) return;
      const status = reply.statusCode;
      if (status < 400) return;

      recordDiagnostic({
        category: status === 401 || status === 403 ? 'AUTH_FAILURE'
          : status >= 500 ? 'INTERNAL_ERROR'
          : 'FAILED',
        method: request.method,
        url: request.url,
        version: (request as any).gameVersion?.id,
        accountId: (request as any).accountId,
        status,
        detail: 'sent by a route handler (not thrown)',
      });
    });

    return app;
  }

  // Start HTTP server.
  //
  // A FAILED BIND HERE IS FATAL, AND DELIBERATELY SO. This used to log the error and carry on, which
  // produced the worst possible outcome: a live process with no HTTP surface at all. Nothing about
  // it looked wrong from outside — the launcher's port probe saw *someone* listening (the instance
  // that won the race), a process-existence check saw a running backend, and the zombie went on
  // holding an open handle to the SQLite database. That is also the realistic way two processes end
  // up sharing `nova.db`, which is the exact condition measured in ARCHITECTURE.md §4.
  //
  // EADDRINUSE almost always means "another Nova is already serving this port", and in that case
  // the right move is to get out of the way and say so, loudly, with a non-zero exit the launcher
  // or `run-nova.sh` can actually see. A restart loop is noisy; a silent zombie is undiagnosable.
  //
  // HTTPS below stays non-fatal — port 443 is optional (Cobalt redirects everything to HTTP_PORT)
  // and commonly needs privilege, so failing there is expected and harmless.
  let httpServer: any = null;
  try {
    const httpApp = await buildApp();
    await httpApp.listen({ host: Config.HOST, port: Config.HTTP_PORT });
    httpServer = httpApp.server;
    console.log(`\n[Server] Nova Backend (HTTP) running on http://${Config.HOST}:${Config.HTTP_PORT}`);
  } catch (err: any) {
    const where = `${Config.HOST}:${Config.HTTP_PORT}`;
    if (err?.code === 'EADDRINUSE') {
      console.error(`[Server] FATAL: ${where} is already in use — another Nova backend is almost certainly running.`);
      console.error('[Server] Refusing to run without an HTTP surface. Stop the other instance, or set NOVA_PORT.');
    } else if (err?.code === 'EACCES') {
      console.error(`[Server] FATAL: not permitted to bind ${where}. Use a port above 1024 via NOVA_PORT.`);
    } else {
      console.error(`[Server] FATAL: could not bind ${where}:`, err);
    }
    process.exit(1);
  }

  // Start HTTPS server
  if (httpsOptions) {
    try {
      const httpsApp = await buildApp(httpsOptions);
      await httpsApp.listen({ host: Config.HOST, port: Config.HTTPS_PORT });
      const httpsServer = httpsApp.server;
      console.log(`[Server] Nova Backend (HTTPS) running on https://${Config.HOST}:${Config.HTTPS_PORT}`);
      // Attach XMPP WebSocket to HTTPS too
      attachXmppWebSocket(httpsServer, 'HTTPS');
    } catch (err) {
      console.error('[Server] Failed to start HTTPS on port 443:', err);
    }
  }

  console.log('[Server] Target: Chapter 1 Season', Config.SEASON_NUMBER);
  console.log('[Server] All cosmetics: UNLOCKED');
  console.log('[Server] V-Bucks: 999,999');
  // A coordinator (no NOVA_COORDINATOR) verifies everyone's tokens, so it must not use the public
  // placeholder secret. A host agent only signs its own local tokens; the fallback is fine there.
  if (Config.JWT_SECRET_IS_PLACEHOLDER && !Config.COORDINATOR_URL) {
    console.warn('[Security] NOVA_JWT_SECRET is not set: login tokens are signed with the PUBLIC placeholder secret, so anyone can forge one for any account. Set NOVA_JWT_SECRET in .env (KNOWN_ISSUES jwt-secret-public).');
  }
  console.log('[Server] Waiting for game client connections...\n');

  // Attach XMPP WebSocket to the HTTP server (port 3551)
  // Cobalt redirects ALL traffic (incl XMPP WebSocket) to 127.0.0.1:3551
  if (httpServer) attachXmppWebSocket(httpServer, 'HTTP');

  // Also start standalone XMPP on port 80 as fallback
  startXmppServer();
}

// ── PROCESS-LEVEL FAILURE CAPTURE ────────────────────────────────────────────────────────────────
//
// Nothing here existed before. An uncaught exception or an unhandled rejection killed the backend
// with NOTHING recorded anywhere: the diagnostics store is in-memory, so it died with the process,
// and the launcher's agent log was truncated on the next start (fixed separately). The single worst
// class of failure — the one that takes the whole service down — was the one class that left no
// trace at all.
//
// THREE RULES THIS CODE FOLLOWS, because a diagnostic handler that misbehaves is worse than none:
//
//   1. It never swallows a fatal. `uncaughtException` still exits; Node's own guidance is that the
//      process is in an undefined state afterwards, and pretending otherwise trades a visible crash
//      for silent corruption. We record, flush, and let it die.
//   2. It never throws. Every body is wrapped, because an exception raised inside an
//      `uncaughtException` handler is unrecoverable and takes the process down without the record.
//   3. It bounds its own work. No network calls, no awaits that could hang — just an in-memory
//      record and a synchronous console write.

/** Record and print, defensively. Used by every handler below. */
function recordProcessFailure(category: 'INTERNAL_ERROR' | 'CRASH', detail: string, err?: unknown) {
  try {
    const message = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err ?? '');
    // redactSecrets because a stack trace can carry a URL, and this build puts eg1~ tokens in paths.
    const safe = redactSecrets(`${detail} ${message}`.trim()).slice(0, 2000);
    console.error(`[FATAL] ${safe}`);
    recordDiagnostic({
      category,
      method: 'PROCESS',
      url: '/process/uncaught',
      status: 0,
      detail: safe,
    });
    // Write it out NOW rather than waiting for the flush timer. This is the whole reason the durable
    // store exists: the process is about to die, and the record of why is worthless if it dies with
    // it. Synchronous (better-sqlite3), bounded, and non-throwing, which is what rule 3 above allows.
    flushDiagnosticsNow();
  } catch {
    // Deliberately empty and the ONE place that is acceptable: we are already inside a fatal
    // handler, and a failure to record must not replace the crash we were trying to describe.
  }
}

process.on('uncaughtException', (err) => {
  recordProcessFailure('CRASH', 'uncaughtException —', err);

  // Exit non-zero so the supervisor restarts us and a wrapper can tell a crash from a clean stop.
  //
  // NOTE THE ABSENT `.unref()`. The first version of this line was
  // `setTimeout(() => process.exit(1), 100).unref?.()`, and unref means the timer does NOT hold the
  // event loop open — so once the handler returned there was nothing left to run, the process
  // exited NATURALLY WITH CODE 0, and the exit(1) never happened. A crashed backend reported success.
  // Caught by the spawned-process test asserting on the exit code; the console line was there the
  // whole time, which is exactly how it would have gone unnoticed.
  //
  // Keeping the timer referenced holds the loop just long enough for stderr to drain, then exits 1.
  if (durable()) { void stopDurable(4000).finally(() => process.exit(1)); return; }
  setTimeout(() => process.exit(1), 100);
});

process.on('unhandledRejection', (reason) => {
  // NOT fatal. An unhandled rejection is usually a forgotten `await` on a non-critical path, and
  // killing a live match server over one would be a worse outcome than the bug. Recorded loudly
  // instead — Node's default is to print and (in newer versions) throw, and neither leaves a record.
  recordProcessFailure('INTERNAL_ERROR', 'unhandledRejection —', reason);
});

process.on('exit', (code) => {
  // Backstop for every exit path that is not a crash and not a signal — including a plain
  // `process.exit()` from somewhere else in the codebase. Synchronous, which is all an exit handler
  // permits, and a no-op when the flush timer already wrote everything.
  //
  // ORDERING IS LOAD-BEARING AND NOT ACCIDENTAL: this listener is registered while index.ts is
  // evaluated, and database.ts registers its own `process.once('exit')` — which closes the SQLite
  // handle — from inside `initDatabase()`, i.e. later. Node runs exit listeners in registration
  // order, so the flush happens while the database is still open. Moving either registration
  // reverses that and the final write silently becomes a no-op.
  try { flushDiagnosticsNow(); } catch { /* nothing left to do at this point */ }

  // Last line in the log, so "the process is gone" and "the process stopped cleanly" stop looking
  // identical after the fact.
  if (code !== 0) console.error(`[FATAL] process exiting with code ${code}`);
});

let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    // A signalled stop is NOT a crash and must not be recorded as one, or every ordinary restart
    // would show up as an incident and the dashboard would cry wolf. It still flushes, though —
    // a clean restart must not be a reason to lose the diagnostics from before it.
    if (stopping) return;
    stopping = true;
    console.log(`[Server] ${sig} received — shutting down`);
    flushDiagnosticsNow();
    // Render signals before it sleeps, restarts or redeploys, and its disk does not survive that.
    if (!durable()) process.exit(0);
    void stopDurable().then((ok) => {
      console.log(ok ? '[Server] everything saved' : '[Server] stopped with unsaved rows');
      process.exit(0);
    });
  });
}

main().catch((err) => {
  // main()'s own rejection was previously `console.error` and nothing else, so a startup failure —
  // the failure most likely to leave a player with a dead backend — was invisible to diagnostics.
  recordProcessFailure('CRASH', 'startup failed —', err);
  process.exit(1);
});

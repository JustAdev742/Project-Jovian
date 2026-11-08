/**
 * The destructive Nova routes must not be callable by anyone who can reach the server.
 *
 * On the coordinator, Tailscale Funnel publishes every path of 127.0.0.1:3551 to the internet, and
 * that traffic arrives FROM 127.0.0.1 — so "only the local machine can reach it" was never true
 * there. See KNOWN_ISSUES coordinator-local-control-routes-public.
 *
 * Run: npm test
 */
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import Fastify, { FastifyInstance } from 'fastify';

process.env.NOVA_DB_PATH = path.join(os.tmpdir(), `nova-routes-auth-${process.pid}.db`);
process.env.NOVA_AC_ADMIN_SECRET = 'admin-secret-for-this-test-only';
delete process.env.NOVA_REGISTER_SECRET;

let app: FastifyInstance;

before(async () => {
  const { initDatabase } = (await import('../../database')) as any;
  const { novaRoutes } = (await import('./nova.routes')) as any;
  await initDatabase();
  app = Fastify({ logger: false });
  await app.register(novaRoutes);
  await app.ready();
});

describe('DELETE /nova/api/logs and /nova/api/diagnostics', () => {
  for (const url of ['/nova/api/logs', '/nova/api/diagnostics']) {
    test(`${url}: refused without the admin secret`, async () => {
      const res = await app.inject({ method: 'DELETE', url });
      assert.equal(res.statusCode, 403, `anyone could clear ${url}`);
    });

    test(`${url}: refused with a wrong secret`, async () => {
      const res = await app.inject({ method: 'DELETE', url, headers: { 'x-nova-admin': 'nope' } });
      assert.equal(res.statusCode, 403);
    });

    test(`${url}: allowed with the admin secret`, async () => {
      const res = await app.inject({ method: 'DELETE', url, headers: { 'x-nova-admin': 'admin-secret-for-this-test-only' } });
      assert.equal(res.statusCode, 200);
    });
  }
});

describe('what the launcher depends on still works without a secret', () => {
  test('GET /nova/api/logs stays open — the launcher\'s Logs tab reads its local agent with it', async () => {
    const res = await app.inject({ method: 'GET', url: '/nova/api/logs?limit=5' });
    assert.equal(res.statusCode, 200);
    assert.ok(Array.isArray(res.json().logs));
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
//  THE REST OF coordinator-local-control-routes-public. On the coordinator (NOVA_PUBLIC=1) the
//  routes that serve the local machine need the admin secret; on a player's PC nothing changes; and
//  the routes remote agents and launchers DO call on the coordinator stay open there.
// ─────────────────────────────────────────────────────────────────────────────────────────────────
describe('a public backend (NOVA_PUBLIC=1) closes the local-machine routes', () => {
  let pub: FastifyInstance;
  let Config: any;
  const ADMIN = { 'x-nova-admin': 'admin-secret-for-this-test-only' };
  const LOCAL_ROUTES: { method: 'GET' | 'POST'; url: string; payload?: object }[] = [
    { method: 'GET', url: '/nova/api/logs' },
    { method: 'POST', url: '/nova/api/logs/ingest', payload: { source: 'cobalt', entries: ['x'] } },
    { method: 'GET', url: '/nova/api/components' },
    { method: 'GET', url: '/nova/api/diagnostics' },
    { method: 'GET', url: '/nova/api/diagnostics/pending' },
    { method: 'POST', url: '/nova/api/host/config', payload: { clear: true } },
    { method: 'GET', url: '/nova/api/host/status' },
    { method: 'POST', url: '/nova/api/host/ready' },
  ];

  before(async () => {
    ({ Config } = (await import('../../config')) as any);
    const { novaRoutes } = (await import('./nova.routes')) as any;
    const { diagnosticsRoutes } = (await import('./diagnostics.routes')) as any;
    const { matchmakingRoutes } = (await import('../matchmaking/matchmaking.routes')) as any;
    pub = Fastify({ logger: false });
    await pub.register(novaRoutes);
    await pub.register(diagnosticsRoutes);
    await pub.register(matchmakingRoutes);
    await pub.ready();
  });

  const hit = (r: typeof LOCAL_ROUTES[number], headers: Record<string, string> = {}) =>
    pub.inject({ method: r.method, url: r.url, headers, ...(r.payload ? { payload: r.payload } : {}) });

  for (const r of LOCAL_ROUTES) {
    test(`${r.method} ${r.url}: refused from the internet, allowed with the admin secret`, async () => {
      Config.PUBLIC = true;
      try {
        assert.equal((await hit(r)).statusCode, 403, `${r.url} is open to the internet on the coordinator`);
        assert.notEqual((await hit(r, ADMIN)).statusCode, 403, `${r.url} refused even the admin`);
      } finally { Config.PUBLIC = false; }
    });

    test(`${r.method} ${r.url}: unchanged on a player's PC (NOVA_PUBLIC unset)`, async () => {
      Config.PUBLIC = false;
      assert.notEqual((await hit(r)).statusCode, 403, `${r.url} broke for the local launcher`);
    });
  }

  test('what remote agents and launchers call on the coordinator stays open', async () => {
    Config.PUBLIC = true;
    try {
      const serve = await pub.inject({ method: 'GET', url: '/nova/api/host/should-i-serve?accountId=abc&playlist=Playlist_DefaultSolo&region=NAE' });
      assert.notEqual(serve.statusCode, 403, 'should-i-serve is how every host agent asks the coordinator');
      const announce = await pub.inject({ method: 'POST', url: '/nova/api/mesh/announce', payload: { accountId: 'abc' } });
      assert.notEqual(announce.statusCode, 403, 'mesh/announce is how launchers offer to host');
      // In-game diagnostics still reach the coordinator directly from launchers older than the
      // nova-proxy fix; closing this before they update would drop them.
      const local = await pub.inject({ method: 'POST', url: '/nova/api/diagnostics/local', payload: { events: [] } });
      assert.notEqual(local.statusCode, 403);
    } finally { Config.PUBLIC = false; }
  });
});

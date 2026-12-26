#!/usr/bin/env node
/**
 * Copy nova-proxy into the installer payload (Launcher/src-tauri/resources/nova-proxy), which is
 * what every installed launcher actually runs on 127.0.0.1:3551.
 *
 * WHY. The payload copy is gitignored and nothing refreshed it, so it went stale exactly like the
 * backend snapshot, Cobalt and Reboot did before they got their --check (RELEASING.md). Found
 * 2026-11-08: the source has listed /nova/api/diagnostics/local and /pending as LOCAL — so Cobalt's
 * and Reboot's unauthenticated diagnostics stay on the player's machine and reach the coordinator
 * only through the launcher's token-attributed forwarder — but the shipped copy did not, so every
 * in-game diagnostic went straight to the coordinator's open endpoint instead.
 *
 *   node tools/stage-proxy.mjs           copy nova-proxy/{proxy.js, edge.js, old-chat.js, package.json, package-lock.json}
 *   node tools/stage-proxy.mjs --check   exit 1 if any staged file differs from the source
 *
 * node_modules is installed in the payload directory itself (`npm ci` there) and is not copied.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(repo, 'nova-proxy');
const dst = path.join(repo, 'Launcher', 'src-tauri', 'resources', 'nova-proxy');
const SHIP = ['proxy.js', 'edge.js', 'old-chat.js', 'package.json', 'package-lock.json'];
const check = process.argv.includes('--check');

const same = (a, b) => fs.existsSync(b) && Buffer.compare(fs.readFileSync(a), fs.readFileSync(b)) === 0;

if (check) {
  const stale = SHIP.filter((f) => !same(path.join(src, f), path.join(dst, f)));
  if (stale.length) {
    console.error(`[stage-proxy] STALE in the payload: ${stale.join(', ')}. Run: node tools/stage-proxy.mjs`);
    process.exit(1);
  }
  if (!fs.existsSync(path.join(dst, 'node_modules', 'http-proxy'))) {
    console.error('[stage-proxy] the payload has no node_modules/http-proxy. Run `npm ci` in Launcher/src-tauri/resources/nova-proxy');
    process.exit(1);
  }
  console.log(`[stage-proxy] payload matches source (${SHIP.length} files)`);
} else {
  fs.mkdirSync(dst, { recursive: true });
  for (const f of SHIP) fs.copyFileSync(path.join(src, f), path.join(dst, f));
  console.log(`[stage-proxy] staged ${SHIP.join(', ')} -> ${path.relative(repo, dst)}`);
}

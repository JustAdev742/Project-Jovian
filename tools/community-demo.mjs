// The community layer with something in it, for looking at: a throwaway server with votes, events,
// announcements and players, on real routes and a temp database. Nothing touches the real data.
//
//   node tools/community-demo.mjs            (or the community-demo entry in .claude/launch.json)
//   admin page   http://127.0.0.1:3599/nova/api/admin/community   (secret: demo-admin-secret)
//   launcher     VITE_NOVA_COORDINATOR=http://127.0.0.1:3599 npm --prefix Launcher run dev
//                sign in as "ada" / "correct-horse-9" (may vote) or "newbie" (may not)
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const be = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'Main backend');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-community-'));
const URL_ = 'http://127.0.0.1:3599';
const env = { ...process.env, NOVA_DISABLE_STANDALONE_XMPP: '1', NOVA_PORT: '3599', NOVA_DB_PATH: path.join(work, 'demo.db'), NOVA_DOCTOR_DB: path.join(work, 'doctor.db'), NOVA_AC_ADMIN_SECRET: 'demo-admin-secret', NOVA_COORDINATOR: '', NOVA_DATABASE_URL: '' };
const server = spawn(process.execPath, [path.join(be, 'node_modules/tsx/dist/cli.mjs'), 'src/index.ts'], { cwd: be, env, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
process.on('exit', () => { if (server.exitCode === null) spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); });
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(s, () => process.exit(0));
server.on('exit', (c) => process.exit(c ?? 1));

for (let i = 0; ; i++) {
  try { if ((await fetch(`${URL_}/nova/api/info`)).ok) break; } catch { /* not yet */ }
  if (i > 80) { console.error('[demo] the server did not start'); process.exit(1); }
  await new Promise((r) => setTimeout(r, 250));
}
const send = async (url, body, headers = {}) => {
  const r = await fetch(URL_ + url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(`${url}: ${JSON.stringify(j).slice(0, 200)}`);
  return j;
};
const admin = async (url, body = {}) => (await send(`/nova/api/admin/community${url}`, body, { 'x-nova-admin': 'demo-admin-secret' })).result;
const join = async (name) => (await send('/nova/api/launcher/register', { username: name, email: `${name}@example.com`, password: 'correct-horse-9' })).token;
const inHours = (h) => new Date(Date.now() + h * 3_600_000).toISOString();

const players = {};
for (const n of ['ada', 'bram', 'cleo', 'dev', 'esme']) players[n] = await join(n);
const open = { minAccountDays: 0, minPlayDays: 0 };
const ballots = async (vote, picks) => { for (const [n, i] of Object.entries(picks)) await send(`/nova/api/community/votes/${vote.id}/ballot`, { optionId: vote.options[i].id }, { authorization: `bearer ${players[n]}` }); };

const past = await admin('/votes', { title: 'Which mode for the holidays?', options: [{ mode: 'Playlist_Blitz_Solo' }, { mode: 'Playlist_Classic_Solo' }, { mode: 'Playlist_Blades_Solo' }], applyDelayMinutes: 0, featureHours: 96, ...open });
await ballots(past, { ada: 0, bram: 0, cleo: 1, dev: 0, esme: 2 });
await admin(`/votes/${past.id}/close`);
const tie = await admin('/votes', { title: 'When should game nights start?', kind: 'poll', options: [{ label: '7 pm' }, { label: '9 pm' }], ...open });
await ballots(tie, { ada: 0, bram: 1 });
await admin(`/votes/${tie.id}/close`);
const now = await admin('/votes', { title: 'Which mode should we add next?', description: 'The winner is switched on for a week.', options: [{ mode: 'Playlist_Blitz_Duos' }, { mode: 'Playlist_Classic_Squads' }, { mode: 'Playlist_Blades_Duos' }], closesAt: inHours(40), ...open });
await ballots(now, { bram: 1, cleo: 1, dev: 0 });
await admin('/votes', { title: 'Duos or Squads this weekend?', kind: 'poll', options: [{ label: 'Duos' }, { label: 'Squads' }], opensAt: inHours(26), closesAt: inHours(60) });

const live = await admin('/events', { title: 'Boxing Day Blitz', summary: 'Short storms, fast matches, all day.', body: 'Blitz! Solo is switched on for everyone until tonight.\nBring a friend.', modes: ['Playlist_Blitz_Solo'], startsAt: inHours(1), endsAt: inHours(9) });
await admin(`/events/${live.id}/start`);
const next = await admin('/events', { title: 'New Year’s Eve scrims', summary: 'Custom matches with the whole server.', startsAt: inHours(140), endsAt: inHours(145) });
for (const n of ['bram', 'cleo', 'esme']) await send(`/nova/api/community/events/${next.id}/rsvp`, { going: true }, { authorization: `bearer ${players[n]}` });
await admin('/announcements', { title: 'Nova has moved house', body: 'We’re on a new server, so everyone needs launcher 1.9.9 and a new account. Sorry for the hassle!', priority: 5 });
await join('newbie');
console.log(`[demo] ready: ${URL_}/nova/api/admin/community  (demo-admin-secret)`);

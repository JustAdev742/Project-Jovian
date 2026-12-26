/** What versions nobody has played on Nova yet are sent. It proves what Nova sends, not that the game accepts it. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lobbyLook } from './lobby';

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-eras-'));
process.env.NOVA_CLOUDSTORAGE_DIR = path.join(DIR, 'cloud');
process.env.NOVA_DB_PATH = path.join(DIR, 'test.db');
const ua = (v: string) => ({ 'user-agent': `Fortnite/++Fortnite+Release-${v}-CL-12345678 Windows/10.0.19041.1.768.64bit` });
const ME = 'b'.repeat(32);
let app: any; let athena: any;
before(async () => {
  await ((await import('../database')) as any).initDatabase();
  athena = await import('../services/mcp/profiles/athena');
  app = (await import('fastify')).default();
  app.addHook('onRequest', ((await import('../middleware/version-router')) as any).versionRouter);
  for (const [file, name] of [['mcp/mcp.routes', 'mcpRoutes'], ['compat/compat.routes', 'compatRoutes'], ['discovery/discovery.routes', 'discoveryRoutes'], ['social/social.routes', 'socialRoutes']])
    await app.register(((await import(`../services/${file}`)) as any)[name]);
  await app.ready();
});
after(async () => { await app.close(); try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* still open on Windows */ } });

const query = async (v: string, rvn = -1) => (await app.inject({
  method: 'POST', url: `/fortnite/api/game/v2/profile/${ME}/public/QueryProfile?profileId=athena&rvn=${rvn}`, headers: ua(v), payload: {},
})).json();

test('each version sees its own season, and the stored profile stays as it is', async () => {
  for (const [v, season] of [['4.5', 4], ['12.41', 12], ['24.20', 24], ['7.40', 7]] as const)
    assert.equal((await query(v)).profileChanges[0].profile.stats.attributes.season_num, season, v);
  const stored = athena.queryAthenaProfile(ME, -1).profileChanges[0].profile;
  assert.equal(stored.stats.attributes.season_num, 7);
});

test('from 12.20 the client counts commands; before that, profile revisions', async () => {
  const { profileRevision, profileCommandRevision } = await query('7.40');
  assert.notEqual(profileRevision, profileCommandRevision);
  assert.deepEqual((await query('12.10', profileRevision)).profileChanges, []);
  assert.deepEqual((await query('12.20', profileCommandRevision)).profileChanges, [], 'up to date');
  assert.equal((await query('12.20', profileRevision)).profileChanges[0].changeType, 'fullProfileUpdate', 'behind');
  assert.equal((await query('12.20')).profileChanges[0].changeType, 'fullProfileUpdate', 'first time');
});

test('a change made on another version comes back as that version should see it', () => {
  const era = { chapter: 1, season: 4, major: 4, minor: 5, confidence: 'CONFIRMED' };
  const r = athena.fitEnvelope(athena.setItemFavorite(ME, -5, { targetItemId: 'none', bFavorite: true }), era);
  assert.equal(r.profileChanges[0].profile.stats.attributes.season_num, 4);
});

test('items can be hidden and brought back, and it is remembered', async () => {
  const id = Object.keys(athena.queryAthenaProfile(ME, -1).profileChanges[0].profile.items).find((k) => k.startsWith('AthenaCharacter:'));
  const hidden = () => athena.queryAthenaProfile(ME, -1).profileChanges[0].profile.items[id!].attributes.archived;
  athena.setItemsArchived(ME, -1, { itemIds: [id, 'not-mine'], archived: true });
  assert.equal(hidden(), true);
  athena.setItemsArchived(ME, -1, { itemIds: [id], archived: false });
  assert.equal(hidden(), undefined, 'and the item is a plain default one again');
});

test('the lobby picture has the name each season gave it', async () => {
  const look = (major: number, minor: number) => lobbyLook({ major, minor, confidence: 'CONFIRMED' }, 7);
  for (const [major, minor, stage, single] of [
    [1, 10, 'lobbyseason1', false], [7, 40, 'lobbyseason7', false], [9, 21, 'lobbyseason9', false], [9, 41, 'worldcup', true],
    [10, 20, 'seasonx', true], [10, 40, 'seasonx', false], [11, 31, 'winter19', false], [12, 41, 'season12', false],
    [19, 1, 'winter2021', false], [20, 40, 'season20', false], [21, 30, 'season2130', false], [24, 20, 'season2400', false], [27, 11, 'rufus', false],
  ] as const) assert.deepEqual(look(major, minor), { stage, single }, `${major}.${minor}`);
  assert.equal(lobbyLook({ major: 12, minor: 41, confidence: 'UNKNOWN' }, 7).stage, 'lobbyseason12');
  assert.equal(lobbyLook(undefined, 7).stage, 'lobbyseason7');
  const page = (await app.inject({ url: '/content/api/pages/fortnite-game', headers: ua('10.20') })).json();
  assert.equal(page.lobby.stage, 'seasonx');
});

test('later versions are offered the modes, in both forms, and can look them up', async () => {
  const post = async (url: string, payload: any) => { const r = await app.inject({ method: 'POST', url, payload, headers: ua('24.20') }); assert.equal(r.statusCode, 200, url); return r.json(); };
  const all = ['playlist_defaultsolo', 'playlist_defaultduo', 'playlist_defaultsquad'];
  const v1 = await post('/api/v1/discovery/surface/CreativeDiscoverySurface_Frontend', {});
  assert.deepEqual(v1.Panels[0].Pages[0].results.map((r: any) => r.linkData.metadata.matchmaking.override_playlist), all);
  assert.deepEqual((await post(`/fortnite/api/game/v2/creative/discovery/surface/${ME}`, {})).Panels, v1.Panels);
  const v2 = await post('/api/v2/discovery/surface/CreativeDiscoverySurface_Frontend', {});
  const asked = v2.Panels[0].FirstPage.results.map((r: any) => r.linkCode);
  assert.deepEqual(asked, all);
  assert.deepEqual((await post('/links/api/fn/mnemonic', asked.map((mnemonic: string) => ({ mnemonic })))).map((l: any) => l.mnemonic), all);
  assert.deepEqual((await post('/links/api/fn/mnemonic', [{ mnemonic: '1234-5678-9012' }, null])), []);
  assert.equal((await app.inject({ url: '/links/api/fn/mnemonic/playlist_defaultsolo' })).json().linkType, 'BR:Playlist');
  assert.equal((await app.inject({ url: '/links/api/fn/mnemonic/1234-5678-9012' })).json().linkType, 'Creative:Island');
  assert.ok((await app.inject({ url: '/links/api/fn/mnemonic/playlist_defaultsolo/related' })).json().links.playlist_defaultsolo);
  assert.equal((await app.inject({ url: '/fortnite/api/discovery/accessToken/++Fortnite+Release-24.20' })).json().appId, 'Fortnite');
  assert.equal((await post(`/api/v1/links/lock-status/${ME}/check`, { linkCodes: asked })).results.length, 3);
});

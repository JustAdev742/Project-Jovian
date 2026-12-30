/** What the game receives, through the routes it calls. An empty community must change nothing. */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';

const DB = path.join(os.tmpdir(), `nova-projections-${process.pid}.db`);
process.env.NOVA_DB_PATH = DB;
let app: FastifyInstance;
let s: typeof import('./store');
const ini = async () => (await app.inject('/fortnite/api/cloudstorage/system/DefaultGame.ini')).body;
const page = async () => (await app.inject('/content/api/pages/fortnite-game')).json();
let shipped = '';

before(async () => {
  const { Config } = await import('../../config');
  assert.ok(path.resolve(Config.DB_PATH).startsWith(path.resolve(os.tmpdir())), 'refusing to run on a real database');
  await (await import('../../database')).initDatabase();
  s = await import('./store');
  app = Fastify({ logger: false });
  app.addHook('onRequest', (await import('../../middleware/version-router')).versionRouter);
  await app.register((await import('../cloudstorage/cloudstorage.routes')).cloudstorageRoutes);
  await app.register((await import('../social/social.routes')).socialRoutes);
  await app.ready();
  shipped = fs.readFileSync(path.join(Config.CLOUDSTORAGE_DIR, 'DefaultGame.ini'), 'utf8');
});
after(async () => { await app?.close(); for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) { try { fs.unlinkSync(f); } catch { /* fine */ } } });

describe('with nothing set up', () => {
  test('1.10 gets no box to click away when there is nothing to say', async () => {
    const old = async () => (await app.inject({ url: '/content/api/pages/fortnite-game', headers: { 'user-agent': 'game=FortniteGame, engine=UE4, version=4.19.0-3790078+++Fortnite+Release-Cert, platform=Windows, osver=10.0' } })).json();
    const { contentPage } = await import('./projections');
    const quiet = contentPage(undefined, true);
    assert.deepEqual(quiet.messages, []); assert.equal(quiet.login, null);
    assert.ok((await page()).loginmessage, 'other versions still get their welcome');
    const p = await old(); assert.equal(p.loginmessage, undefined); assert.deepEqual(p.battleroyalenews.news.messages, []);
  });
  test('the hotfix is the file on disk, and the news is the welcome', async () => {
    assert.equal(await ini(), shipped);
    const p = await page();
    assert.deepEqual(p.battleroyalenews.news.messages, [{ image: '', hidden: false, _type: 'CommonUI Simple Message Base', adspace: 'NOVA', title: 'Welcome to Project Nova', body: 'Drop in with friends!', spotlight: false }]);
    assert.deepEqual(p.emergencynotice.news.messages, []);
    assert.equal(p.playlistinformation.frontend_matchmaking_header_style, 'None');
    assert.equal(p.playlistinformation.playlist_info.playlists.length, 5);
  });
});

describe('with a featured mode and announcements', () => {
  before(() => {
    s.featureMode({ mode: 'Playlist_Blitz_Solo', hours: 5 });
    s.saveAnnouncement({ title: 'Back online', body: 'New server.', surfaces: ['news', 'urgent', 'login'] });
  });
  test('the menu lists Solo and it, in the format 7.40 ships with', async () => {
    const lines = (await ini()).replace(/\r/g, '').split('\n');
    const i = lines.indexOf('[/Script/FortniteGame.FortGameInstance]');
    assert.deepEqual(lines.slice(i + 1, i + 5), [
      '!FrontEndPlaylistData=ClearArray',
      '+FrontEndPlaylistData=(PlaylistName=Playlist_DefaultSolo, PlaylistAccess=(bEnabled=true, bIsDefaultPlaylist=true, bVisibleWhenDisabled=false, AdvertiseType=None, bDisplayAsLimitedTime=false, DisplayPriority=0))',
      '+FrontEndPlaylistData=(PlaylistName=Playlist_Blitz_Solo, PlaylistAccess=(bEnabled=true, bIsDefaultPlaylist=false, bVisibleWhenDisabled=false, AdvertiseType=New, bDisplayAsLimitedTime=true, DisplayPriority=1))',
      'bBattleRoyaleMatchmakingEnabled=true',
    ]);
    assert.equal(lines.filter((l) => l.startsWith('[/Script/FortniteGame.FortGameInstance]')).length, 1);
  });
  test('the list’s hash is the hash of what is downloaded', async () => {
    const list = (await app.inject('/fortnite/api/cloudstorage/system')).json();
    for (const f of list) {
      const body = (await app.inject(`/fortnite/api/cloudstorage/system/${f.filename}`)).rawPayload;
      assert.equal(crypto.createHash('sha1').update(body).digest('hex'), f.hash, f.filename);
      assert.equal(body.length, f.length);
    }
  });
  test('announcements reach the places chosen for them', async () => {
    const p = await page();
    assert.deepEqual(p.battleroyalenews.news.messages.map((m: any) => m.title), ['Back online', 'Welcome to Project Nova']);
    assert.equal(p.emergencynotice.news.messages[0].title, 'Back online');
    assert.equal(p.loginmessage.loginmessage.message.body, 'New server.');
    assert.equal(p.playlistinformation.frontend_matchmaking_header_text, 'Featured: Blitz! Solo');
    assert.equal(p.playlistinformation.playlist_info.playlists.at(-1).violator, 'FEATURED');
  });
});

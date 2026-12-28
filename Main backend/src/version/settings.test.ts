/** Each era gets the sign-in settings it can use, and the file list always matches what is downloaded. */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fitSettings, extraSettings } from './settings';

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-settings-'));
const UA = {
  '1.10': 'Fortnite/++Fortnite+Release-Cert-CL-3790078 Windows/10.0.26100.1.768.64bit',
  '7.40': 'Fortnite/++Fortnite+Release-7.40-CL-5046157 Windows/10.0.17763.1.256.64bit',
  '4.5': 'Fortnite/++Fortnite+Release-4.5-CL-4166199 Windows/10.0.17763.1.256.64bit',
  '19.40': 'Fortnite/++Fortnite+Release-19.40-CL-19215531 Windows/10.0.19041.1.768.64bit',
  '24.20': 'Fortnite/++Fortnite+Release-24.20-CL-25156858 Windows/10.0.19041.1.768.64bit',
  nobody: 'curl/8.0',
};
let app: any;
before(async () => {
  process.env.NOVA_CLOUDSTORAGE_DIR = path.join(DIR, 'cloud');
  process.env.NOVA_DB_PATH = path.join(DIR, 'test.db');
  const { initDatabase } = (await import('../database')) as any;
  await initDatabase();
  const { versionRouter } = (await import('../middleware/version-router')) as any;
  app = (await import('fastify')).default();
  app.addHook('onRequest', versionRouter);
  await app.register(((await import('../services/cloudstorage/cloudstorage.routes')) as any).cloudstorageRoutes);
  await app.ready();
});
after(async () => { await app.close(); try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* still open on Windows */ } });

async function settings(who: keyof typeof UA): Promise<Record<string, string>> {
  const headers = { 'user-agent': UA[who] };
  const list = (await app.inject({ url: '/fortnite/api/cloudstorage/system', headers })).json();
  const out: Record<string, string> = {};
  for (const f of list) {
    const r = await app.inject({ url: `/fortnite/api/cloudstorage/system/${f.uniqueFilename}`, headers });
    assert.equal(r.statusCode, 200, `${who} ${f.filename}`);
    assert.equal(r.rawPayload.length, f.length, `${who} ${f.filename}: length`);
    assert.equal(crypto.createHash('sha1').update(r.rawPayload).digest('hex'), f.hash, `${who} ${f.filename}: hash`);
    out[f.filename] = r.payload;
  }
  return out;
}

describe('sign-in settings per version', () => {
  test('versions before 7 are sent to the TCP chat, everybody else to the WebSocket', async () => {
    for (const who of ['1.10', '4.5'] as const) {
      const old = (await settings(who))['DefaultEngine.ini'];
      assert.match(old, /ServerAddr="127\.0\.0\.1"/, who);
      assert.match(old, /ServerPort=3553/, who);
      assert.doesNotMatch(old, /ws:\/\/|bEnableWebsockets=true/, who);
    }
    for (const who of ['7.40', '19.40', '24.20', 'nobody'] as const) assert.match((await settings(who))['DefaultEngine.ini'], /ServerAddr="ws:\/\/127\.0\.0\.1:\d+"/, who);
  });

  test('1.10 gets more time to load the island, and nobody else does', async () => {
    assert.match((await settings('1.10'))['DefaultEngine.ini'], /\[\/Script\/OnlineSubsystemUtils\.IpNetDriver\]\nInitialConnectTimeout=240\nConnectionTimeout=240\n/);
    for (const who of ['4.5', '7.40', '19.40', '24.20', 'nobody'] as const) assert.doesNotMatch((await settings(who))['DefaultEngine.ini'], /ConnectTimeout/, who);
  });

  test('7.40 and an unknown client get exactly what is on disk', async () => {
    for (const who of ['7.40', 'nobody'] as const) {
      const got = await settings(who);
      assert.deepEqual(Object.keys(got).sort(), ['DefaultEngine.ini', 'DefaultGame.ini']);
      assert.equal(got['DefaultEngine.ini'], fs.readFileSync(path.join(DIR, 'cloud/DefaultEngine.ini'), 'utf8'));
    }
  });

  test('late versions skip the game choice and may join without a key', async () => {
    const c3 = await settings('19.40'); const c4 = await settings('24.20');
    for (const s of [c3, c4]) assert.match(s['DefaultRuntimeOptions.ini'], /bForceBRMode=true\nbSkipSubgameSelect=true/);
    assert.doesNotMatch(c3['DefaultEngine.ini'], /AllowEncryption/);
    assert.doesNotMatch(c3['DefaultEngine.ini'], /ContentBeacon/);
    assert.match(c4['DefaultEngine.ini'], /\[ConsoleVariables\]\nnet\.AllowEncryption=0\nFortMatchmakingV2\.EnableContentBeacon=0/);
  });

  test('the boundary is 19.30, not 19.00, and a guess changes nothing', () => {
    assert.deepEqual(extraSettings({ major: 19, minor: 20, confidence: 'CONFIRMED' }), []);
    assert.deepEqual(extraSettings({ major: 19, minor: 30, confidence: 'CONFIRMED' }), ['DefaultRuntimeOptions.ini']);
    assert.equal(fitSettings('DefaultEngine.ini', 'ServerPort=1', { major: 1, minor: 10, confidence: 'UNKNOWN' }), 'ServerPort=1');
    assert.equal(fitSettings('DefaultEngine.ini', 'ServerPort=1'), 'ServerPort=1');
  });
});

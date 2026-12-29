import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { pairRoutes, sameHome } from './pair.routes';

let app: FastifyInstance;
before(async () => { app = (await import('fastify')).default({ trustProxy: true }); await app.register(pairRoutes); await app.ready(); });
after(() => app.close());
const ask = async (url: string, payload: object, from = '203.0.113.5') => { const r = await app.inject({ method: 'POST', url: `/nova/api/play/pair${url}`, payload, headers: { 'x-forwarded-for': from } }); return { status: r.statusCode, ...r.json() }; };

test('a computer and a phone on one network find each other, once', async () => {
  const pc = await ask('', { offer: 'v=0 offer' }); assert.equal(pc.status, 200); assert.match(pc.code, /^\d{6}$/);
  assert.deepEqual(await ask('/wait', { code: pc.code, key: pc.key }), { status: 200, ok: true, answer: null });
  const phone = await ask('/take', { code: `${pc.code.slice(0, 3)} ${pc.code.slice(3)}` }); assert.equal(phone.offer, 'v=0 offer');
  assert.equal((await ask('/take', { code: pc.code })).status, 404);
  assert.equal((await ask('/answer', { code: pc.code, answer: 'v=0 answer' })).status, 200); assert.equal((await ask('/answer', { code: pc.code, answer: 'v=0 other' })).status, 404);
  assert.equal((await ask('/wait', { code: pc.code, key: 'wrong' })).status, 404);
  assert.equal((await ask('/wait', { code: pc.code, key: pc.key })).answer, 'v=0 answer'); assert.equal((await ask('/wait', { code: pc.code, key: pc.key })).status, 404);
});
test('somebody on another network gets nothing, even with the right code', async () => {
  const pc = await ask('', { offer: 'v=0 offer' }, '203.0.113.6'), r = await ask('/take', { code: pc.code }, '198.51.100.7');
  assert.equal(r.status, 403); assert.equal(r.offer, undefined); assert.match(r.message, /same Wi-Fi/);
  assert.equal((await ask('/take', { code: pc.code }, '203.0.113.6')).status, 200); // and that didn't use the code up
});
test('two devices that know each other need no code', async () => {
  const bond = 'a1'.repeat(16), at = '203.0.113.20'; assert.equal((await ask('/take', { bond }, at)).status, 404);
  const old = await ask('', { offer: 'v=0 old', bond }, at), pc = await ask('', { offer: 'v=0 new', bond }, at); assert.equal((await ask('/wait', { code: old.code, key: old.key }, at)).status, 404); // only the newest counts
  assert.equal((await ask('/take', { bond }, '198.51.100.21')).status, 403); assert.equal((await ask('/take', { bond: 'b2'.repeat(16) }, at)).status, 404); assert.equal((await ask('/take', { bond: 'a1' }, at)).status, 404);
  const phone = await ask('/take', { bond }, at); assert.equal(phone.offer, 'v=0 new'); assert.equal(phone.code, pc.code); assert.equal((await ask('/take', { bond }, at)).status, 404);
  assert.equal((await ask('/answer', { code: phone.code, answer: 'v=0 answer' }, at)).status, 200); assert.equal((await ask('/wait', { code: pc.code, key: pc.key }, at)).answer, 'v=0 answer');
});
test('codes cannot be guessed, and notes are small', async () => {
  let last = 0; for (let k = 0; k < 21; k++) last = (await ask('/take', { code: '000000' }, '203.0.113.9')).status; assert.equal(last, 429);
  for (const offer of [undefined, '', 'hello', `v=0${'x'.repeat(20_000)}`, 5]) assert.equal((await ask('', { offer }, '203.0.113.10')).status, 400);
  const all = []; for (let k = 0; k < 13; k++) all.push((await ask('', { offer: 'v=0' }, '203.0.113.11')).status); assert.deepEqual(all, [...Array(12).fill(200), 429]);
});
test('which addresses are one home', () => {
  for (const [a, b, is] of [['1.2.3.4', '1.2.3.4', true], ['1.2.3.4', '::ffff:1.2.3.4', true], ['1.2.3.4', '1.2.3.5', false], ['2001:db8:1:2::5', '2001:db8:1:2:a:b:c:d', true], ['2001:db8:1:2::5', '2001:db8:1:3::5', false], ['2001:db8::1', '2001:0db8:0:0:9::', true], ['1.2.3.4', '2001:db8::1', true], ['', '1.2.3.4', false]] as const) assert.equal(sameHome(a, b), is, `${a} ${b}`);
});

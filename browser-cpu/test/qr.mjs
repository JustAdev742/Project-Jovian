// node test/qr.mjs : the QR codes of page/qr.mjs. What is expected here was read back once by another program (OpenCV's reader):
// each code gave its text. So a code that is still the same can still be read.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { drawn, qr } from '../page/qr.mjs';

const known = [['A', 21, 'bc9009ae87ca68f1'], ['https://project-nova-4doh.onrender.com/play/page/#482913', 33, '24611be8023dce1a'], ['https://example.com/' + 'b7'.repeat(50), 45, '97ee7240a14df9c5'], ['x'.repeat(200), 57, '64e9db0f7dcfa486']];
for (const [text, size, sum] of known) {
  const d = qr(text); assert.equal(d.length, size); assert.ok(d.every((r) => r.length === size));
  assert.equal(createHash('sha256').update(d.map((r) => r.map(Number).join('')).join('\n')).digest('hex').slice(0, 16), sum, text);
}
const { size, path } = drawn('A'); assert.equal(size, 29); assert.equal(path.match(/M/g).length, qr('A').flat().filter(Boolean).length); // with an edge of four on every side
assert.throws(() => qr('x'.repeat(214)), /too long/); assert.equal(qr('é'.repeat(100)).length, 57); // counted in bytes
console.log(`${known.length} codes are as they were when another reader could read them`);

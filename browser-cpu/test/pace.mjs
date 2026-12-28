// node test/pace.mjs : the picture's size follows the graphics chip, and does not go back and forth (page/pace.mjs)
import assert from 'node:assert/strict';
import { Pace } from '../page/pace.mjs';

const play = (seconds, cost, p = new Pace(1280, 720), share = () => 1) => { const seen = []; let part = 1; for (let s = 0; s < seconds; s++) { const n = p.feed(cost(part, s), share(part, s)); if (n) { part = (n.width * n.height) / (1280 * 720); seen.push([s, n.width, n.height]); } } return { p, seen }; };
const chip = (ms) => (part) => ms * (0.3 + 0.7 * part);
assert.deepEqual(play(600, () => 8).seen, []); // quick: nothing changes
assert.deepEqual(play(600, () => 20).seen, []); // neither quick nor slow
assert.deepEqual(play(600, () => 0).seen, []); // nothing drawn
assert.deepEqual(play(600, () => 25, undefined, () => 0.75).seen, []); // the processor is the slower one: a smaller picture would not help
{ const { seen } = play(120, chip(30)); assert.deepEqual(seen.map((x) => x[1]), [960]); assert.ok(seen[0][0] >= 25 && seen[0][0] < 35); } // slow: down to what fits, at once, but not while the game still loads
{ const { seen } = play(100, () => 90); assert.deepEqual(seen.map((x) => [x[1], x[2]]), [[800, 448]]); } // very slow: the smallest and no further
{ const { seen } = play(3600, chip(24)); assert.equal(seen.length, 1); } // on the edge: one step, not to and fro
{ const { seen } = play(3600, (part) => 40 * (0.6 + 0.4 * part)); assert.ok(seen.length <= 3 && seen.at(-1)[1] === 800, JSON.stringify(seen)); } // less comes of it than thought: on to the smallest, and it stays
{ const { seen } = play(3600, (part, s) => (s < 60 ? 80 : 6)); assert.ok(seen.length <= 6 && seen.at(-1)[1] === 1280, JSON.stringify(seen)); } // hot for a minute, then fine: it comes back
{ // the game is slow to follow, or goes back to its old size by itself: the steps still count from the size the player chose
  const p = new Pace(1920, 1080), { seen } = play(60, () => 90, p); assert.deepEqual(seen[0].slice(1), [1200, 672]); assert.ok(p.is(1200, 672)); assert.equal(p.at, 3); assert.deepEqual(play(600, () => 90, p).seen, []); // the smallest stays the smallest
  assert.ok(p.is(1920, 1080)); assert.equal(p.at, 0); assert.ok(!p.is(1600, 900)); // that one is the player's
}
console.log('the picture gets smaller when the chip is too slow, and does not go back and forth');

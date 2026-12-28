// The manager of large blocks, against a plain model of memory: nothing may overlap, nothing may get lost, and what is
// handed back must be used again. Run: node test/space.mjs
import { Space, whole } from '../space.mjs';

let seed = 7, top = 0, wrong = 0; const random = (n) => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) % n;
const check = (ok, what) => { if (!ok) { wrong++; if (wrong < 10) console.log('WRONG:', what); } };
const space = new Space((n) => { const at = top; top += n; return at; }), live = new Map(), owner = new Map(); // page -> who has it
let most = 0, held = 0;
for (let k = 0; k < 200000; k++) {
  if (live.size && (random(100) < 49 || live.size > 1500)) {
    const all = live.size, at = [...live.keys()][random(Math.min(all, 64))], size = live.get(at);
    check(space.size(at) === size, `the size of ${at}`); check(space.give(at), `handing back ${at}`); check(!space.give(at), 'handing back twice');
    for (let p = at; p < at + size; p += 65536) owner.delete(p); live.delete(at); held -= size;
  } else {
    const n = 1 + random(random(20) ? 1 << 20 : 1 << 24), size = whole(n), before = top, { at, used } = space.take(n);
    check(used === (at < before), 'whether something was there before');
    for (let p = at; p < at + size; p += 65536) { check(!owner.has(p), `${p} belongs to two`); owner.set(p, at); }
    live.set(at, size); held += size; most = Math.max(most, held);
  }
  if (k % 5000 === 0) { check(space.held === held, 'the sum in use'); check(space.held + space.free === top, 'the sum of everything'); let end = -1; for (const [at, size] of [...space.starts].sort((a, b) => a[0] - b[0])) { check(at > end, 'two free neighbours that are not one'); end = at + size; } }
}
for (const at of [...live.keys()]) space.give(at);
check(space.starts.size === 1 && space.free === top, 'in the end everything is one free place');
console.log(`large blocks: 200000 steps, ${wrong} wrong; asked for ${(top / most).toFixed(2)} times what was in use at most`);
process.exit(wrong ? 1 : 0);

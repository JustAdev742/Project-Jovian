// node test/touch.mjs : fingers become keys, and no key stays down (page/touch.mjs)
import assert from 'node:assert/strict';
import { KEYS, Touch, steer } from '../page/touch.mjs';

const at = (x, y) => [...steer(x, y, 50)].sort().join('+');
assert.equal(at(3, 2), ''); assert.equal(at(0, -50), 'forward'); assert.equal(at(0, 50), 'back'); assert.equal(at(50, 0), 'right'); assert.equal(at(-50, 0), 'left'); assert.equal(at(-50, 4), 'left'); assert.equal(at(-50, -4), 'left');
assert.equal(at(35, -35), 'forward+right'); assert.equal(at(-35, -35), 'forward+left'); assert.equal(at(35, 35), 'back+right'); assert.equal(at(-35, 35), 'back+left'); assert.equal(at(0, -80), 'forward+run'); assert.equal(at(0, 80), 'back');
assert.equal(new Set(Object.values(KEYS).map((k) => k[1])).size, Object.keys(KEYS).length); assert.equal(new Set(Object.values(KEYS).map((k) => k[2])).size, Object.keys(KEYS).length);

// just enough of a page
const element = () => ({ children: [], dataset: {}, hidden: false, listeners: {}, style: { setProperty() {} }, append(...l) { this.children.push(...l); }, replaceChildren() { this.children = []; }, setAttribute(k, v) { this[k] = v; }, addEventListener(t, f) { this.listeners[t] = f; }, getBoundingClientRect: () => ({ x: 0, y: 0, width: 800, height: 360 }) });
const root = element(), down = new Set(), seen = []; let looked = [0, 0];
const t = new Touch(root, { doc: { createElement: element }, press: (k, on) => { assert.notEqual(down.has(k), on, `${k} twice`); on ? down.add(k) : down.delete(k); seen.push(k + (on ? '+' : '-')); }, button: (n, on) => { on ? down.add('mouse' + n) : down.delete('mouse' + n); }, look: (x, y) => { looked = [looked[0] + x, looked[1] + y]; } });
const all = root.children.flatMap((c) => [c, ...c.children]), find = (name) => all.find((c) => c.dataset.does === name), finger = (type, id, x, y, target = root) => root.listeners[type]({ pointerId: id, clientX: x, clientY: y, target, preventDefault() {} });
finger('pointerdown', 1, 100, 200); finger('pointermove', 1, 100, 130); assert.deepEqual([...down], ['forward']); // walk
finger('pointerdown', 2, 700, 200, find('shoot')); assert.ok(down.has('mouse0')); finger('pointermove', 2, 690, 205); assert.deepEqual(looked, [-10, 5]); // shoot and look at once
finger('pointerdown', 3, 600, 100, find('jump')); assert.ok(down.has('jump')); finger('pointerup', 3, 600, 100); assert.ok(!down.has('jump')); finger('pointermove', 1, 170, 200); assert.ok(down.has('right') && !down.has('forward'));
finger('pointerdown', 4, 120, 100); finger('pointermove', 4, 130, 100); assert.deepEqual(looked, [0, 5]); // a second finger on the left looks, it does not walk
t.show(false); assert.equal(down.size, 0, [...down].join()); finger('pointerup', 1, 170, 200); finger('pointerup', 2, 690, 205); assert.equal(down.size, 0); // the menu opens with every finger still down
t.show(true); finger('pointerdown', 5, 500, 300, find('build')); finger('pointerup', 5, 500, 300); assert.equal(find('build')['aria-pressed'], true); assert.equal(down.size, 0);
finger('pointerdown', 6, 700, 200, find('shoot')); finger('pointercancel', 6, 700, 200); assert.equal(down.size, 0); // a call comes in
console.log('fingers become keys, and none of them stays down');

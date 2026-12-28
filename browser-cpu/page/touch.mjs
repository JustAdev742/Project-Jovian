// Playing with fingers. The left thumb moves, wherever it is put down; the right one looks around, and the buttons press the
// keys the game already knows. It is only there while the game holds the mouse: in its menus a tap is a click.
//
// press(key, down): one of KEYS. button(n, down): of the mouse. look(dx, dy): how far the finger went, in dots of the page.

// name: [what it is called on the page, the number Windows has for it, its place on the keyboard]
export const KEYS = { forward: ['W', 87, 0x11], left: ['A', 65, 0x1e], back: ['S', 83, 0x1f], right: ['D', 68, 0x20], run: ['Shift', 16, 0x2a], jump: ['Jump', 32, 0x39], crouch: ['Crouch', 17, 0x1d], use: ['Use', 69, 0x12], reload: ['Reload', 82, 0x13], build: ['Build', 81, 0x10], map: ['Map', 77, 0x32], bag: ['Bag', 73, 0x17], menu: ['Menu', 27, 0x01],
  one: ['1', 49, 2], two: ['2', 50, 3], three: ['3', 51, 4], four: ['4', 52, 5], five: ['5', 53, 6], six: ['6', 54, 7], wall: ['Wall', 112, 0x3b], floor: ['Floor', 113, 0x3c], stairs: ['Stairs', 114, 0x3d], roof: ['Roof', 115, 0x3e] };
const REACH = 56, DEAD = 0.22, FAR = 1.35; // how far the thumb goes for a full step, how little counts as nothing, and how far is running

// Where the thumb is, seen from where it was put down -> the keys that are held. Eight directions, like a keyboard has.
export function steer(dx, dy, reach = REACH) {
  const far = Math.hypot(dx, dy) / reach, keys = new Set(); if (far < DEAD) return keys;
  const part = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)); // 0 is right, 2 is back, -2 is forward
  if (Math.abs(part) <= 1) keys.add('right'); if (Math.abs(part) >= 3) keys.add('left'); if (part >= 1 && part <= 3) keys.add('back'); if (part <= -1 && part >= -3) keys.add('forward');
  if (far > FAR && keys.has('forward')) keys.add('run'); return keys;
}

export class Touch {
  constructor(root, { press, button, look, doc = document }) {
    Object.assign(this, { root, press, button, look, held: new Set(), fingers: new Map(), building: false }); root.replaceChildren();
    const add = (name, words, down, up, more = '') => { const b = doc.createElement('button'); b.type = 'button'; b.className = `${name} ${more}`.trim(); b.textContent = words; b.dataset.does = name; b.tabIndex = -1; this.fingers.set(b, { down, up }); root.append(b); return b; };
    this.knob = doc.createElement('div'); this.knob.className = 'knob'; this.knob.hidden = true; root.append(this.knob);
    const key = (name, more) => add(name, KEYS[name][0], () => this.press(name, true), () => this.press(name, false), more), mouse = (name, words, n) => add(name, words, () => this.button(n, true), () => this.button(n, false), 'big');
    mouse('shoot', 'Shoot', 0); mouse('aim', 'Aim', 2); key('jump', 'big'); for (const k of ['crouch', 'reload', 'use', 'map', 'bag', 'menu']) key(k);
    const slots = doc.createElement('div'), parts = doc.createElement('div'); slots.className = parts.className = 'strip'; root.append(slots, parts); for (const k of ['one', 'two', 'three', 'four', 'five', 'six']) slots.append(key(k)); for (const k of ['wall', 'floor', 'stairs', 'roof']) parts.append(key(k)); parts.hidden = true;
    const build = add('build', KEYS.build[0], () => { this.press('build', true); this.building = !this.building; build.setAttribute('aria-pressed', this.building); slots.hidden = this.building; parts.hidden = !this.building; }, () => this.press('build', false)); build.setAttribute('aria-pressed', 'false');
    this.live = new Map(); // finger -> what it is doing
    for (const [type, go] of [['pointerdown', (e) => this.down(e)], ['pointermove', (e) => this.move(e)], ['pointerup', (e) => this.up(e)], ['pointercancel', (e) => this.up(e)]]) root.addEventListener(type, (e) => { e.preventDefault(); go(e); });
    root.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  show(on) { if (this.root.hidden === !on) return; if (!on) this.rest(); this.root.hidden = !on; }
  rest() { for (const f of [...this.live.values()]) f.does?.up(); this.live.clear(); this.walk(new Set()); this.knob.hidden = true; } // every finger is off: nothing may stay pressed
  walk(keys) { for (const k of this.held) if (!keys.has(k)) this.press(k, false); for (const k of keys) if (!this.held.has(k)) this.press(k, true); this.held = keys; }
  down(e) {
    const does = this.fingers.get(e.target), f = { does, x: e.clientX, y: e.clientY, from: [e.clientX, e.clientY] }; this.root.setPointerCapture?.(e.pointerId);
    if (does) does.down(); else { const r = this.root.getBoundingClientRect(); f.walks = e.clientX - r.x < r.width * 0.42 && ![...this.live.values()].some((o) => o.walks); if (f.walks) { this.knob.hidden = false; this.knob.style.translate = `${e.clientX - r.x}px ${e.clientY - r.y}px`; this.knob.style.setProperty('--x', '0px'); this.knob.style.setProperty('--y', '0px'); } }
    this.live.set(e.pointerId, f);
  }
  move(e) { // a finger that shoots or jumps goes on looking around as well
    const f = this.live.get(e.pointerId); if (!f) return; const dx = e.clientX - f.x, dy = e.clientY - f.y;
    if (f.walks) { const x = e.clientX - f.from[0], y = e.clientY - f.from[1], s = Math.min(1, REACH / (Math.hypot(x, y) || 1)); this.knob.style.setProperty('--x', `${x * s}px`); this.knob.style.setProperty('--y', `${y * s}px`); this.walk(steer(x, y)); return; }
    f.x = e.clientX; f.y = e.clientY; if (dx || dy) this.look(dx, dy);
  }
  up(e) { const f = this.live.get(e.pointerId); if (!f) return; this.live.delete(e.pointerId); if (f.walks) { this.walk(new Set()); this.knob.hidden = true; } else f.does?.up(); }
}

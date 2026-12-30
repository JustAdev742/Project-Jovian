// What this device did, step by step, kept where it is still there after the browser has closed the tab. A tab that is closed for
// using too much memory gets no chance to say so: the next time the page opens, it finds the unfinished trail and sends it.
// Only steps, sizes and what kind of device it is: no names, no logins.
const KEY = 'nova-trail', MOST = 160;
const read = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
let now = null; const write = () => { try { localStorage.setItem(KEY, JSON.stringify(now)); } catch { /* no room: then there is no trail */ } };

export function begin(what, facts = {}) { now = { what, at: Date.now(), facts, steps: [] }; write(); }
export function step(text) { // the newest ones matter: of a long trail the middle is left out
  if (!now) return; now.steps.push([Date.now() - now.at, String(text).slice(0, 160)]); if (now.steps.length > MOST) now.steps.splice(40, 20); write();
}
export function over() { now = null; try { localStorage.removeItem(KEY); } catch { /* as above */ } } // it ended the way it should
export const last = read;

// What the browser can do here, as far as the layer needs it. deep: also how much it promises to a program, which is only asked when
// no game is going to start, because the answer takes up address space for a while.
export async function device(deep = false) {
  const n = navigator, has = (f) => { try { return !!f(); } catch { return false; } }, card = await n.gpu?.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null);
  const room = (maximum, shared) => has(() => new WebAssembly.Memory({ initial: 16, maximum, shared }));
  return {
    agent: n.userAgent, cores: n.hardwareConcurrency, memory: n.deviceMemory ?? null, screen: `${screen.width}x${screen.height} @${devicePixelRatio}`, pauses: has(() => WebAssembly.Suspending), waits: has(() => Atomics.waitAsync), app: has(() => matchMedia('(display-mode: standalone)').matches),
    ...(deep && { most: [1, 2, 3, 4].filter((g) => room(g * 16384, false)).at(-1) ?? 0, shared: [1, 2, 3, 4].filter((g) => room(g * 16384, true)).at(-1) ?? 0 }), // how many GB a program may be promised
    card: card && { by: card.info?.vendor, kind: card.info?.architecture, can: [...card.features].join(' '), buffer: card.limits.maxBufferSize, side: card.limits.maxTextureDimension2D },
  };
}

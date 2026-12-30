// A service worker: keeps this page on the device, so that it opens while Nova's server is still asleep. It has the page and its programs in
// it, nothing of a game and no login, and always all of one version. When the server answers, its own page is shown, as without this.
const PREFIX = 'nova-page-', WHOLE = '/play/whole', PAGE = '/play/page/', SLOW = 4000; // SLOW: a server that hasn't answered by then is asleep
const opened = new Set(); // the tabs that got their page from here, and get its programs from here too
const mine = async () => (await caches.keys()).filter((k) => k.startsWith(PREFIX)), forget = async (but = '') => { for (const k of await mine()) if (k !== but) await caches.delete(k); };
async function saved() { for (const k of await mine()) { const c = await caches.open(k); if (await c.match(WHOLE)) return c; } return null; }

async function keep(made) { // made: the version that the server has now
  const name = PREFIX + made, c = await caches.open(name);
  if (!(await c.match(WHOLE))) {
    const { made: there, files } = await (await fetch('/play/files/', { cache: 'no-store' })).json(); if (there !== made) { await caches.delete(name); return; }
    await Promise.all(Object.entries(files).map(async ([f, tag]) => { // the tag shows that no newer version came in between
      const r = await fetch('/play/' + f, { cache: 'no-cache' }); if (!r.ok || !(r.headers.get('etag') ?? '').includes(tag)) throw new Error(`${f} is another version`); await c.put('/play/' + f, r);
    })); await c.put(WHOLE, new Response(''));
  }
  await forget(name);
}
async function open(e) {
  const there = fetch(e.request), c = await saved().catch(() => null); if (!c) return there;
  const r = await Promise.race([there.catch(() => null), new Promise((yes) => setTimeout(yes, SLOW, null))]);
  if (r && r.status < 500 && r.status !== 429) { if (r.status === 401) await forget(); return r; } // 401: this device was removed
  if (new URL(e.request.url).pathname !== PAGE) return Response.redirect(PAGE, 302);
  opened.add(e.resultingClientId); return c.match(PAGE, { ignoreVary: true });
}
const held = async (request) => (await (await saved())?.match(request, { ignoreSearch: true, ignoreVary: true })) ?? fetch(request);

self.oninstall = () => self.skipWaiting(); self.onactivate = (e) => e.waitUntil(self.clients.claim());
self.onmessage = (e) => { if (/^[\w-]{22}$/.test(e.data?.made)) e.waitUntil(keep(e.data.made).catch(() => {})); }; // it didn't work: then next time
self.onfetch = (e) => {
  const u = new URL(e.request.url); if (u.origin !== location.origin || e.request.method !== 'GET') return;
  if (e.request.mode === 'navigate') { if (/^\/play(\/|\/page\/?)?$/.test(u.pathname)) e.respondWith(open(e)); }
  else if (opened.has(e.clientId) && u.pathname.startsWith('/play/') && u.pathname !== '/play/game/') e.respondWith(held(e.request));
};

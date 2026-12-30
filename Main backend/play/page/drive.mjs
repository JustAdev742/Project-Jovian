// The player's copy of their own game in their own Google Drive. It goes straight between Google and this browser, never
// through Nova. The page only asks for the right to files that it made itself (drive.file), so it can't see anything else there,
// and it never shares them: only who signs in to that Google account gets at the copy.
//
// In Drive it is a folder with: list (as in pack.mjs), index (which pieces lie in which pack), and packs of about 16 MB, in the
// order in which the game reads them, so that what is needed next mostly lies side by side and comes with one question.
import { PIECE, RAW, count } from '../pack.mjs';
import { patient } from './patient.mjs';

const SCOPE = 'https://www.googleapis.com/auth/drive.file', FILES = 'https://www.googleapis.com/drive/v3/files', UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files', FOLDER = 'application/vnd.google-apps.folder';
const NAME = 'Project Nova', LOGIN = 'nova-drive', STATE = 'nova-drive-state', GAP = PIECE, RUN = 8 << 20, IDLE = 20000; // GAP: so many bytes between two pieces are read along rather than asked about twice

// ---- signing in: Google's own page asks, and comes back here with a login that lasts about an hour
const store = (kind) => ({ get: (k) => { try { return kind().getItem(k); } catch { return null; } }, set: (k, v) => { try { if (v === null) kind().removeItem(k); else kind().setItem(k, v); } catch { /* then it is asked again */ } } });
const long = store(() => localStorage), short = store(() => sessionStorage);
// lasting: for a page that is only its owner's. Google then gives a code, with which Nova's server gets logins from then on (the server's play/mydrive.ts).
export function signIn(client, lasting = false) {
  const state = [...crypto.getRandomValues(new Uint8Array(16))].map((n) => n.toString(16).padStart(2, '0')).join(''); short.set(STATE, state);
  location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ client_id: client, redirect_uri: location.origin + location.pathname, response_type: lasting ? 'code' : 'token', scope: SCOPE, state, ...(lasting && { access_type: 'offline', prompt: 'consent' }) })}`);
}
// After coming back. -> null: this isn't that; { ok }, { code } or { wrong }
export function returned() {
  const q = new URLSearchParams(location.hash.slice(1) || location.search); if (!q.has('state') || !(q.has('access_token') || q.has('code') || q.has('error'))) return null;
  history.replaceState(null, '', location.pathname); const state = short.get(STATE); short.set(STATE, null); if (!state || q.get('state') !== state) return { wrong: 'That sign-in didn’t start here. Try again.' };
  if (q.has('error')) return { wrong: q.get('error') === 'access_denied' ? 'Google Drive isn’t connected. You can try again at any time.' : `Google refused the sign-in: ${q.get('error')}.` };
  if (q.has('code')) return { code: q.get('code') };
  if (!(q.get('scope') ?? '').split(' ').includes(SCOPE)) return { wrong: 'Nova needs the permission for its own files in Drive. Connect again and leave it ticked.' };
  long.set(LOGIN, JSON.stringify({ token: q.get('access_token'), until: Date.now() + (Number(q.get('expires_in')) || 3600) * 1000 })); return { ok: true };
}
export function login() { try { const l = JSON.parse(long.get(LOGIN)); return l && l.until > Date.now() + 60000 ? l.token : null; } catch { return null; } }
export const known = () => !!long.get(LOGIN), signOut = () => long.set(LOGIN, null); // known: was connected before, although the login may have run out

// On an approved device: a login from Nova's server, and a new one when the last has run out. refused: one that Google didn't take. null: Google Drive has to be connected again
let lent = null, asking = null;
export async function lentLogin(refused = null) {
  if (lent && lent.token !== refused && lent.until > Date.now() + 60000) return lent.token; return asking ??= fetchLogin(refused).finally(() => { asking = null; });
}
async function fetchLogin(old) {
  const r = await (await patient('/nova/api/play/drive/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(old ? { old } : {}) })).json();
  lent = r.ok ? { token: r.token, until: r.until } : null; if (!r.ok && !r.connect && !r.private) throw new Error('no login'); return lent?.token ?? null;
}

// The same game, but listed differently (a file more or less in the folder shifts all numbers after it): old number -> new one, for every
// file that is in both. null: that is another game
function renumber(before, now) {
  const a = JSON.parse(before), b = JSON.parse(now); if (['version', 'piece', 'name', 'program'].some((k) => a[k] !== b[k]) || !Array.isArray(a.files)) return null;
  const old = new Map(a.files.map((f) => [f.path, f])), to = new Map(); if (old.get(b.program)?.size !== b.files.find((f) => f.path === b.program)?.size) return null;
  for (const f of b.files) { const o = old.get(f.path); if (o?.size === f.size && Number.isSafeInteger(o.first)) for (let k = count(f.size) - 1; k >= 0; k--) to.set(o.first + k, f.first + k); } return to;
}
// ---- the place where a copy lies, as vault.mjs wants it. token: the login, or what gives one
export function drive(token, { files = FILES, upload = UPLOAD } = {}) {
  let folder = null, list = null, index = null, at = new Map(), looked = 0, writing = null, again = false; // list, index: { id, text } and { id, list, packs: [{ id, n: [...], size: [...] }] }. index.list: the list that its numbers are from; -1 there is a piece that isn't used
  async function call(url, { late = 30000, headers, signal, ...more } = {}) {
    const asks = typeof token === 'function', go = async (t) => { if (!t) throw Object.assign(new Error('not connected'), { status: 401, over: true }); return fetch(url, { ...more, headers: { authorization: `Bearer ${t}`, ...headers }, signal: signal ?? AbortSignal.timeout(late) }); };
    const first = asks ? await token() : token; let r = await go(first); if (r.status === 401 && asks) r = await go(await token(first)); if (r.ok) return r;
    const reason = r.status > 401 || r.status === 400 ? (await r.json().catch(() => null))?.error?.errors?.[0]?.reason ?? '' : ''; throw Object.assign(new Error(`${r.status} ${reason}`), { status: r.status, reason, over: r.status === 401, full: /storageQuota/i.test(reason) });
  }
  const find = async (q) => (await (await call(`${files}?${new URLSearchParams({ q: `${q} and trashed = false`, fields: 'files(id,name)', orderBy: 'createdTime', pageSize: '10' })}`)).json()).files ?? [], text = async (id) => (await call(`${files}/${id}?alt=media`)).text();
  const json = (body, method = 'POST') => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  async function make(name, bytes) { // a new file in the folder -> its id
    const r = await call(`${upload}?uploadType=resumable&fields=id`, { ...json({ name, parents: [folder] }), headers: { 'content-type': 'application/json', 'x-upload-content-type': 'application/octet-stream' } }), to = r.headers.get('location');
    if (to) return (await (await call(to, { method: 'PUT', body: bytes, late: 300000 })).json()).id;
    const { id } = await (await call(`${files}?fields=id`, json({ name, parents: [folder] }))).json(); await call(`${upload}/${id}?uploadType=media`, { method: 'PATCH', headers: { 'content-type': 'application/octet-stream' }, body: bytes, late: 300000 }); return id; // a browser that doesn't get to see the address: an empty file first, then what is in it
  }
  function chart() { at = new Map(); for (const p of index.packs) { let from = 0; for (let k = 0; k < p.n.length; k++) { if (p.n[k] >= 0) at.set(p.n[k], { id: p.id, from, size: p.size[k] }); from += p.size[k] % RAW; } } }
  function sound(x) { return Array.isArray(x?.packs) && x.packs.every((p) => typeof p.id === 'string' && Array.isArray(p.n) && Array.isArray(p.size) && p.n.length === p.size.length && p.size.every((s) => Number.isSafeInteger(s) && s > 0 && s % RAW <= PIECE)); }
  async function survey() { // what is there now
    folder ??= (await find(`mimeType = '${FOLDER}' and name = '${NAME}'`))[0]?.id ?? null; if (!folder) return false; let all; try { all = await find(`'${folder}' in parents and (name = 'list' or name = 'index')`); } catch (e) { if (e.status !== 404) throw e; folder = null; return false; } const i = all.find((f) => f.name === 'index'), x = i && JSON.parse(await text(i.id)), l = typeof x?.list === 'string' ? { id: x.list } : all.find((f) => f.name === 'list'); if (!l || !i) return false;
    if (list?.id !== l.id) list = { id: l.id, text: await text(l.id) }; if (!sound(x)) return false; index = { id: i.id, list: x.list, packs: x.packs }; chart(); looked = performance.now(); return true;
  }
  async function note() { // writes the index down. Who comes while that is going on shares the next one
    if (writing) { again = true; await writing; if (!again) return writing ?? undefined; } again = false;
    writing = call(`${upload}/${index.id}?uploadType=media`, json({ list: index.list, packs: index.packs }, 'PATCH')).finally(() => { writing = null; }); await writing;
  }
  return {
    lines: 6, some: 48, batch: 16 << 20, most: 128, // Google takes about a second before the first byte of every answer, however small it is: so few questions, each for much
    async look() { try { return (await survey()) ? { offered: true, list: list.text, has: (n) => at.has(n) } : { offered: true, list: null }; } catch (e) { return e.over ? { offered: false } : null; } },
    async read(need, give = () => {}) { // give: gets each piece as soon as it is here, so the first of many doesn't wait for the last
      if (need.some((n) => !at.has(n)) && performance.now() - looked > 4000) await survey(); const by = new Map(), out = []; for (const n of new Set(need)) { const p = at.get(n); if (p) by.set(p.id, [...(by.get(p.id) ?? []), { n, ...p }]); }
      const runs = []; for (const l of by.values()) { l.sort((a, b) => a.from - b.from); let r = null; for (const p of l) { const end = p.from + p.size % RAW; if (r && p.from - r.to <= GAP && end - r.from <= RUN) { r.to = end; r.all.push(p); } else runs.push(r = { id: p.id, from: p.from, to: end, all: [p] }); } }
      await Promise.all(runs.map(async (r) => { 
        const b = new Uint8Array(r.to - r.from), stop = new AbortController(); let got = 0, k = 0, idle = setTimeout(() => stop.abort(), IDLE); // however slow the way is: only when nothing comes any more it is over
        try {
          const s = (await call(`${files}/${r.id}?alt=media`, { headers: { range: `bytes=${r.from}-${r.to - 1}` }, signal: stop.signal })).body.getReader();
          for (;;) {
            const { done, value } = await s.read(); if (done) break; clearTimeout(idle); idle = setTimeout(() => stop.abort(), IDLE); if (got + value.length > b.length) throw new Error('not that part'); b.set(value, got); got += value.length;
            for (; k < r.all.length && r.all[k].from - r.from + r.all[k].size % RAW <= got; k++) { const p = r.all[k], one = { n: p.n, long: p.size, bytes: b.subarray(p.from - r.from, p.from - r.from + p.size % RAW) }; out.push(one); give(one); }
          }
          if (got !== b.length) throw new Error('not that part');
        } finally { clearTimeout(idle); stop.abort(); }
      })); return out;
    },
    async begin(what, replace) {
      if (await survey()) { if (list.text === what) return { ok: true, has: (n) => at.has(n) }; const to = replace ? null : renumber(list.text, what); if (to) { // what is there stays. The index names the new list, so both change with one answer
          const id = await make('list', what), packs = index.packs.map((p) => ({ ...p, n: p.n.map((n) => to.get(n) ?? -1) })), was = list.id; await call(`${upload}/${index.id}?uploadType=media`, json({ list: id, packs }, 'PATCH'));
          list = { id, text: what }; index = { id: index.id, list: id, packs }; chart(); await call(`${files}/${was}`, { method: 'DELETE' }).catch(() => {}); return { ok: true, has: (n) => at.has(n) };
        }
        if (!replace) return { other: true }; await this.forget(); }
      if (folder) await this.forget(); // a beginning without an index is of no use
      folder = (await (await call(`${files}?fields=id`, json({ name: NAME, mimeType: FOLDER }))).json()).id; const i = await make('index', JSON.stringify({ packs: [] })); list = { id: await make('list', what), text: what }; index = { id: i, packs: [] }; chart(); return { ok: true, has: () => false };
    },
    async add(batch) {
      const bytes = new Uint8Array(batch.reduce((n, x) => n + x.bytes.length, 0)); let p = 0; for (const x of batch) { bytes.set(x.bytes, p); p += x.bytes.length; }
      if (!batch.there) { const id = await make(`pack ${batch[0].n}`, bytes); batch.there = true; index.packs.push({ id, n: batch.map((x) => x.n), size: batch.map((x) => x.bytes.length + (x.raw ? RAW : 0)) }); chart(); } await note(); return { ok: true }; // asked again when only the index didn't get there
    },
    async forget() { if (!folder && !(await survey()) && !folder) return true; await call(`${files}/${folder}`, { method: 'DELETE' }); folder = list = index = null; at = new Map(); return true; }, // the folder takes everything in it along
  };
}

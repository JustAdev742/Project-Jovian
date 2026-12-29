// A stand-in for Google Drive's own server, in memory: as much of it as page/drive.mjs uses, with the same questions, answers
// and refusals. fetch(url, options) -> Response. `hides`: whether a page can't see the address for a big upload.
// `fails`: answers to give instead, first one first, each { when(url, options), status, reason, after } (after: it was done all the same).
export class FakeDrive {
  constructor({ token = 'good', hides = false } = {}) { this.token = token; this.hides = hides; this.all = new Map(); this.fails = []; this.asked = []; this.sessions = new Map(); this.next = 1; }
  answer(body, status = 200, headers) { return new Response(body, { status, headers }); }
  no(status, reason = '') { return this.answer(JSON.stringify({ error: { code: status, errors: [{ reason }] } }), status, { 'content-type': 'application/json' }); }
  add({ name = 'Untitled', mimeType = 'application/octet-stream', parents = ['root'] }, bytes = new Uint8Array(0)) { const id = `id${this.next++}`; this.all.set(id, { id, name, mimeType, parents, bytes, made: this.next }); return id; }
  find(q) { // name = '..', mimeType = '..', '..' in parents, trashed = false, with and/or and one pair of brackets
    const one = (s, f) => { s = s.trim().replace(/^\(|\)$/g, ''); if (s.includes(' or ')) return s.split(' or ').some((x) => one(x, f)); let m; if (s === 'trashed = false') return true; if ((m = /^(name|mimeType) = '(.*)'$/.exec(s))) return f[m[1]] === m[2]; if ((m = /^'(.*)' in parents$/.exec(s))) return f.parents.includes(m[1]); throw new Error(`a question it doesn't know: ${s}`); };
    return [...this.all.values()].filter((f) => q.split(' and ').every((s) => one(s, f))).sort((a, b) => a.made - b.made).map(({ id, name }) => ({ id, name }));
  }
  async fetch(url, { method = 'GET', headers = {}, body, signal } = {}) {
    signal?.throwIfAborted(); const u = new URL(url), h = new Headers(headers), path = u.pathname, id = /\/files\/([^/]+)$/.exec(path)?.[1], json = (x) => this.answer(JSON.stringify(x), 200, { 'content-type': 'application/json' }); this.asked.push({ method, path, id, range: h.get('range'), kind: u.searchParams.get('uploadType') });
    const k = this.fails.findIndex((f) => !f.when || f.when(u, { method, range: h.get('range') })), f = k >= 0 && this.fails.splice(k, 1)[0]; if (f && !f.after) return this.no(f.status, f.reason);
    const done = await (async () => {
      if (h.get('authorization') !== `Bearer ${this.token}`) return this.no(401, 'authError'); const bytes = body === undefined ? new Uint8Array(0) : new Uint8Array(await new Response(body).arrayBuffer()), read = () => JSON.parse(new TextDecoder().decode(bytes));
      if (path === '/upload/drive/v3/files' && method === 'POST' && u.searchParams.get('uploadType') === 'resumable') { const s = `s${this.next++}`; this.sessions.set(s, read()); return this.answer('', 200, this.hides ? {} : { location: `${u.origin}${path}?uploadType=resumable&upload_id=${s}` }); }
      if (path === '/upload/drive/v3/files' && method === 'PUT') { const s = this.sessions.get(u.searchParams.get('upload_id')); if (!s) return this.no(404, 'notFound'); this.sessions.delete(u.searchParams.get('upload_id')); return json({ id: this.add(s, bytes) }); }
      if (path === '/upload/drive/v3/files/' + id && method === 'PATCH') { const f = this.all.get(id); if (!f) return this.no(404, 'notFound'); f.bytes = bytes; return json({ id }); }
      if (path === '/drive/v3/files' && method === 'GET') { const q = u.searchParams.get('q'), in_ = /^'([^']+)' in parents/.exec(q)?.[1]; if (in_ && !this.all.has(in_)) return this.no(404, 'notFound'); return json({ files: this.find(q) }); }
      if (path === '/drive/v3/files' && method === 'POST') return json({ id: this.add(read()) });
      const f = id && path === '/drive/v3/files/' + id && this.all.get(id); if (!f) return this.no(404, 'notFound');
      if (method === 'DELETE') { const gone = (x) => { for (const c of [...this.all.values()]) if (c.parents.includes(x)) gone(c.id); this.all.delete(x); }; gone(id); return this.answer(null, 204); }
      if (method === 'GET' && u.searchParams.get('alt') === 'media') { const r = /^bytes=(\d+)-(\d+)$/.exec(h.get('range') ?? ''); if (!r) return this.answer(f.bytes); if (+r[1] >= f.bytes.length) return this.no(416, 'requestedRangeNotSatisfiable'); return this.answer(f.bytes.slice(+r[1], +r[2] + 1), 206); }
      return this.no(400, 'badRequest');
    })(); return f ? this.no(f.status, f.reason) : done;
  }
}

// What goes wrong in a tab, sent to Nova's server while it happens, like the launcher's live reports: the same address, the
// same form, and the same limits (services/doctor on the server). Only problems and a few numbers, never a login.
const EVERY = 20000, MOST = 200, LONGEST = 380;
export const clean = (s) => String(s ?? '').replace(/(AUTH_PASSWORD=|AuthTicket=|ASID=|fltoken=|EncryptionToken=)[^\s"&,}\]]+/g, '$1(hidden)').replace(/eg1~[\w.-]+/g, '(hidden)').replace(/[A-Z]:\\Users\\[^\\\s]+/gi, 'C:\\Users\\(hidden)'); // what lets somebody in, and names
// The lines of the game's own log that say something went wrong.
export const PROBLEM = /: (?:Error|Fatal): |NetworkFailure|TravelFailure|PendingConnectionFailure|Fatal error/;

export class Report {
  constructor({ nova, token, fetch = globalThis.fetch.bind(globalThis), every = EVERY }) {
    Object.assign(this, { nova: nova.replace(/\/$/, ''), token, fetch, lines: new Map(), dropped: 0, rest: 0 });
    this.timer = setInterval(() => this.send(), every); this.timer.unref?.();
  }
  add(sev, rule, text, src = 'client') { // the same line again is counted, not sent again
    const t = clean(text).trim().slice(0, LONGEST), key = `${sev} ${rule} ${t.replace(/^\[[^\]]*\]\[[^\]]*\]/, '')}`, had = this.lines.get(key); if (!t) return;
    if (had) { had.count++; return; } if (this.lines.size >= MOST) { this.dropped++; return; }
    this.lines.set(key, { src, sev, rule, status: 'open', t: new Date().toISOString(), text: t, count: 1 });
  }
  log(text) { for (const l of text.split(/\r?\n/)) if (PROBLEM.test(l)) this.add(/Fatal/.test(l) ? 'P1' : 'P3', 'tab-game-log', l); }
  async send(last = false) {
    if (!this.lines.size || (!last && Date.now() < this.rest)) return;
    const lines = [...this.lines.values()], dropped = this.dropped; this.lines.clear(); this.dropped = 0;
    try {
      const r = await this.fetch(`${this.nova}/nova/api/doctor/ingest`, { method: 'POST', keepalive: last, headers: { 'content-type': 'application/json', authorization: `bearer ${this.token}` }, body: JSON.stringify({ launcher: 'tab', lines, dropped }) });
      if (r.status === 429 || r.status >= 500) throw new Error(`HTTP ${r.status}`);
    } catch { // they wait for the next time, unless there are newer ones by then
      this.rest = Date.now() + 60000; if (last) return;
      for (const l of lines) { const key = `${l.sev} ${l.rule} ${l.text.replace(/^\[[^\]]*\]\[[^\]]*\]/, '')}`, had = this.lines.get(key); if (had) had.count += l.count; else if (this.lines.size < MOST) this.lines.set(key, l); else this.dropped++; }
      this.dropped += dropped;
    }
  }
  close() { clearInterval(this.timer); return this.send(true); }
}

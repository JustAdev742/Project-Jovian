// The matchmaker of a tab that runs its own match. A game that wants to play opens a WebSocket to a matchmaker and waits
// there until it hears where to go. Here nobody has to be found: the game itself becomes the match server (the DLL that
// windows.mjs `bring` loads), and changes to the island on its own. So this only keeps the game waiting until then.
// It looks like a WebSocket to door.mjs, which does not know the difference. The messages are those of Nova's server.
//
// begin() starts the match, and gives a promise: '' when the match server is there, or what went wrong.
export const wantsMatch = (pass) => /mms-player/i.test(pass ?? ''); // what the game shows to a matchmaker, and to nobody else

export class Matchmaker {
  constructor(begin) {
    this.readyState = 0; this.protocol = ''; this.timers = [];
    const ticketId = `nova-ticket-${crypto.randomUUID()}`, status = (payload) => this.#say({ payload, name: 'StatusUpdate' }), queued = (estimatedWaitSec) => status({ state: 'Queued', ticketId, queuedPlayers: 0, estimatedWaitSec, status: {} });
    this.#in(0, () => { this.readyState = 1; this.onopen?.(); });
    this.#in(200, () => status({ state: 'Connecting' })); this.#in(700, () => status({ state: 'Waiting', totalPlayers: 1, connectedPlayers: 1 }));
    this.#in(1200, async () => { // the same ticket every time: a game that sees another one gives up
      queued(0); this.timers.push(setInterval(queued, 10000, 15));
      const wrong = await begin().catch((e) => e.message); if (wrong) this.#over(1013); // the game says that no match was found, and goes back to its lobby
    });
  }
  #in(ms, what) { this.timers.push(setTimeout(what, ms)); }
  #say(m) { if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(m) }); }
  #over(code) { if (this.readyState > 1) return; this.close(); this.onclose?.({ code }); }
  send() {} // what the game tells a matchmaker is not needed here
  close() { this.readyState = 3; for (const t of this.timers) { clearTimeout(t); clearInterval(t); } }
}

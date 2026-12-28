import dgram from 'dgram';
import { randomBytes } from 'crypto';
import { WebSocket } from 'ws';

//==================================================================================================
//  THE HOST'S END OF THE RELAY (see ../relay/relay.ts), in the agent on the PC that runs the match.
//
//  Open for as long as the match runs. Each player from a browser tab gets a UDP socket of its own here, so the
//  match sees one address per player, as it does for everybody else, and nothing in it has to know about tabs.
//==================================================================================================

const LATE = 512 * 1024;      // bytes still waiting to leave
const SILENT_MS = 60_000;     // a player that says nothing for so long has gone; the game itself gives up sooner
const AGAIN_MS = [500, 1000, 2000, 5000, 10_000];

export class RelayHost {
  /** Names this machine's match to the coordinator. Made anew by each agent, and told to nobody else. */
  readonly key = randomBytes(24).toString('hex');
  private ws: WebSocket | null = null;
  private players = new Map<number, { udp: dgram.Socket; heard: number }>();
  private port = 0;
  private tries = 0;
  private again: NodeJS.Timeout | null = null;
  private sweep: NodeJS.Timeout | null = null;

  constructor(private readonly server: string) { }

  get connected(): boolean { return this.ws?.readyState === WebSocket.OPEN; }

  start(port: number): void {
    if (this.port === port) return;
    this.stop();
    this.port = port;
    this.connect();
    this.sweep = setInterval(() => { for (const [id, p] of this.players) if (Date.now() - p.heard > SILENT_MS) this.drop(id); }, 15_000);
    this.sweep.unref();
  }

  stop(): void {
    this.port = 0; this.tries = 0;
    if (this.again) clearTimeout(this.again);
    if (this.sweep) clearInterval(this.sweep);
    this.again = this.sweep = null;
    const ws = this.ws; this.ws = null;
    try { ws?.close(); } catch { /* never opened */ }
    for (const id of [...this.players.keys()]) this.drop(id);
  }

  private connect(): void {
    const ws = this.ws = new WebSocket(`${this.server.replace(/\/$/, '').replace(/^http/, 'ws')}/nova/api/relay/host`, {
      headers: { 'x-nova-relay': this.key }, handshakeTimeout: 20_000, perMessageDeflate: false,
    });
    ws.on('open', () => { this.tries = 0; console.log('[Relay] players in a browser tab can reach this match'); });
    ws.on('message', (m: Buffer) => { if (this.ws === ws && m.length >= 2) this.arrives(m.readUInt16LE(0), m.subarray(2)); });
    ws.on('error', () => { /* 'close' follows */ });
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      for (const id of [...this.players.keys()]) this.drop(id); // the relay numbers them anew
      this.again = setTimeout(() => this.connect(), AGAIN_MS[Math.min(this.tries++, AGAIN_MS.length - 1)]);
      this.again.unref();
    });
  }

  private arrives(id: number, data: Buffer): void {
    if (!data.length) { this.drop(id); return; }
    let p = this.players.get(id);
    if (!p) {
      const udp = dgram.createSocket('udp4');
      p = { udp, heard: 0 };
      this.players.set(id, p);
      udp.on('error', () => this.drop(id));
      udp.on('message', (back) => {
        const ws = this.ws;
        if (!ws || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > LATE) return;
        const out = Buffer.allocUnsafe(2 + back.length);
        out.writeUInt16LE(id, 0); back.copy(out, 2);
        ws.send(out);
      });
      udp.connect(this.port, '127.0.0.1');
      udp.once('connect', () => udp.send(data));
      p.heard = Date.now();
      return;
    }
    p.heard = Date.now();
    try { p.udp.send(data); } catch { /* not connected yet, or just closed: a lost datagram */ }
  }

  private drop(id: number): void {
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);
    try { p.udp.close(); } catch { /* already */ }
  }
}

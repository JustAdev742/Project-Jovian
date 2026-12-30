// How a program's connections leave its worker. The worker that runs a program never stops to receive messages, so another
// one, the carrier, holds the connection, and the two talk through shared memory: one ring for each direction.
//
// A page cannot open ordinary connections. The carrier has one WebSocket to the page's own server, and that opens them.
// Everything that crosses is a record: which connection, what kind, and bytes.
export const OPEN = 1, DATA = 2, END = 3, CLOSE = 4, FAILED = 5; // OPEN: "address port", answered with OPEN or FAILED
const WRITTEN = 0, READ = 1, HEAD = 64, RECORD = 12;
export const PIECE = 1 << 16; // no record carries more than this
// Datagrams have a connection of their own, opened as "udp". Each record is one datagram, and starts with where it goes
// to or came from: four bytes of address and two of port, in the order they have on the network.
export const UDP = 'udp', PLACE = 6;
export const datagram = (ip, port, data) => { const b = new Uint8Array(PLACE + data.length); new DataView(b.buffer).setUint32(0, ip, true); b[4] = port >> 8; b[5] = port & 255; b.set(data, PLACE); return b; };
export const place = (b) => ({ ip: new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true), port: (b[4] << 8) | b[5], data: b.subarray(PLACE) });

export class Ring {
  constructor(buffer) { this.buffer = buffer; this.cells = new Int32Array(buffer, 0, 16); this.bytes = new Uint8Array(buffer, HEAD); this.size = this.bytes.length; }
  static make(size = 1 << 21) { return new Ring(new SharedArrayBuffer(HEAD + size)); } // a power of two

  used() { return (Atomics.load(this.cells, WRITTEN) - Atomics.load(this.cells, READ)) >>> 0; }
  copy(at, bytes, out) { // to or from the ring, which goes round
    const from = (at >>> 0) % this.size, first = Math.min(bytes.length, this.size - from);
    if (out) { bytes.set(this.bytes.subarray(from, from + first)); bytes.set(this.bytes.subarray(0, bytes.length - first), first); } else { this.bytes.set(bytes.subarray(0, first), from); this.bytes.set(bytes.subarray(first), 0); }
  }
  put(id, kind, data) { // false: there is no room now
    const all = RECORD + data.length; if (this.used() + all > this.size) return false;
    const at = Atomics.load(this.cells, WRITTEN), head = new Uint8Array(new Uint32Array([data.length, id, kind]).buffer);
    this.copy(at, head, false); this.copy(at + RECORD, data, false);
    Atomics.store(this.cells, WRITTEN, (at + all) | 0); Atomics.notify(this.cells, WRITTEN); return true;
  }
  take() { // the next record, or null
    if (!this.used()) return null;
    const at = Atomics.load(this.cells, READ), head = new Uint8Array(RECORD); this.copy(at, head, true);
    const [length, id, kind] = new Uint32Array(head.buffer), data = new Uint8Array(length); this.copy(at + RECORD, data, true);
    Atomics.store(this.cells, READ, (at + RECORD + length) | 0); Atomics.notify(this.cells, READ); return { id, kind, data };
  }
  // The side that may stand still: waits until there is room. false: for so many milliseconds nobody has read anything, so nobody will.
  push(id, kind, data = new Uint8Array(0), patience = 5000) {
    for (let read = this.read, from = 0; !this.put(id, kind, data);) { const time = performance.now(); if (!from || this.read !== read) { read = this.read; from = time; } else if (time - from > patience) return false; Atomics.wait(this.cells, READ, read, 50); }
    return true;
  }
  // The side that may not: resolves when the other one has written, or read.
  changed(cell, was) { const w = Atomics.waitAsync(this.cells, cell, was, 1000); return w.async ? w.value : null; }
  get written() { return Atomics.load(this.cells, WRITTEN); }
  get read() { return Atomics.load(this.cells, READ); }
}
export const CELL = { WRITTEN, READ };

// What crosses the WebSocket: the connection's number, the kind, the bytes.
export const pack = (id, kind, data) => { const b = new Uint8Array(5 + data.length); new DataView(b.buffer).setUint32(0, id, true); b[4] = kind; b.set(data, 5); return b; };
export const unpack = (b) => ({ id: new DataView(b.buffer, b.byteOffset, 5).getUint32(0, true), kind: b[4], data: b.subarray(5) });

// A 64-bit Windows program's memory and processor, inside a WebAssembly memory. Functions are translated the first
// time they are called, together with the functions they call, and then stay translated.
import { Body, module } from './wasm.mjs';
import { analyse, frame, UNKNOWN } from './flow.mjs';
import { plan, translate, helpers, CACHE, FIRST, ODD, REGS, SPARE, XMMS, TYPES } from './translate.mjs';

const RAX = 0, RCX = 1, RDX = 2, RSP = 4, GIVEN = [RCX, RDX, 8, 9];
const HOST = 0x7ff000000000; // addresses from here up stand for functions of the host
const CELLS = 0x3000, LOW = 0x10000; // table slots of functions that do not start at a 16th byte
const GB4 = 4294967296;
const MEMORY = { module: 'nova', name: 'memory', memory: { min: 1, max: 65536 } }, TABLE = { module: 'nova', name: 'table', table: { min: 1 } };

export class Machine {
  // megabytes: how much memory to begin with. Never more than 4 GB: an address is its low 32 bits.
  // together: how many functions to translate at once. More makes more calls direct, and the first call slower.
  constructor({ megabytes = 64, together = 64 } = {}) {
    this.memory = new WebAssembly.Memory({ initial: megabytes * 16, maximum: 65536 });
    this.table = new WebAssembly.Table({ initial: 1024, element: 'anyfunc' });
    this.used = 1; this.together = together; // slot 0 stays empty: it means "not translated yet"
    this.slots = new Map(); // address -> table slot
    this.facts = new Map(); // address -> what a caller must know about that function
    this.called = new Set(); this.cells = new Map(); this.hosts = [];
    this.image = this.map = null; this.top = 0x100000; // the first megabyte: the layer's own things, then a stack
    this.stats = { modules: 0, functions: 0, bytes: 0, instructions: 0, ms: 0 };
    this.refresh();
    this.nova = {
      memory: this.memory, table: this.table,
      resolve: (address) => this.resolve(BigInt.asUintN(64, address)),
      stop: (pc, why) => {
        const at = '0x' + BigInt.asUintN(64, pc).toString(16);
        throw new Error(why === 1 ? `an instruction this layer does not know yet, at ${at}: ${this.why(pc)}` : why === 2 ? `a switch went outside its table at ${at}` : `the program stopped itself at ${at}`);
      },
      divide: (by, signed) => this.divide(by, signed),
    };
  }
  refresh() { this.view = new DataView(this.memory.buffer); this.bytes = new Uint8Array(this.memory.buffer); this.regs = new BigInt64Array(this.memory.buffer, REGS, 16); }
  room(end) { // makes sure the memory reaches to `end`
    const missing = end - this.memory.buffer.byteLength;
    if (missing > 0) { this.memory.grow(Math.ceil(missing / 65536)); this.refresh(); }
  }
  reserve(size) { const at = this.top; this.top += Math.ceil(size / 65536) * 65536; this.room(this.top); return at; }
  why(pc) { try { return plan(this.view, Number(pc), this.link(new Map(), new Map())).first.list[0].why ?? 'no translation'; } catch (e) { return e.message; } }

  link(index, facts) {
    return {
      image: this.image, map: this.map,
      isFunction: (a) => this.called.has(a),
      index: (a) => index.get(a) ?? -1,
      cell: (a) => this.cell(a),
      about: (a) => facts.get(a) ?? this.facts.get(a) ?? UNKNOWN,
    };
  }
  cell(a) { // where in memory the table slot of the function at `a` is kept, or 0
    const m = this.map, off = m ? a - m.start : -1;
    if (off >= 0 && off < m.count * 16 && off % 16 === 0) return m.at + off / 4;
    let at = this.cells.get(a);
    if (at === undefined) { at = CELLS + this.cells.size * 4; if (at >= LOW) return 0; this.cells.set(a, at); this.view.setUint32(at, this.slots.get(a) ?? 0, true); }
    return at;
  }
  slot() { if (this.used === this.table.length) this.table.grow(this.table.length); return this.used++; }

  // The table slot of the function at `address`, translated now if nobody has called it before.
  resolve(address) {
    const a = Number(address);
    if (!this.slots.has(a)) { if (a >= HOST) this.wrap(a); else this.compile(a); }
    const s = this.slots.get(a), at = CACHE + (((a % GB4) >>> 4) & 1023) * 8;
    this.view.setUint32(at, a % GB4, true); this.view.setUint32(at + 4, s, true);
    const cell = this.cells.get(a);
    if (cell) this.view.setUint32(cell, s, true);
    return s;
  }

  compile(entry) {
    const t = performance.now(), index = new Map(), facts = new Map(), plans = [], todo = [entry], link = this.link(index, facts);
    this.called.add(entry);
    while (todo.length && plans.length < this.together) {
      const a = todo.shift();
      if (index.has(a) || this.slots.has(a) || a >= HOST) continue;
      index.set(a, FIRST + plans.length);
      const f = plan(this.view, a, link);
      plans.push(f);
      for (const c of f.targets) { this.called.add(c); todo.push(c); }
    }
    // What each function reads and changes depends on the functions it calls, and those may call it in turn. Begin with
    // "nothing" and let it grow until it fits everywhere: first what is changed, then, knowing that, what is read.
    const callers = new Map(plans.map((f) => [f.address, []]));
    for (const f of plans) { facts.set(f.address, { reads: 0, writes: 0, open: false }); for (const c of new Set(f.targets)) callers.get(c)?.push(f); }
    const until = (grew) => { const left = new Set([...plans].reverse()); for (const f of left) { left.delete(f); if (grew(f, facts.get(f.address))) for (const g of callers.get(f.address)) left.add(g); } };
    until((f, old) => {
      const k = frame(f, f.about);
      if (k.open === old.open && k.writes === old.writes) return false;
      facts.set(f.address, k); return true;
    });
    until((f, old) => {
      analyse(f, f.about, old);
      const reads = (old.reads | (f.first.liveIn & ~(1 << RSP))) >>> 0;
      if (old.open || reads === old.reads) return false;
      facts.set(f.address, { ...old, reads }); return true;
    });

    const functions = [...helpers(), ...plans.map((f) => ({ type: 0, body: translate(f, link) }))];
    const slots = plans.map(() => this.slot());
    const code = module({
      types: TYPES,
      imports: [{ module: 'nova', name: 'resolve', func: 1 }, { module: 'nova', name: 'stop', func: 2 }, { module: 'nova', name: 'divide', func: 3 }, MEMORY, TABLE],
      functions, elements: plans.map((f, n) => [slots[n], index.get(f.address)]),
    });
    this.last = code;
    new WebAssembly.Instance(new WebAssembly.Module(code), { nova: this.nova });
    plans.forEach((f, n) => {
      this.slots.set(f.address, slots[n]); this.facts.set(f.address, facts.get(f.address));
      const cell = this.cell(f.address);
      if (cell) this.view.setUint32(cell, slots[n], true);
      this.stats.instructions += f.blocks.reduce((sum, b) => sum + b.list.length, 0);
    });
    this.stats.modules++; this.stats.functions += plans.length; this.stats.bytes += code.length; this.stats.ms += performance.now() - t;
  }

  divide(by, signed) { // 128 bits by 64, for the rare case where rdx is more than a sign
    const v = this.view, d = signed ? by : BigInt.asUintN(64, by), low = v.getBigUint64(SPARE, true);
    if (d === 0n) throw new Error('division by zero');
    const n = ((signed ? v.getBigInt64(SPARE + 8, true) : v.getBigUint64(SPARE + 8, true)) << 64n) | low, q = n / d;
    if (q !== (signed ? BigInt.asIntN(64, q) : BigInt.asUintN(64, q))) throw new Error('division result too large');
    v.setBigInt64(SPARE, BigInt.asIntN(64, q), true); v.setBigInt64(SPARE + 8, BigInt.asIntN(64, n % d), true);
  }

  // A function of the host that the program can call: gets (machine, rcx, rdx, r8, r9) and returns rax.
  host(call) { this.hosts.push(call); return HOST + (this.hosts.length - 1) * 16; }
  wrap(a) {
    const call = this.hosts[(a - HOST) / 16];
    if (!call) throw new Error('call to unknown address 0x' + a.toString(16));
    const run = () => { const value = call(this, ...GIVEN.map((r) => this.regs[r])); if (value !== undefined) this.regs[RAX] = BigInt.asIntN(64, BigInt(value)); };
    const c = new Body(5), s = this.slot();
    [RSP, ...GIVEN].forEach((r, k) => c.i32(0).get(k).mem('i64.store', REGS + r * 8));
    c.call(0).get(0).op('i32.wrap_i64').mem('i64.load').i32(0).mem('i64.load', REGS + RAX * 8);
    const code = module({ types: TYPES, imports: [{ module: 'nova', name: 'run', func: 5 }, MEMORY, TABLE], functions: [{ type: 0, body: c }], elements: [[s, 1]] });
    new WebAssembly.Instance(new WebAssembly.Module(code), { nova: { ...this.nova, run } });
    this.slots.set(a, s);
  }

  // Loads a Windows program file at the address it asks for, and returns its exported functions by name.
  load(file) {
    const v = new DataView(file.buffer, file.byteOffset, file.byteLength), pe = v.getUint32(0x3c, true);
    if (v.getUint32(pe, true) !== 0x4550 || v.getUint16(pe + 4, true) !== 0x8664) throw new Error('not a 64-bit Windows program');
    const head = pe + 24, base = Number(v.getBigUint64(head + 24, true)), at = base % GB4, size = v.getUint32(head + 56, true);
    if (at < this.top) throw new Error('the program wants to be where the layer keeps its own things');
    this.room(at + size);
    this.bytes.set(file.subarray(0, v.getUint32(head + 60, true)), at);
    const sections = head + v.getUint16(pe + 20, true);
    let low = size, high = 0; // where its code is
    for (let n = 0; n < v.getUint16(pe + 6, true); n++) {
      const s = sections + n * 40, to = v.getUint32(s + 12, true), from = v.getUint32(s + 20, true), used = v.getUint32(s + 8, true);
      this.bytes.set(file.subarray(from, from + Math.min(v.getUint32(s + 16, true), used)), at + to);
      if (v.getUint32(s + 36, true) & 0x20000000) { low = Math.min(low, to); high = Math.max(high, to + used); }
    }
    if (!this.image && high > low) {
      const count = Math.ceil((high - low) / 16);
      this.image = { base, low: base + low, high: base + high };
      this.map = { start: base + low, low: (at + low) | 0, count, at: this.reserve(count * 4) };
    }
    const names = {}, table = v.getUint32(head + 112, true), m = this.view;
    if (table) {
      const e = at + table, text = (p) => { let s = ''; for (let c; (c = this.bytes[p++]);) s += String.fromCharCode(c); return s; };
      for (let n = 0; n < m.getUint32(e + 24, true); n++) {
        const ordinal = m.getUint16(at + m.getUint32(e + 36, true) + n * 2, true);
        names[text(at + m.getUint32(at + m.getUint32(e + 32, true) + n * 4, true))] = base + m.getUint32(at + m.getUint32(e + 28, true) + ordinal * 4, true);
      }
    }
    return { base, size, names };
  }

  // Calls a function of the program the way Windows does. Whole numbers only; more than four go on the stack.
  call(address, ...values) {
    this.exit ??= this.host(() => {});
    // The stack grows down inside the first megabyte. A host function that calls back into the program goes on below it.
    const outer = this.running, kept = outer ? this.bytes.slice(REGS, XMMS + 256) : null;
    let sp = (outer ? Number(this.regs[RSP]) : 0x0f0000) - 32 - Math.max(0, values.length - 4) * 8; sp -= sp % 16;
    values.forEach((x, n) => { const w = BigInt.asIntN(64, BigInt(x)); if (n < 4) this.regs[GIVEN[n]] = w; else this.view.setBigInt64(sp + n * 8, w, true); });
    sp -= 8; this.view.setBigInt64(sp, BigInt(this.exit), true);
    this.regs[RSP] = BigInt(sp);
    this.running = true;
    try {
      for (let to = address; to !== this.exit;) {
        const slot = this.resolve(BigInt(to)), at = this.regs[RSP];
        const [back, rax] = this.table.get(slot)(at, ...GIVEN.map((r) => this.regs[r]));
        if (back === -1n) { to = Number(this.view.getBigUint64(ODD, true)); continue; } // it left everything in memory
        this.regs[RAX] = rax; this.regs[RSP] = at + 8n; to = Number(BigInt.asUintN(64, back));
      }
      return this.regs[RAX];
    } finally { this.running = outer; if (kept) this.bytes.set(kept, REGS); }
  }
  xmm(n) { return new DataView(this.memory.buffer, XMMS + n * 16, 16); }
}

// node test/grow.mjs
// Another core makes the program's memory larger at the worst moments. What this core knows of the memory ends too early then,
// until it looks again: reading behind that end stops the program ("Offset is outside the bounds of the DataView"), and writing
// there does nothing at all, without a word. The program grow.exe (test/cores.mjs) does the same with real cores.
globalThis.novaCore = { index: 0, count: 2 };
const { Machine } = await import('../machine.mjs'), { RARE, Rare } = await import('../rare.mjs'), { Common } = await import('../common.mjs'), { CELL } = await import('../core.mjs'), { Threads } = await import('../threads.mjs');
let wrong = 0; const is = (what, got, want) => { const ok = got === want; if (!ok) wrong++; console.log(`${ok ? 'ok   ' : 'WRONG'} ${what}${ok ? '' : `: ${got} instead of ${want}`}`); };
const tight = (m) => { m.memory.grow = (n) => WebAssembly.Memory.prototype.grow.call(m.memory, n === 1024 ? 1 : n); return m; };
const pair = () => { const here = tight(new Machine({ megabytes: 4 })), there = tight(new Machine({ memory: here.memory })); there.refresh(); return { here, there }; };
const behind = (m, p) => p >= m.bytes.length, beyond = (there, here) => { for (;;) { const p = there.reserve(65536); if (behind(here, p)) return p; } }; // new memory that `here` has not heard of

{ // an instruction of the old floating-point unit with its number in new memory
  const { here, there } = pair(), code = here.reserve(65536); here.bytes.set([0xdd, 0x01, 0xc3], code); const p = beyond(there, here); there.view.setFloat64(p, 6.25, true);
  is('the number lies behind what this core knows', behind(here, p), true); let error = ''; try { here.view.setBigUint64(RARE + 8, BigInt(p), true); (here.rare ??= new Rare(here)).run(code, false); } catch (e) { error = e.message; }
  is('a rare instruction reads it', error, ''); is('and has the right number', here.rare.st(0), 6.25);
}
{ // code in new memory
  const { here, there } = pair(), p = beyond(there, here); there.bytes.set([0xb8, 0x2a, 0, 0, 0, 0xc3], p); is('the code lies behind what this core knows', behind(here, p), true); is('it runs', Number(here.call(p)), 42);
}
{ // what every core must hear of is a chain of blocks, and this core adds to it when the last one lies in new memory
  const { here, there } = pair(), a = new Common(here), b = new Common(there); a.release(a.keep('x'.repeat(200))); beyond(there, here);
  b.tell({ first: 1 }); const last = here.cells[CELL.LAST] >>> 0; is('the last block lies behind what this core knows', behind(here, last), true); a.tell({ second: 1 }); b.tell({ third: 1 });
  let p = there.cells[CELL.FIRST] >>> 0, n = 0; for (; p; p = there.cells[p >>> 2] >>> 0) n++; is('all of the chain is there', n, there.cells[CELL.NEWS]);
}
{ // a core is about to sleep, says so, looks once more, and finds a thread that can go on
  const { here, there } = pair(), t = new Threads(here, { idle: () => true }); let p = 0, value; t.waiting = () => false; t.quiet = () => { if (!p) { p = beyond(there, here); there.view.setUint32(p, 7, true); } return 0; };
  t.add(1, async () => { value = await t.wait(() => (p ? here.view.getUint32(here.bytes.length > p ? p : 0, true) : undefined), Infinity, 'something'); is('a thread that goes on knows all of the memory', behind(here, p), false); return 0; }); await t.run();
}
console.log(wrong ? `${wrong} WRONG` : 'ALL RIGHT'); process.exit(wrong ? 1 : 0);

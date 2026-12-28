// node test/missing.mjs [--memory <file>] <program or dll> ... : which instructions of a program the layer does not know, without running it.
// Goes through every function its exception table lists, the way the translator would, and says what it could not read
// or has no translation for. --memory: what the program looks like once it runs, for one that unpacks itself. One function at a time, so it needs little more memory than the program is large.
import fs from 'node:fs';
import path from 'node:path';
import { discover } from '../flow.mjs';
import { knows } from '../translate.mjs';

const args = process.argv.slice(2), memory = args[0] === '--memory' ? args.splice(0, 2)[1] : null;
for (const file of args) {
  const fd = fs.openSync(file, 'r'), head = Buffer.alloc(4096); fs.readSync(fd, head, 0, 4096, 0);
  const pe = head.readUInt32LE(60); if (head.readUInt32LE(pe) !== 0x4550 || head.readUInt16LE(pe + 4) !== 0x8664) { fs.closeSync(fd); continue; }
  const size = head.readUInt32LE(pe + 80), image = new Uint8Array(size + 4096), view = new DataView(image.buffer), first = pe + 24 + head.readUInt16LE(pe + 20), code = [];
  for (let k = 0; k < head.readUInt16LE(pe + 6); k++) {
    const s = first + k * 40, [room, at, length, from] = [8, 12, 16, 20].map((o) => head.readUInt32LE(s + o)), n = Math.min(length, size - at); if (n > 0) fs.readSync(fd, image, at, n, from);
    if (head.readUInt32LE(s + 36) & 0x20000000) code.push([at, at + Math.max(room, length)]);
  }
  fs.closeSync(fd); if (memory) { const m = fs.openSync(memory, 'r'); fs.readSync(m, image, 0, size, 0); fs.closeSync(m); }
  const table = head.readUInt32LE(pe + 24 + 112 + 24), many = head.readUInt32LE(pe + 24 + 112 + 28) / 12, starts = new Set();
  for (let k = 0; k < many; k++) { const a = view.getUint32(table + k * 12, true); if (a) starts.add(a); }
  const low = Math.min(...code.map((c) => c[0])), high = Math.max(...code.map((c) => c[1])), met = new Map(), t = performance.now();
  const note = (what, i, f) => { const m = met.get(what); if (m) { m.n++; if (m.where.length < 4) m.where.push(f); } else met.set(what, { n: 1, pc: i.pc, where: [f] }); };
  for (const f of starts) {
    let shape; try { shape = discover(view, f, (a) => starts.has(a), { base: 0, low, high }); } catch (e) { note(`cannot be followed: ${e.message}`, { pc: f }, f); continue; }
    for (const b of shape.blocks ?? shape) for (const i of b.list) if (i.op === 'missing') note(i.why, i, f); else if (!knows(i)) note(`no translation: ${i.op}${i.s ? ' ' + i.s : ''}`, i, f);
  }
  console.log(`${path.basename(file)}: ${starts.size} functions, ${((performance.now() - t) / 1000).toFixed(1)} s, ${met.size} kinds unknown`);
  for (const [what, m] of [...met].sort((a, b) => b[1].n - a[1].n).slice(0, Number(process.env.MOST ?? 40))) console.log(`  ${String(m.n).padStart(5)}  ${what}   at ${m.pc.toString(16)} [${[...image.subarray(m.pc, m.pc + 8)].map((x) => x.toString(16).padStart(2, '0')).join(' ')}] in ${m.where.map((x) => x.toString(16)).join(' ')}`);
}

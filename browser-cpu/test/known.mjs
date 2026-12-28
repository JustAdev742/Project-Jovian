// node test/known.mjs : every instruction that decode.mjs knows can also be carried out. It tries all one-, two- and
// three-byte codes with every prefix that changes their meaning, and looks for the part of translate.mjs or rare.mjs that does them.
import { Machine } from '../machine.mjs';
import { decode } from '../decode.mjs';
import { knows } from '../translate.mjs';
import { Rare } from '../rare.mjs';

const m = new Machine({ megabytes: 4 }), at = m.reserve(4096), lost = new Map(), unknown = new Map(); let count = 0;
for (const prefix of [[], [0x66], [0xf3], [0xf2]]) for (const wide of [0, 0x48]) for (const map of [[], [0x0f], [0x0f, 0x38], [0x0f, 0x3a]]) for (let op = 0; op < 256; op++) {
  if (!map.length && [0x0f, 0x26, 0x2e, 0x36, 0x3e, 0x64, 0x65, 0x66, 0x67, 0xf0, 0xf2, 0xf3].includes(op) || (!map.length && op >= 0x40 && op < 0x50)) continue;
  for (const form of [0x01, 0xc1]) for (let k = 0; k < 8; k++) {
    const b = [...prefix, ...(wide ? [wide] : []), ...map, op, form | (k << 3), 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]; m.bytes.fill(0, at, at + 32); m.bytes.set(b, at);
    const text = b.slice(0, prefix.length + (wide ? 1 : 0) + map.length + 2).map((x) => x.toString(16).padStart(2, '0')).join(' ');
    let i; try { i = decode(m.view, at); } catch (e) { const why = e.message.replace(/ at [0-9a-f]+.*/, ''); if (!/Error/.test(e.name) || e instanceof TypeError || e instanceof ReferenceError) lost.set(`decode: ${e.message}`, text); else unknown.set(why, [...(unknown.get(why) ?? []), text]); continue; }
    count++;
    if (i.op === undefined) lost.set('no name', text);
    else if (i.op === 'rare') { if (typeof Rare.prototype[i.what] !== 'function') lost.set(`rare ${i.what}`, text); }
    else if (!knows(i)) lost.set(i.op, text);
  }
}
console.log(`${count} forms are known`); for (const [k, v] of lost) console.log(`nothing does ${k}: ${v}`);
if (process.argv[2]) for (const [k, v] of [...unknown].sort((a, b) => b[1].length - a[1].length)) console.log(`${k}: ${v.length} forms, such as ${v.slice(0, 3).join(' | ')}`);
process.exitCode = lost.size ? 1 : 0;

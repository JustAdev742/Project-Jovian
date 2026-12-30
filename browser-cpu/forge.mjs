// Turns small functions, written as text that reads like JavaScript, into one WebAssembly module: for the few loops of the layer's own
// that have to be quick, such as unpacking the saved game (inflate.mjs). Everything is a whole number:
//
//   func sum(at, many) { let n; while (many) { n += u32[at]; at += 4; many -= 1; } return n; }
//
// let: a number of 32 bits, long: one of 64. A local starts at 0 once, when the function begins. u8 u16 u32 u64 s8 s16 are the memory,
// always by the number of the byte. / and % take their numbers as positive, < and > with their sign. There are if, else, while, for,
// break, continue and return, and: copy(to, from, bytes), fill(to, value, bytes), copy16(to, from), low(long), ctz(n), clz(n).
// Every function gives back one number, 0 if it says nothing. NAMES in `given` stand for their numbers.
import { Body, I32, I64, module } from './wasm.mjs';

const RANK = { '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5, '==': 6, '!=': 6, '<': 7, '>': 7, '<=': 7, '>=': 7, '<<': 8, '>>': 8, '>>>': 8, '+': 9, '-': 9, '*': 10, '/': 10, '%': 10 };
const OP = { '|': 'or', '^': 'xor', '&': 'and', '==': 'eq', '!=': 'ne', '<': 'lt_s', '>': 'gt_s', '<=': 'le_s', '>=': 'ge_s', '<<': 'shl', '>>': 'shr_s', '>>>': 'shr_u', '+': 'add', '-': 'sub', '*': 'mul', '/': 'div_u', '%': 'rem_u' };
const LOAD = { u8: 'i32.load8_u', s8: 'i32.load8_s', u16: 'i32.load16_u', s16: 'i32.load16_s', u32: 'i32.load', u64: 'i64.load' }, STORE = { u8: 'i32.store8', u16: 'i32.store16', u32: 'i32.store', u64: 'i64.store' };
const TOKEN = /\s+|\/\/.*|([A-Za-z_]\w*|0x[\da-f]+|\d+)|(>>>=|>>>|<<=|>>=|&&|\|\||[=!<>+\-*/%&|^]=|<<|>>|[-+*/%&|^<>=!~?:;,(){}[\]])/gy;

export function forge(text, given = {}) { // -> the bytes of the module. It wants { m: { memory } }
  const all = []; let m; TOKEN.lastIndex = 0; while (TOKEN.lastIndex < text.length) { const from = TOKEN.lastIndex; m = TOKEN.exec(text); if (!m) throw new Error(`forge: what is ${text.slice(from, from + 30)}`); if (m[1] ?? m[2]) all.push(m[1] ?? m[2]); }
  let p = 0, b = null, names = null, loops = []; const bad = (what) => { throw new Error(`forge: ${what} near ${all.slice(Math.max(0, p - 8), p + 4).join(' ')}`); };
  const is = (t) => all[p] === t && ++p, need = (t) => { if (!is(t)) bad(`${t} is missing`); }, word = () => (/^[A-Za-z_]/.test(all[p] ?? '') ? all[p++] : bad('a name is missing'));
  const heads = new Map(); for (let k = 0; k < all.length; k++) if (all[k] === 'func') { const args = []; let j = k + 3; for (; all[j] !== ')'; j++) if (all[j] !== ',') { const long = all[j] === 'long' && ++j; args.push([all[j], long ? I64 : I32]); } heads.set(all[k + 1], { n: heads.size, args }); }

  // An expression leaves its number on the stack, and says how wide it is.
  const as = (to, has) => { if (to === has) return; b.op(to === I64 ? 'i64.extend_i32_u' : 'i32.wrap_i64'); };
  const number = (t, wide) => { const n = Number(t); if (wide) b.i64(n); else b.i32(n); return wide ? I64 : I32; }, truth = (t) => { if (t === I64) b.i64(0).op('i64.ne'); };
  function one(wide) {
    const t = all[p++]; if (t === '(') { const r = expression(wide); need(')'); return r; }
    if (t === '-') { if (/^\d/.test(all[p])) return number(-Number(all[p++]), wide); b.i32(0); as(I32, one()); b.op('i32.sub'); return I32; } if (t === '~') { as(I32, one()); b.i32(-1).op('i32.xor'); return I32; } if (t === '!') { truth(one()); b.op('i32.eqz'); return I32; }
    if (/^\d/.test(t)) return number(t, wide); if (names.has(t)) { const [n, k] = names.get(t); b.get(n); return k; }
    if (LOAD[t]) { need('['); as(I32, expression()); need(']'); b.mem(LOAD[t]); return t === 'u64' ? I64 : I32; } if (all[p] === '(') return call(t); if (given[t] !== undefined) return number(given[t], wide); return bad(`${t} is not known`);
  }
  function call(t) {
    const args = heads.get(t)?.args.map((a) => a[1]) ?? { copy: [I32, I32, I32], fill: [I32, I32, I32], copy16: [I32, I32], low: [I64], ctz: [0], clz: [0] }[t]; if (!args) bad(`${t} is not known`); need('('); let has = 0; if (t === 'copy16') { as(I32, expression()); need(','); as(I32, expression()); need(')'); b.mem('v128.load').mem('v128.store'); return 0; }
    args.forEach((k, n) => { if (n) need(','); has = expression(k === I64); if (k) as(k, has); }); need(')'); if (heads.has(t)) { b.call(heads.get(t).n); return I32; }
    if (t === 'copy') b.copy(); else if (t === 'fill') b.fill(); else { if (t !== 'low') b.op(`${has === I64 ? 'i64' : 'i32'}.${t}`); as(I32, has); return I32; } return 0;
  }
  function expression(wide = false, rank = 0) {
    let has = one(wide);
    for (;;) {
      const o = all[p], r = RANK[o]; if (rank === 0 && o === '?') { p++; truth(has); b.if(I32); as(I32, expression()); need(':'); b.op('else'); as(I32, expression()); b.end(); return I32; } if (!r || r <= rank) return has; p++;
      if (r < 3) { truth(has); b.if(I32); if (o === '||') b.i32(1).op('else'); truth(expression(false, r)); if (o === '&&') b.op('else').i32(0); b.end(); has = I32; continue; }
      const next = expression(has === I64, r); if (has === I64) as(I64, next); else if (next === I64) bad('a long number on the right only'); b.op(`${has === I64 ? 'i64' : 'i32'}.${OP[o]}`); if (r === 6 || r === 7) has = I32;
    }
  }
  function change(t) { // t = , t += ...
    const [n, k] = names.get(t), o = all[p++]; if (o === '=') { as(k, expression(k === I64)); b.set(n); return; } if (!OP[o.slice(0, -1)]) bad('= is missing');
    b.get(n); as(k, expression(k === I64)); b.op(`${k === I64 ? 'i64' : 'i32'}.${OP[o.slice(0, -1)]}`).set(n);
  }
  function simple() { // without the ; after it
    const t = all[p++]; if (t === 'let' || t === 'long') { do { const n = word(); names.set(n, [b.local(t === 'long' ? I64 : I32), t === 'long' ? I64 : I32]); if (all[p] === '=') change(n); } while (is(',')); return; }
    if (names.has(t)) { change(t); return; }
    if (STORE[t]) {
      need('['); as(I32, expression()); need(']'); const o = all[p++], k = t === 'u64' ? I64 : I32; if (o === '=') { as(k, expression(k === I64)); b.mem(STORE[t]); return; } if (!OP[o.slice(0, -1)]) bad('= is missing');
      const at = b.local(I32); b.tee(at).get(at).mem(LOAD[t]); as(k, expression(k === I64)); b.op(`${k === I64 ? 'i64' : 'i32'}.${OP[o.slice(0, -1)]}`).mem(STORE[t]); return;
    }
    if (all[p] === '(') { if (call(t)) b.op('drop'); return; } bad(`${t} is not known`);
  }
  function round(test, step) { // while and for: what is between the brackets has been read up to `test`
    b.block(); const over = b.depth; b.loop(); const again = b.depth; let last = null; if (test()) { b.op('i32.eqz').brIf(over); }
    if (step) { const from = b.n; step(); last = b.out.slice(from); b.n = from; } /* cut off again: it comes at the end of the loop */ need(')'); b.block(); loops.push([over, b.depth]); statement(); loops.pop(); b.end(); if (last) b.bytes(last); b.br(again).end().end();
  }
  function statement() {
    if (is('{')) { while (!is('}')) statement(); return; } if (is(';')) return;
    if (is('if')) { need('('); truth(expression()); need(')'); b.if(); statement(); if (is('else')) { b.op('else'); statement(); } b.end(); return; }
    if (is('while')) { need('('); round(() => { truth(expression()); return true; }); return; }
    if (is('for')) { need('('); if (!is(';')) { simple(); need(';'); } round(() => { if (is(';')) return false; truth(expression()); need(';'); return true; }, () => { if (all[p] !== ')') do simple(); while (is(',')); }); return; }
    if (all[p] === 'break' || all[p] === 'continue') { if (!loops.length) bad('no loop'); b.br(loops.at(-1)[all[p++] === 'break' ? 0 : 1]); need(';'); return; }
    if (is('return')) { if (is(';')) b.i32(0); else { as(I32, expression()); need(';'); } b.op('return'); return; } simple(); need(';');
  }
  const functions = [], types = []; while (p < all.length) {
    need('func'); const { args } = heads.get(word()); while (!is(')')) p++; names = new Map(args.map(([n, k], at) => [n, [at, k]])); b = new Body(args.length); loops = []; need('{'); while (!is('}')) statement(); b.i32(0); types.push([args.map((a) => a[1]), [I32]]); functions.push({ type: types.length - 1, body: b });
  }
  return module({ types, imports: [{ module: 'm', name: 'memory', memory: given.memory ?? { min: 1 } }], functions, exports: [...heads].map(([n, h]) => [n, h.n]) });
}

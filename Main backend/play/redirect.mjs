// Sends the game's requests to Nova instead of Epic, the way the launcher's Cobalt does it on a PC (Launcher/cobalt,
// seturl.h and oldchat.h). Unreal sends every request through one class and hands it the address with SetURL. The class
// logs a sentence nobody else logs, and the sentence leads to its table of functions:
//
//     sentence -> code that points at it -> start of that function -> table that lists it -> SetURL
//
// Only the table is changed, never the game's code. Proven on 1.10.
const LOW = 4294967296, CLUE = 'Could not set libcurl options for easy handle';
const OURS = /(^|[./])(ol\.epicgames\.(com|net)|epicgames\.dev|on\.epicgames\.com|game-social\.epicgames\.com)$|\.akamaized\.net$|superawesome\.com|ak\.epicgames\.com/i;
// string ChooseMethod(this, offered, encrypted): before Season 3 the chat only signs in on an encrypted line. This one never leaves the PC.
const CHAT = [0x48, 0x89, 0x5c, 0x24, 0x08, 0x57, 0x48, 0x83, 0xec, 0x20, 0x49, 0x8b, 0xf8, 0x48, 0x8b, 0xda, 0x45, 0x84, 0xc9, 0x75, 0x25, 0x44, 0x38, 0x49, 0x70, 0x75, 0x1f, 0x48, 0xc7, 0x42, 0x18, 0x0f, 0, 0, 0];

/** The address to use instead, or '' to leave this one as it is. */
export function instead(address, nova) {
  const m = /^https?:\/\/([^/:?#]+)(?::\d+)?([/?].*)?$/i.exec(address); return m && OURS.test(m[1]) ? nova + (m[2] ?? '/') : '';
}

function parts(w) { // the program's parts in memory: [from, to, is it code]
  const base = w.exe.base % LOW, pe = base + w.u32(base + 0x3c), first = pe + 24 + w.u16(pe + 20), out = [];
  for (let k = 0; k < w.u16(pe + 6); k++) { const s = first + k * 40, how = w.u32(s + 36), from = base + w.u32(s + 12); if (how & 0x40000000) out.push([from, Math.min(from + w.u32(s + 8), base + w.exe.size), !!(how & 0x20000000)]); }
  return { base, high: w.exe.base - base, list: out, unwind: [base + w.u32(pe + 24 + 112 + 24), w.u32(pe + 24 + 112 + 28)] };
}
function sentences({ list }, buffer, words) { // where a text that contains the words starts
  const found = [], first = words.charCodeAt(0);
  for (const [from, to, code] of list) {
    if (code) continue; const t = new Uint16Array(buffer, from, (to - from) >> 1);
    for (let k = t.indexOf(first); k >= 0; k = t.indexOf(first, k + 1)) { let n = 1; while (n < words.length && t[k + n] === words.charCodeAt(n)) n++; if (n < words.length) continue; let s = k; while (s && t[s - 1]) s--; found.push(from + s * 2); }
  }
  return found;
}
function taken({ list }, bytes, use) { // every `lea register, [address]`
  const view = new DataView(bytes.buffer);
  for (const [from, to, code] of list) if (code) for (let k = from; k + 7 <= to; k++) if (bytes[k + 1] === 0x8d && (bytes[k] & 0xfb) === 0x48 && (bytes[k + 2] & 0xc7) === 5) use(k, k + 7 + view.getInt32(k + 3, true));
}
function begins(w, { base, unwind: [table, size] }, at) { // the start of the function an instruction is in, from the table for unwinding
  let low = 0, high = size / 12 - 1; const rva = at - base;
  while (low <= high) {
    const k = (low + high) >> 1; let p = table + k * 12; if (rva < w.u32(p)) { high = k - 1; continue; } if (rva >= w.u32(p + 4)) { low = k + 1; continue; }
    for (let n = 0; n < 32; n++) { const info = base + w.u32(p + 8); if (!((w.u8(info) >> 3) & 4)) return base + w.u32(p); p = info + 4 + 2 * ((w.u8(info + 2) + 1) & ~1); }
    break;
  }
  return 0;
}
function pointers({ list, high }, buffer, wanted) { // where the data holds one of these addresses
  const found = [], top = high / LOW;
  for (const [from, to, code] of list) { if (code) continue; const t = new Uint32Array(buffer, from, ((to - from) >> 3) * 2); for (const v of wanted) for (let k = t.indexOf(v); k >= 0; k = t.indexOf(v, k + 1)) if (!(k & 1) && t[k + 1] === top) found.push(from + k * 4); }
  return found;
}
const quad = (n) => { const b = new DataView(new ArrayBuffer(8)); b.setBigUint64(0, BigInt(n), true); return [...new Uint8Array(b.buffer)]; };
const go = (to) => [0x48, 0xb8, ...quad(to), 0xff, 0xe0]; // mov rax, to; jmp rax
function code(w, bytes) { const p = w.region(4096); w.m.bytes.set(bytes, p); return p; }
function swap(w, place, make) { const to = make(w.u64(place)); w.set64(place, to); }

/** Says what it changed, or null while the program isn't unpacked yet. nova: "http://127.0.0.1:3551" */
export function redirect(w, nova) {
  const p = parts(w), { bytes } = w.m, texts = sentences(p, bytes.buffer, CLUE); if (!texts.length) return null;
  const inside = new Set(); taken(p, bytes, (at, target) => { if (texts.includes(target)) { const f = begins(w, p, at); if (f) inside.add(f); } });
  const places = inside.size ? pointers(p, bytes.buffer, inside) : []; if (!places.length) return null;
  const tables = places.map(() => 0); // tables stand back to back: one starts where the program takes an address, as its constructor does
  taken(p, bytes, (at, target) => { if (!(target & 7)) places.forEach((place, k) => { if (target <= place && target > place - 320 && target > tables[k]) tables[k] = target; }); });
  const k = tables.findIndex((t, n) => t && places[n] - t >= 96); if (k < 0) return null;

  const texts_ = Array.from({ length: 16 }, () => w.region(20480)); let next = 0; // SetURL copies the text, so each is only needed for a moment
  const look = w.m.host(() => {
    const text = w.raw(1), s = Number(BigInt.asUintN(64, text)); // it may not be SetURL (see seturl.h), so only a text that starts with "http" is touched
    try {
      const at = w.u64(s) % LOW, n = w.u32(s + 8), room = w.u32(s + 12); if (n <= 8 || n >= 8192 || room < n || w.wide(at, 4).toLowerCase() !== 'http') return text;
      const to = instead(w.wide(at, n - 1), nova); if (!to || to.length > 9000) return text;
      const t = texts_[next++ & 15]; w.putWide(t + 16, to); w.set64(t, t + 16); w.set32(t + 8, to.length + 1); w.set32(t + 12, to.length + 1); return BigInt(t);
    } catch { return text; }
  });
  // Keeps the four values it was given, asks look() for the text, and goes on to the game's own function.
  const hook = (on) => code(w, [0x48, 0x83, 0xec, 0x48, 0x48, 0x89, 0x4c, 0x24, 0x20, 0x4c, 0x89, 0x44, 0x24, 0x28, 0x4c, 0x89, 0x4c, 0x24, 0x30, 0x48, 0xb8, ...quad(look), 0xff, 0xd0, 0x48, 0x89, 0xc2, 0x48, 0x8b, 0x4c, 0x24, 0x20, 0x4c, 0x8b, 0x44, 0x24, 0x28, 0x4c, 0x8b, 0x4c, 0x24, 0x30, 0x48, 0x83, 0xc4, 0x48, ...go(on)]);
  for (const n of [10, 11]) swap(w, tables[k] + n * 8, hook); // Unreal 5 has one more function before it in some versions, so 11 is watched as well

  let chat = 0; const now = w.m.bytes; // not `bytes`: what was made since then may have moved the program's memory, and then the old view is empty
  for (const [from, to, is] of p.list) { if (!is) continue; for (let a = now.indexOf(CHAT[4], from); a >= 0 && a < to; a = now.indexOf(CHAT[4], a + 1)) if (CHAT.every((b, n) => now[a - 4 + n] === b)) { chat = a - 4; break; } if (chat) break; }
  const lists = chat ? pointers(p, now.buffer, new Set([chat])) : []; for (const place of lists) swap(w, place, (on) => code(w, [0x41, 0xb9, 1, 0, 0, 0, ...go(on)]));
  return `requests go to Nova (entry ${(places[k] - tables[k]) / 8} led to it), chat ${lists.length ? 'may sign in' : 'not found'}`;
}

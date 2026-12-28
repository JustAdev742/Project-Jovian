// The list of loaded programs that Windows keeps for each process, in the documented layout (PEB_LDR_DATA and
// LDR_DATA_TABLE_ENTRY). Some programs walk it themselves instead of asking for a module by name.
//
// Windows' own modules are not files here, their functions belong to the layer. So that they look like any other loaded
// module, each gets a header, a table of functions by name, and for each function a few bytes of code that go on to it.
const HEAD = 0x58, ENTRY = 0x120, STUB = 16;
const NT = /^(Rtl|Nt|Zw|Ldr|Tp|Etw|Csr|Dbg)[A-Z]/, FIRST = ['ntdll', 'kernel32', 'kernelbase'], NAMES = { kernel32: 'KERNEL32.DLL', kernelbase: 'KERNELBASE.dll', user32: 'USER32.dll', gdi32: 'GDI32.dll', advapi32: 'ADVAPI32.dll', shell32: 'SHELL32.dll', ws2_32: 'WS2_32.dll' }; // written as Windows does

export class Modules {
  constructor(windows, block) { this.w = windows; this.block = block; this.at = 0; this.listed = new Set(); this.own = new Map(); }

  // Starts the list with the program itself and the three modules that every program has.
  begin(exe, path) {
    const w = this.w, p = this.at = w.allocate(HEAD, true);
    w.set32(p, HEAD); w.set32(p + 4, 1); for (const n of [0x10, 0x20, 0x30]) { w.set64(p + n, p + n); w.set64(p + n + 8, p + n); }
    w.set64(this.block + 0x18, p); this.add(exe, path);
    for (const id of FIRST) this.system(id);
  }
  // Puts a module at the end of the three lists: in the order they were loaded, by memory, and as they were started.
  add({ base, size, entry }, path) {
    if (!this.at || this.listed.has(base)) return; this.listed.add(base);
    const w = this.w, p = w.allocate(ENTRY, true), name = path.replace(/^.*\\/, '');
    [0, 0x10, 0x20].forEach((n) => { if (n === 0x20 && this.listed.size === 1) return; const head = this.at + 0x10 + n, last = w.u64(head + 8); w.set64(p + n, head); w.set64(p + n + 8, last); w.set64(last, p + n); w.set64(head + 8, p + n); }); // the program itself is not in the third
    w.set64(p + 0x30, base); w.set64(p + 0x38, entry); w.set32(p + 0x40, size); w.set32(p + 0x68, 0x22004); w.set16(p + 0x6c, 0xffff); const at = base % 4294967296; w.set32(p + 0x80, w.u32(at + w.u32(at + 0x3c) + 8));
    [[0x48, path], [0x58, name]].forEach(([n, s]) => { const t = w.allocate(s.length * 2 + 2); w.putWide(t, s); w.set16(p + n, s.length * 2); w.set16(p + n + 2, s.length * 2 + 2); w.set64(p + n + 8, t); });
  }
  // One of Windows' own modules: where it is, making it the first time.
  system(id) {
    let base = this.own.get(id); if (base) return base;
    const w = this.w, names = (FIRST.includes(id) ? Object.keys(w.functions).filter((n) => NT.test(n) === (id === 'ntdll')) : []).sort((a, b) => (a < b ? -1 : 1)), file = NAMES[id] ?? id + '.dll', count = names.length;
    const code = 0x1000, table = code + Math.ceil((count * STUB + 1) / 4096) * 4096, to = table + 40, text = to + count * 4, order = text + count * 4, words = order + count * 2, size = Math.ceil((words + file.length + 1 + names.reduce((n, s) => n + s.length + 1, 0)) / 4096) * 4096;
    base = w.region(size); this.own.set(id, base);
    const v32 = (n, v) => w.set32(base + n, v), v16 = (n, v) => w.set16(base + n, v), put = (n, s) => { w.putNarrow(base + n, s); return n + s.length + 1; };
    v16(0, 0x5a4d); v32(0x3c, 0x80); v32(0x80, 0x4550); v16(0x84, 0x8664); v16(0x86, 2); v32(0x88, 0x5f000000); v16(0x94, 0xf0); v16(0x96, 0x2022); // a 64-bit DLL with two parts
    const h = 0x98; v16(h, 0x20b); v32(h + 4, table - code); v32(h + 20, code); w.set64(base + h + 24, base); v32(h + 32, 4096); v32(h + 36, 512); v16(h + 40, 10); v16(h + 44, 10); v16(h + 48, 10); v32(h + 56, size); v32(h + 60, 0x400); v16(h + 68, 3); v16(h + 70, 0x4160); v32(h + 108, 16); v32(h + 112, table); v32(h + 116, size - table);
    [['.text', code, table - code, 0x60000020], ['.rdata', table, size - table, 0x40000040]].forEach(([name, at, n, how], k) => { const s = h + 0xf0 + k * 40; w.putNarrow(base + s, name); v32(s + 8, n); v32(s + 12, at); v32(s + 16, n); v32(s + 20, at); v32(s + 36, how); });
    v32(table + 12, words); v32(table + 16, 1); v32(table + 20, count); v32(table + 24, count); v32(table + 28, to); v32(table + 32, text); v32(table + 36, order);
    let at = put(words, file);
    names.forEach((name, k) => {
      const s = code + k * STUB; v32(to + k * 4, s); v32(text + k * 4, at); v16(order + k * 2, k); at = put(at, name);
      v16(s, 0xb848); w.set64(base + s + 2, w.find(file, name)); v16(s + 10, 0xe0ff); // mov rax, the function / jmp rax
    });
    this.add({ base, size, entry: 0 }, `C:\\Windows\\System32\\${file}`); return base;
  }
}

// Drawing the old way (GDI): pictures from files and a little text. Programs use it for the window they show while they
// are still starting. Every window has a surface; it goes to the page when the program has finished painting.
const TRUE = 1, nothing = () => 0, yes = () => TRUE;
const outline = (w, x, y, r, b, across, down) => { [x, y, r, b] = [x | 0, y | 0, r | 0, b | 0]; const o = { left: Math.min(x, r), top: Math.min(y, b), right: Math.max(x, r), bottom: Math.max(y, b) }; return w.handle({ outline: { ...o, across: Math.min(Math.abs(across | 0), o.right - o.left), down: Math.min(Math.abs(down | 0), o.bottom - o.top) } }); };
const rgb = (c) => (0xff000000 | (c & 0xffffff)) >>> 0; // Windows keeps red lowest, and so does a canvas

// A picture file of the oldest kind (.bmp), as rows from the top, red lowest.
export function bitmap(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength); if (v.getUint16(0, true) !== 0x4d42) return null;
  const from = v.getUint32(10, true), head = v.getUint32(14, true), width = v.getInt32(18, true), rows = v.getInt32(22, true), depth = v.getUint16(28, true), height = Math.abs(rows), pack = v.getUint32(30, true);
  if (![8, 24, 32].includes(depth) || (pack && pack !== 3)) return null;
  const line = Math.ceil((width * depth) / 32) * 4, pixels = new Uint32Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0, p = from + (rows < 0 ? y : height - 1 - y) * line, d = y * width; x < width; x++, p += depth >> 3, d++) {
    const q = depth === 8 ? 14 + head + b[p] * 4 : p; pixels[d] = (0xff000000 | (b[q] << 16) | (b[q + 1] << 8) | b[q + 2]) >>> 0;
  }
  return { width, height, pixels };
}
function target(w, h) { // what a drawing handle stands for: a window, or a picture in memory
  const win = w.windows.get(h);
  if (win) { win.dc ??= {}; win.surface ??= { width: win.width, height: win.height, pixels: new Uint32Array(win.width * win.height).fill(0xff000000) }; return { s: win.surface, dc: win.dc, win }; }
  const dc = w.handles.get(h)?.dc; return dc ? { s: dc.bitmap?.bitmap, dc } : {};
}
// A picture the program can write to itself is read again every time: it sits in memory as blue, green, red, alpha.
function fresh(w, b) { if (b?.at) { const v = w.m.view; for (let k = 0; k < b.pixels.length; k++) { const q = v.getUint32(b.at + k * 4, true); b.pixels[k] = (0xff000000 | (q & 0xff00) | ((q & 255) << 16) | ((q >>> 16) & 255)) >>> 0; } } return b; }
function copy(to, x, y, from, sx = 0, sy = 0, n = from.width, m = from.height) {
  for (let r = Math.max(0, -y); r < m && y + r < to.height && sy + r < from.height; r++) for (let c = Math.max(0, -x); c < n && x + c < to.width && sx + c < from.width; c++) to.pixels[(y + r) * to.width + x + c] = from.pixels[(sy + r) * from.width + sx + c];
}
function show(w, h) { const win = w.windows.get(h); if (win?.surface && win.drawn) { win.drawn = false; w.host.screen?.frame(win.surface.pixels.slice(), win.surface.width, win.surface.height); } }
const letters = (w, dc, s) => w.host.letters?.(s, dc.font?.font ?? { size: 16, weight: 400 }) ?? { width: Math.round(s.length * (dc.font?.font.size ?? 16) * 0.5), height: Math.round((dc.font?.font.size ?? 16) * 1.2), alpha: null };

export const DRAWING = {
  CreateCompatibleDC() { return this.handle({ dc: {} }); }, CreateDCW() { return this.handle({ dc: {} }); }, DeleteDC(h) { this.handles.delete(h); return TRUE; }, GetDeviceCaps: (h, n) => ({ 8: 1920, 10: 1080, 12: 32, 14: 1, 88: 96, 90: 96, 116: 60 })[n] ?? 0,
  SelectObject(h, what) { const { dc } = target(this, h), o = this.handles.get(what); if (!dc) return 0; const kind = o?.bitmap ? 'bitmap' : o?.font ? 'font' : 'other', old = dc[kind + '_'] ?? 0x30; dc[kind] = o; dc[kind + '_'] = what; return old; },
  GetObjectW(h, n, p) { const b = this.handles.get(h)?.bitmap; if (!b) return 0; if (!p) return 32; this.zero(p, n); this.set32(p + 4, b.width); this.set32(p + 8, b.height); this.set32(p + 12, b.width * 4); this.set16(p + 16, 1); this.set16(p + 18, 32); return 32; },
  LoadImageW(h, name, kind) { if (kind !== 0) return kind === 2 ? 0x20 : 0x24; if (!(this.arg(5) & 0x10)) return this.fail(1813); const f = this.disk.files.get(this.path(this.wide(name)).toLowerCase()); if (!f) return this.fail(2); const b = new Uint8Array(f.size); f.read(0, b); const o = bitmap(b); return o ? this.handle({ bitmap: o }) : this.fail(13); },
  CreateFontIndirectW(p) { return this.handle({ font: { size: Math.abs(this.i32(p)) || 16, weight: this.i32(p + 16) || 400, name: this.wide(p + 28) } }); }, CreateFontW(height) { return this.handle({ font: { size: Math.abs(height | 0) || 16, weight: this.arg(4) || 400, name: this.ptr(13) ? this.wide(this.ptr(13)) : '' } }); },
  SetTextColor(h, c) { const { dc } = target(this, h); if (!dc) return 0; const old = dc.color ?? 0; dc.color = c; return old; }, SetBkColor: nothing, SetBkMode: yes, SetTextAlign(h, how) { const { dc } = target(this, h); if (!dc) return 0; const old = dc.align ?? 0; dc.align = how; return old; },
  GetTextExtentPoint32W(h, s, n, p) { const { dc } = target(this, h), t = letters(this, dc ?? {}, this.wide(s, n)); this.set32(p, t.width); this.set32(p + 4, t.height); return TRUE; },
  TextOutW(h, x, y, s) {
    const { s: to, dc, win } = target(this, h), t = letters(this, dc ?? {}, this.wide(s, this.arg(4))); if (!to || !t.alpha) return TRUE;
    x |= 0; y |= 0; if ((dc.align & 6) === 6) x -= t.width >> 1; else if (dc.align & 2) x -= t.width; if (dc.align & 8) y -= t.height;
    const c = rgb(dc.color ?? 0);
    for (let r = 0; r < t.height; r++) for (let k = 0; k < t.width; k++) { const a = t.alpha[r * t.width + k], at = (y + r) * to.width + x + k; if (!a || x + k < 0 || x + k >= to.width || y + r < 0 || y + r >= to.height) continue; const o = to.pixels[at], mix = (n) => Math.round(((o >>> n) & 255) + ((((c >>> n) & 255) - ((o >>> n) & 255)) * a) / 255) << n; to.pixels[at] = (0xff000000 | mix(0) | mix(8) | mix(16)) >>> 0; }
    if (win) win.drawn = true; return TRUE;
  },
  DrawStateW(h, brush, call, what) { const { s, win } = target(this, h), b = fresh(this, this.handles.get(what)?.bitmap); if (!s || !b) return 0; copy(s, this.arg(5), this.arg(6), b); if (win) win.drawn = true; return TRUE; },
  BitBlt(h, x, y, n) { const m = this.arg(4), { s, win } = target(this, h), from = fresh(this, target(this, this.ptr(5)).s); if (!s || !from) return 0; copy(s, x | 0, y | 0, from, this.arg(6), this.arg(7), n, m); if (win) win.drawn = true; return TRUE; },
  CreateRectRgn(x, y, r, b) { return outline(this, x, y, r, b, 0, 0); },
  CreateRoundRectRgn(x, y, r, b) { return outline(this, x, y, r - 1, b - 1, this.arg(4), this.arg(5)); }, CreateBitmap(width, height) { return this.handle({ bitmap: { width, height, pixels: new Uint32Array(width * height) } }); },
  CreateDIBSection(h, info, use, bits) { const width = this.i32(info + 4), height = Math.abs(this.i32(info + 8)), p = this.region(width * height * 4); this.set64(bits, p); return this.handle({ bitmap: { width, height, pixels: new Uint32Array(width * height), at: p } }); },
  EndPaint(id) { show(this, id); return TRUE; }, ReleaseDC(id, h) { show(this, id || h); return TRUE; },
};

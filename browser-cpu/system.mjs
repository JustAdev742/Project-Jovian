// The rest of Windows that a big program asks about when it starts: the screen, devices, the registry, the network. Most
// answers are short, because in a browser there is one screen, no direct network, no gamepad driver and an empty registry.
// Each function is called with `this` as the Windows object of windows.mjs.
import { PROCESS } from './core.mjs';
import { KIND, THING } from './common.mjs';
import { THREAD } from './decode.mjs';
import { guid } from './objects.mjs';

// What a window's frame takes: all round, and above that for its title. A plain border is one dot wide.
export const frame = (style) => ((style & 0x00c00000) === 0x00c00000 ? { side: 8, top: 31 } : style & 0x00800000 ? { side: 1, top: 1 } : { side: 0, top: 0 });

// The one screen there is. A device with little memory or few processor cores gets a smaller one (see page/worker.mjs), so that the
// program draws fewer dots by itself. Set before the program starts.
export const SCREEN = [1920, 1080];
const TRUE = 1, nothing = () => 0, yes = () => TRUE, MONITOR = 0x90, DOWN = 10050; // DOWN: "the network is down"
const all = (names, what) => Object.fromEntries(names.split(' ').map((n) => [n, what]));
const both = (name, call) => ({ [name + 'W']: function (...a) { return call.call(this, true, ...a); }, [name + 'A']: function (...a) { return call.call(this, false, ...a); } });
const read = (w, wide, p, n) => (wide ? w.wide(p, n) : w.narrow(p, n)), put = (w, wide, p, s) => (wide ? w.putWide(p, s) : w.putNarrow(p, s));
const pad = (n, k = 2) => String(n).padStart(k, '0');

// Functions that some DLLs offer by number only.
export const ORDINALS = {
  ws2_32: { 1: 'accept', 2: 'bind', 3: 'closesocket', 4: 'connect', 5: 'getpeername', 6: 'getsockname', 7: 'getsockopt', 8: 'htonl', 9: 'htons', 10: 'ioctlsocket', 11: 'inet_addr', 12: 'inet_ntoa', 13: 'listen', 14: 'ntohl', 15: 'ntohs', 16: 'recv', 17: 'recvfrom', 18: 'select', 19: 'send', 20: 'sendto', 21: 'setsockopt', 22: 'shutdown', 23: 'socket', 51: 'gethostbyaddr', 52: 'gethostbyname', 53: 'getprotobyname', 57: 'gethostname', 111: 'WSAGetLastError', 112: 'WSASetLastError', 115: 'WSAStartup', 116: 'WSACleanup', 151: '__WSAFDIsSet' },
  oleaut32: { 2: 'SysAllocString', 6: 'SysFreeString', 8: 'VariantInit', 9: 'VariantClear', 10: 'VariantCopy' },
  xinput1_3: { 2: 'XInputGetState', 3: 'XInputSetState' }, dsound: { 8: 'DirectSoundCaptureEnumerateW', 11: 'DirectSoundCreate8', 12: 'DirectSoundCaptureCreate8' },
};
export const SYSTEM_WAITS = ['SetWindowPos', 'EnumDisplayMonitors', 'GetOverlappedResult', 'select', 'WSAWaitForMultipleEvents'];

function local(ms) { return new Date(ms); }
function words(line) { // how Windows splits a command line
  const out = []; let k = 0;
  while (k < line.length) {
    while (line[k] === ' ' || line[k] === '\t') k++;
    if (k >= line.length) break;
    let s = '', quoted = false;
    for (; k < line.length && (quoted || !/[ \t]/.test(line[k])); k++) {
      let n = 0; while (line[k] === '\\') { n++; k++; }
      if (line[k] === '"') { s += '\\'.repeat(n >> 1); if (n & 1) s += '"'; else quoted = !quoted; } else { s += '\\'.repeat(n); if (k < line.length && (quoted || !/[ \t]/.test(line[k]))) s += line[k]; else break; }
    }
    out.push(s);
  }
  return out;
}
// Resources: things kept inside the program's own file, in a tree of kind, name and language.
function resource(w, base, name, kind) {
  const at = base % 4294967296, head = at + w.u32(at + 0x3c) + 24, root = w.u32(head + 128); if (!root) return 0;
  const pick = (dir, want) => {
    const names = w.u16(dir + 12), n = names + w.u16(dir + 14);
    for (let k = 0; k < n; k++) {
      const id = w.u32(dir + 16 + k * 8), to = w.u32(dir + 20 + k * 8);
      if (want === undefined || (id >>> 31 ? typeof want === 'string' && w.wide(at + root + (id & 0x7fffffff) + 2, w.u16(at + root + (id & 0x7fffffff))).toLowerCase() === want : id === want)) return to;
    }
    return 0;
  };
  let to = pick(at + root, kind); if (to) to = pick(at + root + (to & 0x7fffffff), name); if (to) to = pick(at + root + (to & 0x7fffffff));
  return to ? at + root + to : 0;
}
const named = (w, p) => (p < 65536 ? p : /^#\d+$/.test(w.wide(p)) ? Number(w.wide(p).slice(1)) : w.wide(p).toLowerCase());

export const MORE = {
  // ---- the program and other programs: there are none
  CommandLineToArgvW(p, count) {
    const list = p && this.wide(p) ? words(this.wide(p)) : [this.file], room = list.length * 8 + 8 + list.reduce((n, s) => n + s.length * 2 + 2, 0), at = this.allocate(room, true);
    let to = at + list.length * 8 + 8; list.forEach((s, k) => { this.set64(at + k * 8, to); this.putWide(to, s); to += s.length * 2 + 2; });
    this.set32(count, list.length); return at;
  },
  CreateProcessW() { return this.fail(5); }, OpenProcess() { return this.fail(87); }, CreateToolhelp32Snapshot() { return this.handle({ none: true }); }, Process32FirstW() { return this.fail(18); }, Process32NextW() { return this.fail(18); },
  K32EnumProcesses(p, n, used) { this.set32(p, 4); this.set32(used, 4); return TRUE; }, K32GetProcessImageFileNameW(h, to, room) { const s = this.file.slice(0, room - 1); this.putWide(to, s); return s.length; },
  QueryFullProcessImageNameA(h, flags, to, size) { this.putNarrow(to, this.file); this.set32(size, this.file.length); return TRUE; }, ShellExecuteW: () => 5, ShellExecuteExW() { return this.fail(5); },
  TerminateThread(h, code) { const { common } = this, c = this.m.cells, t = common.at(h); if (!t || c[t] !== KIND.THREAD || common.number(t) === this.me.id) return this.fail(6); c[t + THING.CODE] = code; Atomics.store(c, t + THING.TOP, 0x40000000); Atomics.store(c, t + THING.VALUE, 1); common.stir(); return TRUE; }, // it never gets another turn
  GetThreadContext(h, p) { const t = this.common.at(h); if (h !== -2 && (!t || this.common.number(t) !== this.me.id)) return this.fail(5); const sp = Number(this.m.regs[4]), flags = this.u32(p + 0x30); this.context(p, this.u64(sp), sp + 8); this.set32(p + 0x30, flags); return TRUE; }, DisableProcessWindowsGhosting: nothing,
  ...all('StackWalk64 SymFunctionTableAccess64 SymGetLineFromAddr64 SymGetModuleBase64 SymGetModuleInfo64 SymGetOptions SymGetSymFromAddr64 SymRefreshModuleList SymSetOptions RtlCaptureStackBackTrace RtlLookupFunctionEntry RtlVirtualUnwind MiniDumpWriteDump', nothing), SymInitializeW: yes,
  VirtualQueryEx(h, p, to, n) { return this.query(p, to, n); },
  FindResourceW(h, name, kind) { return resource(this, h || this.exe.base, named(this, name), named(this, kind)) || this.fail(1814); }, SizeofResource(h, r) { return this.u32(r + 4); }, LoadResource(h, r) { return (h || this.exe.base) + this.u32(r); }, LockResource(p) { return p; },
  RegisterEventSourceW: nothing, DeregisterEventSource: yes, ReportEventW: yes, CallNtPowerInformation: () => 0xc0000002, D3DPERF_BeginEvent: nothing, D3DPERF_EndEvent: nothing,

  FlushInstructionCache(h, p, n) { if (p && n) this.m.forget(p, p + n); return TRUE; },
  // What ntdll tells about this program: there is no debugger, and nothing else to know.
  NtQueryInformationProcess(h, what, to, n) {
    const size = { 0: 48, 7: 8, 0x1a: 8, 0x1e: 8, 0x1f: 4 }[what], used = this.ptr(4); if (!size) return 0xc0000003; if (used) this.set32(used, size); if (n !== size) return 0xc0000004;
    this.zero(to, size); if (what === 0) { this.set64(to + 8, PROCESS); this.set64(to + 16, 1); this.set64(to + 24, 8); this.set64(to + 32, 4); } if (what === 0x1f) this.set32(to, 1); return what === 0x1e ? 0xc0000353 : 0;
  },
  NtQuerySystemInformation(what, to, n) { if (what !== 0x23) return 0xc0000003; if (n < 2) return 0xc0000004; this.set16(to, 0x100); return 0; }, NtSetInformationThread: nothing, NtClose(h) { if (!this.common.close(h)) this.handles.delete(h); return 0; },
  RtlGetVersion(p) { this.set32(p + 4, 10); this.set32(p + 8, 0); this.set32(p + 12, 19045); this.set32(p + 16, 2); this.set16(p + 20, 0); return 0; },

  ...all('EventRegister EventUnregister EventWrite EventSetInformation EventWriteTransfer', nothing), ...all('OpenProcessToken AdjustTokenPrivileges LookupPrivilegeValueW SetThreadContext Thread32First Thread32Next CreateTimerQueue CreateTimerQueueTimer DeleteTimerQueueTimer ChangeTimerQueueTimer RegisterWaitForSingleObject UnregisterWait UnregisterWaitEx DeviceIoControl', function () { return this.fail(5); }), IsBadReadPtr: nothing, IsBadWritePtr: nothing, IsBadCodePtr: nothing,
  GetCurrentPackageId: () => 15700, GetCurrentProcessorNumber: nothing, FlushProcessWriteBuffers: nothing, GetNumaHighestNodeNumber(p) { this.set32(p, 0); return TRUE; }, GetProductInfo() { this.set32(this.ptr(4), 101); return TRUE; },
  GetThreadTimes(h, made, ended, kernel) { const t = this.time(); this.set64(made, t); this.set64(ended, 0); this.set64(kernel, 0); this.set64(this.ptr(4), t & 0xffffffffn); return TRUE; },

  // ---- the registry is empty, and what is written to it is forgotten
  RegCreateKeyExW(key, name, zero, kind) { const to = this.ptr(7), made = this.ptr(8); this.set64(to, 0x70); if (made) this.set32(made, 1); return 0; }, ...all('RegSetValueExW RegDeleteKeyW RegDeleteValueW', nothing), ...all('RegEnumKeyExW RegEnumValueW', () => 259),
  InitializeSecurityDescriptor: yes, SetSecurityDescriptorDacl: yes, GetUserObjectInformationW() { return this.fail(1); }, GetProcessWindowStation: () => 0x74,

  // ---- files
  SHGetFolderPathW(w, which, token, flags) { const s = { 5: 'C:\\Users\\Player\\Documents', 0x1a: 'C:\\Users\\Player\\AppData\\Roaming', 0x1c: 'C:\\Users\\Player\\AppData\\Local', 0x23: 'C:\\ProgramData', 0x24: 'C:\\Windows', 0x25: 'C:\\Windows\\System32', 0x26: 'C:\\Program Files' }[which & 0xff]; if (!s) return 0x80070057; this.putWide(this.ptr(4), s); return 0; },
  SetFilePointer(h, by, high, from) { const f = this.handles.get(h); if (!f?.file) return this.fail(6, 0xffffffff); const move = high ? this.i32(high) * 4294967296 + (by >>> 0) : by | 0, p = move + (from === 1 ? f.at : from === 2 ? f.file.size : 0); if (p < 0) return this.fail(131, 0xffffffff); f.at = p; if (high) this.set32(high, Math.floor(p / 4294967296)); this.fail(0); return p >>> 0; },
  GetOverlappedResult(h, o, n) { this.set32(n, this.u32(o + 8)); return this.u32(o) ? this.fail(38) : TRUE; }, FlushViewOfFile: yes, PeekNamedPipe() { return this.fail(109); },
  MoveFileW(from, to) { const a = this.path(this.wide(from)), f = this.disk.files.get(a.toLowerCase()), b = this.path(this.wide(to)); if (!f) return this.fail(2); if (this.disk.files.has(b.toLowerCase())) return this.fail(183); this.disk.files.delete(a.toLowerCase()); f.path = b; this.disk.files.set(b.toLowerCase(), f); return TRUE; },
  FileTimeToLocalFileTime(from, to) { this.set64(to, this.m.view.getBigInt64(from, true) - BigInt(new Date().getTimezoneOffset()) * 600000000n); return TRUE; }, // with today's difference, as Windows does
  CopyFileW(from, to, keep) { const f = this.disk.files.get(this.path(this.wide(from)).toLowerCase()), b = this.path(this.wide(to)); if (!f) return this.fail(2); if (keep && this.disk.files.has(b.toLowerCase())) return this.fail(80); const bytes = new Uint8Array(f.size); f.read(0, bytes); this.disk.add(b, f.size, (at, out) => { const n = Math.min(out.length, bytes.length - at); out.set(bytes.subarray(at, at + n)); return n; }); return TRUE; },
  CreateHardLinkW() { return this.fail(1); }, CreateSymbolicLinkW() { return this.fail(1314); }, GetFileInformationByHandleEx() { return this.fail(87); },
  GetFileInformationByHandle(h, p) { const f = this.handles.get(h)?.file; if (!f) return this.fail(6); this.zero(p, 52); this.set32(p, 0x80); this.set32(p + 28, 0x4e4f5641); this.set32(p + 32, Math.floor(f.size / 4294967296)); this.set32(p + 36, f.size >>> 0); this.set32(p + 40, 1); this.set32(p + 48, h); return TRUE; },
  RemoveDirectoryW: yes, SetFileInformationByHandle: yes, GetLongPathNameW(from, to, room) { const s = this.wide(from); if (s.length >= room) return s.length + 1; this.putWide(to, s); return s.length; },
  GetFinalPathNameByHandleW(h, to, room) { const s = '\\\\?\\' + (this.handles.get(h)?.file?.path ?? ''); if (s.length >= room) return s.length + 1; this.putWide(to, s); return s.length; },
  ...both('CreateFileMapping', function (wide, h, security, kind) { const f = this.handles.get(h), name = this.ptr(5); this.fail(0); return this.handle({ map: f?.file ?? null, size: this.arg(4) >>> 0 || f?.file?.size || 0, shared: name ? read(this, wide, name) : '' }); }),
  MapViewOfFile(h, access, high, low) { const o = this.handles.get(h); if (!o || o.map === undefined) return this.fail(6); const from = high * 4294967296 + (low >>> 0), n = this.ptr(4) || o.size - from, p = this.region(n); if (o.map) o.map.read(from, this.m.bytes.subarray(p, p + n)); return p; }, UnmapViewOfFile(p) { this.release(p); return TRUE; },
  GetVolumeInformationW(name, label, room, serial) { if (label) this.putWide(label, ''); if (serial) this.set32(serial, 0x4e4f5641); const [most, flags, system] = [4, 5, 6].map((k) => this.ptr(k)); if (most) this.set32(most, 255); if (flags) this.set32(flags, 0); if (system) this.putWide(system, 'NTFS'); return TRUE; }, QueryDosDeviceW() { return this.fail(2); },
  GetFileVersionInfoSizeW() { return this.fail(1813); }, GetFileVersionInfoW() { return this.fail(1813); }, VerQueryValueW: nothing,
  GetWindowsDirectoryA(to, room) { if (room > 10) this.putNarrow(to, 'C:\\Windows'); return 10; }, ExpandEnvironmentStringsA(from, to, room) { const s = this.narrow(from).replace(/%([^%]+)%/g, (t, n) => this.variables.get(n) ?? t); if (room > s.length) this.putNarrow(to, s); return s.length + 1; },

  // ---- time and language: plain US English
  SystemTimeToTzSpecificLocalTime(zone, from, to) { const n = (k) => this.u16(from + k * 2), d = local(Date.UTC(n(0), n(1) - 1, n(3), n(4), n(5), n(6), n(7))); [d.getFullYear(), d.getMonth() + 1, d.getDay(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()].forEach((v, k) => this.set16(to + k * 2, v)); return TRUE; },
  GetDateFormatW(l, flags, t, f) { const n = (k) => this.u16(t + k * 2); return text.call(this, `${n(1)}/${n(3)}/${n(0)}`, this.ptr(4), this.arg(5)); }, GetTimeFormatW(l, flags, t, f) { const n = (k) => this.u16(t + k * 2); return text.call(this, `${n(4) % 12 || 12}:${pad(n(5))}:${pad(n(6))} ${n(4) < 12 ? 'AM' : 'PM'}`, this.ptr(4), this.arg(5)); },
  GetNumberFormatW(l, flags, s, f) { return text.call(this, this.wide(s), this.ptr(4), this.arg(5)); }, GetCurrencyFormatW(l, flags, s, f) { return text.call(this, '$' + this.wide(s), this.ptr(4), this.arg(5)); }, GetLocaleInfoA() { return this.fail(87); }, GetGeoInfoA: nothing, GetKeyboardLayout: () => 0x04090409,
  FormatMessageA(flags, from, code) { const s = `Windows error ${code}`, to = this.ptr(4); if (flags & 0x100) { const p = this.allocate(s.length + 1); this.putNarrow(p, s); this.set64(to, p); } else { if (this.arg(5) <= s.length) return this.fail(122); this.putNarrow(to, s); } return s.length; },
  IdnToAscii(flags, from, n) { const s = n < 0 ? this.wide(from) + '\0' : this.wide(from, n), to = this.at ? this.raw(3) : 0n; if (this.arg(4)) this.putWide(Number(to), s, false); return s.length; },
  ...all('ImmAssociateContext ImmCreateContext ImmDestroyContext ImmGetCompositionStringW ImmGetContext ImmGetDescriptionW ImmGetIMEFileNameW ImmGetProperty ImmNotifyIME ImmReleaseContext ImmSetCandidateWindow ImmSetCompositionWindow', nothing),

  // ---- one screen
  EnumDisplayMonitors(dc, clip, call) { const value = this.raw(3), p = this.allocate(16); this.rect(p, 0, 0, ...SCREEN); return this.m.go(call, undefined, MONITOR, 0, p, value).then(() => { this.release(p); return TRUE; }); }, MonitorFromWindow: () => MONITOR, MonitorFromRect: () => MONITOR, MonitorFromPoint: () => MONITOR,
  GetMonitorInfoW(h, p) { const n = this.u32(p); this.rect(p + 4, 0, 0, ...SCREEN); this.rect(p + 20, 0, 0, SCREEN[0], SCREEN[1] - 40); this.set32(p + 36, 1); if (n >= 104) this.putWide(p + 40, '\\\\.\\DISPLAY1'); return TRUE; },
  EnumDisplaySettingsW(name, k, p) { if ((k | 0) > 0) return 0; const size = this.u16(p + 68); this.zero(p, size || 220); this.set16(p + 68, size || 220); this.set32(p + 72, 0x5c0000); this.set32(p + 168, 32); this.set32(p + 172, SCREEN[0]); this.set32(p + 176, SCREEN[1]); this.set32(p + 184, 60); return TRUE; },
  ChangeDisplaySettingsW: nothing, ChangeDisplaySettingsExW: nothing,
  ...both('EnumDisplayDevices', function (wide, name, k, p) { if (k > 0) return 0; const c = wide ? 2 : 1, n = this.u32(p); this.zero(p + 4, n - 4); put(this, wide, p + 4, '\\\\.\\DISPLAY1'); put(this, wide, p + 4 + 32 * c, name ? 'Browser screen' : 'Nova browser graphics'); this.set32(p + 4 + 160 * c, name ? 3 : 5); return TRUE; }),
  SystemParametersInfoW(what, n, p) { if (what === 0x30) this.rect(p, 0, 0, SCREEN[0], SCREEN[1] - 40); else if ([0x42, 0x3a, 0x34, 0x32].includes(what) && p) this.zero(p + 4, 4); return TRUE; },
  DwmIsCompositionEnabled(p) { this.set32(p, 1); return 0; }, DwmSetWindowAttribute: nothing, DwmFlush: nothing, DwmGetCompositionTimingInfo: () => 0x80070057,

  // ---- windows, as far as they differ from "there is one, and it is in front"
  // A new size is told to the window before this returns, as on Windows: a game that sets its own size again would otherwise draw for one size and lay out its menus for the other.
  async SetWindowPos(id, after, x, y) { const w = this.windows.get(id); if (!w) return this.fail(1400); const flags = this.arg(6), a = this.arg(4), b = this.arg(5), was = [w.width, w.height]; if (!(flags & 1) && a > 0 && b > 0) { const { side, top } = frame(w.style); w.width = Math.max(1, a - 2 * side); w.height = Math.max(1, b - top - side); w.surface = null; this.common.window(w.id, w.width, w.height); if (w === this.front) { this.front = undefined; this.appear(w); } } if (flags & 0x40) { w.shown = true; this.appear(w); } if (flags & 0x80) w.shown = false; if (w.width !== was[0] || w.height !== was[1]) await this.send(w, 5, 0, this.spot(w.width, w.height)); return TRUE; },
  SetWindowLongW(id, n, v) { const w = this.windows.get(id); if (!w) return this.fail(1400); const old = n === -16 ? w.style : Number(w.data.get(n) ?? 0n); if ((n | 0) === -16) w.style = v; else w.data.set(n | 0, BigInt(v)); return old; }, GetWindowLongW(id, n) { const w = this.windows.get(id); return !w ? this.fail(1400) : (n | 0) === -16 ? w.style : Number(BigInt.asIntN(32, w.data.get(n | 0) ?? 0n)); },
  IsWindow(id) { return this.windows.has(id) ? 1 : 0; }, IsWindowVisible(id) { return this.windows.get(id)?.shown ? 1 : 0; }, IsWindowEnabled: yes, EnableWindow: nothing, ...all('IsIconic IsZoomed IsChild GetParent GetTopWindow SetParent GetDlgItem', nothing), 
  // Every window starts at the corner of the screen here, so the one in front gets the point if it is that large. Unreal ignores the mouse without this.
  WindowFromPoint(at) { const x = at % 4294967296, y = Math.floor(at / 4294967296), w = this.focus; return w?.shown && x < w.width && y < w.height ? w.id : 0; }, SetActiveWindow(id) { return id; },
  GetWindowInfo(id, p) { const w = this.windows.get(id); if (!w) return this.fail(1400); this.zero(p + 4, 56); this.rect(p + 4, 0, 0, w.width, w.height); this.rect(p + 20, 0, 0, w.width, w.height); this.set32(p + 36, w.style); this.set32(p + 44, 1); return TRUE; },
  GetWindowPlacement(id, p) { const w = this.windows.get(id); if (!w) return this.fail(1400); this.zero(p + 4, 40); this.set32(p + 8, 1); this.rect(p + 28, 0, 0, w.width, w.height); return TRUE; }, SetWindowPlacement: yes, SetLayeredWindowAttributes: yes, SetWindowRgn: yes,
  GetWindowTextA(id, to, room) { const s = (this.windows.get(id)?.title ?? '').slice(0, room - 1); this.putNarrow(to, s); return s.length; }, GetWindowThreadProcessId(id, p) { const w = this.windows.get(id); if (!w) return this.fail(1400); if (p) this.set32(p, 4); return w.thread; }, EnumWindows: yes, 
  // An outline is a box, with corners that may be round. Its right and bottom edges are outside, as on Windows.
  PtInRegion(h, x, y) {
    const o = this.handles.get(h)?.outline; if (!o) return 0; x |= 0; y |= 0;
    if (x < o.left || y < o.top || x >= o.right || y >= o.bottom) return 0;
    const a = o.across / 2, b = o.down / 2, u = Math.max(o.left + a - x - 0.5, x + 0.5 - (o.right - a), 0), v = Math.max(o.top + b - y - 0.5, y + 0.5 - (o.bottom - b), 0);
    return !u || !v || (u / a) ** 2 + (v / b) ** 2 <= 1 ? 1 : 0;
  },
  DialogBoxParamW() { if (!this.host.missing) throw new Error('the program wants to show a dialog box, which is not here yet'); this.notice('function', 'the program wants to show a dialog box, which is not here yet'); return -1; }, EndDialog: yes, SetDlgItemTextW: yes, RegisterHotKey: yes, UnregisterHotKey: yes, LoadCursorFromFileW: () => 0x20, CreateIconIndirect: () => 0x24, DestroyCursor: yes, DestroyIcon: yes,
  ...all('OpenClipboard CloseClipboard EmptyClipboard GetClipboardData SetClipboardData', nothing), ...all('RegisterDragDrop RevokeDragDrop ReleaseStgMedium PropVariantClear', nothing), GlobalLock(p) { return p; }, GlobalUnlock: yes,
  MapVirtualKeyW(code, how) { if (how === 2) return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || code === 32 ? code : 0; return 0; }, SendInput: (n) => n,
  RegisterTouchWindow: yes, GetTouchInputInfo: nothing, CloseTouchInputHandle: yes, GetRawInputDeviceList(p, n) { this.set32(n, 0); return 0; }, GetRawInputDeviceInfoA: () => 0xffffffff,

  // ---- devices: none. The page hands over keyboard, mouse and sound itself
  SetupDiGetClassDevsW: () => -1, SetupDiGetClassDevsExW: () => -1, ...all('SetupDiDestroyDeviceInfoList SetupDiEnumDeviceInfo SetupDiEnumDeviceInterfaces SetupDiGetDeviceInterfaceDetailW', function () { return this.fail(259); }), SetupDiOpenDevRegKey: () => -1, CM_Get_Device_IDW: () => 13,
  HidD_GetHidGuid(p) { this.zero(p, 16); }, ...all('HidD_FreePreparsedData HidD_GetAttributes HidD_GetFeature HidD_GetManufacturerString HidD_GetPreparsedData HidD_GetProductString HidD_GetSerialNumberString HidD_SetFeature HidP_GetButtonCaps HidP_GetCaps HidP_GetValueCaps', nothing),
  XInputGetState: () => 1167, XInputSetState: () => 1167, waveOutGetNumDevs: nothing, X3DAudioInitialize: nothing, X3DAudioCalculate: nothing, ...all('DirectSoundCaptureEnumerateW DirectSoundCreate8 DirectSoundCaptureCreate8', () => 0x88780078),
  ...all('wglCreateContext wglDeleteContext wglGetCurrentContext wglGetCurrentDC wglGetProcAddress wglMakeCurrent ChoosePixelFormat SetPixelFormat SwapBuffers ExtEscape', nothing),
  FlushConsoleInputBuffer: yes, SetConsoleScreenBufferSize: yes, SetConsoleTextAttribute: yes, SetConsoleWindowInfo: yes,

  // ---- the network: a page cannot open connections of its own, so for now it is down
  WSAStartup(version, p) { this.zero(p, 408); this.set16(p, 0x202); this.set16(p + 2, 0x202); return 0; }, WSACleanup: nothing, WSAGetLastError() { return this.u32(THREAD + 0x68); }, WSASetLastError(code) { this.set32(THREAD + 0x68, code); },
  htons: (n) => ((n & 0xff) << 8) | ((n >> 8) & 0xff), ntohs: (n) => ((n & 0xff) << 8) | ((n >> 8) & 0xff), htonl: (n) => new DataView(Uint8Array.of(n >>> 24, n >>> 16, n >>> 8, n).buffer).getUint32(0, true), ntohl: (n) => new DataView(Uint8Array.of(n >>> 24, n >>> 16, n >>> 8, n).buffer).getUint32(0, true),
  inet_addr(p) { const s = this.narrow(p).split('.').map(Number); return s.length === 4 && s.every((n) => n >= 0 && n < 256) ? (s[0] | (s[1] << 8) | (s[2] << 16) | (s[3] << 24)) >>> 0 : 0xffffffff; }, inet_ntoa(n) { const p = (this.address ??= this.allocate(16)); this.putNarrow(p, [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24].join('.')); return p; },
  inet_pton(kind, p, to) { if (kind !== 2) return 0; const n = MORE.inet_addr.call(this, p); if (n === 0xffffffff) return 0; this.set32(to, n); return 1; }, gethostname(p, n) { this.putNarrow(p, 'NOVA'); return 0; }, gethostbyname() { return this.fail(11001); }, gethostbyaddr() { return this.fail(11001); }, WSASendDisconnect() { return this.fail(DOWN, 0xffffffff); }, getprotobyname() { return this.fail(11004); }, getaddrinfo: () => 11001, freeaddrinfo: nothing,
  ...all('socket WSASocketW accept', function () { return this.fail(DOWN, -1); }), ...all('bind connect getpeername getsockname getsockopt ioctlsocket listen recv recvfrom select send sendto setsockopt shutdown WSAIoctl WSAEventSelect WSAEnumNetworkEvents WSCEnumProtocols', function () { return this.fail(DOWN, 0xffffffff); }), closesocket: nothing, __WSAFDIsSet: nothing,
  WSACreateEvent() { return this.common.make(KIND.EVENT); }, WSACloseEvent(h) { this.common.close(h); return TRUE; }, WSASetEvent(h) { this.common.set(h); return TRUE; }, WSAResetEvent(h) { this.common.set(h, 0); return TRUE; }, GetAdaptersInfo: () => 232, GetAdaptersAddresses: () => 232,
  InternetGetConnectedState: nothing, InternetAttemptConnect: () => 12163, 
  // WinINet as on a PC that is offline: everything can be prepared, and only sending a request says that there is nobody. Programs count on that.
  ...all('InternetOpenW InternetOpenA InternetConnectW InternetConnectA HttpOpenRequestW HttpOpenRequestA', function () { return this.handle({ internet: true }); }), InternetCloseHandle(h) { return this.handles.delete(h) ? TRUE : this.fail(6); },
  ...all('InternetSetOptionW InternetSetOptionA HttpAddRequestHeadersW HttpAddRequestHeadersA', yes), ...all('HttpSendRequestW HttpSendRequestA InternetOpenUrlW InternetOpenUrlA', function () { return this.fail(12007); }), ...all('HttpQueryInfoW HttpQueryInfoA InternetReadFile InternetQueryOptionW', function () { return this.fail(12019); }), InternetSetStatusCallbackW: nothing,
   WinHttpGetIEProxyConfigForCurrentUser(p) { this.zero(p, 32); return TRUE; }, WinHttpGetDefaultProxyConfiguration(p) { this.zero(p, 24); this.set32(p, 1); return TRUE; },
  SysAllocString(p) { if (!p) return 0; const s = this.wide(p), at = this.allocate(s.length * 2 + 8); this.set32(at, s.length * 2); this.putWide(at + 8, s); return at + 8; }, SysFreeString(p) { if (p) this.release(p - 8); }, VariantInit(p) { this.zero(p, 24); }, VariantClear(p) { this.zero(p, 24); return 0; },
  // identifiers, small path helpers, and what a voice chat library asks for: there is no microphone, no speaker and no network here
  UuidCreate(p) { const b = crypto.getRandomValues(new Uint8Array(16)); b[7] = (b[7] & 15) | 0x40; b[8] = (b[8] & 63) | 0x80; this.m.bytes.set(b, p); return 0; }, RpcStringFreeA(p) { this.release(this.u64(p)); this.set64(p, 0); return 0; },
  UuidToStringA(p, out) { const s = guid(this, p), at = this.allocate(40); this.putNarrow(at, s); this.set64(out, at); return 0; }, CLSIDFromString(p, to) { return MORE.IIDFromString.call(this, p, to); },
  PathCombineA(to, folder, file) { const a = folder ? this.narrow(folder) : '', b = file ? this.narrow(file) : ''; this.putNarrow(to, /^([a-z]:|\\)/i.test(b) || !a ? b : a.replace(/\\$/, '') + '\\' + b); return to; }, PathStripPathA(p) { this.putNarrow(p, this.narrow(p).replace(/^.*[\\/]/, '')); },
  GetTempPathA(room, to) { const s = 'C:\\nova\\temp\\'; if (room > s.length) this.putNarrow(to, s); return s.length; }, SetEnvironmentVariableA(name, value) { if (value) this.variables.set(this.narrow(name), this.narrow(value)); else this.variables.delete(this.narrow(name)); return TRUE; },
  MoveFileExW(from, to, how) { const old = to && this.path(this.wide(to)).toLowerCase(); if (!to) return TRUE; if (how & 1 && old !== this.path(this.wide(from)).toLowerCase()) this.disk.files.delete(old); return MORE.MoveFileW.call(this, from, to); }, ReadConsoleW() { return this.fail(6); },
  FindFirstFileA() { return this.fail(2, -1); }, FindNextFileA() { return this.fail(18); }, GetDateFormatA() { return this.fail(87); }, GetTimeFormatA() { return this.fail(87); },
  ...all('GetBestInterface GetIfEntry GetIpAddrTable', () => 232), GetIpForwardTable: () => 232, NotifyAddrChange: () => 50, IsNetworkAlive() { return this.fail(0); }, getnameinfo: () => 11001,
  ...all('SetWindowsHookExA SetWindowsHookExW RegisterDeviceNotificationA', function () { return this.fail(120); }), UnhookWindowsHookEx: yes, UnregisterDeviceNotification: yes, UnregisterClassA: yes, CallNextHookEx: nothing, GetDesktopWindow: () => 0x10010,
  ...all('CryptAcquireContextA CryptAcquireContextW CryptImportPublicKeyInfo CryptDecodeObjectEx CryptStringToBinaryA CryptEncrypt CryptGenKey CryptGetHashParam CryptGetUserKey CryptVerifySignatureA CryptVerifySignatureW CryptCreateHash CryptHashData', function () { return this.fail(0x8009000a); }), CryptReleaseContext: yes, CryptDestroyKey: yes, CryptDestroyHash: yes, CryptGenRandom(h, n, p) { this.m.bytes.set(crypto.getRandomValues(new Uint8Array(n)), p); return TRUE; },
  waveInGetNumDevs: nothing, ...all('waveOutOpen waveInOpen waveOutGetDevCapsA waveInGetDevCapsA waveOutMessage waveInMessage', () => 2), ...all('waveInClose waveOutReset waveOutClose waveOutWrite waveInAddBuffer waveInStart waveInReset waveInPrepareHeader waveOutPrepareHeader waveOutUnprepareHeader waveInUnprepareHeader waveInStop', () => 5),
  ...all('InternetCrackUrlW InternetGetLastResponseInfoW', function () { return this.fail(12163); }),
  VariantCopy(to, from) { this.m.bytes.copyWithin(to, from, from + 24); if (this.u16(from) === 8) this.set64(to + 8, MORE.SysAllocString.call(this, this.u64(from + 8))); return 0; },
  IIDFromString(p, to) { const h = this.wide(p).replace(/[{}-]/g, ''); if (h.length !== 32) return 0x800401f3; const b = (k) => parseInt(h.slice(k * 2, k * 2 + 2), 16); [3, 2, 1, 0, 5, 4, 7, 6, 8, 9, 10, 11, 12, 13, 14, 15].forEach((k, n) => { this.m.bytes[to + n] = b(k); }); return 0; },
};
function text(s, to, room) { if (!room) return s.length + 1; if (s.length >= room) return this.fail(122); this.putWide(to, s); return s.length + 1; }

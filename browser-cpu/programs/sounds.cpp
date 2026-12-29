// How a game makes sound: XAudio2 2.7 and X3DAudio. Everything it prints is the same on Windows and in the layer. Nothing
// can be heard, because the main volume is 0. The interfaces are written down here because today's Windows SDK only has
// later versions of them.
#include <windows.h>
#include <mmreg.h>
#include <math.h>
#include <stdio.h>
#include <algorithm>
#include <string>
#include <vector>

#pragma pack(push, 1)
struct Voice; struct Source;
struct Send { UINT32 flags; Voice* to; };
struct Sends { UINT32 count; Send* list; };
struct Effect { IUnknown* what; BOOL on; UINT32 channels; };
struct Effects { UINT32 count; Effect* list; };
struct Filter { int type; float frequency, oneOverQ; };
struct Buffer { UINT32 flags, bytes; const BYTE* data; UINT32 begin, length, loopBegin, loopLength, loops; void* context; };
struct State { void* context; UINT32 queued; UINT64 played; };
struct Details { UINT32 flags, channels, rate; };
struct Device { WCHAR id[256], name[256]; int role; WAVEFORMATEXTENSIBLE format; };
struct Spot { float x, y, z; };
struct Listener { Spot front, top, at, moves; void* cone; };
struct Emitter { void* cone; Spot front, top, at, moves; float inner, innerAngle; UINT32 channels; float radius; float* azimuths; void *volume, *lfe, *direct, *wet, *reverb; float scale, doppler; };
struct Result { float *matrix, *delays; UINT32 from, to; float direct, wet, reverb, doppler, angle, distance, emitter, listener; };
struct Point { float distance, value; };
struct Curve { Point* points; UINT32 count; };
#pragma pack(pop)

struct Told { // what the voice tells the program
  virtual void __stdcall passBegins(UINT32) = 0; virtual void __stdcall passEnds() = 0; virtual void __stdcall streamEnds() = 0;
  virtual void __stdcall bufferBegins(void*) = 0; virtual void __stdcall bufferEnds(void*) = 0; virtual void __stdcall loopEnds(void*) = 0; virtual void __stdcall wrong(void*, HRESULT) = 0;
};
struct Voice {
  virtual void __stdcall details(Details*) = 0; virtual HRESULT __stdcall sends(const Sends*) = 0; virtual HRESULT __stdcall effects(const Effects*) = 0;
  virtual HRESULT __stdcall enable(UINT32, UINT32) = 0; virtual HRESULT __stdcall disable(UINT32, UINT32) = 0; virtual void __stdcall enabled(UINT32, BOOL*) = 0;
  virtual HRESULT __stdcall setEffect(UINT32, const void*, UINT32, UINT32) = 0; virtual HRESULT __stdcall getEffect(UINT32, void*, UINT32) = 0;
  virtual HRESULT __stdcall setFilter(const Filter*, UINT32) = 0; virtual void __stdcall getFilter(Filter*) = 0;
  virtual HRESULT __stdcall setSendFilter(Voice*, const Filter*, UINT32) = 0; virtual void __stdcall getSendFilter(Voice*, Filter*) = 0;
  virtual HRESULT __stdcall setVolume(float, UINT32) = 0; virtual void __stdcall getVolume(float*) = 0;
  virtual HRESULT __stdcall setVolumes(UINT32, const float*, UINT32) = 0; virtual void __stdcall getVolumes(UINT32, float*) = 0;
  virtual HRESULT __stdcall setMatrix(Voice*, UINT32, UINT32, const float*, UINT32) = 0; virtual void __stdcall getMatrix(Voice*, UINT32, UINT32, float*) = 0;
  virtual void __stdcall destroy() = 0;
};
struct Source : Voice {
  virtual HRESULT __stdcall start(UINT32, UINT32) = 0; virtual HRESULT __stdcall stop(UINT32, UINT32) = 0; virtual HRESULT __stdcall submit(const Buffer*, const void*) = 0;
  virtual HRESULT __stdcall flush() = 0; virtual HRESULT __stdcall discontinuity() = 0; virtual HRESULT __stdcall exitLoop(UINT32) = 0; virtual void __stdcall state(State*) = 0;
  virtual HRESULT __stdcall setRatio(float, UINT32) = 0; virtual void __stdcall getRatio(float*) = 0; virtual HRESULT __stdcall setRate(UINT32) = 0;
};
struct Engine : IUnknown {
  virtual HRESULT __stdcall devices(UINT32*) = 0; virtual HRESULT __stdcall device(UINT32, Device*) = 0; virtual HRESULT __stdcall begin(UINT32, UINT32) = 0;
  virtual HRESULT __stdcall listen(void*) = 0; virtual void __stdcall unlisten(void*) = 0;
  virtual HRESULT __stdcall source(Source**, const WAVEFORMATEX*, UINT32, float, Told*, const Sends*, const Effects*) = 0;
  virtual HRESULT __stdcall submix(Voice**, UINT32, UINT32, UINT32, UINT32, const Sends*, const Effects*) = 0;
  virtual HRESULT __stdcall master(Voice**, UINT32, UINT32, UINT32, UINT32, const Effects*) = 0;
  virtual HRESULT __stdcall start() = 0; virtual void __stdcall stop() = 0; virtual HRESULT __stdcall commit(UINT32) = 0; virtual void __stdcall measure(void*) = 0; virtual void __stdcall debug(void*, void*) = 0;
};
static const GUID XAUDIO = {0x5a508685, 0xa254, 0x4fba, {0x9b, 0x82, 0x9a, 0x24, 0xb0, 0x03, 0x06, 0xaf}}, IXAUDIO = {0x8bcf1f58, 0x9fe7, 0x4583, {0x8a, 0xc6, 0xe2, 0xad, 0xc4, 0x65, 0xc8, 0xbb}};
static const GUID REVERB = {0x6a93130e, 0x1d53, 0x41d1, {0xa9, 0xcf, 0xe7, 0x58, 0x80, 0x0b, 0xb1, 0x79}}, EQUALIZER = {0xa90bc001, 0xe897, 0xe897, {0x74, 0x39, 0x43, 0x55, 0, 0, 0, 0}};

static CRITICAL_SECTION guard; static std::string heard;
static void note(const char* what, void* context) { char s[40]; sprintf(s, " %s%lld", what, (long long)context); EnterCriticalSection(&guard); heard += s; LeaveCriticalSection(&guard); }
struct Ear : Told {
  void __stdcall passBegins(UINT32) override {} void __stdcall passEnds() override {}
  void __stdcall streamEnds() override { note("end", nullptr); } void __stdcall bufferBegins(void* c) override { note("begin", c); } void __stdcall bufferEnds(void* c) override { note("done", c); }
  void __stdcall loopEnds(void* c) override { note("loop", c); } void __stdcall wrong(void* c, HRESULT) override { note("wrong", c); }
};
static void said(const char* title) { EnterCriticalSection(&guard); printf("%s:%s\n", title, heard.c_str()); heard.clear(); LeaveCriticalSection(&guard); }
static WAVEFORMATEX sound(int channels, int rate, int bits = 16) { WAVEFORMATEX f = {}; f.wFormatTag = bits == 32 ? 3 : 1; f.nChannels = (WORD)channels; f.nSamplesPerSec = rate; f.wBitsPerSample = (WORD)bits; f.nBlockAlign = (WORD)(channels * bits / 8); f.nAvgBytesPerSec = rate * f.nBlockAlign; return f; }
static void show(const char* name, Voice* v, Voice* to, int from, int n) { std::vector<float> m(from * n, -1.f); v->getMatrix(to, from, n, m.data()); printf("%s %d to %d:", name, from, n); for (float x : m) printf(" %.4f", x); printf("\n"); }
static State until(Source* s, UINT32 queued, int most = 2000) { State t = {}; for (int k = 0; k < most / 5; k++) { s->state(&t); if (t.queued <= queued) break; Sleep(5); } return t; }

int main() {
  setvbuf(stdout, nullptr, _IONBF, 0); InitializeCriticalSection(&guard); CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  if (!LoadLibraryA("XAudio2_7.dll")) { printf("no XAudio2 here\n"); return 1; }
  Engine* engine = nullptr; HRESULT r = CoCreateInstance(XAUDIO, nullptr, CLSCTX_INPROC_SERVER, IXAUDIO, (void**)&engine); printf("engine %08lx\n", r); if (r) return 1;
  UINT32 n = 0; r = engine->begin(0, 1); printf("begins %08lx\n", r); r = engine->devices(&n); printf("devices %08lx %s\n", r, n ? "some" : "none"); if (!n) return 1;
  Device d; r = engine->device(0, &d); printf("device %08lx, floats or whole numbers of %d bits, %s\n", r, d.format.Format.wBitsPerSample > 0 ? 16 : 0, d.name[0] ? "with a name" : "without a name"); printf("no such device %08lx\n", engine->device(n, &d));
  WAVEFORMATEX mono = sound(1, 48000), stereo = sound(2, 44100); Source* s = nullptr; Voice* master = nullptr;
  r = engine->master(&master, 2, 48000, 0, 0, nullptr); printf("master %08lx\n", r); if (r) return 1; master->setVolume(0, 0);
  Details about; master->details(&about); printf("master has %u channels at %u\n", about.channels, about.rate);

  // ---- which speakers a sound goes to when nobody says so
  for (int to : {1, 2, 4, 6, 8}) {
    Voice* mix = nullptr; engine->submix(&mix, to, 48000, 0, 1, nullptr, nullptr); mix->details(&about); printf("mix of %u at %u\n", about.channels, about.rate);
    for (int from : {1, 2, 4, 6, 8}) { Send one = {0, mix}; Sends list = {1, &one}; WAVEFORMATEX f = sound(from, 48000); if (engine->source(&s, &f, 0, 2, nullptr, &list, nullptr)) { printf("no source of %d\n", from); continue; } show("  by itself", s, mix, from, to); s->destroy(); }
    show("  to the master", mix, master, to, 2); mix->destroy();
  }

  // ---- what can be set, and what is kept
  Ear ear; r = engine->source(&s, &stereo, 8, 4, &ear, nullptr, nullptr); printf("source %08lx\n", r); s->details(&about); printf("source has flags %x, %u channels at %u\n", about.flags, about.channels, about.rate);
  float x = 0; s->getVolume(&x); printf("volume %g", x); r = s->setVolume(.25f, 0); s->getVolume(&x); printf(", then %g (%08lx)\n", x, r); s->getRatio(&x); printf("ratio %g", x); s->setRatio(1.5f, 0); Sleep(50); s->getRatio(&x); printf(", then %g", x); s->setRatio(9, 0); Sleep(50); s->getRatio(&x); printf(", at most %g", x); s->setRatio(0, 0); Sleep(50); s->getRatio(&x); printf(", at least %g\n", x); s->setRatio(1, 0); // (set on the sound thread, a moment later)
  Filter f = {}; s->getFilter(&f); printf("filter %d %g %g", f.type, f.frequency, f.oneOverQ); f = {2, .5f, 1.2f}; r = s->setFilter(&f, 0); printf(", set %08lx\n", r); // (Windows sets it when the voice plays)
  float two[2] = {.5f, .75f}; r = s->setVolumes(2, two, 0); two[0] = two[1] = 0; s->getVolumes(2, two); printf("channels %g %g (%08lx)\n", two[0], two[1], r);
  float m[4] = {.1f, .2f, .3f, .4f}; r = s->setMatrix(master, 2, 2, m, 0); show("set", s, master, 2, 2); r = s->setMatrix(nullptr, 2, 2, m, 0); printf("without a name for it %08lx\n", r);
  State t; s->state(&t); printf("nothing queued: %u, played %llu, context %p\n", t.queued, t.played, t.context);
  std::vector<short> tone(48000 * 2); for (size_t k = 0; k < tone.size(); k++) tone[k] = (short)(8000 * sin(k * .05));
  Buffer b = {}; b.bytes = 44100 / 10 * 4; b.data = (BYTE*)tone.data(); b.context = (void*)1;

  // ---- playing: how much is queued, how much was played, and what the program hears of it
  s->submit(&b, nullptr); b.context = (void*)2; b.flags = 0x40; s->submit(&b, nullptr); s->state(&t); printf("two queued: %u, played %llu, first %lld\n", t.queued, t.played, (long long)t.context);
  printf("start %08lx\n", s->start(0, 0)); t = until(s, 0); printf("over: %u, played %llu\n", t.queued, t.played); Sleep(50); said("heard");
  b.flags = 0x40; b.loops = 3; b.loopBegin = 441; b.loopLength = 1000; b.context = (void*)3; s->submit(&b, nullptr); t = until(s, 0); printf("with loops: played %llu\n", t.played); Sleep(50); said("heard");
  b.begin = 1000; b.length = 500; b.loops = 0; b.loopBegin = b.loopLength = 0; b.context = (void*)4; s->submit(&b, nullptr); t = until(s, 0); printf("a part: played %llu\n", t.played); Sleep(50); said("heard");
  b.begin = b.length = 0; b.loops = 255; b.context = (void*)5; s->submit(&b, nullptr); Sleep(250); s->state(&t); printf("for ever: %u, context %lld, %s\n", t.queued, (long long)t.context, t.played > 5000 ? "goes on" : "stands still"); s->getFilter(&f); printf("filter while it plays %d %g %g\n", f.type, f.frequency, f.oneOverQ); f = {1, .3f, 1.1f}; s->setFilter(&f, 0); Sleep(50); s->getFilter(&f); printf("filter then %d %g %g\n", f.type, f.frequency, f.oneOverQ);
  printf("out of the loop %08lx\n", s->exitLoop(0)); t = until(s, 0); Sleep(50); EnterCriticalSection(&guard); printf("then over: %u, %s\n", t.queued, heard.find("begin5") != std::string::npos && heard.find("loop5") != std::string::npos && heard.find("done5 end") != std::string::npos ? "with all that belongs to it" : heard.c_str()); heard.clear(); LeaveCriticalSection(&guard);

  // ---- stopping, and throwing away what waits
  s->stop(0, 0); Sleep(40); b.loops = 0; b.flags = 0; for (int k = 6; k < 9; k++) { b.context = (void*)(size_t)k; s->submit(&b, nullptr); } Sleep(60); s->state(&t); printf("stopped: %u queued, context %lld\n", t.queued, (long long)t.context); said("heard");
  printf("flush %08lx\n", s->flush()); t = until(s, 0); printf("thrown away: %u\n", t.queued); Sleep(50); said("heard");
  s->start(0, 0); b.loops = 255; b.context = (void*)9; s->submit(&b, nullptr); b.loops = 0; b.context = (void*)10; s->submit(&b, nullptr); s->submit(&b, nullptr); Sleep(60); s->flush(); Sleep(60); s->state(&t); printf("flushed while it plays: %u, context %lld\n", t.queued, (long long)t.context);
  s->stop(0, 0); s->flush(); until(s, 0); Sleep(50); EnterCriticalSection(&guard); printf("each heard of: %s\n", heard.find("begin9") != std::string::npos && std::count(heard.begin(), heard.end(), 'd') >= 3 ? "yes" : heard.c_str()); heard.clear(); LeaveCriticalSection(&guard);
  int put = 0; for (b.loops = 0; put < 64 && !s->submit(&b, nullptr); put++) {} printf("room for %d\n", put); s->flush(); until(s, 0); s->destroy();

  // ---- effects and mixing
  typedef HRESULT(__cdecl * Create)(REFCLSID, IUnknown**); Create create = (Create)GetProcAddress(LoadLibraryA("XAPOFX1_5.dll"), "CreateFX"); IUnknown *equalizer = nullptr, *reverb = nullptr;
  r = create(EQUALIZER, &equalizer); printf("equalizer %08lx\n", r); r = CoCreateInstance(REVERB, nullptr, CLSCTX_INPROC_SERVER, IID_IUnknown, (void**)&reverb); printf("reverb %08lx\n", r);
  Voice *mix = nullptr, *room = nullptr; Effect e1 = {equalizer, TRUE, 2}, e2 = {reverb, FALSE, 2}; Effects c1 = {1, &e1}, c2 = {1, &e2};
  r = engine->submix(&mix, 2, 48000, 0, 2, nullptr, &c1); printf("mix with an equalizer %08lx\n", r); r = engine->submix(&room, 2, 48000, 0, 2, nullptr, &c2); printf("mix with a reverb %08lx\n", r);
  BOOL on = 5; mix->enabled(0, &on); printf("on: %d", on); room->enable(0, 0); Sleep(50); room->enabled(0, &on); printf(" %d", on); room->disable(0, 0); Sleep(50); room->enabled(0, &on); printf(" %d\n", on); room->enable(0, 0);
  float q[12]; r = mix->getEffect(0, q, sizeof q); printf("equalizer has (%08lx)", r); for (float v : q) printf(" %g", v); printf("\n"); q[1] = 2; q[4] = .5f; r = mix->setEffect(0, q, sizeof q, 0); printf("set %08lx\n", r);
  Send both[2] = {{0, mix}, {0x80, room}}; Sends list = {2, both}; r = engine->source(&s, &mono, 0, 2, nullptr, &list, nullptr); printf("source to both %08lx\n", r); show("mono", s, mix, 1, 2);
  f = {0, .25f, 1}; r = s->setSendFilter(room, &f, 0); printf("filter on the way %08lx\n", r);
  b = {}; b.flags = 0x40; b.bytes = 9600; b.data = (BYTE*)tone.data(); s->submit(&b, nullptr); s->start(0, 0); t = until(s, 0); printf("mono: played %llu\n", t.played); s->destroy(); mix->destroy(); room->destroy(); equalizer->Release(); reverb->Release();

  // ---- where a sound comes from
  typedef void(__cdecl * Init)(UINT32, float, BYTE*); typedef void(__cdecl * Calc)(const BYTE*, const Listener*, const Emitter*, UINT32, Result*); HMODULE lib = LoadLibraryA("X3DAudio1_7.dll"); Init init = (Init)GetProcAddress(lib, "X3DAudioInitialize"); Calc calc = (Calc)GetProcAddress(lib, "X3DAudioCalculate");
  unsigned seed = 7; auto any = [&](float a, float z) { seed = seed * 1103515245 + 12345; return a + (z - a) * ((seed >> 8) & 0xffff) / 65535.f; };
  for (UINT32 mask : {0x3u, 0x33u, 0x3fu, 0x63fu, 0x4u}) for (int k = 0; k < 24; k++) {
    BYTE handle[20]; init(mask, 343.f, handle); int to = 0; for (UINT32 bits = mask; bits; bits &= bits - 1) to++;
    float turn = any(0, 6.28f), az = 0, inner = k % 3 ? 0 : any(100, 900); Listener l = {}; l.front = {sinf(turn), 0, cosf(turn)}; l.top = {0, 1, 0}; l.at = {any(-500, 500), any(-50, 50), any(-500, 500)}; l.moves = {any(-90, 90), 0, any(-90, 90)};
    Emitter e = {}; e.front = {0, 0, 1}; e.top = {0, 1, 0}; e.at = {any(-900, 900), k & 1 ? any(-300, 300) : l.at.y, any(-900, 900)}; e.moves = {any(-90, 90), 0, any(-90, 90)}; e.inner = inner; e.channels = 1; e.azimuths = &az; e.scale = 1000; e.doppler = 1; Point p[3] = {{0, 1}, {.5f, .6f}, {1, .1f}}; Curve c = {p, 3}; e.volume = k % 4 == 3 ? nullptr : &c; e.reverb = &c;
    float mx[8] = {}; Result out = {}; out.matrix = mx; out.from = 1; out.to = to; calc(handle, &l, &e, 1 | 0x10 | 0x20 | 0x40, &out);
    printf("%x %d:", mask, k); for (int j = 0; j < to; j++) printf(" %.3f", fabsf(mx[j]) < .0005f ? 0 : mx[j]); printf(" | %.3f %.3f %.3f %.1f\n", out.reverb, out.doppler, out.angle, out.distance);
  }
  master->destroy(); printf("released, %lu left\n", engine->Release()); return 0;
}

// Functions that somebody else answers for: what a match server does to a game. On Windows with MinHook, which writes a jump
// over the first bytes; in the layer with its own way, which changes none. What it prints must be the same.
#include <windows.h>
#include <atomic>
#include <cstdio>
#include <cstring>
#include <thread>
#include <vector>
#include "../../Project-Reboot-DLL/other/inc/MinHook.h"

#define OUT_ __declspec(dllexport) __declspec(noinline)
static volatile int salt = 3;

extern "C" {
OUT_ int tiny(int a) { return a + 1; }                                            // small enough to be put inside its callers
OUT_ int sum(int a, int b, int c, int d, int e, int f) { return a + b * 2 + c * 3 + d * 5 + e * 7 + f * 11 + salt; } // two of them on the stack
OUT_ double mix(double a, int b, float c) { return a * b + c + salt; }
OUT_ int fall(int n) { return n < 2 ? n + salt - 3 : fall(n - 1) + fall(n - 2); }  // calls itself
OUT_ int last(int a) { return sum(a, 1, 2, 3, 4, 5); }                             // ends in a call
OUT_ long long wide(const char* s, long long n) { long long r = n; while (*s) r = r * 31 + *s++; return r ^ salt; }
OUT_ void event(int* what, const char* name, void* with) { *what += (int)strlen(name) + (with ? *(int*)with : 0) + salt; }
}

static int (*tinyO)(int); static int (*sumO)(int, int, int, int, int, int); static double (*mixO)(double, int, float); static int (*fallO)(int);
static int (*lastO)(int); static long long (*wideO)(const char*, long long); static void (*eventO)(int*, const char*, void*);
static std::atomic<int> seen;

static int tinyT(int a) { seen++; return tinyO(a) * 10; }
static int sumT(int a, int b, int c, int d, int e, int f) { seen++; return -sumO(f, e, d, c, b, a); }
static double mixT(double a, int b, float c) { seen++; return mixO(a, b, c) / 2; }
static int fallT(int n) { seen++; return fallO(n) + (n == 5 ? 100 : 0); }
static int lastT(int a) { seen++; return lastO(a) + tiny(a); }
static long long wideT(const char* s, long long n) { seen++; return ~wideO(s, n); }
static void eventT(int* what, const char* name, void* with) { seen++; if (strcmp(name, "stop")) eventO(what, name, with); else *what = -1; }

typedef int (*Turn)(void*, void*, void*);
static Turn turn;
static void put(void* a, void* to, void* own) {
  if (turn) { if (turn(a, to, own) != 1) printf("too late\n"); return; }
  if (MH_CreateHook(a, to, (void**)own) != MH_OK || MH_EnableHook(a) != MH_OK) printf("no hook\n");
}
static void off(void* a) { if (turn) turn(a, 0, 0); else MH_DisableHook(a); }

static void all(const char* when) {
  int (*volatile p)(int) = tiny; int with = 9, what = 1; void* volatile e = (void*)event; seen = 0; long long loop = 0;
  for (int k = 0; k < 20000; k++) loop += tiny(k) + p(k);
  for (int k = 0; k < 300; k++) ((void (*)(int*, const char*, void*))(void*)e)(&what, k % 50 == 49 ? "stop" : "go on", k & 1 ? &with : 0);
  printf("%s: tiny %d %d %lld | sum %d | mix %.3f | fall %d | last %d | wide %lld | event %d | seen %d\n", when, tiny(4), p(5), loop, sum(1, 2, 3, 4, 5, 6), mix(1.5, 4, 0.25f), fall(12), last(7), wide("a match server", 5), what, seen.load());
}

int main() {
  turn = (Turn)GetProcAddress(GetModuleHandleA("kernel32.dll"), "NovaTurn");
  if (!turn) MH_Initialize();
  all("before");
  unsigned char bytes[7][16]; void* list[7] = { (void*)tiny, (void*)sum, (void*)mix, (void*)fall, (void*)last, (void*)wide, (void*)event };
  for (int k = 0; k < 7; k++) memcpy(bytes[k], list[k], 16);
  put(tiny, tinyT, &tinyO); all("tiny"); put(sum, sumT, &sumO); all("sum"); put(mix, mixT, &mixO); put(fall, fallT, &fallO); put(last, lastT, &lastO); put(wide, wideT, &wideO); put(event, eventT, &eventO); all("all");
  if (turn) for (int k = 0; k < 7; k++) if (memcmp(bytes[k], list[k], 16)) printf("its code was changed\n");
  // Many threads at once, some of which called these before.
  std::vector<std::thread> crew; std::atomic<long long> total{ 0 }; seen = 0;
  for (int t = 0; t < 6; t++) crew.emplace_back([&, t] { long long r = 0; for (int k = 0; k < 5000; k++) { r += tiny(k) + sum(k, t, 0, 0, 1, 1); if (k % 1000 == 0) { r += fall(8); Sleep(0); } } total += r; });
  for (auto& t : crew) t.join();
  printf("together: %lld | seen %d\n", total.load(), seen.load());
  off(sum); all("sum itself again"); off(tiny); off(mix); off(fall); off(last); off(wide); off(event); all("after");
  if (!turn) MH_Uninitialize();
  return 0;
}

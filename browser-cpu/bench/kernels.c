// The speed tests: ordinary C, built by Microsoft's compiler with the options a game uses. The same bytes of machine
// code then run on the real processor and through the layer. No Windows functions, so nothing else is measured.
#include <emmintrin.h>
#include <intrin.h>
#define API __declspec(dllexport) __declspec(noinline)
typedef unsigned char u8; typedef unsigned int u32; typedef unsigned long long u64; typedef long long i64;
int _fltused = 1;
static __declspec(align(16)) u8 heap[24 << 20];

#pragma function(memset)
void* memset(void* to, int value, size_t n) { __stosb((unsigned char*)to, (unsigned char)value, n); return to; }

static u32 seed;
static u32 next(void) { seed ^= seed << 13; seed ^= seed >> 17; seed ^= seed << 5; return seed; }

// Whole numbers and memory: marks everything that is not a prime number.
API u64 primes(int rounds) {
  u64 sum = 0; const int n = 1 << 18;
  while (rounds--) {
    for (int i = 0; i < n; i++) heap[i] = 1;
    for (int i = 2; i * i < n; i++) if (heap[i]) for (int j = i * i; j < n; j += i) heap[j] = 0;
    for (int i = 2; i < n; i++) sum += heap[i] ? i : 0;
  }
  return sum;
}
// 64-bit multiplying and shifting.
API u64 mixing(int rounds) {
  u64 h = 0x9e3779b97f4a7c15ull;
  for (i64 i = 0; i < (i64)rounds * 1000000; i++) { h ^= i; h *= 0xff51afd7ed558ccdull; h ^= h >> 33; h = (h << 27) | (h >> 37); }
  return h;
}
// Branches that are hard to guess, and functions calling themselves.
static void order(int* a, int lo, int hi) {
  while (lo < hi) {
    int p = a[(lo + hi) >> 1], i = lo, j = hi;
    while (i <= j) { while (a[i] < p) i++; while (a[j] > p) j--; if (i <= j) { int t = a[i]; a[i++] = a[j]; a[j--] = t; } }
    if (j - lo < hi - i) { order(a, lo, j); lo = i; } else { order(a, i, hi); hi = j; }
  }
}
API u64 sorting(int rounds) {
  int* a = (int*)heap; u64 sum = 0; const int n = 100000; seed = 12345;
  while (rounds--) { for (int i = 0; i < n; i++) a[i] = (int)next(); order(a, 0, n - 1); for (int i = 0; i < n; i += 997) sum = sum * 31 + (u32)a[i]; }
  return sum;
}
API int fib(int n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
API u64 calling(int rounds) { u64 sum = 0; while (rounds--) sum += fib(30); return sum; }

// What a game engine spends its time on: 4x4 matrices, four numbers at once.
typedef struct { __m128 r[4]; } Matrix;
API void multiply(Matrix* out, const Matrix* a, const Matrix* b) {
  for (int i = 0; i < 4; i++) {
    __m128 v = a->r[i];
    __m128 x = _mm_mul_ps(_mm_shuffle_ps(v, v, 0x00), b->r[0]);
    x = _mm_add_ps(x, _mm_mul_ps(_mm_shuffle_ps(v, v, 0x55), b->r[1]));
    x = _mm_add_ps(x, _mm_mul_ps(_mm_shuffle_ps(v, v, 0xaa), b->r[2]));
    out->r[i] = _mm_add_ps(x, _mm_mul_ps(_mm_shuffle_ps(v, v, 0xff), b->r[3]));
  }
}
API u64 matrices(int rounds) {
  Matrix* m = (Matrix*)heap; float* f = (float*)heap; const int n = 512;
  Matrix* turn = m + n; float* g = (float*)turn;
  for (int i = 0; i < n * 16; i++) f[i] = (float)(i % 11) * 0.25f;
  for (int i = 0; i < 16; i++) g[i] = i % 5 ? 0.0f : 1.0f;
  g[0] = g[5] = 0.8f; g[1] = 0.6f; g[4] = -0.6f; // a rotation, so the numbers stay the size they are
  for (int k = 0; k < rounds * 100; k++) for (int i = 0; i < n; i++) multiply(&m[i], &m[i], turn);
  u64 sum = 0; for (int i = 0; i < n * 16; i++) sum = sum * 31 + ((u32*)heap)[i];
  return sum;
}
// Decimal numbers one at a time, as physics does.
typedef struct { double x, y, z, vx, vy, vz, m; } Star;
API u64 physics(int rounds) {
  Star* s = (Star*)heap; const int n = 8;
  for (int i = 0; i < n; i++) { s[i].x = i * 1.5; s[i].y = (i * i) % 5; s[i].z = i % 3; s[i].vx = s[i].vy = s[i].vz = 0; s[i].m = 1.0 + i * 0.1; }
  for (int k = 0; k < rounds * 10000; k++) {
    for (int i = 0; i < n; i++) for (int j = i + 1; j < n; j++) {
      double dx = s[i].x - s[j].x, dy = s[i].y - s[j].y, dz = s[i].z - s[j].z;
      __m128d d2 = _mm_set_sd(dx * dx + dy * dy + dz * dz + 0.01);
      double d = _mm_cvtsd_f64(_mm_sqrt_sd(d2, d2)), g = 0.001 / (d * d * d);
      s[i].vx -= dx * s[j].m * g; s[i].vy -= dy * s[j].m * g; s[i].vz -= dz * s[j].m * g;
      s[j].vx += dx * s[i].m * g; s[j].vy += dy * s[i].m * g; s[j].vz += dz * s[i].m * g;
    }
    for (int i = 0; i < n; i++) { s[i].x += s[i].vx * 0.001; s[i].y += s[i].vy * 0.001; s[i].z += s[i].vz * 0.001; }
  }
  u64 sum = 0; for (int i = 0; i < n * 7; i++) sum = sum * 31 + ((u64*)heap)[i];
  return sum;
}
// Following pointers from object to object and calling through a table of functions, as Unreal's objects do.
typedef struct Thing Thing; typedef u32 (*Act)(Thing*, u32);
struct Thing { const Act* table; Thing* next; u32 value; u32 other[9]; };
static u32 act0(Thing* t, u32 a) { return t->value += a; }
static u32 act1(Thing* t, u32 a) { return t->value ^= a * 3; }
static u32 act2(Thing* t, u32 a) { t->other[a & 7]++; return a + t->value; }
static u32 act3(Thing* t, u32 a) { return a > t->value ? a - t->value : t->value; }
static const Act tables[4][2] = { { act0, act1 }, { act1, act2 }, { act2, act3 }, { act3, act0 } };
API u64 objects(int rounds) {
  Thing* t = (Thing*)heap; const int n = 20000; u32 a = 1; seed = 99;
  for (int i = 0; i < n; i++) { t[i].table = tables[next() & 3]; t[i].next = &t[(i * 7919 + 1) % n]; t[i].value = i; for (int k = 0; k < 9; k++) t[i].other[k] = 0; }
  Thing* at = t; for (int i = 0; i < rounds * 100000; i++) { a = at->table[i & 1](at, a); at = at->next; }
  return a;
}
// Copying and comparing blocks of memory.
API u64 blocks(int rounds) {
  u64 sum = 0; __m128i* a = (__m128i*)heap; __m128i* b = (__m128i*)(heap + (8 << 20)); const int n = 16384;
  for (int i = 0; i < n * 4; i++) ((u32*)a)[i] = i * 2654435761u;
  for (int k = 0; k < rounds * 10; k++) {
    for (int i = 0; i < n; i++) _mm_storeu_si128(b + i, _mm_xor_si128(_mm_loadu_si128(a + i), _mm_set1_epi32(k)));
    int same = 0; for (int i = 0; i < n; i++) same += _mm_movemask_epi8(_mm_cmpeq_epi8(a[i], b[i])) & 1;
    sum = sum * 31 + same;
  }
  return sum;
}
int __stdcall _DllMainCRTStartup(void* a, u32 b, void* c) { return 1; }

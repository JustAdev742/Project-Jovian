// Small programs for prove.mjs, each aimed at something the layer does in a special way. They are built twice, with and
// without optimising, and must give the same answers on the real processor and through the layer.
#include <intrin.h>
#include <emmintrin.h>
#define API __declspec(dllexport) __declspec(noinline)
#define APART static __declspec(noinline)
typedef unsigned char u8; typedef unsigned short u16; typedef unsigned int u32; typedef unsigned long long u64; typedef long long i64;
int _fltused = 1;
#pragma function(memset)
void* memset(void* to, int value, size_t n) { __stosb((u8*)to, (u8)value, n); return to; }
static u64 mix(u64 h, u64 v) { h ^= v; h *= 0x9e3779b97f4a7c15ull; return h ^ (h >> 29); }

// A switch in a loop: a table of addresses.
API u64 choices(int n) {
  u64 h = 1; u32 state = 0;
  for (int i = 0; i < n * 40; i++) {
    switch (state) {
      case 0: h += i; state = 3; break;
      case 1: h ^= h << 7; state = 5; break;
      case 2: h *= 31; state = (u32)(h >> 60) & 7; break;
      case 3: h -= 17; state = 1; break;
      case 4: h = ~h; // on to the next one
      case 5: h = (h << 3) | (h >> 61); state = 2; break;
      case 6: h ^= 0x55; state = 9; break;
      case 7: h += h >> 3; state = 4; break;
      default: h = mix(h, state); state = i % 9; break;
    }
  }
  return h;
}
// Cases far apart: a table of bytes in front of the table of addresses.
APART int kind(int c) {
  switch (c) {
    case 3: case 9: case 27: return 1;
    case 40: case 41: case 77: return 2;
    case 100: return 3; case 101: return 5; case 130: case 131: case 150: return 7;
    case 170: return 11; case 200: return 13;
  }
  return 0;
}
API u64 sparse(int n) { u64 h = 0; for (int i = 0; i < n * 10; i++) h = mix(h, kind(i % 211)); return h; }

// Functions that call themselves and keep a lot while they do.
APART u32 ackermann(u32 m, u32 n) { return !m ? n + 1 : !n ? ackermann(m - 1, 1) : ackermann(m - 1, ackermann(m, n - 1)); }
APART u64 tree(int depth, u64 a, u64 b, u64 c, u64 d) {
  if (!depth) return a ^ (b << 1) ^ (c << 2) ^ (d << 3);
  u64 left = tree(depth - 1, b, c, d, a + 1), right = tree(depth - 1, d + left, a, b, c);
  return left * 3 + right * 5 + a + b * c - d;
}
API u64 deep(int n) { return mix(ackermann(2, n / 5), tree(9, n, 2, 3, 4)); }

// More arguments than there are registers for, whole and decimal ones mixed.
typedef struct { u64 a, b, c; } Three;
APART Three many(int a, double b, i64 c, float d, u8 e, u16 f, double g, i64 h, u64* out) { Three t = { (u64)(a + b), (u64)(c * d), (u64)(e + f + g) + h }; *out += t.b; return t; }
API u64 arguments(int n) {
  u64 h = 0, sum = 0;
  for (int i = 0; i < n; i++) { Three t = many(-i, i * 1.5, i * 1000003ll, 0.25f, (u8)(i * 7), (u16)(i * 999), i / 3.0, -i, &sum); h = mix(h, t.a + t.b * 3 + t.c * 5); }
  return mix(h, sum);
}
// Calls through pointers, to functions that need different things kept.
typedef int (*Order)(const void*, const void*);
APART int up(const void* a, const void* b) { return *(int*)a < *(int*)b ? -1 : *(int*)a > *(int*)b; }
APART int digits(const void* a, const void* b) { int x = *(int*)a, y = *(int*)b, s = 0; while (x) { s += x % 10; x /= 10; } while (y) { s -= y % 10; y /= 10; } return s ? s : up(a, b); }
APART void insertion(int* a, int n, Order order) { for (int i = 1; i < n; i++) { int v = a[i], j = i; while (j && order(&v, &a[j - 1]) < 0) { a[j] = a[j - 1]; j--; } a[j] = v; } }
API u64 pointers(int n) {
  int a[64]; u64 h = 0; static const Order orders[2] = { up, digits };
  for (int k = 0; k < n; k++) { for (int i = 0; i < 64; i++) a[i] = (int)(mix(k, i) >> 40); insertion(a, 64, orders[k & 1]); for (int i = 0; i < 64; i += 7) h = mix(h, a[i]); }
  return h;
}
// Every size of number, 128-bit products and quotients, and single bits.
API u64 numbers(int n) {
  u64 h = 7, high; signed char c = -100; short s = -30000; u8 uc = 200; u16 us = 60000;
  for (int i = 1; i <= n * 4; i++) {
    c = (signed char)(c * 3 + i); s = (short)(s / 7 - i * 5); uc = (u8)((uc << 1) | (uc >> 7)); us = (u16)(us * uc + c);
    h = mix(h, (i64)c + s + uc + us);
    h ^= _umul128(h, h | i, &high); h += high; h -= (u64)__mulh((i64)h, -(i64)i);
    h = __shiftleft128(h, high, (u8)(i & 63)) + __shiftright128(high, h, 13);
    h ^= _byteswap_uint64(h) + _byteswap_ulong((u32)h) + _rotl((u32)h, i & 31) + _rotr64(h, i & 63);
    h += h / (u64)(i * 3 + 1) + (u64)((i64)h / -(i + 2)) + (u32)h % (u32)(i + 5) + (u64)((i64)h % (i + 9));
    unsigned long k; if (_BitScanForward64(&k, h)) h += k; if (_BitScanReverse((unsigned long*)&k, (u32)h)) h ^= (u64)k << 40;
    h += __popcnt64(h) * (h < high) + _bittest64((i64*)&h, i & 63);
  }
  return h;
}
// Decimal numbers kept while other functions run.
APART double bend(double x, float y) { return x * 0.75 + y / (x * x + 1.0); }
API u64 floats(int n) {
  double a = 1, b = 2, c = 3, d = 4, e = 5, f = 6; float g = 0.5f; u64 h = 0;
  double (*volatile through)(double, float) = bend;
  for (int i = 0; i < n * 10; i++) {
    a = bend(b, g) + c; b = through(d, (float)e) - f; c = a > b ? a - b : b - a; d = (d + i) * 0.5; e = (int)(a * 100) * 0.01; f = (double)(i64)(b * 1000) / 999;
    g = (float)(c / (d + 1)); if (g > 100) g = 1; if (a > 1e6 || a < -1e6) a = 1;
    h = mix(h, *(u64*)&a ^ *(u64*)&f ^ *(u32*)&g);
  }
  return h;
}
// Four at once, kept in the registers a function has to hand back.
APART __m128 turn(__m128 v, const __m128* m) { return _mm_add_ps(_mm_mul_ps(_mm_shuffle_ps(v, v, 0x1b), m[0]), _mm_mul_ps(_mm_shuffle_ps(v, m[1], 0x4e), m[1])); }
API u64 wide(int n) {
  __m128 m[2] = { _mm_set_ps(0.1f, 0.2f, 0.3f, 0.4f), _mm_set_ps(0.4f, 0.3f, 0.2f, 0.1f) }, a = _mm_set1_ps(1), b = _mm_set1_ps(2), c = _mm_set_ps(1, 2, 3, 4);
  __m128i k = _mm_set1_epi32(3); u64 out[2], h = 0;
  for (int i = 0; i < n * 10; i++) {
    a = turn(b, m); b = _mm_min_ps(turn(c, m), _mm_set1_ps(50)); c = _mm_add_ps(_mm_sub_ps(a, b), _mm_set1_ps((float)(i % 5)));
    k = _mm_add_epi32(_mm_xor_si128(_mm_slli_epi32(k, 5), _mm_srli_epi32(k, 27)), _mm_unpacklo_epi8(k, _mm_castps_si128(a)));
    _mm_storeu_si128((__m128i*)out, _mm_xor_si128(k, _mm_castps_si128(c))); h = mix(h, out[0] + out[1] + _mm_movemask_ps(c));
  }
  return h;
}
API u64 text(int n) { // single letters
  char line[128]; u64 h = 0;
  for (int k = 0; k < n; k++) {
    int len = 0; memset(line, 0, sizeof line);
    for (u32 v = k * 2654435761u; v; v /= 27) line[len++] = "etaoinshrdlucmfwypvbgkjqxz "[v % 27];
    for (char* p = line, *q = line + len - 1; p < q; p++, q--) { char t = *p; *p = *q; *q = t; }
    for (char* p = line; *p; p++) h = h * 131 + (*p >= 'a' && *p <= 'm' ? *p - 32 : *p);
  }
  return h;
}
// Functions whose last act is to jump to another one.
typedef struct Step Step; struct Step { u64 (*go)(Step*, u64, u64); };
APART u64 end(Step* s, u64 a, u64 b) { (void)s; return a * 7 + b; }
APART u64 odd(Step* s, u64 a, u64 b), even(Step* s, u64 a, u64 b);
APART u64 even(Step* s, u64 a, u64 b) { if (!b) return s->go(s, a, a >> 3); return odd(s, a ^ b, b - 1); }
APART u64 odd(Step* s, u64 a, u64 b) { if (!b) return s->go(s, a, a >> 5); return even(s, a + b * 3, b - 1); }
API u64 tails(int n) { Step s = { end }; u64 h = 0; for (int i = 0; i < n * 5; i++) h = mix(h, even(&s, h, i)); return h; }
int __stdcall _DllMainCRTStartup(void* a, u32 b, void* c) { (void)a; (void)b; (void)c; return 1; }

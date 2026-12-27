// Runs one speed test on the real processor: native.exe kernels.dll <test> <rounds> [times]  ->  result, best milliseconds
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
int main(int n, char** v) {
  HMODULE m = LoadLibraryA(v[1]);
  unsigned long long (*f)(int) = m ? (void*)GetProcAddress(m, v[2]) : 0, r = 0;
  if (!f) { puts("missing"); return 1; }
  LARGE_INTEGER hz, a, b; QueryPerformanceFrequency(&hz); double best = 1e9;
  for (int k = 0; k < (n > 4 ? atoi(v[4]) : 5); k++) { QueryPerformanceCounter(&a); r = f(atoi(v[3])); QueryPerformanceCounter(&b); double ms = (b.QuadPart - a.QuadPart) * 1000.0 / hz.QuadPart; if (ms < best) best = ms; }
  printf("%llu %.3f\n", r, best); return 0;
}

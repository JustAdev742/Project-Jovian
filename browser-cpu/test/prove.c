// The real processor's side of prove.mjs: prove.exe in.bin out.bin
// Puts in.bin at a fixed address, calls the functions listed at its start, and writes the memory back out.
#include <windows.h>
#include <stdio.h>
#define BASE ((unsigned char*)0x04000000)
#define SIZE 0x01000000
int main(int n, char** v) {
  FILE* f; DWORD k;
  if (n < 3 || VirtualAlloc(BASE, SIZE, MEM_RESERVE | MEM_COMMIT, PAGE_EXECUTE_READWRITE) != BASE) { puts("no memory at the fixed address"); return 1; }
  if (!(f = fopen(v[1], "rb"))) { puts("no input"); return 1; }
  fread(BASE, 1, SIZE, f); fclose(f);
  for (k = 0; k < *(DWORD*)BASE; k++) ((void (*)(void))(size_t)((DWORD*)BASE)[k + 1])();
  if (!(f = fopen(v[2], "wb"))) { puts("no output"); return 1; }
  fwrite(BASE, 1, SIZE, f); fclose(f);
  return 0;
}

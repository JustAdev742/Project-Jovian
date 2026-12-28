// Errors that a program raises on purpose and handles itself: what the handler is told, what it may change, and where the
// program goes on afterwards. Prints the same every time.
#include <windows.h>
#include <cstdio>
#include <cstring>

static unsigned char* code; static size_t used; static int depth, skip, seen; static DWORD64 set_rax, elsewhere; static bool put_xmm, given = true;
template <class F> static F make(const char* bytes, size_t n) { unsigned char* at = code + used; memcpy(at, bytes, n); used += (n + 31) & ~size_t(15); FlushInstructionCache(GetCurrentProcess(), at, n); return (F)at; }
#define MAKE(F, s) make<F>(s, sizeof(s) - 1)
static unsigned char* running;

static LONG CALLBACK handler(EXCEPTION_POINTERS* e) {
    const EXCEPTION_RECORD& r = *e->ExceptionRecord; CONTEXT& c = *e->ContextRecord; const bool ours = r.ExceptionAddress >= code && r.ExceptionAddress < code + 65536;
    printf("  handler: %08lx flags %lx, %lu more", r.ExceptionCode, r.ExceptionFlags, r.NumberParameters);
    for (DWORD k = 0; k < r.NumberParameters; k++) printf(" %llx", (unsigned long long)r.ExceptionInformation[k]);
    if (ours) printf(" | at +%lld, goes on at +%lld", (long long)((unsigned char*)r.ExceptionAddress - running), (long long)(c.Rip - (DWORD64)running)); if (ours && given) printf(" | rax %llx rcx %llx rdx %llx", c.Rax, c.Rcx, c.Rdx);
    printf(" | depth %d\n", depth); seen++;
    if (depth == 1) { depth = 2; auto f = MAKE(int (*)(), "\xb8\x07\x00\x00\x00\xcc\xc3"); unsigned char* before = running; const int k = skip; running = (unsigned char*)f; skip = 1; given = false; printf("  inside: %d\n", f()); running = before; given = true; skip = k; depth = 0; }
    c.Rip += skip; if (set_rax) c.Rax = set_rax; if (put_xmm) { const double d = 2.5; memcpy(&c.Xmm0, &d, 8); } if (elsewhere) c.Rip = elsewhere;
    return EXCEPTION_CONTINUE_EXECUTION;
}
static LONG CALLBACK first(EXCEPTION_POINTERS* e) { printf("  first sees %08lx\n", e->ExceptionRecord->ExceptionCode); return EXCEPTION_CONTINUE_SEARCH; }
static long long landing(long long a, long long b) { printf("  landed with %lld and %lld\n", a, b); return a * b; }
static void reset() { skip = 0; set_rax = 0; elsewhere = 0; put_xmm = false; depth = 0; }

int main() {
    code = (unsigned char*)VirtualAlloc(nullptr, 65536, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
    void* h = AddVectoredExceptionHandler(0, handler);
    typedef long long (*two)(long long, long long);
    // lea rax,[rcx+rdx] / int 2d / nop / inc rax / inc rax / ret
    two debug = MAKE(two, "\x48\x8d\x04\x11\xcd\x2d\x90\x48\xff\xc0\x48\xff\xc0\xc3"); running = (unsigned char*)debug;
    printf("int 2d: %lld\n", debug(30, 4)); skip = 1; printf("int 2d, one further: %lld\n", debug(30, 5)); skip = 4; printf("int 2d, four further: %lld\n", debug(30, 6)); reset();
    two stop = MAKE(two, "\x48\x8d\x04\x11\xcc\x48\xff\xc0\xc3"); running = (unsigned char*)stop;
    skip = 1; printf("int 3: %lld\n", stop(1, 2)); set_rax = 99; printf("int 3, other rax: %lld\n", stop(1, 2)); depth = 1; printf("int 3, another inside: %lld\n", stop(5, 6)); reset();
    two unknown = MAKE(two, "\x48\x8d\x04\x11\x0f\x0b\x48\xff\xc0\xc3"); running = (unsigned char*)unknown;
    skip = 2; printf("ud2: %lld\n", unknown(10, 20)); elsewhere = (DWORD64)landing; printf("ud2, on elsewhere: %lld\n", unknown(6, 7)); reset();
    auto real = MAKE(double (*)(double, double), "\xf2\x0f\x58\xc1\xcc\xf2\x0f\x58\xc1\xc3"); running = (unsigned char*)real; given = false;
    skip = 1; printf("numbers: %g\n", real(1, 2)); put_xmm = true; printf("numbers, another: %g\n", real(1, 2)); reset();
    void* g = AddVectoredExceptionHandler(1, first); ULONG_PTR more[2] = { 0x11, 0x22 };
    RaiseException(0x1234, 0, 2, more); printf("went on after RaiseException\n"); long long sum = 0; for (int k = 0; k < 50; k++) sum += k; printf("sum %lld\n", sum);
    printf("removed %lu\n", RemoveVectoredExceptionHandler(g)); RaiseException(0xE0000001, 0, 0, nullptr); printf("removed %lu, again %lu, seen %d\n", RemoveVectoredExceptionHandler(h), RemoveVectoredExceptionHandler(h), seen);
    CONTEXT c{}; c.ContextFlags = CONTEXT_FULL | CONTEXT_DEBUG_REGISTERS; const BOOL ok = GetThreadContext(GetCurrentThread(), &c); printf("own context: %d, debug %llx %llx %llx %llx, stack %d\n", ok, c.Dr0, c.Dr1, c.Dr2, c.Dr3, c.Rsp > (DWORD64)&c - 65536 && c.Rsp < (DWORD64)&c + 65536);
    CONTEXT now; RtlCaptureContext(&now); printf("captured: stack %d, code %d\n", now.Rsp > (DWORD64)&now - 65536 && now.Rsp < (DWORD64)&now + 65536, now.Rip > (DWORD64)GetModuleHandleW(nullptr) && now.Rip < (DWORD64)GetModuleHandleW(nullptr) + (1 << 24));
    return seen;
}

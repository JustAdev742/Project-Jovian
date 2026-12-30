// What one call to Windows costs, in nanoseconds, for the ones that games make all the time. Not compared with anything: it is
// for seeing whether a change to the layer made them cheaper. calls.exe [how much of the usual work, in percent] [only what begins with this]
#include <windows.h>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#pragma comment(lib, "user32")
#pragma comment(lib, "synchronization")

static double now() { LARGE_INTEGER n; QueryPerformanceCounter(&n); return (double)n.QuadPart * 100; }
static const char* only = "";
template <class F> static void one(const char* what, int n, F f) { if (strncmp(what, only, strlen(only))) return; f(n / 20 + 1); const double from = now(); f(n); printf("%-34s %8.0f\n", what, (now() - from) / n); fflush(stdout); }
static HANDLE there, back, never; static DWORD WINAPI other(void*) { for (;;) { WaitForSingleObject(there, INFINITE); SetEvent(back); } }
static DWORD WINAPI sleeper(void* p) { if (p) for (;;) Sleep(1000000); WaitForSingleObject(never, INFINITE); return 0; }

int main(int n, char** a) {
    if (n > 2) only = a[2]; const int part = n > 1 ? atoi(a[1]) : 100, k = 2000 * part; volatile DWORD sink = 0; there = CreateEventW(nullptr, FALSE, FALSE, nullptr); back = CreateEventW(nullptr, FALSE, FALSE, nullptr); never = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    HANDLE on = CreateEventW(nullptr, TRUE, TRUE, nullptr), some = CreateSemaphoreW(nullptr, 0, 0x7fffffff, nullptr); CRITICAL_SECTION c; InitializeCriticalSection(&c); SRWLOCK s = SRWLOCK_INIT; FILETIME t; LARGE_INTEGER q; const DWORD own = TlsAlloc();
    one("GetTickCount", k, [&](int n) { while (n--) sink = GetTickCount(); });
    one("GetSystemTimeAsFileTime", k, [&](int n) { while (n--) GetSystemTimeAsFileTime(&t); });
    one("QueryPerformanceCounter", k, [&](int n) { while (n--) QueryPerformanceCounter(&q); });
    one("GetCurrentThreadId", k, [&](int n) { while (n--) sink = GetCurrentThreadId(); });
    one("TlsSetValue, TlsGetValue", k, [&](int n) { while (n--) { TlsSetValue(own, &c); sink = TlsGetValue(own) != nullptr; } });
    one("Enter-, LeaveCriticalSection", k, [&](int n) { while (n--) { EnterCriticalSection(&c); LeaveCriticalSection(&c); } });
    one("Acquire-, ReleaseSRWLockExclusive", k, [&](int n) { while (n--) { AcquireSRWLockExclusive(&s); ReleaseSRWLockExclusive(&s); } });
    one("SetEvent, ResetEvent", k, [&](int n) { while (n--) { SetEvent(there); ResetEvent(there); } });
    one("WaitForSingleObject, it is there", k, [&](int n) { while (n--) sink = WaitForSingleObject(on, INFINITE); });
    one("ReleaseSemaphore, and take it", k, [&](int n) { while (n--) { ReleaseSemaphore(some, 1, nullptr); WaitForSingleObject(some, 0); } });
    one("HeapAlloc, HeapFree (64 bytes)", k, [&](int n) { while (n--) HeapFree(GetProcessHeap(), 0, HeapAlloc(GetProcessHeap(), 0, 64)); });
    one("HeapReAlloc (64, 96, 64 bytes)", k / 2, [&](int n) { void* p = HeapAlloc(GetProcessHeap(), 0, 64); while (n--) { p = HeapReAlloc(GetProcessHeap(), 0, p, 96); p = HeapReAlloc(GetProcessHeap(), 0, p, 64); } HeapFree(GetProcessHeap(), 0, p); });
    one("VirtualAlloc, VirtualFree (64 KB)", k / 8, [&](int n) { while (n--) VirtualFree(VirtualAlloc(nullptr, 65536, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE), 0, MEM_RELEASE); });
    one("WakeConditionVariable, nobody", k, [&](int n) { static CONDITION_VARIABLE v; while (n--) WakeConditionVariable(&v); });
    char text[80]; WCHAR wide[80]; strcpy(text, "/Game/Athena/Maps/Some/Folder/Or/Other/Name.uasset");
    one("MultiByteToWideChar (51 letters)", k / 4, [&](int n) { while (n--) sink = MultiByteToWideChar(CP_UTF8, 0, text, -1, wide, 80); });
    one("WideCharToMultiByte (51 letters)", k / 4, [&](int n) { while (n--) sink = WideCharToMultiByte(CP_UTF8, 0, wide, -1, text, 80, nullptr, nullptr); });
    one("LCMapStringW (51 letters)", k / 8, [&](int n) { while (n--) sink = LCMapStringW(LOCALE_USER_DEFAULT, LCMAP_LOWERCASE, wide, -1, wide, 80); });
    WORD kinds[80]; one("GetStringTypeW (51 letters)", k / 8, [&](int n) { while (n--) sink = GetStringTypeW(CT_CTYPE1, wide, -1, kinds); });
    MSG m; one("PeekMessageW, nothing there", k / 2, [&](int n) { while (n--) sink = PeekMessageW(&m, nullptr, 0, 0, PM_REMOVE); });
    one("may pause, but does not", k, [&](int n) { while (n--) sink = PeekMessageW(&m, nullptr, 0, 0, PM_NOREMOVE | PM_QS_SENDMESSAGE); });
    one("GetAsyncKeyState", k / 2, [&](int n) { while (n--) sink = GetAsyncKeyState(65); });
    one("GetFileAttributesW, not there", k / 8, [&](int n) { while (n--) sink = GetFileAttributesW(L"C:\\nova\\some\\folder\\name.txt"); });
    CloseHandle(CreateThread(nullptr, 0, other, nullptr, 0, nullptr)); one("SwitchToThread, the other waits", k / 20, [&](int n) { while (n--) SwitchToThread(); });
    one("there and back by events", k / 20, [&](int n) { while (n--) { SetEvent(there); WaitForSingleObject(back, INFINITE); } });
    for (int i = 0; i < 40; i++) CloseHandle(CreateThread(nullptr, 65536, sleeper, (void*)(size_t)(i % 4 == 0), 0, nullptr)); Sleep(20);
    one("the same with 40 more that sleep", k / 20, [&](int n) { while (n--) { SetEvent(there); WaitForSingleObject(back, INFINITE); } });
    ExitProcess(0);
}

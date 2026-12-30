// Makes everything there is and gives it back, as many times as the first argument says. test/leaks.mjs looks at what is left.
#define _WINSOCK_DEPRECATED_NO_WARNINGS
#include <winsock2.h>
#include <windows.h>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#pragma comment(lib, "ws2_32")
#pragma comment(lib, "user32")

static LRESULT CALLBACK proc(HWND w, UINT m, WPARAM a, LPARAM l) {
    if (m == WM_CREATE) { if (((CREATESTRUCTW*)l)->lpCreateParams) return -1; SetTimer(w, 1, 10000, nullptr); SetTimer(w, 2, 10000, nullptr); } // one that does not want to be made
    return DefWindowProcW(w, m, a, l);
}
static DWORD WINAPI thread(void* p) { if (p) CreateWindowExW(0, L"leaks", L"of a thread", 0, 0, 0, 9, 9, nullptr, nullptr, nullptr, nullptr); return 7; }
static void CALLBACK work(PTP_CALLBACK_INSTANCE, void* p, PTP_WORK) { InterlockedIncrement((long*)p); }

int main(int count, char** args) {
    const int rounds = count > 1 ? atoi(args[1]) : 10; int wrong = 0; auto need = [&](bool good, const char* what) { if (!good && wrong++ < 5) printf("%s failed, %lu\n", what, GetLastError()); };
    WSADATA d; WSAStartup(MAKEWORD(2, 2), &d); WNDCLASSW c{}; c.lpfnWndProc = proc; c.lpszClassName = L"leaks"; c.hInstance = GetModuleHandleW(nullptr); need(RegisterClassW(&c) != 0, "a class");
    for (int n = 0; n < rounds; n++) {
        { HANDLE e = CreateEventW(nullptr, TRUE, FALSE, nullptr), s = CreateSemaphoreW(nullptr, 1, 9, nullptr), m = CreateMutexW(nullptr, FALSE, nullptr), again = nullptr; need(DuplicateHandle(GetCurrentProcess(), e, GetCurrentProcess(), &again, 0, FALSE, DUPLICATE_SAME_ACCESS), "a second handle"); CloseHandle(e); need(SetEvent(again) && WaitForSingleObject(again, 0) == 0, "the second one"); CloseHandle(again); CloseHandle(s); CloseHandle(m); }
        for (int k = 0; k < 2; k++) { HANDLE t = CreateThread(nullptr, 0, thread, k ? &c : nullptr, 0, nullptr); DWORD code = 0; WaitForSingleObject(t, INFINITE); GetExitCodeThread(t, &code); need(code == 7, "a thread"); CloseHandle(t); }
        { HWND w = CreateWindowExW(0, L"leaks", L"one", WS_OVERLAPPEDWINDOW, 0, 0, 90, 90, nullptr, nullptr, nullptr, nullptr), child = CreateWindowExW(0, L"leaks", L"two", WS_CHILD, 0, 0, 9, 9, w, nullptr, nullptr, nullptr); need(w && child && IsWindow(child), "a window"); KillTimer(w, 1); DestroyWindow(w); need(!IsWindow(w) && !IsWindow(child), "destroying"); need(!CreateWindowExW(0, L"leaks", L"no", 0, 0, 0, 9, 9, nullptr, nullptr, nullptr, &c), "a window that wants to be none"); }
        { UINT_PTR t = SetTimer(nullptr, 0, 10000, nullptr); need(t && KillTimer(nullptr, t), "a timer without a window"); }
        { MSG m; while (PeekMessageW(&m, nullptr, 0, 0, PM_REMOVE)) DispatchMessageW(&m); }
        { SOCKET s = socket(AF_INET, SOCK_STREAM, 0), u = socket(AF_INET, SOCK_DGRAM, 0); sockaddr_in a{}; a.sin_family = AF_INET; a.sin_addr.s_addr = htonl(INADDR_LOOPBACK); bind(u, (sockaddr*)&a, sizeof a); WSAEVENT e = WSACreateEvent(); WSAEventSelect(s, e, FD_READ); closesocket(s); closesocket(u); WSACloseEvent(e); }
        { void *p = VirtualAlloc(nullptr, 300000, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE), *q = HeapAlloc(GetProcessHeap(), 0, 1000 + n % 7), *r = LocalAlloc(LPTR, 99); need(p && q && r, "memory"); memset(p, 1, 300000); VirtualFree(p, 0, MEM_RELEASE); HeapFree(GetProcessHeap(), 0, q); LocalFree(r); HANDLE h = HeapCreate(0, 0, 0); HeapFree(h, 0, HeapAlloc(h, 0, 50)); HeapDestroy(h); }
        { const DWORD t = TlsAlloc(), f = FlsAlloc(nullptr); need(t < 1088 && f < 1088, "a place for each thread"); TlsSetValue(t, &c); FlsSetValue(f, &c); TlsFree(t); FlsFree(f); }
        { long done = 0; PTP_WORK w = CreateThreadpoolWork(work, &done, nullptr); for (int k = 0; k < 3; k++) SubmitThreadpoolWork(w); WaitForThreadpoolWorkCallbacks(w, FALSE); CloseThreadpoolWork(w); need(done == 3, "work"); }
        { WCHAR* e = GetEnvironmentStringsW(); FreeEnvironmentStringsW(e); WIN32_FIND_DATAW f; HANDLE h = FindFirstFileW(L"C:\\*", &f); if (h != INVALID_HANDLE_VALUE) FindClose(h); HMODULE m = LoadLibraryW(L"kernel32.dll"); need(m != nullptr, "a library"); FreeLibrary(m); }
    }
    printf("%d rounds, %d wrong\n", rounds, wrong); fflush(stdout); return wrong;
}

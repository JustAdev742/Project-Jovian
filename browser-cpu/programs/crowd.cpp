// Threads doing everything threads do to each other. Its output is the same every time, whatever order they run in.
#include <windows.h>
#include <atomic>
#include <condition_variable>
#include <cstdio>
#include <future>
#include <mutex>
#include <shared_mutex>
#include <string>
#include <thread>
#include <vector>

static thread_local int own = 7;
struct Goodbye { std::atomic<int>* count; ~Goodbye() { if (count) ++*count; } };
static thread_local Goodbye goodbye{};
__declspec(thread) static int plain = 5;

static DWORD WINAPI number(void* p) { own += (int)(INT_PTR)p; plain += own; Sleep(1); return own * 1000 + plain; }
static DWORD WINAPI leaves(void* p) { ExitThread(42 + (DWORD)(INT_PTR)p); }
static HANDLE turn[2]; static char line[64]; static int written;
static DWORD WINAPI pingpong(void* p) { const int k = (int)(INT_PTR)p; for (int n = 0; n < 10; n++) { WaitForSingleObject(turn[k], INFINITE); line[written++] = k ? 'o' : 'i'; SetEvent(turn[1 - k]); } return 0; }
static INIT_ONCE one = INIT_ONCE_STATIC_INIT; static std::atomic<int> times;
static BOOL CALLBACK init(INIT_ONCE*, void*, void**) { Sleep(2); times++; return TRUE; }

// Two threads, each with its own window: a message may only reach the thread that made the window it is for.
#pragma comment(lib, "user32")
static int heardBy[2]; static DWORD mainId; static HWND second; static HANDLE there;
static LRESULT CALLBACK listens(HWND w, UINT m, WPARAM a, LPARAM b) {
    if (m == WM_USER) heardBy[GetCurrentThreadId() != mainId] += (int)a; if (m == WM_DESTROY) { PostQuitMessage(5); return 0; } return DefWindowProcA(w, m, a, b);
}
static HWND window(const char* title) { WNDCLASSA c = {}; c.lpfnWndProc = listens; c.hInstance = GetModuleHandleA(nullptr); c.lpszClassName = "crowd"; RegisterClassA(&c); return CreateWindowA("crowd", title, WS_OVERLAPPEDWINDOW, 0, 0, 200, 100, nullptr, nullptr, c.hInstance, nullptr); }
static DWORD WINAPI other(void*) { // like a start-up picture: looks for messages and sleeps until it is told to go
    second = window("second"); SetEvent(there); MSG m; int extra = 0;
    for (;;) { if (PeekMessageA(&m, nullptr, 0, 0, PM_REMOVE)) { TranslateMessage(&m); DispatchMessageA(&m); if (m.message == WM_QUIT) return 100 * (DWORD)m.wParam + extra; if (m.message == WM_APP) extra += (int)m.wParam; } else Sleep(1); }
}
static void messages() {
    mainId = GetCurrentThreadId(); there = CreateEventA(nullptr, FALSE, FALSE, nullptr); HWND first = window("first"); DWORD id, code; HANDLE t = CreateThread(nullptr, 0, other, nullptr, 0, &id); WaitForSingleObject(there, INFINITE); MSG m; int mine = 0;
    for (int k = 0; k < 5; k++) { PostMessageA(second, WM_USER, 1, 0); PostMessageA(first, WM_USER, 10, 0); } PostThreadMessageA(id, WM_APP, 7, 0); PostMessageA(second, WM_DESTROY, 0, 0); // it is taken from the main thread's sight on purpose: this one looks for messages first
    for (int k = 0; k < 20; k++) { while (PeekMessageA(&m, nullptr, 0, 0, PM_REMOVE)) { mine += m.message == WM_USER; if (m.message == WM_QUIT) printf("wrong thread told to quit\n"); DispatchMessageA(&m); } Sleep(1); }
    printf("other window: ends %lu, ", WaitForSingleObject(t, 5000)); GetExitCodeThread(t, &code); printf("with %lu, heard %d and %d, took %d, owners %d %d", code, heardBy[0], heardBy[1], mine, GetWindowThreadProcessId(first, nullptr) == mainId, IsWindow(second));
    printf(", gone %d %lu", PostMessageA(second, WM_USER, 0, 0), GetLastError()); printf(", none %d %lu\n", PostThreadMessageA(0x7ffffff0, WM_APP, 0, 0), GetLastError()); DestroyWindow(first); while (PeekMessageA(&m, nullptr, 0, 0, PM_REMOVE)) if (m.message == WM_QUIT) printf("main quits with %d\n", (int)m.wParam);
}

int main() {
    HANDLE h[8]; DWORD code; long long sum = 0;
    for (int k = 0; k < 8; k++) h[k] = CreateThread(nullptr, 0, number, (void*)(INT_PTR)k, 0, nullptr);
    printf("all: %lu\n", WaitForMultipleObjects(8, h, TRUE, INFINITE));
    for (HANDLE t : h) { GetExitCodeThread(t, &code); sum += code; printf("%lu ", code); CloseHandle(t); }
    printf("| %lld | own %d plain %d\n", sum, own, plain);
    HANDLE e = CreateThread(nullptr, 0, leaves, (void*)1, CREATE_SUSPENDED, nullptr);
    printf("held: %lu ", WaitForSingleObject(e, 5)); printf("%lu ", ResumeThread(e)); printf("%lu ", WaitForSingleObject(e, INFINITE)); GetExitCodeThread(e, &code); printf("%lu\n", code);

    turn[0] = CreateEventW(nullptr, FALSE, TRUE, nullptr); turn[1] = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    h[0] = CreateThread(nullptr, 0, pingpong, (void*)0, 0, nullptr); h[1] = CreateThread(nullptr, 0, pingpong, (void*)1, 0, nullptr);
    WaitForMultipleObjects(2, h, TRUE, INFINITE); printf("turns: %s\n", line);
    HANDLE never = CreateEventW(nullptr, TRUE, FALSE, nullptr); printf("late: %lu %lu\n", WaitForSingleObject(never, 3), WaitForSingleObject(never, 0));
    HANDLE some = CreateSemaphoreW(nullptr, 2, 3, nullptr); LONG was = 0;
    printf("semaphore: %lu %lu %lu", WaitForSingleObject(some, 0), WaitForSingleObject(some, 0), WaitForSingleObject(some, 0)); printf(" %d", ReleaseSemaphore(some, 1, &was)); printf(" %ld %d\n", was, ReleaseSemaphore(some, 9, nullptr));
    HANDLE two[2] = { never, some }; printf("one of two: %lu\n", WaitForMultipleObjects(2, two, FALSE, INFINITE));

    std::mutex m; std::condition_variable c; std::vector<int> queue; bool done = false; long long total = 0; int plainly = 0;
    std::vector<std::thread> all; std::atomic<int> byes{ 0 }, counted{ 0 }; CRITICAL_SECTION s; InitializeCriticalSection(&s);
    for (int k = 0; k < 4; k++) all.emplace_back([&] { goodbye.count = &byes; for (;;) { std::unique_lock<std::mutex> l(m); c.wait(l, [&] { return done || !queue.empty(); }); if (queue.empty()) return; const int v = queue.back(); queue.pop_back(); l.unlock(); EnterCriticalSection(&s); EnterCriticalSection(&s); const long long t = total; if (v % 50 == 0) std::this_thread::yield(); total = t + v; LeaveCriticalSection(&s); LeaveCriticalSection(&s); } });
    for (int k = 1; k <= 1000; k++) { { std::lock_guard<std::mutex> l(m); queue.push_back(k); } c.notify_one(); if (k % 100 == 0) Sleep(1); }
    { std::lock_guard<std::mutex> l(m); done = true; } c.notify_all(); for (auto& t : all) t.join();
    printf("queue: %lld, goodbyes %d\n", total, byes.load());

    std::shared_mutex book; all.clear();
    for (int k = 0; k < 6; k++) all.emplace_back([&, k] { for (int n = 0; n < 200; n++) { if (k < 2) { std::unique_lock<std::shared_mutex> l(book); const int v = plainly; if (n % 40 == 0) Sleep(0); plainly = v + 1; } else { std::shared_lock<std::shared_mutex> l(book); if (plainly < 0) puts("wrong"); } counted++; } InitOnceExecuteOnce(&one, init, nullptr, nullptr); });
    for (auto& t : all) t.join(); printf("readers and writers: %d %d, once %d\n", plainly, counted.load(), times.load());
    std::atomic<bool> go{ false }; std::thread spin([&] { while (!go) _mm_pause(); own = 99; }); std::thread clock([&] { LARGE_INTEGER f, a, b; QueryPerformanceFrequency(&f); QueryPerformanceCounter(&a); do QueryPerformanceCounter(&b); while (b.QuadPart - a.QuadPart < f.QuadPart / 50); go = true; });
    spin.join(); clock.join(); printf("spun, own is still %d\n", own);
    auto later = std::async(std::launch::async, [](int n) { std::string r; for (int k = 0; k < n; k++) r += (char)('a' + k); return r; }, 12);
    std::promise<int> gift; auto got = gift.get_future(); std::thread giver([&] { Sleep(2); gift.set_value(1234); });
    printf("later: %s %d\n", later.get().c_str(), got.get()); giver.join();
    messages();
    std::timed_mutex tm; tm.lock(); std::thread([&] { printf("tried: %d\n", (int)tm.try_lock_for(std::chrono::milliseconds(4))); }).join();
    return 3;
}

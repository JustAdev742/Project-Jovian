// Threads on several processor cores that all want the same thing at the same moment. Every sum has only one right answer,
// so whatever is lost or done twice shows. Lines with "ms" say how long something took and are not compared.
#include <windows.h>
#include <intrin.h>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <mutex>
#include <thread>
#include <vector>
#pragma comment(lib, "synchronization")

template <class F> static void all(int n, F f) { std::vector<std::thread> t; for (int k = 0; k < n; k++) t.emplace_back(f, k); for (auto& x : t) x.join(); }
static double ms() { return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count(); }

static volatile long a32; static volatile long long a64; static volatile short a16; static volatile char a8; static volatile long bits; static std::atomic<unsigned> product{ 1 };
struct alignas(16) Head { long long first, count; }; static volatile Head head; struct Item { Item* next; int value; };
static void push(Item* i) { __int64 old[2] = { head.first, head.count }; do { i->next = (Item*)old[0]; } while (!_InterlockedCompareExchange128((volatile __int64*)&head, old[1] + 1, (__int64)i, old)); }
static Item* pop() { __int64 old[2] = { head.first, head.count }; for (;;) { Item* i = (Item*)old[0]; if (!i) return nullptr; if (_InterlockedCompareExchange128((volatile __int64*)&head, old[1] + 1, (__int64)i->next, old)) return i; } }
static unsigned work(unsigned seed, int n) { unsigned x = seed | 1, s = 0; for (int k = 0; k < n; k++) { x ^= x << 13; x ^= x >> 17; x ^= x << 5; s += x * (x >> 7); } return s; }

int main() {
    const int T = 8;
    all(T, [](int k) { for (int n = 0; n < 40000; n++) { _InterlockedIncrement(&a32); _InterlockedExchangeAdd64(&a64, 3); _InterlockedIncrement16(&a16); _InterlockedExchangeAdd8(&a8, 5); _InterlockedXor(&bits, 1 << k); unsigned p = product; while (!product.compare_exchange_weak(p, p * 3)); } });
    printf("counted: %ld %lld %d %d %lx %u\n", a32, a64, a16, a8, bits, product.load());

    static Item items[4000]; for (int k = 0; k < 4000; k++) { items[k].value = k; push(&items[k]); }
    all(T, [](int) { for (int n = 0; n < 20000; n++) { Item* i = pop(); if (i) push(i); } });
    long long sum = 0; int left = 0; while (Item* i = pop()) { sum += i->value; left++; } printf("list without locks: %d %lld\n", left, sum);

    CRITICAL_SECTION c; InitializeCriticalSection(&c); long plain = 0, twice = 0;
    all(T, [&](int) { for (int n = 0; n < 20000; n++) { EnterCriticalSection(&c); plain = plain + 1; if (n % 4 == 0) { EnterCriticalSection(&c); twice = twice + 1; LeaveCriticalSection(&c); } LeaveCriticalSection(&c); } }); printf("lock: %ld %ld\n", plain, twice);
    long tried = 0; std::atomic<long> got{ 0 }; all(T, [&](int) { for (int n = 0; n < 5000; n++) if (TryEnterCriticalSection(&c)) { tried = tried + 1; got++; LeaveCriticalSection(&c); } }); printf("tried: %s\n", tried == got ? "right" : "WRONG");
    SRWLOCK s = SRWLOCK_INIT; long wrote = 0, x = 0, y = 0; std::atomic<int> torn{ 0 };
    all(T, [&](int k) { for (int n = 0; n < 5000; n++) if (k < 3) { AcquireSRWLockExclusive(&s); wrote = wrote + 1; x = n; y = n; ReleaseSRWLockExclusive(&s); } else { AcquireSRWLockShared(&s); if (x != y) torn++; ReleaseSRWLockShared(&s); } }); printf("one writes, many read: %ld %d\n", wrote, torn.load());

    std::mutex m; std::condition_variable full, empty; int box = 0; long long given = 0, taken = 0; std::atomic<int> open{ 4 };
    all(T, [&](int k) { for (int n = 1; n <= 3000; n++) { std::unique_lock<std::mutex> l(m); if (k < 4) { empty.wait(l, [&] { return !box; }); box = n; given += n; l.unlock(); full.notify_one(); } else { full.wait(l, [&] { return box; }); taken += box; box = 0; l.unlock(); empty.notify_one(); } } }); printf("handed over: %lld %lld\n", given, taken);

    HANDLE turn[2] = { CreateEventW(nullptr, FALSE, TRUE, nullptr), CreateEventW(nullptr, FALSE, FALSE, nullptr) }; long steps = 0, wrong = 0; double from = ms();
    all(2, [&](int k) { for (int n = 0; n < 5000; n++) { WaitForSingleObject(turn[k], INFINITE); if (steps % 2 != k) wrong++; steps = steps + 1; SetEvent(turn[1 - k]); } }); printf("by turns: %ld %ld\n", steps, wrong); printf("  there and back in %.3f ms\n", (ms() - from) / 5000);
    HANDLE some = CreateSemaphoreW(nullptr, 3, 3, nullptr); std::atomic<int> inside{ 0 }, most{ 0 }, times{ 0 };
    all(T, [&](int) { for (int n = 0; n < 1000; n++) { WaitForSingleObject(some, INFINITE); int i = ++inside, o = most; while (i > o && !most.compare_exchange_weak(o, i)); times++; --inside; ReleaseSemaphore(some, 1, nullptr); } }); printf("three at a time: %d %s\n", times.load(), most <= 3 ? "right" : "WRONG");
    HANDLE one = CreateMutexW(nullptr, FALSE, nullptr); long owned = 0; all(T, [&](int) { for (int n = 0; n < 1000; n++) { WaitForSingleObject(one, INFINITE); owned = owned + 1; ReleaseMutex(one); } }); printf("one at a time: %ld\n", owned);
    HANDLE go = CreateEventW(nullptr, TRUE, FALSE, nullptr), done[4]; for (auto& d : done) d = CreateEventW(nullptr, FALSE, FALSE, nullptr); std::atomic<int> rounds{ 0 };
    { std::vector<std::thread> t; for (int k = 0; k < 4; k++) t.emplace_back([&, k] { for (int n = 0; n < 500; n++) { while (rounds.load() != n) _mm_pause(); SetEvent(done[k]); } }); int all4 = 0; for (int n = 0; n < 500; n++) { all4 += WaitForMultipleObjects(4, done, TRUE, INFINITE) == 0; rounds++; } SetEvent(go); for (auto& x : t) x.join(); printf("all of them: %d, then %lu\n", all4, WaitForSingleObject(go, 0)); }

    volatile long door = 0; long passed = 0; all(4, [&](int k) { for (int n = k; n < 2000; n += 4) { for (long v; (v = door) != n;) WaitOnAddress(&door, &v, 4, INFINITE); passed = passed + 1; _InterlockedIncrement(&door); WakeByAddressAll((void*)&door); } }); printf("in a row: %ld %ld\n", door, passed);
    std::atomic<int*> mail[T] = {}; std::atomic<int> bad{ 0 }; std::atomic<long long> blocks{ 0 }; // what one thread allocates, another one frees
    all(T, [&](int k) { unsigned r = k + 1; for (int n = 0; n < 6000; n++) { r = r * 1103515245 + 12345; const int size = 4 + (r >> 16) % (n % 50 ? 300 : 40000); int* p = (int*)malloc(size * 4); p[0] = size; for (int j = 1; j < size; j += 7) p[j] = size ^ j; int* q = mail[(r >> 8) % T].exchange(p); if (q) { for (int j = 1; j < q[0]; j += 7) if (q[j] != (q[0] ^ j)) bad++; blocks++; free(q); } } });
    int still = 0; for (auto& b : mail) if (int* q = b.exchange(nullptr)) { still++; free(q); } printf("blocks: %lld, spoiled %d\n", blocks.load() + still, bad.load());
    int data = 0; std::atomic<int> flag{ 0 }; int late = 0; all(2, [&](int k) { for (int n = 1; n <= 20000; n++) if (k) { data = n; flag.store(n, std::memory_order_release); while (flag.load(std::memory_order_acquire) != -n) _mm_pause(); } else { while (flag.load(std::memory_order_acquire) != n) _mm_pause(); if (data != n) late++; flag.store(-n, std::memory_order_release); } }); printf("seen in order: %d late\n", late);

    static unsigned r1[4], r4[4]; from = ms(); for (int k = 0; k < 4; k++) r1[k] = work(k + 7, 20000000); const double alone = ms() - from; from = ms(); all(4, [&](int k) { r4[k] = work(k + 7, 20000000); }); const double together = ms() - from;
    printf("work: %u %u %u %u %s\n", r1[0], r1[1], r1[2], r1[3], memcmp(r1, r4, 16) ? "WRONG" : "right"); printf("  one by one %.0f ms, four at once %.0f ms: %.1f times as fast\n", alone, together, alone / together);
    return 0;
}

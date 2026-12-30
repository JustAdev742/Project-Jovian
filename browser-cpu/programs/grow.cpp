// New memory, handed from one thread to the others without a word to Windows: numbers in it, and code that was never there
// before. Another processor core has to see all of it at once, also in the middle of whatever it was doing.
#include <windows.h>
#include <intrin.h>
#include <atomic>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <thread>
#include <vector>

struct Job { double in, out; int number; unsigned char code[64]; };
typedef void (*Root)(double*);
static const unsigned char ROOT[] = { 0xdd, 0x01, 0xd9, 0xfa, 0xdd, 0x59, 0x08, 0xc3 }; // the old floating-point unit: takes the number at rcx, puts its root behind it
static unsigned work(unsigned seed, int n) { unsigned x = seed | 1, s = 0; for (int k = 0; k < n; k++) { x ^= x << 13; x ^= x >> 17; x ^= x << 5; s += x * (x >> 7); } return s; }

int main() {
    const int T = 3, N = 900; static std::atomic<Job*> box[T]; static std::atomic<int> wrong{ 0 }, done{ 0 }; static double sums[T];
    unsigned char* early = (unsigned char*)VirtualAlloc(nullptr, 4096, MEM_RESERVE | MEM_COMMIT, PAGE_EXECUTE_READWRITE); memcpy(early, ROOT, sizeof ROOT); FlushInstructionCache(GetCurrentProcess(), early, 64);
    double first[2] = { 81, 0 }; ((Root)(void*)early)(first); printf("the root of 81: %.0f\n", first[1]);
    std::vector<std::thread> all;
    for (int k = 0; k < T; k++) all.emplace_back([k, early] {
        unsigned r = k + 1;
        for (;;) {
            Job* j; while (!(j = box[k].load(std::memory_order_acquire))) { _mm_pause(); r = work(r, 30000); }
            if (j->number < 0) return;
            const Root old = (Root)(void*)early, fresh = (Root)(void*)j->code; const double want = j->in; // old code with new numbers, and new code: each of them is first half of the time
            (j->number & 1 ? fresh : old)(&j->in); if (j->out * j->out != want) wrong++;
            j->in = j->out; (j->number & 1 ? old : fresh)(&j->in); if (j->out * j->out != j->in) wrong++;
            sums[k] += j->out + (r ? 0 : 1); done++; box[k].store(nullptr, std::memory_order_release);
        }
    });
    std::vector<void*> kept; volatile unsigned mixed = 1;
    for (int n = 0; n < N; n++) {
        while (box[n % T].load(std::memory_order_acquire)) _mm_pause(); mixed = work(mixed, 1500); // the other one is at work by now, and hears nothing of the new memory
        Job* j = (Job*)VirtualAlloc(nullptr, 65536 * (1 + n % 3), MEM_RESERVE | MEM_COMMIT, PAGE_EXECUTE_READWRITE); kept.push_back(j);
        const double x = n % 50 + 1; j->in = x * x * x * x; j->number = n; memcpy(j->code, ROOT, sizeof ROOT); FlushInstructionCache(GetCurrentProcess(), j->code, 64);
        box[n % T].store(j, std::memory_order_release);
    }
    static Job end; end.number = -1; for (auto& b : box) { while (b.load(std::memory_order_acquire)) _mm_pause(); b.store(&end, std::memory_order_release); }
    for (auto& t : all) t.join(); for (void* p : kept) VirtualFree(p, 0, MEM_RELEASE);
    printf("%d handed over, %d wrong, sums %.0f %.0f %.0f\n", done.load(), wrong.load(), sums[0], sums[1], sums[2]); return 0;
}

// Which memory is in use: a walk from the first address to the last, block by block, the way games count their memory.
// A program that is never told where memory ends walks for ever.
#include <windows.h>
#include <cstdio>

static const char* yes(bool b) { return b ? "yes" : "no"; }
static const char* state(DWORD s) { return s == MEM_COMMIT ? "in use" : s == MEM_FREE ? "free" : s == MEM_RESERVE ? "set aside" : "?"; }
typedef MEMORY_BASIC_INFORMATION Info;

static bool walk(bool other, const char* mine, size_t size) {
    char* p = nullptr; Info m; size_t steps = 0, used = 0, unused = 0; bool joined = true, seen = false; SIZE_T got;
    while ((got = other ? VirtualQueryEx(GetCurrentProcess(), p, &m, sizeof m) : VirtualQuery(p, &m, sizeof m)) == sizeof m && steps < 1000000) {
        joined &= (char*)m.BaseAddress == p && m.RegionSize > 0 && m.RegionSize % 4096 == 0;
        if (m.State == MEM_FREE) unused += m.RegionSize; else used += m.RegionSize;
        seen |= m.State == MEM_COMMIT && (char*)m.BaseAddress <= mine && (char*)m.BaseAddress + m.RegionSize >= mine + size;
        p = (char*)m.BaseAddress + m.RegionSize; steps++;
    }
    SYSTEM_INFO s; GetSystemInfo(&s);
    printf("walk: came to an end %s, without holes %s, found my block %s, some free %s, more used than my block %s, past the last address %s\n",
        yes(got == 0), yes(joined), yes(seen), yes(unused > 0), yes(used > size), yes(p > (char*)s.lpMaximumApplicationAddress));
    return got == 0;
}

int main() {
    const size_t size = 3 << 20; Info m;
    char* mine = (char*)VirtualAlloc(nullptr, size, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE); mine[5000] = 1;
    printf("inside it: %d bytes, ", (int)VirtualQuery(mine + 5000, &m, sizeof m));
    printf("page %d, block %d, left %d, %s, rights %d and %d, private %s\n", (int)((char*)m.BaseAddress - mine), (int)((char*)m.AllocationBase - mine), (int)m.RegionSize, state(m.State), (int)m.Protect, (int)m.AllocationProtect, yes(m.Type == MEM_PRIVATE));
    bool a = walk(false, mine, size), b = walk(true, mine, size);
    VirtualFree(mine, 0, MEM_RELEASE); VirtualQuery(mine, &m, sizeof m);
    printf("given back: %s, at least as large %s, rights %d, no kind %s, no block %s\n", state(m.State), yes(m.RegionSize >= size), (int)m.Protect, yes(m.Type == 0), yes(m.AllocationBase == nullptr));
    VirtualQuery((void*)&main, &m, sizeof m); printf("this program: %s, part of a file %s, begins at its handle %s\n", state(m.State), yes(m.Type == MEM_IMAGE), yes(m.AllocationBase == (void*)GetModuleHandleW(nullptr)));
    int here = 0; VirtualQuery(&here, &m, sizeof m); printf("the stack: %s, private %s\n", state(m.State), yes(m.Type == MEM_PRIVATE));
    VirtualQuery(nullptr, &m, sizeof m); printf("the first address: %s, begins at zero %s\n", state(m.State), yes(m.BaseAddress == nullptr));
    SetLastError(0); SIZE_T far_ = VirtualQuery((void*)0xffff800000000000ull, &m, sizeof m); printf("far outside: %d, error %d\n", (int)far_, (int)GetLastError());
    SetLastError(0); SIZE_T small_ = VirtualQuery(&here, &m, 16); printf("no room for the answer: %d, error %d\n", (int)small_, (int)GetLastError());
    return a && b ? 3 : 4;
}

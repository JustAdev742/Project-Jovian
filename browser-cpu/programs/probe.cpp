// A console program that uses the ordinary C++ library, Windows' files and the maths functions, and prints what it finds.
// test/windows.mjs runs the same file on Windows and through the layer, and the two must print the same.
#include <windows.h>
#include <intrin.h>
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <functional>
#include <map>
#include <memory>
#include <sstream>
#include <string>
#include <unordered_map>
#include <vector>

struct Shape { virtual ~Shape() {} virtual double area() const = 0; virtual const char* name() const = 0; };
struct Circle : Shape { double r; Circle(double r) : r(r) {} double area() const override { return 3.14159265358979 * r * r; } const char* name() const override { return "circle"; } };
struct Box : Shape { double a, b; Box(double a, double b) : a(a), b(b) {} double area() const override { return a * b; } const char* name() const override { return "box"; } };

thread_local int counter = 41;
static std::string built = std::string("made before ") + "main";
static unsigned mix(unsigned x) { x ^= x << 13; x ^= x >> 17; return x ^ (x << 5); }

// Walks the list of loaded programs by hand, and looks a function up in the table of the module that has it.
static void loaded() {
    struct Name { USHORT bytes, room; wchar_t* text; }; struct Entry { LIST_ENTRY load, memory, start; char* base; void* entry; ULONG size; Name path, name; };
    char* block = (char*)__readgsqword(0x60); char* data = *(char**)(block + 0x18); LIST_ENTRY* head = (LIST_ENTRY*)(data + 0x10); int n = 0, whole = 1;
    for (LIST_ENTRY* e = head->Flink; e != head; e = e->Flink, n++) {
        Entry* m = (Entry*)e; if (e->Flink->Blink != e || e->Blink->Flink != e) whole = 0; if (n >= 4) continue;
        IMAGE_NT_HEADERS* nt = (IMAGE_NT_HEADERS*)(m->base + ((IMAGE_DOS_HEADER*)m->base)->e_lfanew);
        printf("module %d: %ls, path ends in it %d, header %d, size right %d, handle %d\n", n, m->name.text, !wcscmp(m->path.text + (m->path.bytes - m->name.bytes) / 2, m->name.text), nt->Signature == IMAGE_NT_SIGNATURE, nt->OptionalHeader.SizeOfImage == m->size, GetModuleHandleW(m->name.text) == (HMODULE)m->base);
        IMAGE_DATA_DIRECTORY d = nt->OptionalHeader.DataDirectory[0]; if (!d.Size) continue;
        IMAGE_EXPORT_DIRECTORY* t = (IMAGE_EXPORT_DIRECTORY*)(m->base + d.VirtualAddress); DWORD* names = (DWORD*)(m->base + t->AddressOfNames); const char* want = n == 1 ? "RtlPcToFileHeader" : "GetCurrentProcessId"; int found = 0, sorted = 1;
        for (DWORD k = 0; k < t->NumberOfNames; k++) {
            if (k && strcmp(m->base + names[k - 1], m->base + names[k]) >= 0) sorted = 0; if (strcmp(m->base + names[k], want)) continue; found = 1;
            char* f = m->base + ((DWORD*)(m->base + t->AddressOfFunctions))[((WORD*)(m->base + t->AddressOfNameOrdinals))[k]]; void* base = 0;
            if (n == 1) printf("  called by hand: %d\n", ((void* (*)(void*, void**))f)(m->base + 4096, &base) == base); else printf("  called by hand: %d\n", ((DWORD (*)())f)() == GetCurrentProcessId());
        }
        printf("  %s found %d, in order %d\n", want, found, sorted);
    }
    printf("the list is whole: %d\n", whole);
}

int main(int argc, char** argv) {
    _set_FMA3_enable(0); // the same way of doing sums on every processor
    printf("started with %d words, last one \"%s\"\n", argc, argv[argc - 1]);
    printf("%s, %d\n", built.c_str(), ++counter);

    std::vector<std::unique_ptr<Shape>> shapes;
    for (int i = 1; i <= 6; i++) if (i % 2) shapes.emplace_back(new Circle(i * 0.5)); else shapes.emplace_back(new Box(i, i + 0.25));
    std::sort(shapes.begin(), shapes.end(), [](auto& a, auto& b) { return a->area() > b->area(); });
    for (auto& s : shapes) printf("%-6s %10.4f\n", s->name(), s->area());

    std::map<std::string, int> words; std::unordered_map<unsigned, int> seen;
    std::istringstream text("the hill the river and the road over the hill");
    for (std::string w; text >> w;) words[w]++;
    for (auto& [w, n] : words) printf("%s=%d ", w.c_str(), n);
    unsigned x = 12345; for (int i = 0; i < 200000; i++) { x = mix(x); seen[x % 5003]++; }
    int most = 0; for (auto& p : seen) most = std::max(most, p.second);
    printf("\n%zu kinds, most %d, last %u\n", seen.size(), most, x);

    std::ostringstream out; out.precision(12);
    for (double v : { 0.1, 1.0, 2.5, 10.0, 123.456 }) out << sin(v) << ' ' << cos(v) << ' ' << exp(-v) << ' ' << log(v) << ' ' << pow(v, 1.7) << ' ' << atan2(v, 3.0) << ' ' << fmod(v, 0.7) << '\n';
    printf("%s", out.str().c_str());
    printf("%.17g %g %e %x %lld %5.1f|%-8s|%08d\n", strtod("2.718281828459045", nullptr), 1e300 * 10, 6.02e23, 0xbeef, -1234567890123LL, 9.96, "left", 42);
    float sums[4] = {}; for (int i = 0; i < 1000; i++) sums[i & 3] += sqrtf((float)i) / (i + 1.0f);
    printf("%.6f %.6f %.6f %.6f\n", sums[0], sums[1], sums[2], sums[3]);

    FILE* f = fopen("probe.tmp", "wb+");
    if (!f) { printf("no file\n"); return 3; }
    for (int i = 0; i < 5000; i++) fprintf(f, "%d,", mix(i + 1) % 1000);
    long size = ftell(f); fseek(f, 0, SEEK_SET);
    long long total = 0; int n = 0, v; while (fscanf(f, "%d,", &v) == 1) { total += v; n++; }
    fclose(f); printf("file: %ld bytes, %d numbers, sum %lld, removed %d\n", size, n, total, remove("probe.tmp"));
    printf("missing file: %s\n", fopen("not-there.txt", "r") ? "opened" : "not opened");

    LARGE_INTEGER a, b; QueryPerformanceCounter(&a); Sleep(20); QueryPerformanceCounter(&b);
    printf("time passes: %s\n", b.QuadPart > a.QuadPart ? "yes" : "no");
    loaded();
    std::function<int(int)> fib = [&](int k) { return k < 2 ? k : fib(k - 1) + fib(k - 2); };
    printf("fib %d\n", fib(22));
    return 7;
}

#pragma once
// A second way to send the game's requests to Nova. For versions whose curl the byte patterns in dllmain.cpp do not know
// it is the only one; on the others it stands behind the curl hook, which lets a request through now and then. Not on
// 7.40, where it has never been run.
//
// Unreal sends every request through one class (FCurlHttpRequest) and hands it the address with SetURL. A pattern is
// not needed to find that: the class logs a sentence nobody else logs, the sentence leads to the function that uses it,
// and that function's address stands in the class's table of functions. SetURL is in the same table.
//
//     sentence -> code that points at it -> start of that function -> table that lists it -> SetURL
//
// The table is changed, not the code. From about 3.5 the game is said to check its own code around the menu (Core), and
// 1.10 closes itself over one changed byte (oldchat.h). The method is the one Tellurium, Sinum and Core use.
//
// Changing the address before curl sees it also means no certificate has to be accepted: Nova's own is plain http.

#include <Windows.h>
#include <iostream>
#include <string>
#include <vector>
#include "url.h"

namespace Nova::SetUrl
{
    // What Unreal calls FString: a pointer, the number of characters with the closing zero, and the room there is.
    struct Text { const wchar_t* data; int count; int room; };
    // Enough registers for any function that could stand in these places, so passing a call on is always right.
    using AnyFn = void* (*)(void* self, void* a, void* b, void* c);

    inline bool IsOurs(std::string_view host)
    {
        // The same list as CurlEasySetOptDetour in curlhook.h.
        for (const char* end : { "ol.epicgames.com", "epicgames.dev", "ol.epicgames.net", ".akamaized.net", "on.epicgames.com", "game-social.epicgames.com" })
            if (host.ends_with(end)) return true;
        return host.find("superawesome.com") != host.npos || host.find("ak.epicgames.com") != host.npos;
    }

    /// The address to use instead, or "" to leave this one as it is.
    inline std::wstring Instead(const wchar_t* address, int length)
    {
        std::string url;
        for (int i = 0; i < length; i++)
        {
            if (address[i] <= 0 || address[i] > 126) return L"";
            url += (char)address[i];
        }
        const Uri uri = Uri::Parse(url);
        std::cout << "URL: " << uri.Host << uri.Path << '\n';
        if (!IsOurs(uri.Host)) return L"";
        const std::string ours = Uri::CreateUri(URL_PROTOCOL, URL_HOST, URL_PORT, uri.Path, uri.QueryString);
        return std::wstring(ours.begin(), ours.end());
    }

    inline AnyFn Originals[2] = {};
    inline bool Installed = false;
    template <int N> void* Hook(void* self, void* a, void* b, void* c)
    {
        // It may not be SetURL (see Install), so nothing is taken for granted: only a text that starts with "http" is touched.
        Text text{};
        wchar_t start[4]{};
        SIZE_T got = 0;
        const HANDLE us = GetCurrentProcess();
        if (ReadProcessMemory(us, a, &text, sizeof(text), &got) && text.count > 8 && text.count < 8192 && text.room >= text.count
            && ReadProcessMemory(us, text.data, start, sizeof(start), &got) && !wmemcmp(start, L"http", 4))
        {
            const std::wstring other = Instead(text.data, text.count - 1);
            if (!other.empty())
            {
                // SetURL copies it, so ours only has to live until the call is over.
                Text ours{ other.c_str(), (int)other.size() + 1, (int)other.size() + 1 };
                return Originals[N](self, &ours, b, c);
            }
        }
        return Originals[N](self, a, b, c);
    }

    struct Part { const unsigned char* from; const unsigned char* to; bool code; };
    inline std::vector<Part> Parts(HMODULE module)
    {
        std::vector<Part> parts;
        const auto base = (const unsigned char*)module;
        const auto nt = (const IMAGE_NT_HEADERS*)(base + ((const IMAGE_DOS_HEADER*)base)->e_lfanew);
        auto section = IMAGE_FIRST_SECTION(nt);
        for (int i = 0; i < nt->FileHeader.NumberOfSections; i++, section++)
        {
            const DWORD kind = section->Characteristics;
            if (!(kind & IMAGE_SCN_MEM_READ)) continue;
            // Only what is really readable: some sections of a protected program are not.
            const auto end = base + section->VirtualAddress + section->Misc.VirtualSize;
            for (auto at = base + section->VirtualAddress; at < end;)
            {
                MEMORY_BASIC_INFORMATION info;
                if (!VirtualQuery(at, &info, sizeof(info))) break;
                const auto next = (const unsigned char*)info.BaseAddress + info.RegionSize;
                const auto to = next < end ? next : end;
                if (info.State == MEM_COMMIT && !(info.Protect & (PAGE_NOACCESS | PAGE_GUARD | PAGE_EXECUTE)))
                    parts.push_back({ at, to, (kind & IMAGE_SCN_MEM_EXECUTE) != 0 });
                at = next;
            }
        }
        return parts;
    }

    /// Where the text that contains `words` starts, everywhere it stands.
    inline void FindText(const std::vector<Part>& parts, const wchar_t* words, std::vector<const void*>& found)
    {
        const size_t size = wcslen(words) * sizeof(wchar_t);
        for (const Part& part : parts)
        {
            if (part.code) continue;
            for (auto at = part.from; at + size <= part.to; at += sizeof(wchar_t))
            {
                if (*(const wchar_t*)at != *words || memcmp(at, words, size)) continue;
                auto start = (const wchar_t*)at;
                while ((const unsigned char*)(start - 1) >= part.from && start[-1]) start--;
                found.push_back(start);
            }
        }
    }

    /// Every place in the data that holds one of `values`.
    inline std::vector<const void*> FindPointers(const std::vector<Part>& parts, const std::vector<const void*>& values)
    {
        std::vector<const void*> found;
        for (const Part& part : parts)
            if (!part.code)
                for (auto at = (const void* const*)part.from; (const unsigned char*)(at + 1) <= part.to; at++)
                    for (const void* value : values)
                        if (*at == value) found.push_back(at);
        return found;
    }

    /// Calls `use(instruction, target)` for every `lea reg, [rip+x]` in the program.
    template <typename Use> void EachAddressTaken(const std::vector<Part>& parts, Use use)
    {
        for (const Part& part : parts)
            if (part.code)
                for (auto at = part.from; at + 7 <= part.to; at++)
                    if ((at[0] & 0xFB) == 0x48 && at[1] == 0x8D && (at[2] & 0xC7) == 0x05)
                        use(at, at + 7 + *(const int*)(at + 3));
    }

    /// The first instruction of the function `inside` belongs to, from the table Windows itself uses to unwind the stack.
    inline const void* FunctionStart(const void* inside)
    {
        DWORD64 base = 0;
        auto entry = RtlLookupFunctionEntry((DWORD64)inside, &base, nullptr);
        for (int i = 0; entry && i < 32; i++)
        {
            const auto info = (const unsigned char*)base + entry->UnwindData;
            if (!((info[0] >> 3) & UNW_FLAG_CHAININFO)) return (const unsigned char*)base + entry->BeginAddress;
            entry = (PRUNTIME_FUNCTION)(info + 4 + 2 * ((info[2] + 1) & ~1));
        }
        return nullptr;
    }

    inline bool Swap(const void* place, AnyFn to, AnyFn& before)
    {
        DWORD access;
        const auto entry = (AnyFn*)place;
        if (*entry == to) return true;
        if (!VirtualProtect(entry, sizeof(*entry), PAGE_READWRITE, &access)) return false;
        before = *entry;
        *entry = to;
        VirtualProtect(entry, sizeof(*entry), access, &access);
        return true;
    }

    /// True once the game's requests go to Nova. Safe to call again while the program is still being unpacked.
    inline bool Install(HMODULE module)
    {
        const auto parts = Parts(module);

        // In SetURL itself (from about 12.50), or in ProcessRequest, which stands in the same table.
        struct { const wchar_t* words; bool itself; } const clues[] = {
            { L"attempted to set url on a request that is inflight", true },
            { L"Could not set libcurl options for easy handle", false },
        };
        for (const auto& clue : clues)
        {
            std::vector<const void*> targets;
            FindText(parts, clue.words, targets);
            if (targets.empty()) continue;
            // Unreal 5 keeps a log line's text in a record and points at the record.
            for (const void* record : FindPointers(parts, targets)) targets.push_back(record);

            std::vector<const void*> functions;
            EachAddressTaken(parts, [&](const unsigned char* at, const unsigned char* target)
            {
                for (const void* wanted : targets)
                    if (target == wanted)
                        if (const void* start = FunctionStart(at)) functions.push_back(start);
            });
            if (functions.empty()) continue;

            const auto places = FindPointers(parts, functions);
            for (const void* place : places)
            {
                if (clue.itself)
                {
                    if (!Swap(place, &Hook<0>, Originals[0])) continue;
                    std::cout << "Redirect: through the request class (its SetURL).\n";
                    return Installed = true;
                }
                // Tables stand back to back. One starts where the program takes an address: the constructor does.
                const void* const* table = nullptr;
                EachAddressTaken(parts, [&](const unsigned char*, const unsigned char* target)
                {
                    if (target <= (const unsigned char*)place && target > (const unsigned char*)place - 40 * sizeof(void*) && target > (const unsigned char*)table && !((size_t)target & 7))
                        table = (const void* const*)target;
                });
                // SetURL is entry 10. Unreal 5 has one more function before it in some versions, so 11 is watched as well.
                if (!table || place < table + 12) continue;
                if (!Swap(table + 10, &Hook<0>, Originals[0]) || !Swap(table + 11, &Hook<1>, Originals[1])) continue;
                std::cout << "Redirect: through the request class (entry " << (const void* const*)place - table << " led to it).\n";
                return Installed = true;
            }
        }
        return false;
    }
}

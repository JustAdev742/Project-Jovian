#pragma once
// Chat sign-in for Fortnite before Season 3 (1.10).
//
// Those versions talk XMPP through libjingle, which only signs in with PLAIN once the line is encrypted, and has no
// setting for it. Its rule, from 1.10's own code (CL-3790078, 0x296fb30):
//
//     string ChooseMethod(this, vector<string>& offered, bool encrypted)
//         if (!encrypted && !this->allow_plain) return "";     nothing in the game ever sets allow_plain
//
// and on "" the game gives up: "XMPP log-in credentials not valid (6)". Here the line ends on this PC, in nova-proxy
// (old-chat.js), which goes on over TLS. So the class's table of functions gets one of ours, which says "encrypted".
//
// The table, not the code: with a single byte of that function changed, 1.10 closes itself with an access violation a
// few seconds after it starts (measured 2026-12-26). Only when the launcher says this version has the old chat.

#include <Windows.h>
#include <iostream>
#include "curlhook.h"

namespace Nova::OldChat
{
    using ChooseMethodFn = void* (*)(void* self, void* result, void* offered, bool encrypted);
    inline ChooseMethodFn ChooseMethod = nullptr;
    inline void* ChooseMethodHook(void* self, void* result, void* offered, bool)
    {
        return ChooseMethod(self, result, offered, true);
    }

    /// Point every entry in the program's read-only data that leads to `from` at `to`. Returns how many there were.
    inline int Redirect(__int64 from, __int64 to)
    {
        const auto base = (unsigned char*)GetModuleHandleW(nullptr);
        const auto nt = (IMAGE_NT_HEADERS*)(base + ((IMAGE_DOS_HEADER*)base)->e_lfanew);
        auto section = IMAGE_FIRST_SECTION(nt);
        int found = 0;
        for (int i = 0; i < nt->FileHeader.NumberOfSections; i++, section++)
        {
            if (memcmp(section->Name, ".rdata", 7))
                continue;
            const auto start = (__int64*)(base + section->VirtualAddress);
            for (auto at = start; at < start + section->Misc.VirtualSize / sizeof(__int64); at++)
            {
                DWORD before;
                if (*at != from || !VirtualProtect(at, sizeof(*at), PAGE_READWRITE, &before))
                    continue;
                *at = to;
                VirtualProtect(at, sizeof(*at), before, &before);
                found++;
            }
        }
        return found;
    }

    inline void AllowSignIn()
    {
        char wanted[4];
        if (!GetEnvironmentVariableA("NOVA_OLD_CHAT", wanted, sizeof(wanted)))
            return;

        // Loaded into a game that has just started, part of its code may not be unpacked yet: keep looking for a while.
        __int64 at = 0;
        for (int i = 0; i < 50 && !at; i++)
        {
            if (i) Sleep(200);
            at = sigscan("48 89 5C 24 08 57 48 83 EC 20 49 8B F8 48 8B DA 45 84 C9 75 25 44 38 49 70 75 1F 48 C7 42 18 0F 00 00 00");
        }
        ChooseMethod = (ChooseMethodFn)at;
        if (at && Redirect(at, (__int64)&ChooseMethodHook))
            std::cout << "Old chat: sign-in allowed.\n";
        else
            std::cout << "Old chat: could not allow the sign-in. Friends and chat will not connect.\n";
    }
}

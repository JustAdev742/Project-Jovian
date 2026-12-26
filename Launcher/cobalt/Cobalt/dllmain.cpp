
#include <Windows.h>
#include <iostream>
#include <detours.h>
#include "log.h"
#include "diagnostics.h"
#include "curlhook.h"
#include "signatures.h"
#include "seturl.h"
#include "exithook.h"
#include "ue4.h"
#include "oldchat.h"
#include <MinHook/MinHook.h>

#define DetoursEasy(address, hook) \
	DetourTransactionBegin(); \
    DetourUpdateThread(GetCurrentThread()); \
    DetourAttach(reinterpret_cast<void**>(&address), hook); \
    DetourTransactionCommit();

void returnNone() { return; }

auto FindPushWidget()
{
    // OnlinePresence call
    auto pattern = sigscan("48 89 5C 24 ? 48 89 6C 24 ? 48 89 74 24 ? 57 48 83 EC 30 48 8B E9 49 8B D9 48 8D 0D ? ? ? ? 49 8B F8 48 8B F2 E8 ? ? ? ? 4C 8B CF 48 89 5C 24 ? 4C 8B C6 48 8B D5 48 8B 48 78");

    if (!pattern)
        pattern = sigscan("48 8B C4 4C 89 40 18 48 89 50 10 48 89 48 08 55 53 56 57 41 54 41 55 41 56 41 57 48 8D 68 B8 48 81 EC ? ? ? ? 65 48 8B 04 25"); // 26.00+ or sum

    if (!pattern)
        pattern = sigscan("48 8B C4 48 89 58 10 48 89 70 18 48 89 78 20 55 41 56 41 57 48 8D 68 A1 48 81 EC ? ? ? ? 65 48 8B 04 25 ? ? ? ? 48 8B F9 B9 ? ? ? ? 49"); // 28.00+ or sum

    return pattern;
}

/**
 * Are these five bytes `mov [rsp+8], rcx` — the first-argument spill that opens curl_easy_setopt?
 *
 * Lives in its own function because __try cannot be used where C++ objects need unwinding, and the
 * caller builds strings. The SEH is not decoration: this reads memory computed by subtracting from a
 * scan result, and if that lands outside a mapped page the alternative to catching it is faulting
 * inside the game. An unreadable address means "unconfirmed", which makes the caller fall back
 * rather than patch.
 */
static bool IsRcxSpill(const unsigned char* p)
{
    static const unsigned char kRcxSpill[5] = { 0x48, 0x89, 0x4C, 0x24, 0x08 };
    __try {
        for (int i = 0; i < 5; ++i)
            if (p[i] != kRcxSpill[i]) return false;
        return true;
    }
    __except (EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

/** Copy `n` bytes safely; returns false if the range is not readable. */
static bool SafeRead(const unsigned char* src, unsigned char* dst, int n)
{
    __try {
        for (int i = 0; i < n; ++i) dst[i] = src[i];
        return true;
    }
    __except (EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

/**
 * Find the start of the function containing `inner`, by walking back to MSVC's inter-function padding.
 *
 * The scan signature matches partway into curl_easy_setopt, and a fixed -5 offset was a guess that
 * turned out wrong on the real build ("could not confirm the function entry" in a player's log). This
 * asks the binary instead of assuming: MSVC pads between functions with int3 (0xCC), so the first
 * byte after the last run of padding IS the entry. That works regardless of how the prologue happens
 * to be encoded, which is exactly the assumption that failed last time.
 *
 * Bounded to 64 bytes because a prologue is short; anything further back means the layout is not what
 * is expected and guessing would be worse than falling back. Returns nullptr when unsure — every
 * caller treats that as "do not patch".
 */
static const unsigned char* FindFunctionEntry(const unsigned char* inner)
{
    unsigned char buf[64];
    if (!SafeRead(inner - 64, buf, 64)) return nullptr;
    // buf[63] is the byte immediately before `inner`. Walk backwards for padding.
    for (int i = 63; i >= 0; --i) {
        if (buf[i] == 0xCC) {
            const unsigned char* entry = inner - 64 + i + 1;
            // NOTE: entry == inner is the CORRECT answer here, not an error. A player's byte dump
            // showed 14 bytes of int3 immediately before the scan point, meaning the signature
            // matches the function's FIRST instruction — the prologue I assumed sat in front of it
            // does not exist. An earlier version rejected that case as "impossible", which is why
            // 1.4.8 fell back despite having found the entry correctly.
            return entry;
        }
    }
    return nullptr;
}

/**
 * Install one hook. Returns false if it did not install — which callers must now check.
 *
 * ── WHY THE NULL GUARD IS NOT DEFENSIVE PADDING ──────────────────────────────────────────────────
 *
 * `MH_ALL_HOOKS` is `#define`d to `NULL` (vendor/MinHook/MinHook.h:88). So `MH_EnableHook(nullptr)`
 * does not fail — it means **enable every hook created so far**. A failed signature scan reaching
 * here would therefore arm every hook in the process at once, including any that were deliberately
 * left disabled, and report nothing. That is `minhook-null-aliases-all-hooks` in KNOWN_ISSUES.
 *
 * It is currently unreachable because `USE_MINHOOK` is commented out in settings.h and the VEH
 * branch is what compiles — but "unreachable because of one commented-out define" is not a property
 * worth relying on, and uncommenting that define is a one-character change somebody will make.
 *
 * ── AND THE RETURN CODES WERE ALL DISCARDED ──────────────────────────────────────────────────────
 *
 * Neither MinHook call was checked. `MH_CreateHook` failing (target unreachable, already hooked,
 * MinHook not initialised) left `MH_EnableHook` to be called anyway, and the caller then printed
 * "Cobalt v0.1 initialized sucessfully" regardless — `cobalt-reports-success-unverified`. Both are
 * now reported, and the result is returned rather than assumed.
 */
bool Hook(void* Target, void* Detour)
{
    if (!Target)
    {
        std::cout << "Hook: refusing a NULL target - MH_EnableHook(NULL) means ALL HOOKS, not "
                     "'this one'. Nothing installed.\n";
        Nova::Diag::Report(Nova::Diag::Source::Client,
                           Nova::Diag::Category::UnexpectedState,
                           "HOOK", "null-target", 0,
                           "refused a null hook target");
        return false;
    }

#ifdef USE_MINHOOK
    const MH_STATUS created = MH_CreateHook(Target, Detour, nullptr);
    if (created != MH_OK)
    {
        std::cout << "Hook: MH_CreateHook failed (" << MH_StatusToString(created) << ")\n";
        return false;
    }
    const MH_STATUS enabled = MH_EnableHook(Target);
    if (enabled != MH_OK)
    {
        std::cout << "Hook: MH_EnableHook failed (" << MH_StatusToString(enabled) << ")\n";
        return false;
    }
    return true;
#else
    Memcury::VEHHook::AddHook(Target, Detour);
    return true;
#endif
}

bool FixMemoryLeak() // 8.51
{
    auto memoryleak = sigscan("4C 8B DC 55 57 41 56 49 8D AB ? ? ? ? 48 81 EC ? ? ? ? 48 8B 05 ? ? ? ? 48 33 C4 48 89 85 ? ? ? ? 48 8B 01 41 B6");

    if (!memoryleak)
    {
        return false;
    }

    // Report what actually happened rather than the scan result. The caller prints "Applied memory
    // leak fix!" on a true return, which was previously true whenever the SIGNATURE matched even if
    // the hook itself did not install.
    return Hook((void*)memoryleak, returnNone);
}

void InitializeEOSCurlHook()
{
}

/**
 * The curl_easy_setopt signature, and what to do when it does not match.
 *
 * Scanning can legitimately fail for a moment at startup: libcurl's code has to be mapped before a
 * pattern in it can be found, so a retry is right. It was UNBOUNDED, and that is the defect —
 * `while (!addr) { addr = sigscan(same); Sleep(200); }` around a signature that will never match on a
 * build it was not written for. The game does not fail; it HANGS, silently, forever, and the
 * `if (!CurlEasySetOptAddr)` below it was unreachable. Its own author marked it `// impossibel ol`.
 *
 * A hang is the worst available outcome. Nobody can tell it from a slow load, there is nothing in
 * any log, and the failure branch the caller already implements — a status line and a message box —
 * never runs. Twenty seconds is far longer than mapping takes and far shorter than a player's
 * patience, so it is bounded there and then reported.
 */
static const char* kCurlEasySetOptSig =
    "89 54 24 10 4C 89 44 24 18 4C 89 4C 24 20 48 83 EC 28 48 85 C9 75 08 8D 41 2B 48 83 C4 28 C3 4C";

/** 20 seconds at 200ms. Generous for module mapping; hopeless cases now end instead of hanging. */
static constexpr int kSigScanAttempts = 100;
static constexpr int kSigScanDelayMs  = 200;

bool InitializeCurlHook(bool isHome)
{
#ifdef NOVA_TEST_SETURL
    // Only in a build for the test: act as if no pattern matched. Never shipped.
    for (int attempt = 0; attempt < kSigScanAttempts; ++attempt, Sleep(kSigScanDelayMs))
        if (Nova::SetUrl::Install(GetModuleHandleW(nullptr))) return true;
    return false;
#endif
    auto CurlEasySetOptAddr = sigscan(kCurlEasySetOptSig);

    if (!CurlEasySetOptAddr)
    {
        std::cout << "curl_easy_setopt not found yet - waiting for the module to map...\n";

        for (int attempt = 0; attempt < kSigScanAttempts && !CurlEasySetOptAddr; ++attempt)
        {
            Sleep(kSigScanDelayMs);
            CurlEasySetOptAddr = sigscan(kCurlEasySetOptSig);
            // Every second, look for the other way in (seturl.h). Never on 7.40, whose pattern is known to match.
            if (!CurlEasySetOptAddr && !isHome && attempt % 5 == 4 && Nova::SetUrl::Install(GetModuleHandleW(nullptr)))
                return true;
        }
    }

    if (!CurlEasySetOptAddr)
    {
        // Reached only when the signature is genuinely absent, which in practice means the running
        // build is not the one this signature was written against. Say so rather than blaming curl:
        // that is the first thing anyone reading the log needs to know.
        std::cout << "Failed to find curl_easy_setopt after "
                  << (kSigScanAttempts * kSigScanDelayMs / 1000)
                  << "s. This build is probably not 7.40 - the redirect cannot be installed.\n";

        Cobalt::Log::SetStatus("failed to hook curl - is this build 7.40?", false);

        // VERSION_MISMATCH rather than a generic failure: it is the accurate category, and it is the
        // one that makes an unsupported build visible on the coordinator dashboard instead of
        // looking like a network problem. Source::Version for the same reason.
        Nova::Diag::Report(Nova::Diag::Source::Version,
                           Nova::Diag::Category::VersionMismatch,
                           "HOOK", "curl_easy_setopt", 0,
                           "signature not found; client build is probably not 7.40");
        return false;
    }

    auto CurlSetOptAddr = sigscan("48 89 5C 24 08 48 89 6C 24 10 48 89 74 24 18 57 48 83 EC 30 33 ED 49 8B F0 48 8B D9");

    if (!CurlSetOptAddr)
    {
        CurlSetOptAddr = sigscan("48 89 5C 24 08 48 89 6C 24 10 56 57 41 56 48 83 EC 50 33 ED 49 8B F0 8B DA 48 8B F9");

        if (!CurlSetOptAddr)
            CurlSetOptAddr = sigscan("48 89 5C 24 ? 55 56 57 41 56 41 57 48 83 EC 50 33 DB 49 8B F0 48 8B F9 8B EB 81 FA"); // tested 28.00 // fixed crash
    }

    if (!CurlSetOptAddr && !isHome && Nova::SetUrl::Install(GetModuleHandleW(nullptr)))
        return true;

    if (!CurlSetOptAddr)
    {
        // ── "We will go ahead" was a GUARANTEED CRASH, not a degraded mode ───────────────────────
        //
        // Every path through CurlEasySetOptDetour ends in a call to CurlSetOpt:
        //
        //     CURLOPT_SSL_VERIFYPEER -> CurlSetOpt_(...)  -> CurlSetOpt(data, option, arg)
        //     CURLOPT_URL            -> CurlSetOpt_(...)  -> CurlSetOpt(data, option, arg)
        //     anything else          -> CurlSetOpt(data, tag, arg)
        //
        // `CurlSetOpt` is a plain function pointer initialised to nullptr (curlhook.h:13) and there
        // is no null check on any of those paths. So installing the detour with this unresolved does
        // not degrade behaviour — it calls through a null pointer on the FIRST curl_easy_setopt the
        // game makes, which is during startup, every time.
        //
        // Refusing to install is strictly better: the game runs, unredirected, and says why. That is
        // recoverable and diagnosable. A null-deref inside a curl call is neither, and it looks
        // exactly like the game crashing for its own reasons.
        //
        // This was briefly offered as an explanation for the 1.4.3 inline-hook crash — a null
        // CurlSetOpt being survivable under VEH (the detour is often unarmed) but fatal under an
        // inline hook that runs it on every call. THAT IS WITHDRAWN: `git show 69ac12f` shows 1.4.3
        // carried the same three CurlSetOpt fallback signatures this file has now, and the pointer
        // demonstrably resolves on 7.40 since redirection works. It resolved in 1.4.3 too.
        //
        // The guard below stands on its own merits regardless — installing a detour that calls
        // through a null pointer is wrong whatever explains 1.4.3. See KNOWN_ISSUES
        // nova-303-request-escape for what the history does and does not rule out.
        std::cout << "Failed to find CurlSetOptAddr - REFUSING to install the curl hook.\n";
        std::cout << "  Every detour path calls it; installing now would null-deref on the first "
                     "curl call.\n";

        Cobalt::Log::SetStatus("failed to hook curl (internal setter not found)", false);
        Nova::Diag::Report(Nova::Diag::Source::Version,
                           Nova::Diag::Category::VersionMismatch,
                           "HOOK", "curl_setopt", 0,
                           "internal setter signature not found; hook not installed");
        return false;
    }

    CurlEasySetOpt = decltype(CurlEasySetOpt)(CurlEasySetOptAddr);
    CurlSetOpt = decltype(CurlSetOpt)(CurlSetOptAddr);

    // ── THE CURL HOOK MUST BE INLINE, NOT VEH ────────────────────────────────────────────────────
    //
    // This used to pick a hooking method based on FindPushWidget(). On 7.40 that signature never
    // matches — every startup logs "Failed to find PushWidget (This may be fine)!" — so it always
    // took the VEH path. And a VEH hook here is not merely slower, it is WRONG:
    //
    //   • VEHHook arms a PAGE_GUARD on the target. PAGE_GUARD is a ONE-SHOT alarm: the kernel clears
    //     the guard bit the moment it raises the exception, so from that instant the function is
    //     unhooked.
    //   • The guard bit lives in the PAGE TABLE, not the thread. Clearing it unhooks the function
    //     for EVERY thread in the process at once.
    //   • Re-arming is deferred to a second exception (STATUS_SINGLE_STEP) on the faulting thread.
    //     If that thread is descheduled in between, the hole stays open for a scheduler quantum.
    //   • The guard covers the whole 4KB page, so every call to any neighbouring libcurl function
    //     also knocks it down.
    //
    // UE4 issues ~25-30 curl_easy_setopt calls per request from more than one thread, and Fortnite
    // fetches its four hotfix .ini files back-to-back in the same millisecond. Any call landing in
    // one of those holes runs the REAL curl_easy_setopt, so its URL is never rewritten and it leaves
    // the machine for Epic's live servers.
    //
    // Observed exactly once in a four-file batch: three files were redirected and logged, the fourth
    // (DefaultRuntimeOptions.ini) was not logged at all and came back 401 "Token is missing key ID
    // value" — Epic's own error text, from Epic's own servers. UE4 discards the ENTIRE hotfix batch
    // when one file fails, so that single escaped request threw away the other three and left the
    // client on its built-in XMPP address, which ends in "Fortnite was not started correctly".
    //
    // ── RESOLVE THE TRUE FUNCTION ENTRY, THEN HOOK IT INLINE ─────────────────────────────────────
    //
    // The signature above deliberately does not match the start of curl_easy_setopt. It matches the
    // variadic home-register spill, which begins at the SECOND argument:
    //
    //     48 89 4C 24 08     mov  [rsp+8],  rcx      <-- the REAL entry (arg 1, the CURL*)
    //     89 54 24 10        mov  [rsp+10], edx      <-- the scan matches HERE (arg 2, an int)
    //     4C 89 44 24 18     mov  [rsp+18], r8       <-- arg 3
    //     4C 89 4C 24 20     mov  [rsp+20], r9       <-- arg 4
    //     48 83 EC 28        sub  rsp, 28
    //
    // In the x64 calling convention rcx/rdx/r8/r9 carry the first four arguments, and a variadic
    // function spills them to their home slots so va_start can walk them. `mov [rsp+8], rcx` is
    // exactly five bytes, so the entry is scanned_address - 5. CURLoption is an int, which is why
    // its spill uses edx and is one byte shorter than the others.
    //
    // 1.4.3 hooked the scanned address inline and hard-crashed the game while loading the Frontend
    // map: an inline hook writes a five-byte jump and builds a trampoline from wherever it is
    // pointed, so pointing it mid-prologue corrupts the function. A VEH page-guard hook tolerated
    // that only because it compares RIP rather than patching code.
    //
    // But VEH is not a safe resting place either. PAGE_GUARD is a ONE-SHOT alarm: the kernel clears
    // the guard bit when it fires, which unhooks the function for EVERY thread until a second
    // exception re-arms it. UE4 issues ~25-30 curl_easy_setopt calls per request across threads, and
    // any call landing in that window runs the real function, so its URL is never rewritten and the
    // request leaves for Epic's live servers. Observed repeatedly: a hotfix file 401ing and taking
    // the whole batch down, and later ReadFriendsList/QueryBlockedPlayers 401ing with Epic's own
    // "Token is missing key ID value" — each ending in "Fortnite was not started correctly".
    //
    // So: verify the entry before trusting it. If the five bytes are not the exact rcx spill, do NOT
    // patch — fall back to VEH, which is unreliable but never corrupts anything. A wrong guess here
    // crashes on a player's machine, so it has to be checked rather than assumed.
    const unsigned char* scan = reinterpret_cast<const unsigned char*>(CurlEasySetOptAddr);

    // Log what is actually there. The -5 guess was wrong on the real build and the log only said
    // "could not confirm", which left nothing to work from. Print the bytes so a single player log
    // is enough to settle the encoding, instead of another round of inference.
    {
        unsigned char pre[24];
        if (SafeRead(scan - 24, pre, 24)) {
            std::cout << "Curl hook: 24 bytes before scan point:";
            for (int i = 0; i < 24; ++i) {
                char b[8];
                sprintf_s(b, " %02X", pre[i]);
                std::cout << b;
            }
            std::cout << '\n';
        }
    }

    // WHERE THE ENTRY IS — now known, from a player's byte dump:
    //
    //     ... 48 83 C4 28 C3   CC CC CC CC CC CC CC CC CC CC CC CC CC CC | 89 54 24 10 ...
    //         end of previous fn   14 bytes of int3 padding              ^ scan point
    //
    // The padding runs right up to the scan point, so the signature matches curl_easy_setopt's
    // FIRST instruction. The prologue I assumed sat in front of it does not exist.
    //
    // AND YET WE STILL DO NOT INLINE-HOOK IT. 1.4.3 hooked exactly this address with MinHook and
    // hard-crashed the game while loading the Frontend map. Learning that the address was correct
    // does not explain that crash — it removes my explanation for it. Shipping the same hook again
    // on the theory "the address must have been wrong" would be repeating a known failure on an
    // untested hypothesis, and the person who finds out is the player.
    //
    // So the hook stays VEH, with the DEFERRED re-arm: the guard goes back on via a second exception
    // (STATUS_SINGLE_STEP) after one instruction of the detour has run. See memcury.h — the deferral
    // is load-bearing, and 1.4.9's "re-arm immediately" broke hosting outright because a detour that
    // calls through to the function it hooked faults again instantly and recurses until the stack dies.
    //
    // THE WINDOW IS REAL AND IT IS COSTING US MATCHES — proven 2026-08-01, not theorised. While the
    // page is unprotected for that single step, a call on ANOTHER thread runs unhooked and goes to the
    // real Epic servers. Evidence, from FortniteGame.log:
    //
    //     04:56:48:489  Hotfix file (DefaultEngine.ini) downloaded. Size was (456)   <- ours
    //     04:56:48:775  Invalid response. CorrId=FN-BEri2wOD30KyQrJ84p8PsQ code=401
    //                   Message=Token is missing key ID value                        <- ESCAPED
    //     04:56:48:775  Hotfix file (DefaultGame.ini) failed to download
    //     04:56:48:775  OnHotfixCheckComplete 0                                      <- BATCH DISCARDED
    //
    // Both responses are provably Epic's, not ours: our backend never emits a CorrId, and our 401 body
    // reads "The token is invalid or has expired." (see Main backend/src/utils/error-handler.ts). Ten
    // distinct FN- correlation IDs appear across the captured logs.
    //
    // The damage is out of all proportion to the miss rate. UE4's hotfix batch is ALL-OR-NOTHING, so
    // one escaped file discards every file in it — including DefaultEngine.ini, which is what points
    // the client at our server. That is the "Fortnite was not started correctly" / stuck-in-matchmaking
    // class of failure, and it is why it looks random.
    //
    // Making this airtight needs a working inline hook, which has no unprotect window at all. That is
    // now more attractive than it was: the 1.4.8 byte dump established this signature IS the function
    // entry, so 1.4.3's crash is no longer explained by a mid-prologue patch — it is simply unexplained.
    // Do not ship one without understanding that crash first.
    const unsigned char* entry = FindFunctionEntry(scan);
    if (entry == scan) {
        std::cout << "Curl hook: signature is the function entry (int3 padding runs up to it).\n";
    }
    else if (entry) {
        std::cout << "Curl hook: entry located " << (int)(scan - entry) << " bytes back.\n";
    }
    // Say what the code ACTUALLY does. This line used to read "immediate re-arm", left behind when
    // 1.5.0 reverted that change in memcury.h but not here. A log that lies about which build you are
    // running costs hours during a diagnosis — it nearly sent this one down the wrong path twice.
    std::cout << "Curl hook: VEH with deferred re-arm (single-step).\n";

    // The return value used to be discarded and this function returned an unconditional `true`, so
    // "Cobalt v0.1 initialized sucessfully" was printed whether or not anything had been hooked —
    // `cobalt-reports-success-unverified`. The caller already has a correct failure path; it was
    // simply never reachable.
    if (!Hook(CurlEasySetOpt, CurlEasySetOptDetour))
    {
        std::cout << "Curl hook: the hook did not install - the game will NOT reach Nova.\n";
        Nova::Diag::Report(Nova::Diag::Source::Client,
                           Nova::Diag::Category::UnexpectedState,
                           "HOOK", "curl_easy_setopt", 0,
                           "hook install failed after the address resolved");
        return false;
    }

    return true;
}

void InitializeExitHook()
{
    // ── THE ANTI-TAMPER HOOKS ARE GATED OFF ON 7.40, DELIBERATELY ────────────────────────────────
    //
    // The situation, which is genuinely awkward: FindPushWidget() NEVER matches on 7.40 — every
    // startup logs it, 58 sessions and counting — so the early return below fires every time and the
    // DetoursEasy hooks after it have NEVER run on this build. UnsafeEnvironmentPopupHook is what
    // would suppress the popup behind
    //     "Fortnite was not started correctly and needs to be closed."
    // so that kick goes unsuppressed today. That is a real, unfixed bug.
    //
    // 1.5.2 removed the return to fix it. It crashed BOTH machines on load — strictly worse than the
    // intermittent, one-machine bug it targeted — and was reverted. Full reasoning at the return
    // itself. Short version: a signature can match the WRONG function, and DetoursEasy then writes an
    // inline patch into unrelated code, which is precisely how 1.4.3 died.
    //
    // A note on reading the logs here, because it misled a whole investigation: the absence of
    // "Failed to find UnsafeEnvironmentPopupAddr" does NOT mean the scan succeeded. That message sits
    // AFTER the return, so it has never been reachable either. Do not infer "hook installed" from a
    // missing failure message anywhere in this file.
    //
    // To fix this properly: resolve each signature against THIS binary and disassemble the target to
    // confirm it is the function we think it is, BEFORE patching anything — and ship it alone, on top
    // of a known-good build, so the result is attributable.
    if (!FindPushWidget())
    {
        std::cout << "PushWidget signature not present on this build (expected on 7.40) - anti-tamper "
                     "hooks NOT installed. See the comment below before changing this.\n";

        /*
        auto RequestExitWithStatusAddr = sigscan("40 53 48 83 EC 40 80 3D ? ? ? ? ? 0F B6 D9 72 3A 48 8B 05"); // S9

        std::cout << "RequestExitWithStatusAddr: " << RequestExitWithStatusAddr << '\n';

        RequestExitWithStatus = decltype(RequestExitWithStatus)(RequestExitWithStatusAddr);
        Memcury::VEHHook::AddHook(RequestExitWithStatus, RequestExitWithStatusHook);

        auto UnsafeEnvironmentPopupAddr = sigscan("4C 8B DC 55 49 8D AB ? ? ? ? 48 81 EC ? ? ? ? 48 8B 05 ? ? ? ? 48 33 C4 48 89 85 ? ? ? ? 49 89 73 E8 33 F6 49 89 7B E0 0F B6 FA"); // S9

        std::cout << "UnsafeEnvironmentPopupAddr: " << UnsafeEnvironmentPopupAddr << '\n';

        UnsafeEnvironmentPopup = decltype(UnsafeEnvironmentPopup)(UnsafeEnvironmentPopupAddr);
        Memcury::VEHHook::AddHook(UnsafeEnvironmentPopup, UnsafeEnvironmentPopupHook);

        auto RequestExitAddrs = Memcury::Scanner::FindPatterns("40 53 48 83 EC 30 80 3D ? ? ? ? ? 0F B6 D9 72 33 48 8B 05 ? ? ? ? 4C 8D 44 24 ? 48 89 44 24 ? 41 B9 ? ? ? ? 0F"); // S9

        std::cout << "RequestExitAddrs: " << RequestExitAddrs.size() << '\n';

        for (auto RequestExitAddr : RequestExitAddrs)
        {
            RequestExit = decltype(RequestExit)(Memcury::Scanner(RequestExitAddr).Get());
            Memcury::VEHHook::AddHook(RequestExit, RequestExitHook);
        }
        */

        // ── THE RETURN IS BACK, AND IT STAYS ─────────────────────────────────────────────────────
        // 1.5.2 removed it so the DetoursEasy hooks below would finally run on 7.40. That shipped and
        // crashed BOTH machines while loading — worse than the bug it was meant to fix, which had only
        // ever hit one machine intermittently.
        //
        // The reasoning was wrong in a specific, avoidable way. I argued the worst case was "today's
        // behaviour plus a log line", because a failed signature scan now hooks nothing. That is only
        // true if a scan either matches the RIGHT function or matches nothing. A byte pattern can also
        // match the WRONG function, and DetoursEasy then writes an inline patch into unrelated code.
        // These signatures were written for other seasons (the disabled block above is marked "S9")
        // and had never once executed against 7.40, so there was no evidence for either outcome.
        //
        // And inline-patching is exactly the thing we had just established gets the process killed
        // here: Detours writes bytes into .text, and UAC hashes .text. Enabling two more inline
        // patches on the theory that -nouac would be honoured was betting the release on an untested
        // assumption.
        //
        // The popup this would have suppressed is real and worth suppressing — see the notes in the
        // git history — but it needs a signature VERIFIED against this build first, ideally by
        // resolving the address and disassembling it before patching. Not by turning it on and
        // shipping.
        return;
    }

    auto UnsafeEnvironmentPopupAddr = sigscan("4C 8B DC 55 49 8D AB ? ? ? ? 48 81 EC ? ? ? ? 48 8B 05 ? ? ? ? 48 33 C4 48 89 85 ? ? ? ? 49 89 73 F0 49 89 7B E8 48 8B F9 4D 89 63 E0 4D 8B E0 4D 89 6B D8");

    if (!UnsafeEnvironmentPopupAddr)
    {
        UnsafeEnvironmentPopupAddr = sigscan("4C 8B DC 55 49 8D AB ? ? ? ? 48 81 EC ? ? ? ? 48 8B 05 ? ? ? ? 48 33 C4 48 89 85 ? ? ? ?");

        if (!UnsafeEnvironmentPopupAddr)
            UnsafeEnvironmentPopupAddr = sigscan("48 89 5C 24 ? 55 56 57 41 54 41 55 41 56 41 57 48 8D AC 24 ? ? ? ? 48 81 EC ? ? ? ? 48 8B 05 ? ? ? ? 48 33 C4 48 89 85 ? ? ? ? 80 B9 ? ? ? ? ? 48 8B DA 48 8B F1");
    }

    if (!UnsafeEnvironmentPopupAddr)
    {
        // NOT "fine". This is the popup behind "Fortnite was not started correctly and needs to be
        // closed" — the anti-tamper missing-launcher verdict. Unhooked, the player gets kicked to the
        // login screen for no visible reason. Say so honestly; the old wording invited it to be
        // scrolled past. (It has never actually failed on 7.40 — 0 occurrences across 58 sessions —
        // so this firing means a build changed under us.)
        std::cout << "Curl hook: FAILED to find UnsafeEnvironmentPopup - the anti-tamper popup is NOT "
                     "suppressed on this build. Expect 'Fortnite was not started correctly' kicks.\n";
    }

    // probably unnneeeded
    auto RequestExitWithStatusAddr = sigscan("48 89 5C 24 ? 57 48 83 EC 40 41 B9 ? ? ? ? 0F B6 F9 44 38 0D ? ? ? ? 0F B6 DA 72 24 89 5C 24 30 48 8D 05 ? ? ? ? 89 7C 24 28 4C 8D 05 ? ? ? ? 33 D2 48 89 44 24 ? 33 C9 E8 ? ? ? ?");

    if (!RequestExitWithStatusAddr)
    {
        RequestExitWithStatusAddr = sigscan("48 8B C4 48 89 58 18 88 50 10 88 48 08 57 48 83 EC 30"); // ion know whta version this for

        if (!RequestExitWithStatusAddr)
            RequestExitWithStatusAddr = sigscan("4C 8B DC 49 89 5B 08 49 89 6B 10 49 89 73 18 49 89 7B 20 41 56 48 83 EC 30 80 3D ? ? ? ? ? 49 8B"); // dk how often this change
    }

    if (!RequestExitWithStatusAddr)
    {
        std::cout << "Curl hook: FAILED to find RequestExitWithStatus - the anti-tamper forced exit is "
                     "NOT suppressed on this build.\n";
    }

    // Both of these used to be called unconditionally, so a missed signature scan handed DetourAttach a
    // NULL target — which quietly does nothing (or worse) while the log above says "this may be fine".
    // Only hook what we actually found.
    if (UnsafeEnvironmentPopupAddr)
    {
        DetoursEasy(UnsafeEnvironmentPopupAddr, UnsafeEnvironmentPopupHook);
        std::cout << "Anti-tamper: UnsafeEnvironmentPopup suppressed.\n";
    }

    if (RequestExitWithStatusAddr)
    {
        DetoursEasy(RequestExitWithStatusAddr, RequestExitWithStatusHook);
        std::cout << "Anti-tamper: RequestExitWithStatus suppressed.\n";
    }
}

DWORD WINAPI Main(LPVOID)
{
    // Was: AllocConsole() + freopen on CONOUT$, which opened a second console window next to the
    // game. This redirects std::cout to the launcher's Logs tab and to a log file instead. Nothing
    // else in Cobalt changes — every std::cout below still works exactly as before.
    Cobalt::Log::Init();

    // The structured channel, alongside the log one. Different job: the log says what THIS machine
    // did, in free text, at 750 ms; this says what KIND of failure happened, aggregated, every 30 s,
    // so the coordinator can count it across every player. See diagnostics.h for the cost budget.
    // The launcher says so when this is not 7.40 (carter.rs, game_env).
    static char version[16] = "7.40";
    char other[16];
    const DWORD length = GetEnvironmentVariableA("NOVA_FORTNITE", other, sizeof(other));
    const bool isHome = !length || length >= sizeof(other);
    if (!isHome) memcpy(version, other, sizeof(version));
    Nova::Diag::Init("cobalt", version);

#ifndef URL_HOST // todo staticassert?
    std::cout << "\n\n\n!!!!!!! URL_HOST IS NOT DEFINED !!!!!!!\n\n\n\n";
#else
    std::cout << "Redirecting to " << URL_PROTOCOL << "://" << URL_HOST << ":" << URL_PORT << '\n';
#endif

    std::cout << "Initializing Cobalt (made by Milxnor#3531) for Fortnite " << version << ".\n";

    std::cout << "Credits:\n\n";

    std::cout << "Memcury - https://github.com/kem0x/Memcury\n";
    std::cout << "Neonite++ for most of the signatures and curl hook - https://github.com/PeQuLeaks/NeonitePP-Fixed/tree/1.4\n\n";

    // BOTH engines come up, deliberately — this block used to pick one via USE_MINHOOK.
    //
    // MinHook is now required unconditionally: the curl hook has to be an INLINE hook, and nothing
    // else will do (see InitializeCurlHook for the full reasoning).
    //
    // VEH still has to be initialised too, because Hook() falls through to VEHHook::AddHook and
    // FixMemoryLeak() still goes through Hook(). That one is an 8.51 signature which does not match
    // on 7.40, so in practice it installs nothing here — but it is live code, and leaving VEH
    // uninitialised would arm a hook against a handler that was never registered the moment anyone
    // runs this on a build where the signature DOES match.
    //
    // The exit hooks are not affected either way: they use DetoursEasy. The VEHHook::AddHook calls
    // alongside them are inside a /* */ block and have not been live.
    MH_Initialize();
    Memcury::VEHHook::Init();

    // ── UNREAL REFLECTION ────────────────────────────────────────────────────────────────────────
    //
    // Resolved here but USED later, on a waiter thread. The addresses can be found the moment the
    // module is mapped; the object array they point at is empty until the engine has built its
    // objects, several seconds in. Init() reports which patterns matched — that answer is worth
    // having in the log even on a build where nothing else here applies.
    //
    // Nothing is hooked and nothing is mutated. This is a read-only capability being brought up so
    // that in-game work (the entry bumper) has something to stand on; if every pattern misses,
    // Cobalt's actual job — redirecting HTTP — is completely unaffected.
    // 7.40 only: its patterns and structure layouts are 4.22's, and a chance match elsewhere would read wild memory.
    if (isHome) Nova::UE4::Init();
    if (isHome) CreateThread(nullptr, 0, [](LPVOID) -> DWORD
    {
        // Wait for the engine, then report once. Bounded: ~60s is far longer than any real startup,
        // and a thread that spins forever inside the game is exactly the kind of thing this project
        // has had to remove before.
        for (int i = 0; i < 120 && !Nova::UE4::Ready(); ++i)
            Sleep(500);

        if (Nova::UE4::Ready())
            Nova::UE4::SelfTest();
        else
            Cobalt::Log::WriteLine("[UE4] engine objects never became available — reflection unavailable");
        return 0;
    }, nullptr, 0, nullptr);

    bool curlResult = InitializeCurlHook(isHome);
    // The curl hook is off for one instruction after every call, and a request made in that moment goes to Epic (KNOWN_ISSUES,
    // a-request-slips-past-the-redirect). Changed at the source it cannot. Not on 7.40: never run there.
    if (curlResult && !isHome && !Nova::SetUrl::Installed && !Nova::SetUrl::Install(GetModuleHandleW(nullptr)))
        std::cout << "Redirect: the request class was not found, so only curl is hooked.\n";
    InitializeEOSCurlHook();
    InitializeExitHook();

    // SIGNATURE COVERAGE. Purely observational — it runs AFTER the hooks are installed and does not
    // influence which address any of them chose. That separation is deliberate: a diagnostic that
    // can change behaviour is a liability, and this one exists precisely for the case where
    // behaviour is already suspect.
    //
    // It is the only way to learn which patterns a given build has. The client's .text section is
    // encrypted on disk (7.40 measures at maximum entropy, 8.00), so no offline tool can answer it —
    // see the header of signatures.h. Running the game once is the measurement.
    //
    // The build string here is what Diag was initialised with, not something detected from the
    // process, so on a non-7.40 build the label will be wrong even while the coverage below it is
    // right. Worth fixing when a second build is actually run; not worth guessing at now.
    Cobalt::Signatures::Report(
        Cobalt::Signatures::Measure([](const char* pattern) -> bool { return sigscan(pattern) != 0; }),
        version);

    bool result = curlResult;

    if (result)
    {
        std::cout << "Cobalt v0.1 initialized sucessfully.\n";
        Cobalt::Log::SetStatus("active - redirecting to " URL_PROTOCOL "://" URL_HOST ":" URL_PORT, true);
    }
    else
    {
        Cobalt::Log::SetStatus("failed to initialise - the game will not reach the Nova backend", false);
        MessageBoxA(0, "Failed to initialize!", "Cobalt", MB_ICONERROR);
    }

    // Last, because it may have to wait. The game signs in to chat about 25 s after it starts.
    if (result) Nova::OldChat::AllowSignIn();

#if 0
    Sleep(3000);

    if (!FixMemoryLeak())
    {
        std::cout << "Failed to apply memory leak fix (this may be fine)!\n";
    }
    else
    {
        std::cout << "Applied memory leak fix!\n";
    }
#endif

    return 0;
}

BOOL APIENTRY DllMain( HMODULE hModule,
                       DWORD  ul_reason_for_call,
                       LPVOID lpReserved
                     )
{
    switch (ul_reason_for_call)
    {
    case DLL_PROCESS_ATTACH:
        CreateThread(0, 0, Main, 0, 0, 0);
        break;
    case DLL_PROCESS_DETACH:
        // One best-effort flush of whatever has been aggregated but not yet sent. Neither of these
        // joins its worker thread — joining from DLL_PROCESS_DETACH deadlocks against the loader
        // lock, so a lost final batch is the correct trade against hanging the game on exit.
        Nova::Diag::Shutdown();
        Cobalt::Log::Shutdown();
        break;
    }
    return TRUE;
}


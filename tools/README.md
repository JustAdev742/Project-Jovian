# tools

## `binscan.js` — ask the client binary directly

The Fortnite client is the most authoritative evidence source this project has for any
version-specific question, and it is the cheapest one to consult. It has already settled several
questions that documentation and inference could not:

- **Party is V1 on 7.40.** `bUsePartySystemV2` and `OnlinePartySystemMcpAdapter` appear **0** times,
  so the V2 REST API is not on this build's path at all.
- **7.40 is an MCP build, not EOS.** `EOS_Initialize` and `ProductUserId`: **0** occurrences.
- **`mutualPrivacy` does not exist on 7.40.** The friend-settings field the modern endpoint
  documentation shows is absent, so Nova omitting it is correct — adding it would have been an
  anachronism imported from a later era.

```bash
# does this build know about a symbol?  (checks ASCII and UTF-16LE)
node tools/binscan.js <exe> count mutualPrivacy acceptInvites

# print the WHOLE string a needle sits inside — use this for anything path-shaped
node tools/binscan.js <exe> enclosing "/settings" acceptInvites

# extract every literal matching a pattern
node tools/binscan.js <exe> regex "Playlist_[A-Za-z0-9_]{2,40}"
```

The 7.40 client is at
`C:\Users\Admin\Downloads\v7.40\7.40\FortniteGame\Binaries\Win64\FortniteClient-Win64-Shipping.exe`
(the launcher records this path in `%LOCALAPPDATA%\Project Launcher\launcher-startup.log`).


## `buildprobe/` — run a Fortnite build without seeing it

For finding out whether another version works. All of it runs on a hidden desktop against a throwaway server, and puts
the settings and the build's own files back. It refuses to start while Fortnite or the Nova launcher is running.

```bash
node tools/buildprobe/signin.mjs <build folder> 60            # does it sign in, and what does it ask for?
node tools/buildprobe/signin.mjs <build folder> 60 --host     # does the match server open a match?
node tools/buildprobe/signin.mjs <build folder> 75 --agent    # the whole chain: queue, host agent, match, join address
node tools/buildprobe/signin.mjs <build folder> 220 --join    # a second real game joins that match and is put on the bus
node tools/buildprobe/signin.mjs <build folder> 30 --inject    # as for a version nobody has played: Cobalt goes into the running game
node tools/buildprobe/patterns.mjs <dump> <engine> [changelist]   # which match-server functions are found
```

`--join` needs `nova-join-test.dll` (the match server built with `NOVA_TEST_JOIN`; never ship it) and about 5 GB of free
memory for two games. `NOVA_TEST_WATCH` is how many seconds to watch after the island has loaded: 60 unless set, 200 to
see the whole bus ride.

`buildprobe.rs` makes the dump `patterns.mjs` reads (old builds are encrypted on disk). A dump is the game's own code:
keep it out of the repo.

### Binaries actually on this machine

Both were found 2026-09-06 by searching the user's drives; neither is in the repo.

| build | path | what it is |
|---|---|---|
| **7.40** | `C:\Users\Admin\Downloads\v7.40\7.40\FortniteGame\Binaries\Win64\FortniteClient-Win64-Shipping.exe` | the target. 101.8 MB, Chapter 1 Season 7, CL-5046157 |
| **Release-Live** | `C:\Users\Admin\Documents\OT 6.5\OT6.5-Live-CL-2870186\Fortnite\.lysEB\Install\FortniteGame\Binaries\Win64\FortniteClient-Win64-Shipping.exe` | 70.1 MB, `++Fortnite+Release-Live-CL-3240987`, UE 4.14.0, **December 2016** |

A duplicate of the second sits under `Documents\OT0.6.5\` — same size, same CL.

**What the 2016 one is and is not.** `Athena` and `BattleRoyale` are both ABSENT from it, so it is
**pre-Battle-Royale** and cannot answer any Chapter 1–4 question directly. What it can do is bound
changes from below, which is worth a great deal when the alternative is one binary and an inference:
`profile0` is PRESENT in it and ABSENT from 7.40, while `common_core` / `campaign` / `athena` are the
exact reverse. That is the first change in `VERSION_COMPATIBILITY.md` bracketed by two measurements.

Note its User-Agent carries **no major.minor at all** — `Release-Live`, a branch name. Anything
parsing versions must handle that; `identifyVersion` reports `id: 'live'` with UNKNOWN confidence and
keeps the changelist, and must never be read as an era.

### Two traps that will give you a wrong answer

**1. Search both encodings.** UE4 stores `FString` / `TEXT()` literals as **UTF-16LE**, while
`char*` literals (URLs handed to curl) are ASCII. Searching only ASCII reports `acceptInvites` as
absent when it is present as UTF-16 — a false negative that reads exactly like a real finding.
`binscan.js` always checks both and prints each count separately.

**2. Git Bash rewrites arguments that start with `/`.** MSYS path conversion turns `/fortnite/api`
into `C:/Program Files/Git/fortnite/api`, so every path-shaped search silently returns zero. Always:

```bash
export MSYS_NO_PATHCONV=1
```

This one produced a confident "the client contains no API paths" before it was caught.

**3. Never search for a whole path.** The client stores path **fragments** and prepends the service
base URL at runtime, so no complete path is ever a contiguous literal. This is the trap that reads
most like a real finding, because the answer comes back clean and confident:

```
$ node tools/binscan.js <exe> count "fortnite/api/game/v2"
  ABSENT   fortnite/api/game/v2       ascii=   0  utf16=   0
```

7.40 calls that path 229 times per session. Use a short distinctive needle and the `enclosing` mode,
which prints the fragment the build actually stores:

```
$ node tools/binscan.js <exe> enclosing "game/v2/profile"
  utf16  "/api/game/v2/profileToken/verify/`accountId"
```

Placeholders are backtick-prefixed (`` `id ``, `` `accountId ``), not `%s` or `{}`.

This cost a wrong justification in `social.routes.ts`, corrected 2026-09-06: "a scan finds
`friends/api/v1` zero times" was true, proved nothing, and was used to support a security decision.
The conclusion happened to be right. It would not always be.

### Always run controls, in both directions

A scan with no control proves nothing — an encoding mistake or a mangled argument looks identical to
a genuine absence. Every result recorded in `VERSION_COMPATIBILITY.md` was taken alongside:

- **positive controls** that must be PRESENT (`QueryProfile`, `enabled_features`,
  `reserveGeneralChatRooms`), and
- **negative controls** that must be ABSENT (`bUsePartySystemV2`, `EOS_Initialize`).

If a positive control comes back absent, the scan is broken — not the build.

### What a hit does and does not mean

A string in the binary proves the build **contains** that literal. It does **not** prove any
reachable code path uses it: shipping binaries carry code for platforms, storefronts and modes this
deployment never touches. Treat presence as "this build knows the name".

Absence is the more conclusive direction **only for a needle the build would store verbatim** — a
symbol, a field name, a flag. For anything assembled at runtime, absence means nothing at all; see
trap 3. The rule of thumb: if the needle contains a slash, absence is not evidence, because a JSON
field the client parses must appear as a literal somewhere.

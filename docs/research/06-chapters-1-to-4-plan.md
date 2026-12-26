# 06: Running every version of Chapters 1 to 4 (2026-12-26)

Scope: builds 1.7.2 to 27.11. Written against commit `deb3a00`. Research only: no game, server or launcher was
started for this document, and no build other than 1.10 was available to look at.

**Grades.** CONFIRMED: read in Nova's own code, in the 1.10 program, or seen in a real run already recorded in this
repository. STRONGLY_SUPPORTED: stated by a project that ran the build, or by two independent sources. INFERRED: fits
the evidence, nobody showed it. UNKNOWN: not known, with the way to find out.

A public project saying "supported" is that project's claim. None of them was tested here.

---

## 0. The short version

1. **Hosting, not the server, is what will stop most versions.** The backend gaps are small and nearly all can be built
   and tested here. Which versions can hold a match depends on the match-server DLL.
2. **The launcher promises matches it cannot hold.** 2.5, 3.0 to 3.3 and 19.40 will crash the host on its first network
   tick (section 5.1). `can_host` should be false for them today.
3. **The party change is at 8.30, not about 15.00** as 02 inferred. Nova's "use the old party system" setting is
   expected to carry solo and party play up to 14.50. After that a real party service is needed.
4. **Game mode discovery is missing completely.** An unknown POST gets an empty 204, so on later builds the mode list
   would be empty and nobody could press Play.
5. **The packed game program checks its own code.** Another project reports that changing code too early crashes 3.5 and
   later, and that `-nullrhi` crashes servers from 10.00. Both affect how Nova starts unplayed versions (sections 4, 6).
6. **Chapter 4 has one realistic public match server: Erbium.** It changed licence to GPL-3.0 on 2026-08-16. The last
   BSD-3 commit is `726218df3`.
7. **Not every version can be had.** The Core project says nobody has a copy of 3.4, 4.3 or 12.20.

---

## 1. Server-side gaps, in the order they would stop a player

The chain is: redirect, sign-in, settings, profiles, chat, party, lobby, choosing a mode, queue, session, join.
"Stops" means the player cannot get further. "Wrong" means it works but shows the wrong thing. Rows 1 to 7 follow the
chain; rows 8 to 13 stop nobody and are sorted by how much a player notices.

### 1.1 The list

| # | Step in the chain | Versions | What Nova does now | Effect | Grade |
|---|---|---|---|---|---|
| 1 | Chat transport | 1.11 to 6.x | TCP below 3.x, WebSocket from 3.x (`version/settings.ts`, `chat.xmpp.tcp`) | No chat, friends or parties if 3.x to 6.x builds have no WebSocket. 7.40 also signs the player out when chat fails; 1.10 did not | UNKNOWN, see 3.3 |
| 2 | Party at sign-in | 8.30 to 14.50 | Forces the old system (`bUsePartySystemV2=false`) and also answers the new one with a one-person party | Solo should pass | STRONGLY_SUPPORTED |
| 3 | Party service | 14.60 to 27.11 | Stateless stubs, no notifications (`social.routes.ts:234-345`) | Solo may pass. **Parties of two or more stop** | gap CONFIRMED, 14.60 INFERRED |
| 4 | Main menu | 19.30 to 27.11 | `bForceBRMode`, `bSkipSubgameSelect` are sent | Handled, never seen on a build | INFERRED |
| 5 | Game mode discovery | about 17/18 to 27.11 | No route. POST gets 204 with no body (`index.ts`, catch-all) | **Stops**: no mode to choose | gap CONFIRMED, first version UNKNOWN |
| 6 | Session key | versions whose match server insists on encryption | `key: 'none'` (`matchmaking.routes.ts:1137`) | **Stops at join** unless the match server lets players in without a key, as it does on 1.10 | CONFIRMED on 1.10, else INFERRED |
| 7 | Content beacon | probably 20 to 27.11 | No setting sent | May **stop at join** | INFERRED |
| 8 | Season number | all but 7.x | `season_num: 7` for everybody (`athena.ts:290`) | Wrong: Battle Pass, level, season shop | CONFIRMED gap |
| 9 | Lobby background | 9.30 to 27.11 | `lobbyseason{major}` for everybody (`social.routes.ts:553`) | Wrong: plain blue backdrop | STRONGLY_SUPPORTED |
| 10 | Season events | all but 7.x and 8.x | Only `Season{n}` and `LobbySeason{n}` (`social.routes.ts:612-618`) | Wrong: limited modes and map states off | CONFIRMED gap |
| 11 | Newer profile commands | about 11 to 27.11 | Several missing (3.1) | Wrong: a click does nothing | CONFIRMED gap |
| 12 | Profile revision | 12.20 to 27.11 | Compares `rvn` only | Works, sends full profiles more often than needed | STRONGLY_SUPPORTED |
| 13 | Ranked (Habanero) | 24.40 to 27.11 | No route | Ranked unavailable | gap CONFIRMED, shape UNKNOWN |

### 1.2 By era: the first thing likely to stop a player

| Era | First likely stop on the server side | Next |
|---|---|---|
| 1.7.2 to 1.9.1 | None known. Same family as 1.10 | season number |
| 1.11 to 2.5 | None known | 2.5 has no match (hosting) |
| 3.0 to 6.31 | #1 chat transport | 3.0 to 3.3 have no match (hosting) |
| 7.00 to 8.20 | None known. Closest to 7.40 | event flags |
| 8.30 to 10.40 | #2 party at sign-in | #9 lobby background |
| 11.00 to 14.50 | #2 party at sign-in | #11 commands, #12 revisions |
| 14.60 to 18.40 | #3 party service | #5 discovery |
| 19.00 to 22.40 | #5 discovery | #7 beacon, then the client closing itself in a match (4.4) |
| 23.00 to 27.11 | #5 discovery | #6 key, #7 beacon, then hosting |

---

## 2. Work plan

Ordered. Each step is small and leaves 7.40 and 1.10 as they are. "Here" means it can be finished and tested on this
PC without the build. **No test here proves that a build accepts the answer**; it proves only that Nova sends what
the sources describe.

### 2.1 Steps that can be built and tested here

| Step | What | Files | Test without the build |
|---|---|---|---|
| 1 | **Pin what works.** Record today's answers for 7.40 and 1.10: profiles, settings, content page, timeline, session | new test beside `version/version.test.ts` | Snapshot per version. Every later step must leave both unchanged |
| 2 | **Honest hosting.** `can_host` false for 2.5, 3.0 to 3.3, 19.40 | `Launcher/src-tauri/src/fort_version.rs` | Extend `every_season_of_chapters_1_to_4_is_recognised` |
| 3 | **Discovery**: surface V1 and V2, access token, `links/lock-status`, `mnemonic` list. Solo, Duo and Squad only | new `services/discovery/`, row in `features.ts` | Route tests: valid JSON, modes match the playlists the host accepts, never an empty 204 |
| 4 | **Season number** per asking version. Set it when answering; do not save it | `mcp/profiles/athena.ts` | Same account asks as 4.5, 12.41, 7.40. The stored profile must not change |
| 5 | **Lobby background** per version (3.6) | `social.routes.ts` | Table test. 7.40 stays `lobbyseason7` |
| 6 | **Event flags** for the other seasons | `social.routes.ts`, better a new `version/seasonFlags.ts` | Table test. Flags only for the season asked |
| 7 | **Session key** of 32 random bytes in base64 for unplayed versions, one per player and session. 7.40 and 1.10 keep `none`. A second line of defence only: on 1.10 the host could not look a key up at all, so letting players in without one (5.3, point 7) matters more | `matchmaking.routes.ts` | Client and host ask for the same player and get the same key; it decodes to 32 bytes |
| 8 | **Beacon settings** for late versions through `settings.ts` | `version/settings.ts`, `features.ts` | List and download hash agree, as `settings.test.ts` already does |
| 9 | **`commandRevision`** from 12.20 | `athena.ts`, `common_core.ts`, `QueryProfile.ts` | Same revision gives no changes; a different one gives the full profile |
| 10 | **Missing profile commands** (3.1) | `mcp/mcp.routes.ts` | One request and answer per command |
| 11 | **Real party service**: stored parties, join, leave, promote, kick, invites, pings, plus chat notifications | new `services/party/` | Two pretend clients over the real XMPP server. Largest step here, wanted from 14.60 |
| 12 | **Second way to find the redirect point** (4.2), for unplayed versions, when the known pattern is not found | `Launcher/cobalt/Cobalt/` | Program with a made-up memory block. Compare the 7.40 and 1.10 code path before and after |
| 13 | **Match server: cheap fixes** (5.3) | `Project-Reboot-DLL/Project Reboot/` | Table test of version to offset. The numbers stay unproven |

Steps 1 to 5 give the most for the least work. Step 11 can wait until a build from 14.60 on is here.

### 2.2 Steps that need the build

| What | Why it cannot be known here |
|---|---|
| The curl pattern matches | The program's code is encrypted on disk. Only the running game can be scanned |
| Loading Cobalt into the running game is early enough, and not too early | Depends on the packer's timing |
| Any match at all | Offsets are right or the host crashes |
| Chat transport for 3.x to 6.x | Answered by reading text in the program, which takes seconds once it is here |
| Which requests a version makes that nobody serves | Read the `MISSING` diagnostics after the first sign-in |

### 2.3 Routine for each new build

1. Read the program's text only, without starting it: version, `bUsePartySystemV2`, `party/api`, `bEnableWebsockets`,
   `discovery/surface`, `EOSSDK`, the list of accepted arguments (6.1). See whether the folder has
   `EOSSDK-Win64-Shipping.dll`.
2. `tools/buildprobe/signin.mjs <folder> --inject`. Read the pattern report and the `MISSING` list.
3. The same with `--host`, several times: 1.10 hosted four times and crashed on the fifth.
4. `--join` with a real second copy. A stand-in player hid three faults on 1.10.
5. A person plays a match. Only then does the version go into `PLAYED`.

`signin.mjs` currently refuses a build that has no Aftermath slot, even with `--inject`. That check has to be
relaxed for older or newer folders without that library. CONFIRMED.

---

## 3. What the client needs from the server, by topic

### 3.1 Profiles

- **Revision field.** LawinServerV3 (`routes/mcp.js:64`) and Reload (`routes/mcp.js:53`) compare `commandRevision` from
  build 12.20 and `rvn` before. LawinServer V1 notes that its `rvn` comparison does not work properly from 12.20.
  Neodyme uses `rvn` alone for all versions. STRONGLY_SUPPORTED. A mismatch makes the server send the full profile,
  which is the safe side, and `athena.ts:424` already keeps the two numbers apart. This is why it is only #12.
- **`profile0`.** Existed in the December 2016 program and is absent from 7.40's (`features.ts`). Nova serves it with the
  campaign profile. LawinServer V1 (`mcp.js:2784`) uses `profile0` up to 3.4 and `campaign` from 3.5; LawinServerV3 and
  Reload use `profile0` for the banner below 3.5. STRONGLY_SUPPORTED for 3.5. Battle Royale sign-in on 1.10 passed.
- **`common_core`.** No difference was found that stops a player. INFERRED.
- **Season number.** LawinServer, Reload and Neodyme all overwrite `season_num` with the client's season on each query.
  Nova keeps 7 (`athena.ts:289-290`, and `past_seasons` at `:221`). CONFIRMED gap.
- **Commands Nova has no answer for:** `PutModularCosmeticLoadout`, `UnlockRewardNode` (19.01 on in Reload),
  `SetSeasonPassAutoClaim`, `UpdateQuestClientObjectives`, `ClaimQuestReward`, `BulkEquipBattleRoyaleCustomization`,
  `RequestRestedStateIncrease`, `SetPartyAssistQuest`, `SetItemArchivedStatusBatch`, `PurchaseMultipleCatalogEntries`.
  `CopyCosmeticLoadout` and `DeleteCosmeticLoadout` do nothing. CONFIRMED from `mcp.routes.ts`. Which build first sends
  each one is UNKNOWN; the diagnostics will show it.

### 3.2 Parties

- **8.30 is the first build whose shipped settings turn on the party service.** Source: Core-Backend
  `services/party/parties.js`, which names the function in that build and reports that without the service sign-in ended
  in "Failed To Create Party". STRONGLY_SUPPORTED. **This replaces the "about 15.00" in 02.**
- 7.40 has neither `bUsePartySystemV2` nor `party/api` in its program. 1.10 has neither. CONFIRMED.
- Nova and LawinServer send `bUsePartySystemV2=false`. LawinServerV3 states that its parties work from 3.5 to 14.50.
  So the old system is still inside the client to 14.50: STRONGLY_SUPPORTED. That it is gone from 14.60: INFERRED.
- What the client needs in a party answer, from Core's reading of 8.30: `id`, `revision`, `config`, `members`,
  `invites`, `applicants`, `meta`, `created_at`; in `config` also `invite_ttl`, `join_confirmation`, `joinability`,
  `max_size`; per member `account_id`, `connections`, `joined_at`, `meta`, `revision`, `role`. STRONGLY_SUPPORTED.
  **Nova's one-person answer has all of them** (`social.routes.ts:262-308`, CONFIRMED), so signing in alone should pass.
- Every change must also reach the members by chat, as `com.epicgames.social.party.notification.v0.*`. Reload's
  `party.js` (BSD-3) is a complete example whose design can be used.
- Later additions, from the same Core file: pings from 9.10, member disconnect 9.40, invite with `?sendPing=true`
  11.11, declining one invite 12.30. Nova lacks reading a party by id, pinger parties, joining from a ping, and decline.
  CONFIRMED gap.

### 3.3 Chat (XMPP)

- **1.10 speaks plain TCP and nothing else.** CONFIRMED (played). Its program has no `bEnableWebsockets`. CONFIRMED.
- **7.40 uses a WebSocket with Nova.** CONFIRMED (played).
- **8.30 no longer has the old TCP library.** Its replacement uses a WebSocket when the server address starts with
  `ws://` or `wss://`, and plain TCP otherwise. Source: Core's `Redirect/XmppClient.cpp` and `cloudstorage.js`.
  STRONGLY_SUPPORTED.
- Core serves plain TCP to every build it supports, 1.1 to 14.x. So **TCP is the safe choice where Nova is unsure.**
- Exact version where the WebSocket became possible, between 1.11 and 7.30: UNKNOWN. How to find out: look for
  `bEnableWebsockets` in the program's text.
- **Proposal.** Until a 3.x to 6.x build answers it, move the TCP boundary from "below 3" to "below 7". The launcher
  (`old_chat()`) and the server (`chat.xmpp.tcp`) must change together. The old library also refuses a plain password
  unless patched. Nova does that for 1.10 by a byte pattern (`oldchat.h`); Core finds the same function through the text
  `PLAIN`, which is the better way for other builds. INFERRED that it carries over.
- From 12.00 the client reads the address from `[OnlineSubsystemMcp.Xmpp Prod]`, which overrides the plain section.
  Nova already sends both (`cloudstorage.routes.ts:204-209`). CONFIRMED.

### 3.4 Settings files

- LawinServer hides the file list from 9.40 to 10.40 with a 404 (`cloudstorage.js:23`). **Do not copy that.** Core sends
  its settings to those builds and lists them as fully supported, so it is not a rule of the client, and Nova needs the
  chat address to arrive. STRONGLY_SUPPORTED.
- LawinServer also sends `bLoadDirectlyIntoLobby=false` for 17.50 to 19.30. Only matters for returning from Save the
  World. Not needed now.
- Core reports that 7.10 and later pin the address of the notification service and quit if the settings change it.
  Nova must never send a `StompServiceMcp` section to 7.10 or later. STRONGLY_SUPPORTED.
- From about 10.31 the client uploads its own settings file compressed. An older build given that file falls back to
  defaults (Core). STRONGLY_SUPPORTED. Nova keeps one file per account and season (`cloudstorage.routes.ts:51-58`,
  CONFIRMED), so only a player who switches between early and late season 10 builds can meet this. Low priority.

### 3.5 Discovery, Creative and access tokens

- Nova has none of: `*/discovery/surface/*`, `*/api/v2/discovery/surface/*`,
  `/fortnite/api/discovery/accessToken/:branch`, `/api/v1/links/lock-status/:id/check`. `/links/api/fn/mnemonic` answers
  an empty list. CONFIRMED.
- LawinServer (`structure/discovery.js`) and Neodyme serve both surface versions. 02 says V1 is in use by 18.40 and V2
  with an access token in Chapter 4. STRONGLY_SUPPORTED. First version of each: UNKNOWN. How to find out: the text
  `discovery/surface` in each program. 1.10 does not have it (CONFIRMED).
- Creative itself is out of reach for the match server. Offer only the modes the host can run.

### 3.6 Lobby: content page and timeline

| Versions | Where the client reads it | Value | Grade |
|---|---|---|---|
| up to 9.21 | not read | leave as is | STRONGLY_SUPPORTED (Core) |
| 9.30, 9.40 | `lobby.stage` | `summer` | INFERRED by Core from the date |
| 9.41 | `lobby.stage` | `worldcup` | INFERRED by Core from the date |
| 10.00 to 10.20 | `lobby.stage` | `seasonx` | STRONGLY_SUPPORTED |
| 10.30 to 10.40 | `dynamicbackgrounds`, keys `lobby` and `vault` | `seasonx` | STRONGLY_SUPPORTED |
| 11 to 20 | `dynamicbackgrounds` | `season{n}`; `winter19` on 11.31/11.40, `winter2021` on 19.01 | STRONGLY_SUPPORTED (Core, LawinServer) |
| 21 on | `dynamicbackgrounds` | `season{n}00`; `season2130` on 21.30; `rufus` on 27 | STRONGLY_SUPPORTED (LawinServer, Reload) |

An unknown name shows a plain blue backdrop and does not stop anybody (Core, 10.20). LawinServer's timeline has lists of
event flags for seasons 3 to 40 with exceptions for single versions; use it as the source for step 6.

### 3.7 Epic Online Services, ranked, matchmaking

- Nova already answers the main EOS paths (`services/eos/eos.routes.ts`: `/sdk/v1/*`, `/epic/oauth/v2/token`,
  `/auth/v1/oauth/token`, `/connect/v1/*`) and the settings turn EAS, EOS Connect and the EOS anti-cheat off. Whether
  that is enough from 20.x: UNKNOWN. The harder half is on the client (4.3).
- **Ranked.** None of the backends looked at (LawinServer, LawinServerV3, Reload, Neodyme) serves Habanero. The shape is
  UNKNOWN. Leave it until a 24.40 or later build shows its requests, then answer "not available".
- **Queue.** Nova closes the socket with code 1000 after "Play" for every version except 7.40. 1.10 needed it.
  CONFIRMED for 1.10, INFERRED for the rest.
- **Build id in the session.** `buildUniqueId` has to be the client's own network number. Core and Neodyme take it from
  the first field of the client's `bucketId`: a network number before 5.x, the changelist after. STRONGLY_SUPPORTED.
  Nova does the same (`matchmaking.routes.ts:1073`) but keeps it in memory. After a server restart, a player already in
  the queue gets `0` and refuses the match, except on 1.10, which has a fixed value (`:999`). CONFIRMED. The free Render
  server sleeps when idle, so this can happen. Cheap fix: use the changelist from the client's own request from 5.x on.
- **Extra session fields** that Neodyme sends and Nova does not: `MATCHMAKINGPOOL_s`, `HOTFIXVERSION_i`, `LINKID_s`,
  `LINKTYPE_s`. Whether a client insists on them: UNKNOWN.
- **Beacon.** Neodyme sends `FortMatchmakingV2.EnableContentBeacon=0`,
  `FortMatchmakingV2.ContentBeaconFailureCancelsMatchmaking=0`, `Fort.ShutdownWhenContentBeaconFails=0` and
  `SupervisedSettings.UseEOSIntegration=false`. First version that needs them: UNKNOWN. 1.10 has no content beacon in
  its program (CONFIRMED).

---

## 4. Redirecting the game's traffic

### 4.1 Does Cobalt's curl hook cover the range?

- Cobalt finds one required function by a byte pattern labelled 7.40, and a second by three patterns, two of them marked
  only "later builds" and "28.00" (`signatures.h`). It works on 7.40 and 1.10. CONFIRMED. On any other build: UNKNOWN.
- It cannot be checked on disk. In 1.10's program the code section has an entropy of 7.99, which means encrypted, while
  its text section is readable. CONFIRMED.

### 4.2 The addition to make

**Done 2026-12-26** (`Launcher/cobalt/Cobalt/seturl.h`) with the first two sentences, and proven on 1.10 with the pattern switched
off. On 1.10 `ProcessRequest` is entry 15 and `SetURL` entry 10 (CONFIRMED). The EOS library (4.3) is not covered yet.

Leave the current hook as the first attempt and untouched for 7.40 and 1.10. For unplayed versions, when the pattern is
not found, use the method of Tellurium, Sinum and Core: find a known sentence, find the function that uses it, find the
table that holds that function, and swap the table entry.

| Sentence to look for | Where it was seen |
|---|---|
| `Could not set libcurl options for easy handle...` | 1.10 (CONFIRMED here); Core up to 12.41 |
| `...attempted to set url on a request that is inflight` | Core, from 12.50, where the first sentence moved |
| `%p: request (easy handle:%p) has been added to threaded queue...` | 1.10 (CONFIRMED here); Tellurium |
| `STAT_FCurlHttpRequest_ProcessRequest` | Tellurium, late builds. Not in 1.10 (CONFIRMED) |

In that table `SetURL` is entry 10; `ProcessRequest` is entry 17 from 7.00 (Core). STRONGLY_SUPPORTED.

**Why a table entry and not the code.** Core reports that from 1.9.1 the program is packed and checks its own code once
at the end of loading, and from 3.5 again on the first frames of the menu; changed code at that moment hangs or crashes
the game, changed tables do not. STRONGLY_SUPPORTED, but **Nova's 7.40 hook changes code early and works**, so the rule
is not as strict as described, at least on 7.40. Treat it as the first suspect when an unplayed version hangs or dies
just before the menu.

### 4.3 The EOS library

- From about season 22, some requests leave through `EOSSDK-Win64-Shipping.dll`, which has its own copy of curl. Cobalt's
  own readme gives EOS as the reason it stops working, "S22 or something". Tellurium and Sinum both hook that DLL.
  STRONGLY_SUPPORTED that it is needed. First version: UNKNOWN. How to find out: is the file in the build's folder.
- `InitializeEOSCurlHook()` in Cobalt is empty. CONFIRMED. The same sentence search works inside that DLL; Sinum uses
  `ProcessRequest failed. URL '%s' is not using a whitelisted domain. %p`.
- Do this only when the DLL is loaded, and never for 7.40 and 1.10.

### 4.4 The client closing itself

- Sinum notes that clients from season 22 ask to exit on entering a map without a real server, and that season 16 and
  later need another exit call suppressed. It has patterns for 22.30, 23.50 and 24.40. STRONGLY_SUPPORTED.
- Core removes a "found active cheat" notice that exists from 2.2 on. Nova has never seen it on 7.40. Known risk only.
- Cobalt's exit hook installs only when its 26.00+ pattern is found. So **seasons 16 to 25 have no protection**.
  CONFIRMED gap.

---

## 5. Hosting

### 5.1 What Nova's match server supports, judged from its own code

`patterns.h` has pattern sets for engines 4.16 to 4.27, 5.0, and seasons 20, 21, 22 and 22.4. Nothing from season 23.
Its original readme claims seasons 5 to 12 as the main range, 3 and 4 lightly tested, 13 to 18 with a broken storm.

| Versions | Judgement | Why |
|---|---|---|
| 1.10 | **Works** | Played. CONFIRMED |
| 1.7.2 to 1.9.1 | Possible | 4.16 set present, with gaps. INFERRED |
| 1.11 to 2.4.2 | Likely | Same engine as 1.10. INFERRED |
| **2.5** | **Crashes** | Uses offset `0x2C8`; Erbium has `0x328`. No replication patterns for engine 4.20. STRONGLY_SUPPORTED |
| **3.0 to 3.3** | **Crashes** | No offset at all: the pointer is null and is used on the next line. CONFIRMED |
| 3.5 to 4.5 | Likely | INFERRED |
| 5.00 to 10.40 | Best range | 7.40 played. 8.30 and 8.40 are disputed, see 5.2 |
| 11.00 to 11.50 | Likely, except 11.10 | See 5.2 |
| 12.00 to 12.61 | Likely | Especially 12.41, which has its own addresses in `dllmain.cpp` |
| 13.00 to 18.40 | Match opens, storm broken | From its readme |
| 19.00 to 19.30 | Possible | Disputed index, see 5.2 |
| **19.40** | **Crashes** | Same null pointer as 3.0 to 3.3. CONFIRMED |
| 20.00 to 22.40 | Partial | No building edits, no floor loot. Offsets for 20 differ from Erbium's (`0x3D8` against `0x3E0`) |
| 23.00 to 27.11 | **None** | No code. CONFIRMED |

The null pointer: `server.cpp:814` and `patterns.h:688` pick hand-written replication for "up to 3.3 or from 19.40".
`GetReplicationFrame()` (`replication.cpp:154-167`) knows only seasons 1, 2, 20, 21 and 22 and returns `nullptr`
otherwise. `ServerReplicateActors()` increments through it at `:171`. This is read from the code, not seen in a run.

### 5.2 Table positions where the sources disagree

| Version | Nova | Reboot 3.0 | Erbium |
|---|---|---|---|
| 8.30 | 0x57 | 0x57 | 0x56 |
| 8.40 | 0x56 | 0x56 | 0x57 |
| **11.10** | **0x5A** | 0x57 | 0x57 |
| 19.20, 19.30 | 0x66 | 0x66 | 0x65 |

11.10 is probably wrong in Nova: two sources against one. The others are open. How to settle one: read the table in the
running host and see which entry refers to the replication text, instead of trusting a number.

### 5.3 Cheap fixes in the current DLL

1. Refuse to host with a clear message when `GetReplicationFrame()` has no answer, instead of crashing.
2. Offsets for 2.5 to 3.3. From Erbium: frame counter `0x328` (2.5 to 3.1), `0x330` (3.2, 3.3); object list `0x4F0`
   (2.5, 3.0), `0x4F8` (3.1), `0x500` (3.2), `0x508` (3.3). The patterns for engine 4.20 are missing too.
3. 11.10 to `0x57`.
4. `patterns.h:713` finds Cobalt by the file name `GFSDK_Aftermath_Lib.x64.dll`. In unplayed versions Cobalt is loaded
   under its own name, so this finds nothing. CONFIRMED.
5. `calendar.cpp:74` and `:97` compare with `17.40f` and `17.30f`, which are never equal to the stored number, so those
   branches never run.
6. `dllmain.cpp:658` labels every report as 7.40.
7. Letting players in without a key (`letin.h`) looks for `EnableEncryptionWithKeyServer`. The engine later has
   `EnableEncryptionServer` (in the 4.26 documentation). Look for both. The exact later sentence is UNKNOWN.
8. `dllmain.cpp` tries two patterns to skip the encryption check; Erbium has seven.

### 5.4 Chapter 4 options

| Option | Covers | Licence | State |
|---|---|---|---|
| **[Erbium](https://github.com/plooshi/Erbium)** | says 3.4 to 19.40 full; 1.7.2 to 3.3 and 20 to 30 partial | BSD-3 up to `726218df3` (2026-08-15), GPL-3.0 after | Active. The only one with real 23 to 27 code |
| [Velora](https://github.com/Jeremy1926/Velora) | 1.7.2 to 11.50, 12.61, 13.00 to 15.50, 22.30, 22.40, 28 to 32 | MIT | Very active, two months old. **Lists Chapter 4 as to do** |
| [CoreV2](https://github.com/PongooDev/CoreV2) | 1.1 to 14.00 and 14.20 | GPL-3.0 | Very active. No Chapter 3 or 4 |
| [Project Reboot 3.0](https://github.com/Milxnor/Project-Reboot-3.0) | seasons 3 to 15 | BSD-3 | Not for Chapter 4 |
| 24.20 single-version servers | 24.20 | none stated, so no permission to use | Reference only |

**Recommendation.** Add Erbium at `726218df3` as a second DLL for 23.00 to 27.11, and keep Nova's own for everything it
hosts today. Later, compare the two on 2.5 to 3.3, 19.40 and 20 to 22. For 1.x to 15.x gaps, Velora's MIT code is the
safest to borrow from; whether it contains code from GPL projects was not checked. Taking anything from Erbium after
that commit, or from Core, would put Nova's DLL under GPL-3.0. That is the user's decision.

**What Erbium already has for Chapter 4** (local copy): encryption off, the new "Iris" replication from engine 5.3, the
new match-phase logic from 25.20, and maps: `Asteria_Terrain` for 23 to 26 and **`Athena_Terrain` for 27**. 02 says
Asteria for all of Chapter 4; that is wrong for 27.x. STRONGLY_SUPPORTED.

**What is missing.** Everything that ties a host to Nova: reporting to the backend, heartbeat, port and mode from the
launcher, the hidden start, diagnostics, ending with the match, the player's locker, the join secret. That is the bulk
of the work, and it can be written and compiled here. Its issue list also shows trouble on single builds (22.40 does not
work, a missing map on 27.11, no matchmaking on 23.20). Expect to pick good builds, not to get all of them.

---

## 6. Launch arguments, anti-cheat stand-ins, Caldera

### 6.1 Arguments

- **1.10 carries a list of the arguments it accepts**, 314 characters at file offset `0x3472190`. It has `-AUTH_*`,
  `-epicapp`, `-epicenv`, `-epicportal`, `-skippatchcheck`, `-nobe`, `-http` and others, but not `-nullrhi`, `-nosound`,
  `-UserDir`, `-stdout`, `-fromfl` or `-fltoken`. CONFIRMED that the list exists. That this is why 1.10 ignores
  `-nullrhi`: INFERRED, and it fits. **Read this list from every new build before starting it.**
- **From 10.00, `-nullrhi` may crash the host.** Core found that one of the packer's checks never runs without drawing
  and that a guard then corrupts the game's memory manager. STRONGLY_SUPPORTED, seen by one project. Nova passes
  `-nullrhi` to every host (`SERVER_ARGS`) and already has the hidden desktop. So: for unplayed versions from 10.00,
  leave `-nullrhi` out on the second try, and compare.
- `untested_args` (`carter.rs:863`) matches what Reboot Launcher sends to every version. Reasonable for all eras. Shipped
  versions differ in detail (7.30 and 7.40 were `-noeac -fromfl=be`, 8.51 on `-nobe -fromfl=eac`), and 7.40 is known to
  accept the other pair.

### 6.2 Anti-cheat stand-ins

| Versions | Programs in the folder | Do |
|---|---|---|
| 1.7.2 to about 8.50 | `_BE.exe`, sometimes `_EAC.exe` | Start `_EAC.exe` paused if present. 1.10 has only BattlEye's and does not need one |
| about 8.51 to 22 | `_EAC.exe` | Start it paused |
| 23 to 27 | `_EAC_EOS.exe` | Start it paused |

Nova already does this and skips what is absent. CONFIRMED in `carter.rs`. The version limits are INFERRED. 02 reports
that the anti-cheat becomes unavoidable from 30.10, outside this range.

### 6.3 The Caldera token

- **Nova already builds one for the player's own account** (`carter.rs:852`): account id, time, anti-cheat name, and an
  empty signature. This is the right choice. Do not use a published token: it names somebody else's account.
- **Does the client check the signature? Very probably not.** Reload's CalderaService signs with a secret made up at each
  start, which no client can know, and says it was tested on 27.11. Reboot Launcher sends one fixed token to all
  versions. STRONGLY_SUPPORTED. Whether an all-zero signature is accepted like a random one: INFERRED.
- Whether the client compares the account id inside with the one signing in: UNKNOWN. Using the own id avoids it.
- Reload's list has a `calderaGuid` per version (19.00 to 28.01). Nova sends zeros. Using the listed value costs nothing
  and removes one possible difference. First version that wants the token: about 19.00, INFERRED.

---

## 7. Which builds to get, and in which order

Each one proves something none before it could. Eight builds. Versions between them are then "expected", not "played".

| Order | Build | Engine | What it proves |
|---|---|---|---|
| 1 | **8.51** | 4.23 | Loading Cobalt into the running game, the code check, first party-service build with the old system forced. Close to 7.40, so a failure is easy to place |
| 2 | **4.5** | 4.20 | Chat between 1.10 and 7.40, the older map, the program's code check from 3.5 on |
| 3 | **12.41** | 4.25 | Chapter 2 map, new profile revision, newer lobby page. Best supported build in every public project |
| 4 | **17.30** or 18.40 | 4.26 | Real parties, discovery, the late replication graph, the storm fault |
| 5 | **19.10** | 5.0 | Engine 5, Caldera token, forced Battle Royale menu, Chapter 3 map |
| 6 | **22.30** | 5.0 | EOS library, the client closing itself, hand-written replication on a new build. Not 22.40: reported broken |
| 7 | **24.20** | 5.1 | Chapter 4 with the second match server. The build with the most public work |
| 8 | **27.11** | 5.4 | Iris replication, new match phases, the last map. The hardest |

Optional ninth: **3.3**, only after the offsets of 5.3 are in, for hand-written replication on an old engine. 1.7.2 or
1.8 adds little to 1.10.

If only three can be had: 8.51, 12.41, 19.10.

---

## 8. What may never work

- **Versions nobody has.** Core names 3.4, 4.3 and 12.20.
- **All of 23.00 to 27.11.** Some builds, probably; every one, no. Each has its own offsets and one or two people working
  on them.
- **Creative, ranked, Save the World and live events** outside 7.40.
- **Parties before 3.5.** LawinServerV3 starts at 3.5. Older ones live in chat rooms alone and nobody has tried on Nova.
- **A complete match on 13 to 22** with the present DLL: the storm (13 to 18), floor loot and editing (19.40 on).

### Open questions, and how each is answered

| Question | How |
|---|---|
| First build with WebSocket chat | Text `bEnableWebsockets` in the program |
| Last build with the old party system | Sign in on 14.60 or later with it forced; see whether `/party/api` is called |
| First build with discovery | Text `discovery/surface` |
| First build using the EOS library | Is the DLL in the folder |
| Is `none` accepted as a key | Join log of the first encrypted build |
| When the content beacon is needed | Join log from 20.x on |
| Ranked request shapes | `MISSING` diagnostics on 24.40 or later |

---

## 9. Version groups at a glance

Engine versions from the public release table, taken from game logs (STRONGLY_SUPPORTED).

| Group | Engine | Map | Party | Revision | Host |
|---|---|---|---|---|---|
| 1.7.2 to 1.9.1 | 4.16 | Athena | chat rooms | `rvn` | Nova, untried |
| 1.10 to 2.4.2 | 4.19 | Athena | chat rooms | `rvn` | Nova, 1.10 played |
| 2.5 to 3.3 | 4.20 | Athena | chat rooms | `rvn` | crashes |
| 3.5 to 4.5 | 4.20 | Athena | old | `rvn` | Nova |
| 5.00 to 6.31 | 4.21 | Athena | old | `rvn` | Nova |
| 7.00 to 8.20 | 4.22 | Athena | old | `rvn` | Nova, 7.40 played |
| 8.30 to 10.40 | 4.23 | Athena | service, old one forced | `rvn` | Nova |
| 11.00 to 11.50 | 4.24, all of it | Apollo | service, old one forced | `rvn` | Nova |
| 12.00 to 12.61 | 4.25 | Apollo | service, old one forced | `commandRevision` from 12.20 | Nova |
| 13.00 to 14.50 | 4.26 | Apollo | service, old one forced | `commandRevision` | Nova, storm broken |
| 14.60 to 18.40 | 4.26 | Apollo | service | `commandRevision` | Nova, storm broken |
| 19.00 to 19.30 | 5.0 | Artemis | service | `commandRevision` | Nova, untried |
| 19.40 | 5.0 | Artemis | service | `commandRevision` | crashes |
| 20.00 to 22.40 | 5.0 | Artemis | service | `commandRevision` | Nova, partial |
| 23.00 to 26.30 | 5.1 and later | Asteria | service | `commandRevision` | Erbium only |
| 27.00 to 27.11 | 5.4 | Athena | service | `commandRevision` | Erbium only |

---

## 10. Corrections to 02-multi-season.md

| 02 says | Now |
|---|---|
| Party service from about 15.00 (INFERRED) | Shipped on from 8.30; the old one can be forced to 14.50 |
| 11.00 to 12.10 on engine 4.24/4.25 | All of 11.x is 4.24, 12.x is 4.25 |
| Chapter 4 uses `Asteria_Terrain` | Only 23 to 26. 27.x uses `Athena_Terrain` |
| Erbium under one licence | BSD-3 to 2026-08-15, GPL-3.0 since |

---

## 11. Sources

**Nova** at `deb3a00`: files and lines as given above. **1.10 program**: text search and section entropy, read only.

**Local copies** in `C:\Users\Admin\Documents\backends\_extracted`: LawinServer, LawinServerV3, Reload, Erbium
(2026-07-19, BSD-3), Cobalt.

**Public**
- Erbium: https://github.com/plooshi/Erbium
- CoreV2: https://github.com/PongooDev/CoreV2 and Core-Backend: https://github.com/PongooDev/Core-Backend (both GPL-3.0;
  **facts were taken from its comments, no code**, and code must not be copied into Nova without accepting the GPL)
- Velora: https://github.com/Jeremy1926/Velora (MIT)
- Tellurium: https://github.com/plooshi/Tellurium (BSD-3)
- Sinum: https://github.com/projectnovafn/Sinum. An unrelated group that also uses the name "Project Nova"
- Cobalt: https://github.com/Milxnor/Cobalt (BSD-3)
- Neodyme: https://github.com/Aorux01/Neodyme (MIT)
- Reboot Launcher: https://github.com/Auties00/Reboot-Launcher (no licence stated: reference only)
- Release table: https://github.com/polynite/fn-releases
- Engine documentation, 4.26: https://docs.unrealengine.com/4.26/en-US/API/Runtime/Engine/Engine/UNetConnection/EnableEncryptionServer/index.html

Momentum's original backend was not found as a public repository; only forks and SDKs turned up, so it was not compared.

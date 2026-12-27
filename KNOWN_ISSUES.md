# KNOWN_ISSUES

Living register. Grades are evidence grades, not confidence-in-severity.
Sources: `AUDIT_REPORT.md` (2026-08-15, adversarially verified), the 2026-08-31 pass, and the
2026-09-05 corpus cross-reference.

**How to read this:** an entry marked CONFIRMED has a positive signal behind it, taken with a control
in the same run. An entry marked PLAUSIBLE was reported by a reviewer but never independently
reproduced — 5 of 8 claimed P1s in the 2026-08-15 audit did **not** survive scrutiny, so treat
anything unverified as a lead.

**Run the doctor first** (since 2026-11-08): `node doctor/nova-doctor.mjs` reads every log, crash
report, build and installed copy, and recognises the failures recorded here automatically — its
signature catalog (`doctor/rules/signatures.mjs`) cites the entry each rule comes from. See
[doctor/README.md](doctor/README.md) and, for what it cannot see, [doctor/COVERAGE.md](doctor/COVERAGE.md).

---

## Open — P1

### `frozen-after-joining-1.10` · CONFIRMED · **FIXED 2026-12-27 (2.2.1)**, proven with two real 1.10 games
After joining, nothing changed any more: the bus stayed locked, and the timer, health and items stood still.
**Cause.** The match server raised its "something changed" counter at NetDriver+0x288. 1.10 and 1.11 keep it at +0x2C8.
**Fix.** `replication.cpp`, `GetReplicationFrame`. **Trap.** Earlier tests looked only from the server's side and missed it.
The test build now says what the player's own game knows (`[See]` lines: phase, bus lock, health, storm).

### `match-ends-when-a-player-leaves-1.10` · CONFIRMED · **FIXED 2026-12-27 (2.2.1)**
The match server crashed when somebody left: it called a game function that 1.10 does not have (`OnRep_PlayersLeft`).
**Fix.** `UObject::ProcessEvent` skips a missing function and says so once in the log.

### `health-440-shield-172-on-1.10` · CONFIRMED · **FIXED 2026-12-27 (2.2.1)**
About a second after spawning, 1.10 gives a player its Save the World numbers, in the lobby and again after the bus.
**Fix.** `health.h` watches a new pawn for 10 s and puts back 100 health and 0 of 100 shield. Only below version 2.

### `invalidparams-joining-1.10` · CONFIRMED · **FIXED 2026-12-25 (2.1.1)**, proven with two real 1.10 games on one PC
Pressing Play found the match, then the game showed *"A PROBLEM OCCURRED: InvalidParams"*.

**Cause.** 1.10's match server looks up an encryption key for the player in its online session. Nova's match server has
no such session, so the answer was "invalid parameters" and it hung up. 7.40 never asks.
**Fix.** `letin.h` answers that a missing key is fine and leaves encryption off. Match traffic goes over Tailscale,
which encrypts it. Not installed on 7.40.

### `getplayername-crashes-the-match-1.10` · CONFIRMED · **FIXED 2026-12-25 (2.1.1)**
The match server crashed the moment a player was ready (0xC0000005, `FString::ToString` ← `Helper::GetPlayerName`). It
read the join address at 7.40's position in the connection. Reading `PlayerNamePrivate` instead gave a scrambled name
("probe" came out as `krl\d`), so the locker lookup found nobody and the player got a random skin.
**Fix.** Below 7.40 the game itself is asked, through `PlayerState.GetPlayerName`. 7.40 is unchanged.
**Proof.** `[Locker] loadout for probe` and the player's own character and pickaxe applied.

### `teleported-back-on-1.10` · CONFIRMED · **FIXED 2026-12-26 (2.2.0)**
Walking on 1.10 kept putting the player back. The match server managed 21 to 27 updates a second, so it judged moves late.

**Cause.** Nova's own replication (up to 3.3) went through all 43,000 world objects for every player on every update. And
the graphics driver prepares work on threads at Windows' lowest priority: with the processor busy they got no turn, and
the server waited for them, once for good.
**Fix.** `sending.h` goes through an eighth of the world per update and holds back a section's objects until the player's
game has loaded it; `keep_up.rs` puts the game a step above ordinary programs and lifts its starved threads.
**Measured** with two real 1.10 games: about 60 updates a second, 0 to 1 corrections per 10 s (was 13 to 29). With all 16 threads
busy: 59 to 60 and none, in one run.

### `chat-never-connects-on-1.10` · CONFIRMED · **FIXED 2026-12-26 (2.2.0)**
No friends, whispers or party invites in game.

**Cause, in three parts.** 1.10 talks chat over plain TCP (libjingle), Nova only over WebSocket. Its sign-in method is only
allowed on an encrypted line, with no setting for that ("XMPP log-in credentials not valid (6)"). And it numbers its
requests itself, while Nova's server only recognised the bind request by a fixed name.
**Fix.** `nova-proxy/old-chat.js` bridges 127.0.0.1:3553 to the server's chat; `oldchat.h` in Cobalt tells the game that line is
encrypted (it ends on the same PC; from there on it is TLS); `xmpp.server.ts` answers a bind by what it is.
**Trap.** Changing one byte of that function made 1.10 close itself a few seconds after it started. The entry in the
class's function table can be changed without that.
**Proof.** The real game signs in, sends its presence and sets up its party. Two players chatting has not been tried.

### `no-chat-when-cobalt-is-loaded-late` · CONFIRMED · **FIXED 2026-12-26 (2.2.1)**
Untested versions get Cobalt loaded into the running game. It looked for the chat sign-in once, while the game was still
unpacking its code, and did not find it: no chat on any version before Season 7 except 1.10. It now keeps looking for 10 s
(`oldchat.h`). Proven with 1.10 started that way (`signin.mjs --inject`).

### `a-request-slips-past-the-redirect` · seen ONCE · **CLOSED on 1.10 2026-12-26 (2.2.1)**, still open on 7.40 · *cause PLAUSIBLE*
In one of about ten 1.10 runs the host stopped at sign-in: a single request (`DefaultRuntimeOptions.ini`) went to Epic
instead of Nova and came back `invalid_token`. A player or host it happens to has to start the game again.
**Likely cause.** On this build Cobalt catches `curl_easy_setopt` with a breakpoint that it takes away for one instruction and
puts back (*"VEH with deferred re-arm"*). A second thread calling in that moment is not caught. Not proven.
**Fix.** `seturl.h` in Cobalt changes the address where the game's own request class is given it, before curl sees it. That has no
moment without protection. It is found from a sentence the class logs, not from a byte pattern, so it is also how untested
versions are redirected. Seen working alone and together with the curl hook in the real 1.10 (27 of 27 requests each time).
Not switched on for 7.40: there is none on the dev PC to try it with.

### `hand-written-replication-leaks` · CONFIRMED · **FIXED 2026-12-25 (2.1.1)** · *up to 3.3 and from 19.40, not 7.40*
Every tick made a new object for every actor in the world and freed none of them, and searched every channel for each
actor of each player. The list is now reused, and the channels are looked up in a map built once per player per tick.

### `everyone-left-server-waits-forever` · CONFIRMED BY TEST · **FIXED 2026-12-25 (server)**
A match whose players had all gone back to the menu kept its place as the open match, so the next player queued for a
match that could no longer take them. The host is now told to start a fresh one (`everyone-left.test.ts`).

### `host-starts-the-match-in-the-menu` · CONFIRMED · **FIXED 2026-12-25 (2.1.0)**, proven on 1.10, not run on 7.40
Now and then the match server crashed a second after it loaded, before its lobby opened.

**Cause.** `SwitchLevel` only orders the travel; it happens on the next frame. The hooks go in right after it, among
them `GameMode.ReadyToStartMatch`. The menu has a game mode that asks the same thing, so if it asked first, our hook
ran the match start on the menu's world and `Server::Listen()` read through a bad pointer.

**Evidence.** One of five hosting runs on 1.10. `cobalt.log` has *"Failed to find property 'GamePhase'"* just before
*"Setting playlist"*, the game's log has no `LoadMap` for the island, and the crash stack is
`ProcessEventDetour → ReadyToStartMatch → Listen`. The code is the same for 7.40, so it can happen there too.

**Fix.** The hook leaves any game mode that is not a `FortGameModeAthena` alone (`processevent.cpp`).
**Proof.** Built with `NOVA_FORCE_MENU_RACE`, which holds the gap open for 3 s so the menu always asks first: the hook
waited, the island loaded, the match opened and a player was sent to it.

### `processevent-signature-misses-on-7.40` · CONFIRMED · **FIXED — VERIFIED IN PLAY 2026-09-19 (1.8.9)** · *was: hosting is down on 7.40*
Hosting aborts before the lobby opens, with a message box: *"Unable to find ProcessEventAddress
aborting.."*. The gameserver starts, Cobalt initialises inside it, Reboot is injected — and then the
process stops there. The client is unaffected; this is the host path only.

**The evidence.** From a played session, 2026-09-18:

| Signal | Value |
|---|---|
| `Base Address` | `0x7ff778270000` |
| `ProcessEventAddress` | `0xffff800887d90000` |
| `Fortnite_Version` | `7.4` (detected correctly) |
| every other pattern | resolved — `InitHost 0x4655e0`, `TickFlush 0x29fc860`, 23 more |

`patterns.h` prints `Address - Base`, and `0 - 0x7ff778270000` is exactly `0xffff800887d90000`, so
the address is **zero**: `Memory::FindPattern(ProcessEventPattern)` found nothing. Version detection
is fine, the 4.22 block ran, and precisely one signature fails to land.

**The function is there.** Cobalt, in the same process, resolves it without trouble and logs
`[UE4] ProcessEvent=ok StaticFindObject=ok Objects=ok`. It uses Memcury rather than this signature.

**Not a regression.** Suspicion first fell on the 1.8.7 Reboot rebuild. It is not that:
the DLL extracted from the published v1.8.1 installer and a build from reverted source carry
**byte-identical ProcessEvent signatures** (all five variants), and the two binaries differ by 32
bytes out of 801,792 — the PE timestamp, checksum and debug GUID. 1.8.1 aborts the same way. This
has been broken for as long as the signature has been wrong; it surfaces only when someone hosts.

**Static verification is not available.** The shipping exe's code is packed on disk and only decrypts
in memory: a byte scan of the file fails to find even the patterns that demonstrably resolve at
runtime, so a candidate signature cannot be checked without launching the game.

**Attempted, then reverted deliberately.** Reboot resolves ProcessEvent from one signature and
aborts if it misses, despite already shipping four others for neighbouring engine versions that are
never tried. A fallback chain through them builds clean and cannot do worse than aborting — but an
unverified signature that lands on the *wrong* function is worse than a clean abort, so it was kept
out of 1.8.8. It is preserved and is a two-line reinstatement.

**The fix that does not guess:** port Cobalt's Memcury-based resolution, which is already proven on
this exact build, rather than adding another hand-written signature.
---

**RESOLVED 2026-09-18 — and two claims above were wrong.** Re-examined with the full cobalt.log,
which records every attempt rather than the one that was in front of us:

| time | result |
|---|---|
| 21:42:55 | miss (`0xffff800887d90000`, i.e. 0) |
| 21:52:30 | miss |
| 22:01:02 | **resolved `0x38e340`** |
| 22:01:53 | **resolved `0x38e340`** |
| 22:02:45 | **resolved `0x38e340`** |
| 22:14:29 | miss |
| 22:34:54 | miss |

So it is **intermittent, not permanently broken** — same machine, same game build, same base
address `0x7ff778270000`. "This has been broken for as long as the signature has been wrong" was
wrong: the signature resolves, just not reliably.

The second wrong claim was that Cobalt "uses Memcury rather than this signature". It does not.
`ue4.cpp`'s `kProcessEvent` is character-for-character the pattern `patterns.h` sets in the
`Engine_Version == 422` block, and Cobalt's `FindPattern` is a port of Reboot's `Memory::FindPattern`
— same base, same `SizeOfImage` range, same wildcard handling. Both copies of the Reboot source
were also confirmed byte-identical apart from line endings. **Nothing about the pattern or the
scanner differs.** Two suspects were raised and killed by the log rather than by argument:

- *Cobalt's MinHook detour rewrites ProcessEvent's opening bytes, so the scan can no longer match.*
  Plausible, and false: the processes that started at 22:00:19, 22:01:11 and 22:02:02 each logged
  `game-thread hook installed` ~21 s in and **then** resolved the pattern ~19 s later. A destroyed
  pattern would have failed every time.
- *The 1.8.7 → 1.8.8 Reboot rebuild caused it.* Also false — misses bracket the successes on both
  sides, and `patterns.h` has never been modified in this repo's history.

**The fix, which needs none of that settled.** Cobalt resolves this address in *every* logged
session and then proves it by making thousands of calls through it — every `GetName`, every
`SpawnObject`, the whole bumper — long before Reboot is injected. So Cobalt publishes it
(`NovaGetProcessEventAddress`, exported; captured at Init, before its own detour is installed) and
Reboot prefers it whenever its own scan returns nothing. The scan is kept as the first attempt, so
behaviour is unchanged whenever it works.

Reboot **range-checks the published address against its own module** before using it. That was the
stated reason a guessed signature was never added — an address that lands on the wrong function is
worse than a clean abort — and it still applies to a value handed over by another DLL.

If Cobalt is absent the behaviour is exactly as before, so nothing depends on load order.

**Proof to look for** in cobalt.log when hosting: `ProcessEvent: our scan found nothing; using
Cobalt's 0x38e340` — and no message box. A session where the scan works logs nothing new.

**Confirmed in play 2026-09-19.** The handoff fired and hosting completed end to end:

```
ProcessEvent: our scan found nothing; using Cobalt's 0x1b4b0d0
ProcessEventAddress: 0x1b4b0d0          <- every other pattern resolved on its own
Listening on port: 7777 / Players may join now! / Ready to start match!
[HostRunner] Gameserver is READY — now joinable
```

Note the address differs from the 0x38e340 in the earlier session: the scan is not merely flaky, the
function moves between runs, which is consistent with the packed executable decrypting into different
layouts. That is another reason a hand-written signature was the wrong fix and asking the process
what it found was the right one.


### `gameserver-register-unauthenticated` · CONFIRMED · accepted open · **step one live 2026-11-08**
`matchmaking.routes.ts:953,1001` gate registration on
`if (Config.REGISTER_SECRET && b.secret !== Config.REGISTER_SECRET)`, and `config.ts:110` defaults
the secret to `''` — **an empty secret skips the gate entirely.** Confirmed absent from the live
coordinator's `.env` and `/proc/<pid>/environ`. `/nova/api/gameserver/register` sets the address every
player is routed to.

**Why it is still open:** no available fix fails safe. Making the gate fail closed breaks hosting on
every launcher in the field until each one is updated to send the secret. That is a deployment
decision, not a code decision.

**The clean fix, when a release is being cut anyway:** have the coordinator serve
`NOVA_REGISTER_SECRET` to authenticated launchers the same way it already mints Tailscale keys
(`/nova/api/tailnet-authkey`), *then* flip the gate.

**Re-checked 2026-09-05 and the assessment stands.** `host.rs:147` `p2p_register_host` sends no
credential at all — no bearer token, no secret — and it is live, called from `useLauncher.ts:120`.
So there is nothing already in the request to authenticate against, and closing the gate really does
break every launcher in the field. The prerequisite is a launcher release, not a backend change.

**2026-09-06 — STEP ONE IS DONE. The gate is still open, deliberately.**

The plan above said the clean fix was to have the coordinator serve the secret to authenticated
launchers, *then* flip the gate. The first half now exists end to end:

| piece | where |
|---|---|
| `GET /nova/api/register-secret`, behind `requireAuth` | `matchmaking.routes.ts` |
| launcher fetches it with the player's bearer token | `host.rs` `p2p_fetch_register_secret` |
| launcher passes it into the agent's environment at spawn | `main.rs` `start_backend` → `NOVA_REGISTER_SECRET` |
| agent sends it when registering | `hostRunner.ts` — **unchanged**, it always did |

That last row is why this was small: `hostRunner.ts` has always sent
`secret: Config.REGISTER_SECRET || undefined`. The secret was simply never populated on a player's
machine, because nothing could tell the agent what it was. The manual playit path passes it too.

Six tests in `register-secret.test.ts`, including the two that matter: the secret it serves is
accepted by the register gate, and a wrong one is still refused — the second guards the first, which
would otherwise pass just as well against a gate that accepted everything.

**Why the gate is STILL open, and why that is correct.** Nothing observable changes yet. Flipping it
now would lock out every launcher already installed, because none of them send a credential. The
field has to be running this build first. **Step two — deleting the `Config.REGISTER_SECRET &&`
short-circuit so an unset secret no longer skips the gate — belongs in a release AFTER this one has
had time to propagate**, and it is a two-line change when that day comes.

The secret is passed by environment, not argv: command lines are world-readable on Windows.

**2026-11-08 — STEP ONE WAS NEVER RUNNING, and now it is.** The route above served
`Config.REGISTER_SECRET` and answered **503** when it was unset — and it *must* be unset on the
coordinator, because the same variable arms the gate. So every launcher asked, got 503, and registered
without a secret: `launcher-startup.log` on the dev PC says `register-secret: coordinator returned HTTP
503` on every start. The pipeline was built end to end and carried nothing.

The fix separates the two jobs (`services/matchmaking/registerSecret.ts`):

| | value | effect |
|---|---|---|
| **issued** | `NOVA_REGISTER_SECRET` if set, otherwise a random 32-byte value generated on the first authenticated request and kept in `data/register-secret` (mode 600) | served by `GET /nova/api/register-secret` — no more 503 |
| **enforced** | only when `NOVA_REGISTER_SECRET` is set | byte-for-byte the old gate; still open on the coordinator |

Every new registration is now logged `auth=signed|unsigned|wrong`. **That is the evidence step two
waits on**: `grep "Gameserver registered" ~/nova-backend/nova.log`. A `wrong` is logged, not refused,
because an agent outlives its launcher and can hold a stale secret.

**Step two is now a config change, not a code change:** once current launchers log `auth=signed` and
the `unsigned` ones are gone, set `NOVA_REGISTER_SECRET` in the coordinator's `.env` to the contents
of `data/register-secret`. Issued and enforced then become the same value, and the gate closes. Until
then the standing rule holds — `NOVA_REGISTER_SECRET` stays unset — and it still does after this fix.

Two hazards had to be closed first, both found while making this change:

- **The registration secret was an admin password.** `adminOk` in `anticheat.routes.ts` and
  `diagnostics.routes.ts` fell back to `REGISTER_SECRET` when `NOVA_AC_ADMIN_SECRET` was unset. Once
  the secret goes to every signed-in launcher, that fallback makes "any player" and "admin" the same
  credential on such a backend. Removed. No change on the coordinator, which sets
  `NOVA_AC_ADMIN_SECRET` (checked: present in `.env`, value not read).
- **The agent armed its own gate with the coordinator's credential.** `main.rs` passed the fetched
  secret as `NOVA_REGISTER_SECRET`, which also turns on the *agent's* loopback register gate — and
  `useLauncher.ts` registers on that agent without a secret. It never bit only because the coordinator
  always said 503. A current launcher now passes `NOVA_COORDINATOR_REGISTER_SECRET`, which the agent
  sends and enforces nothing with. Launchers 1.6.5–1.9.2 still use the old name; on those the agent's
  loopback gate does arm, and the only call it refuses is the manual-playit path's local registration,
  which no game client reads in P2P mode (matchmaking goes to the coordinator through nova-proxy).

Tests: `register-secret-issued.test.ts` (8, the coordinator's real configuration) and three more in
`register-secret.test.ts` (the secret opens no admin view). Against the old route code 8 of the 17
fail, including the 503; with the fix all pass, inside a suite of 269. Deployed to the coordinator
2026-11-08 — 30/30 of those tests passed on the box under its own node v22 before the swap; probes
afterwards: anonymous and garbage-token requests get 401 and create no secret file, bogus-path control
still `200 {}`.

---

### `nova-303-request-escape` · CONFIRMED · **now has a named endpoint** · open

**2026-09-06 — what the git history rules OUT, and one candidate withdrawn.**

**RETRACTED: the "null `CurlSetOpt`" candidate recorded earlier today does not hold.** The theory was
that 1.4.3's detour called through a null `CurlSetOpt` on every invocation, which VEH masks (the hook
is often unarmed) but an inline hook would not. `git show 69ac12f` kills it: **1.4.3 had the same
three `CurlSetOpt` fallback signatures the code has now.** Redirection demonstrably works today, so
that pointer resolves on 7.40, so it resolved in 1.4.3 too. Withdrawn rather than left standing —
the fix it prompted (refusing to install when the setter is missing) is still correct on its own
merits, but it does not explain this.

**What the history DOES establish — the address is not the variable.**

| | 1.4.3 (`69ac12f`) | today |
|---|---|---|
| address hooked | `CurlEasySetOpt`, the raw scan result | `CurlEasySetOpt`, the raw scan result |
| `CurlSetOpt` resolution | 3 signatures, same order | 3 signatures, same order |
| method | MinHook inline | VEH page-guard, deferred re-arm |

They hook **the same address**. `FindFunctionEntry()` computes `entry` and only ever *logs* it —
it is never passed to the hook — so all of `IsRcxSpill`, `SafeRead` and `FindFunctionEntry` are
diagnostics, not behaviour. The byte dump that proved the scan point is the true entry therefore
removed the only address-based explanation without changing what either version targeted.

**So the remaining variable is the hooking method alone, at a correct entry.** Two theories were
raised and both fail on inspection:

- *Loader lock.* `DllMain` does `CreateThread(0, 0, Main, 0, 0, 0)` rather than working inline, and
  that thread cannot run until the lock is released. MinHook's thread suspension is not fighting it.
- *Mid-prologue patch.* Ruled out by the byte dump — the scan point is the first instruction.

The live one, untested and explicitly not shipped: MinHook's `Freeze()` suspends every other thread
and rewrites instruction pointers that land inside the relocated bytes. The Frontend map load is
exactly when curl traffic peaks across threads. That is a hypothesis, not a finding.

**Still: do not ship an inline hook without reproducing the crash.** The bar in the original comment
was "understand it first", and narrowing the variable is not the same as understanding it.
A request escapes Cobalt's redirect and reaches Epic's live servers. Observed 2026-08-15 07:48:55 in
`FortniteGame.log`:

```
HttpResult: 401 Code: 1014 … "originatingService":"friends",
  "errorMessage":"Token is missing key ID value"
QueryFriendSettings request failed. (wasUpdate: 0)
```

Epic's live **friends** service rejecting a Nova-issued JWT because it carries no `kid` header. The
call is `QueryFriendSettings` → `GET /friends/api/v1/{accountId}/settings`, issued moments after
`FOnlinePartySystemMcp::OnLoggedIntoXmpp` — so it is part of the social bring-up, not a random
request.

**Why this is Epic and not Nova, from the body alone:** Nova stamps `originatingService` as
`nova-backend` or `com.epicgames.account.public` and writes the message "The token is invalid or has
expired." Neither matches. This does not depend on the `CorrId` reasoning, which is unreliable — see
NOVA-AUDIT-014.

**THE MECHANISM IS CONFIRMED — and was already written down.** Corrected 2026-09-05: the previous
entry here said the mechanism was unknown. It is not, and has not been since 2026-08-01. It is
documented at length in Cobalt's own source (`Launcher/cobalt/Cobalt/dllmain.cpp`, the block above
`Hook(CurlEasySetOpt, …)`), which I had not read when I wrote that.

Cobalt hooks `curl_easy_setopt` with a **VEH page-guard** hook, and `PAGE_GUARD` is a **one-shot**
alarm:

1. The kernel clears the guard bit the instant it fires — so from that moment the function is
   unhooked **for every thread in the process**, because the bit lives in the page table, not the
   thread.
2. Re-arming is deferred to a second exception (`STATUS_SINGLE_STEP`) on the faulting thread. If that
   thread is descheduled in between, the hole stays open for a scheduler quantum.
3. The guard covers a whole 4 KB page, so a call to any neighbouring libcurl function knocks it down
   too.
4. UE4 issues ~25–30 `curl_easy_setopt` calls per request across several threads, and Fortnite fetches
   its four hotfix files back to back in the same millisecond.

Any call landing in one of those holes runs the **real** function, its URL is never rewritten, and it
leaves for Epic. Ten distinct `FN-` correlation ids appear across the captured logs, and the captured
sequence shows the damage mechanism exactly:

```
04:56:48:489  Hotfix file (DefaultEngine.ini) downloaded. Size was (456)   <- ours
04:56:48:775  Invalid response. CorrId=FN-… code=401 "Token is missing key ID value"  <- ESCAPED
04:56:48:775  Hotfix file (DefaultGame.ini) failed to download
04:56:48:775  OnHotfixCheckComplete 0                                      <- WHOLE BATCH DISCARDED
```

UE4's hotfix batch is **all-or-nothing**, so one escaped file throws away every file in it —
including `DefaultEngine.ini`, which is what tells the client where the server is. That is the
"Fortnite was not started correctly" / stuck-in-matchmaking class of failure, and it is why it looks
random. The `QueryFriendSettings` escape found in the 2026-08-15 log is the same fault, later in the
session.

**The known fix is blocked, not unknown.** An inline hook has no unprotect window at all. 1.4.3
shipped one and hard-crashed the game loading the Frontend map; the 1.4.8 byte dump then established
that the scan point IS the function entry, which *removed* the explanation for that crash rather than
confirming it. Cobalt's own comment is right that shipping the same hook again on the theory "the
address must have been wrong" would repeat a known failure on an untested hypothesis.

**The config route now looks like the better fix, and this reframes it.** If the client's service
URLs already pointed at Nova, an *unhooked* `curl_easy_setopt` would set a URL that already goes to
Nova — the request would arrive anyway and the hook would stop being load-bearing. The evidence for
that route:

| question | answer | grade |
|---|---|---|
| Are there per-service config sections? | **Yes** — `OnlineSubsystemMcp.BaseServiceMcp` ×1, `…OnlineIdentityMcp` ×2, `…OnlineFriendsMcp` ×1 (UTF-16) | CONFIRMED |
| Are service URLs compiled in? | **Almost none** — only three `*.ol.epicgames.com` literals in 106 MB: `datarouter`, `metric-public-service-prod`, `fnreplay-public-service-prod11`. The rest come from config | CONFIRMED |
| Does the `[Section Env]` convention work on this build? | **Yes** — Nova's own hotfix uses `[OnlineSubsystemMcp.Xmpp Prod]` and XMPP works | CONFIRMED |
| Is the key called `Domain`? | **Unresolved** — `Domain` occurs 78× in UTF-16 but not within 4 KB of any of the three sections | UNKNOWN |
| What keys ARE near them? | Per-operation absolute-URL keys: `QueryOffersUrl`, `QueryItemsUrl`, `QueryCategoriesUrl`, `QueryEndpointsUrl`, `CheckAffiliateNameUrl`, `EnumerateUserFilesUrl`, `UserFileUrl`, `WriteUserFileUrl`, `ReceiptRoute`. **None for OnlineFriendsMcp** | STRONGLY SUPPORTED |

**Put it in the LOCAL `DefaultEngine.ini`, not the hotfix.** The hotfix is itself fetched over HTTP,
so it cannot protect the fetch of the hotfix — the bootstrap the batch failure destroys. The build's
own config file is read from disk before any network I/O, so an override there would apply from
startup and would cover the hotfix batch as well.

**Still not guessed.** A wrong INI key is merely ignored by UE4, so trying one is cheap — but it is
untestable from here, and shipping an unverified config change to a live deployment is what produced
1.5.2 and 1.5.6. **What would settle it:** a 7.40-era `DefaultEngine.ini` that uses these sections,
or one test launch with a candidate key and a check of whether the request lands on Nova.

---

### `coordinator-local-control-routes-public` · CONFIRMED · **closed behind NOVA_PUBLIC=1, deployed + probed 2026-11-08 09:21 UTC** (diagnostics/local still open, see below) · *found by nova-doctor 2026-11-08*

Several Nova API routes that change state or expose cross-player data have no authentication, on
the understanding that they are "reachable only from the local machine" (the comment on
`/nova/api/logs/ingest` says exactly that). On a player's PC that holds: nova-proxy keeps them on
loopback (`LOCAL_PREFIXES`). **On the coordinator it does not.** There is no proxy there; Tailscale
Funnel publishes every path of `127.0.0.1:3551` on `:8443`.

| route | effect if called from the internet |
|---|---|
| `DELETE /nova/api/diagnostics`, `DELETE /nova/api/logs` | wipes the coordinator's diagnostics / log ring |
| `GET /nova/api/diagnostics`, `GET /nova/api/logs` | reads cross-player failures and request lines (redacted, but account-shaped) — contrary to "a player may not read" (DIAGNOSTICS_ARCHITECTURE §3) |
| `POST /nova/api/logs/ingest` | injects lines into the log store |
| `POST /nova/api/host/config`, `/host/ready`, `GET /host/status`, `/host/should-i-serve` | host-agent control; `host/config` sets the command a host spawns (exe basename-checked) |
| `POST /nova/api/mesh/announce` | announces a host candidate (a tailnet check was added on the box in August; re-verify) |

**Why it is PROBABLE, not CONFIRMED.** The doctor reads handler bodies; an auth step done elsewhere
would not be seen, and none of these were probed on the live box (a DELETE probe would destroy the
data it tests). The GET exposure can be confirmed read-only with one anonymous request.

**Why a loopback check is not the fix.** Funnel traffic reaches the backend FROM 127.0.0.1, so
`request.ip` cannot tell the internet from the machine. Options, in order of preference: an explicit
`NOVA_PUBLIC=1` on the coordinator under which local-control routes refuse anything without the
admin secret; or detecting Funnel's forwarding headers (verify what Funnel actually sends first).
The launcher only ever GETs `/nova/api/logs` (novaApi.ts) and calls neither DELETE — checked — so the
two DELETEs can be gated outright; the GETs cannot, because the launcher's Logs tab reads its local
agent through them.

**2026-11-08: the two DELETEs are now admin-only** (`adminOk`, the same gate as the dashboard): fail
closed where no admin secret is set, usable with `x-nova-admin` on the coordinator. Test:
`nova-routes-auth.test.ts`. The GETs and the host-control routes remain open pending the
`NOVA_PUBLIC` design.

**Deployed to the coordinator 2026-11-08** (backup `~/nova-src-backup-20261108-051946.tgz`; 7/7
tests passed on the box before the swap). Verified from outside, through the public Funnel, only
after the doctor's drift check showed the box matching the repo (0 of 50 files differing):
anonymous `DELETE /nova/api/logs` → **403**, `DELETE /nova/api/diagnostics` → **403**; controls
`GET /nova/api/info` and `GET /nova/api/logs` → 200.

**2026-11-08 (later): the rest are closed behind `NOVA_PUBLIC=1`** (`Config.PUBLIC`, set on the
coordinator only; `refuseOnPublicBackend` in diagnostics.routes.ts). Under it, `GET /nova/api/logs`,
`POST /nova/api/logs/ingest`, `GET /nova/api/components`, `GET /nova/api/diagnostics`,
`GET /nova/api/diagnostics/pending`, `POST /nova/api/host/config`, `GET /nova/api/host/status` and
`POST /nova/api/host/ready` need the admin secret. A player's agent never sets the flag, so the
launcher's local calls are unchanged (tested both ways in `nova-routes-auth.test.ts`). Callers were
mapped first: the launcher only ever calls the host routes and the log reads on its own agent.

Deliberately still open on the coordinator, because remote clients call them there:
`GET /nova/api/host/should-i-serve` (every host agent's poll) and `POST /nova/api/mesh/announce`
(launchers offering to host; tailnet-checked). And `POST /nova/api/diagnostics/local`, for a reason
found while mapping: Cobalt and Reboot post it to 127.0.0.1:3551. The nova-proxy SOURCE keeps it
local, but the copy the launcher actually ships (`resources/nova-proxy`, gitignored, never
restaged) predated that, so in-game diagnostics have been going straight to the coordinator
anonymously instead of through the agent and the launcher's token-attributed forwarder. The payload
is restaged and now has a gate (`tools/stage-proxy.mjs --check`, also run by the doctor's release
scan); the route can be closed on the coordinator once launchers 1.9.8+ are the norm.

### `jwt-secret-public` · CONFIRMED · **FIXED ON THE COORDINATOR 2026-11-08 08:37 UTC** · *found 2026-11-08 by the voice-chat research*

**Closed.** A random 64-char `NOVA_JWT_SECRET` was generated on the box (never printed) and appended to
`~/nova-backend/.env` (backup `~/.nova-secret-backup/env-before-jwt-20261108-083702`, mode 600). Probes
after the restart: a token issued before the rotation → 401, a token signed with the public placeholder
→ 401, a freshly issued token → 200, and no startup security warning. Everyone had to sign in again once.

**Anyone can mint a login token for any account on the coordinator.** `config.ts` signed and verified
every token with a fixed placeholder string. There was no environment override, the coordinator's
`.env` did not set one, and the string sits in this repo and in the compiled backend inside every
installer (`resources/Backend-Coordinator/dist/config.js`). The admin dashboards are unaffected (they
check `NOVA_AC_ADMIN_SECRET`); accounts, profiles, friends, parties and doctor ingest are not.

**Fix in source (2026-11-08):** `JWT_SECRET` now comes from `NOVA_JWT_SECRET`, and a coordinator still
on the placeholder logs `[Security] NOVA_JWT_SECRET is not set` at startup. **Closing it needs one
step on the box:** set a random `NOVA_JWT_SECRET` in `~/nova-backend/.env` and restart. That invalidates
every existing token once, so everyone signs in again. Host agents verify no coordinator tokens and may
keep the fallback.

Same day: the XMPP receive log printed the first 300 characters of each stanza, including SASL
`<auth>` (base64 account id + token). Its content is now redacted before logging.

## Open — P2

| id | grade | location | issue |
|---|---|---|---|
| ~~`selfcheck-wrong-gamelog-path`~~ | **FIXED 2026-09-05** | `diagnostics.rs` | Read the build folder; UE4 writes to `%LOCALAPPDATA%`. Now reads the two newest `FortniteGame*.log` there. First run produced NOVA-301 and NOVA-303. See [REGRESSION_HISTORY.md](REGRESSION_HISTORY.md) NOVA-AUDIT-014. |
| ~~`backend-eaddrinuse-zombie`~~ | **FIXED 2026-09-05** | `index.ts` | A failed HTTP bind is now fatal with a named cause and `exit(1)`. HTTPS stays non-fatal. Regression test spawns two real instances. NOVA-AUDIT-011's sibling; see `startup.test.ts`. |
| ~~`port-checks-have-no-identity-probe`~~ | **FIXED 2026-09-05** | `diagnostics.rs` | Now GETs `/nova/api/components` and requires a 200 **and** the expected body. Third outcome added for "something else is on this port". NOVA-AUDIT-015. |
| ~~`minhook-null-aliases-all-hooks`~~ | **FIXED 2026-09-06** | `dllmain.cpp:304-312` | Now refuses a null target and checks both MinHook status codes. Was unreachable in the shipped build — `USE_MINHOOK` is commented out — which the original grade never stated. See the detail below. |
| ~~`cobalt-reports-success-unverified`~~ | **FIXED 2026-09-06** | `Cobalt/dllmain.cpp:468-483` | `Hook()` returns a result, `InitializeCurlHook()` no longer returns an unconditional `true`, and the caller's existing failure path is now reachable. |
| ~~`cobalt-logs-bearer-tokens`~~ | **FIXED 2026-09-06** | `curlhook.h:80`, `log.cpp:73-88` | **Both halves closed.** `WriteLine` redacts every line through the existing tested `Nova::Diag::Redact`, covering the file *and* the upload at one choke point. |
| `trap8-systemic-unguarded-offsets` | CONFIRMED | `structs.cpp` | **Instrumented 2026-09-06, still open.** Every failed lookup is now recorded and reported after startup, and `GetOffsetChecked()` exists for migration. The ~306 remaining call sites are unchanged — deliberately. See the detail below. |
| `mcp-rvn-from-client` | CONFIRMED | `mcp.routes.ts:20-31` | Revisions computed from the client's `rvn` query param rather than stored state. Latent on 7.40, and **narrower than it looks**: a binary scan shows this build reads only `profileChangesBaseRevision` and `profileChanges` — `profileRevision`, `profileCommandRevision` and `responseVersion` are absent from it entirely, so those three are ignored. See [VERSION_COMPATIBILITY.md](VERSION_COMPATIBILITY.md) §2b. |
| ~~`common-core-stateless-rvn`~~ | **NOT A DEFECT ON 7.40 — re-graded 2026-09-06** | `common_core.ts:80,122` | `rvn`/`commandRevision` are hard-coded to 1 and never persisted, and **7.40 cannot read either**. Binary scan, controls in the same run (`QueryProfile` PRESENT, `EOS_Initialize` ABSENT): `profileRevision`, `profileCommandRevision`, `responseVersion` and `commandRevision` are all ABSENT from the client; only `profileChangesBaseRevision` and `profileChanges` are present. Same finding that narrowed `mcp-rvn-from-client`, same method. Persisting a value this client provably ignores would risk the working baseline for no observable gain. Revisit only for a build that reads those fields. |
| `ws-root-path-fabricates-matchmaking` | CONFIRMED, **narrower than first stated** | `xmpp.server.ts` | A WS upgrade that is neither XMPP nor an EOS path registers a matchmaking waiter the instant it opens, and in P2P mode a waiter is demand — enough of it elects a host and starts a gameserver for nobody. **But it is not separable by path or subprotocol:** the real MMS client also connects to the *root* path with no usable subprotocol (39 coordinator upgrades recorded `"ws"` 15, `"wss"` 11, `""` 11, `"xmpp"` 2 — the first two are URL schemes, not subprotocols). EOS paths are already excluded upstream. **Do not invert the routing default on a guess** — the code says so too. Since 2026-08-31 the one unambiguous case, a *non-root* path, is recorded as an `UNEXPECTED_STATE` diagnostic instead of silently counting as a player. |
| `no-capability-floor` | CONFIRMED | `matchmaking.routes.ts:418-423` | No floor below which a machine is never elected host. |
| ~~`unauth-route-families`~~ | **CONFIRMED then FIXED 2026-08-31** | `social.routes.ts`, `eos.routes.ts` | Probed at last. It was real: unauthenticated callers could add a friend request to, block on, and unfriend from **any** account, in both families, persisting across a restart. Fixed with an ownership guard on both. The same probe found that the POST/DELETE forms 7.40 actually uses were never routed at all. See [REGRESSION_HISTORY.md](REGRESSION_HISTORY.md) NOVA-AUDIT-007. |

## Open — P3

| id | grade | location | issue |
|---|---|---|---|
| ~~`harvesting-wrong-property-name`~~ | **FIXED 2026-09-06** | `harvesting.cpp:109-114` | Cars could never yield materials — the consequence was graded PLAUSIBLE and is in fact unconditional. Fixed self-guardingly; see the detail below. |
| `clientquestlogin-grants-nothing` | CONFIRMED | `mcp.routes.ts:57-64` | Aliased to QueryProfile, so quest state is never created. 57 calls per session. |
| ~~`stale-dist-preferred`~~ | **NOT A DEFECT — re-graded 2026-09-06** | `main.rs:156-168` | `start_backend` preferring `dist/` over sources is **correct**: `dist/` is the shipped artifact, and running sources instead would mean an installed launcher executing something that was never staged or verified. The real defect was always that `dist/` could go stale silently — that is now gated by `node tools/stage-backend.mjs --check`, which is in RELEASING.md as a pre-release requirement alongside the two native ones. Keeping this open implies a fix that would make things worse. |
| ~~`launcher-evidence-is-self-erasing`~~ | **FIXED 2026-09-06** | `main.rs:174-188` | `nova-agent.log` is opened **append** rather than `File::create`, with a session separator and 5MB rotation to one `.1` file. A crash-restart no longer destroys the log of the crash it is recovering from. |
| ~~`firewall-result-discarded`~~ | **FIXED 2026-09-06** | `tailscale.rs:269-289` | Both call sites now go through `ensure_firewall_reporting()`, which logs the outcome and surfaces a failure in `MeshStatus.detail`. Also reads **stdout** — netsh reports "requires elevation" there, so reading only stderr produced `Err("")`, an error carrying no information. |
| ~~`nova-307-dead-check`~~ | **FIXED 2026-09-05** | `diagnostics.rs` | Now reads `nova-agent.log`, reports any non-zero exit, and is called independently of `cobalt.log` existing. NOVA-AUDIT-014. |
| ~~`cobalt-stamp-frozen`~~ | **FIXED 2026-09-06** | `log.cpp:326` | Reads the DLL's own last-write time instead of log.cpp's compile time, so two different builds no longer self-identify identically. |
| ~~`config-comment-stale`~~ | **NOT A DEFECT — register was wrong, 2026-09-06** | `config.ts:96-105` | Re-checked: the only `definitions.h` that defines it says `inline float WarmupWaitSeconds = 90.f;` (line 59). The comment asserting 90s and ~30s of headroom is **correct**. This entry claimed 45.f at line 73; nothing in any of the four Reboot trees says that. Corrected rather than "fixing" an accurate comment. |
| `join-window-anchor` | CONFIRMED | `matchmaking.routes.ts` | The join window is stamped when a ticket first finds a registered gameserver, not when the server reports warmup start. Pre-existing; the wrong anchor is the real defect. |
| ~~`bundled-hotfix-wrong-xmpp-port`~~ | **FIXED 2026-09-06** | `resources/…/cloudstorage/DefaultEngine.ini` | The stale bundled copy (`ServerPort=3596` — nothing listens there in either mode: standalone is 3551, agent 3552) is **deleted**, so `seedCloudstorageDefaults()` generates it from the live port as designed. That function never overwrites an existing file, which is exactly why a bundled copy won permanently. `stage-backend.mjs` now REFUSES to ship if `DefaultEngine.ini` reappears in the payload — proven to fire. The other three hotfix .ini files carry no port and still ship. |
| ~~`dependency-hygiene`~~ | **FIXED 2026-09-06** | `Launcher/src-tauri/Cargo.toml`, `Launcher/package.json` | Removed. `mongodb` had 0 usages; `electron` had 0 imports; `warp` existed only for `impl warp::reject::Reject for MyError`, and `MyError` was constructed nowhere — a dead type whose sole effect was making an entire web framework a build dependency of a desktop launcher that serves no HTTP. The type and both its impls are gone too. **65 crates dropped from the dependency graph (707 → 642).** `cargo check` and the frontend build both clean. |

---

## Fixed in the tree, NOT yet on any player's machine

### `phantom-host-player` · CONFIRMED · **FIXED in source 2026-11-08** · *ships in 1.9.5* · *found from the first 1.9.4 session*

**Every hosted match had an extra player: the server's own controller, logged in as the host.**
Host log, 2026-11-08, one-player solo match:

    06:32:19  Player [Athena_PlayerController_C_2147481017] PostLogin.     <- the server's own
    06:32:25  Player [Athena_PlayerController_C_2147478659] PostLogin.     <- the real player
    06:33:52  ExitAircraft: …_2147478659 (Pawn …472821)
    06:33:52  ExitAircraft: …_2147481017 (Pawn …472818)                   <- the phantom gets a pawn

`ReadyToStartMatch` drops the local player from `LocalPlayers`; after that
`GetLocalPlayerController()` is null, so the guard in `SpawnDefaultPawnFor` that compares against it
could never match. Proof it was dead: its "skipping the server's own local controller" line appears
**0 times** in every cobalt.log, while `[Spawn] SpawnDefaultPawnFor` fired at warmup and at the drop
zone. Fix: `Defines::ServerLocalController` is remembered just before the drop, and the guard
compares against it. **Unverified in play:** the guard now returns no pawn for that controller at the
drop zone, which is the path the original authors wrote it for, but nobody has watched it happen.
Check a hosted match: one `ExitAircraft` per real player, and `[Spawn] skipping the server's own local
controller` in cobalt.log.

### `cold-start-join-wait` · CONFIRMED · **FIXED in source 2026-11-08** · *ships in 1.9.5 (agent) / live on the coordinator*

**A player waited 62s in the queue because the server only started when they pressed Play.** The
breakdown from that session (server log + agent log):

- 7s election and spawn
- 18s engine boot to the menu
- **~18s of a flat 45s wait** before the launcher injected Reboot (the server was ready at 27s)
- 5s Reboot's pre-travel countdown
- 5.5s map load

Three fixes:
1. The agent reads the server's stdout for `CreatingParty` (it was spawned with stdout ignored) and
   reports `injectable`, and the launcher injects ~1.5s later. 45s stays as the ceiling for an agent
   that does not report it.
2. **Pre-warm:** an agent whose player's game has been up 30s and isn't hosting sends `lobby=1`.
   should-i-serve treats a lobby player who is not in a match as demand, and runs the normal election
   (reservation + booting check), so one lobby never gets two servers. `NOVA_PREWARM=0` disables it.
   In this session the player was in the lobby 64s before queueing, more than the ~45s a warm start
   needs.
3. Reboot `SecondsUntilTravel` 5 → 2. The 120s wait for the local player controller is unchanged.

Expected: a player who spends 45s or more in the lobby queues into a ready server, and a cold start is
about 20s faster. **Unverified in play.**

### `server-net-30hz` · CONFIRMED · **CHANGED in source 2026-11-08** · *ships in 1.9.5*

The replication graph sets `NetServerMaxTickRate` to 30 ("Setting NetServerMaxTickRate to 30.00"),
Epic's 100-player figure. Reboot now runs `FortRepGraph.SetServerMaxTickRate 60` and sets the driver
property when the server starts listening, and logs `[Nova] NetServerMaxTickRate N -> 60`.
**Unverified:** if a later line puts it back to 30, the graph re-applies its own setting
(`BRServerMaxTickRate`) and that property is the next lever. If play feels worse (bandwidth-capped
clients), revert the one call in `Server::Listen`.

### `reboot-july-fixes-lost` · CONFIRMED · **PARTLY RESTORED 2026-11-08** · *ships in 1.9.3*

**The fix pass of 2026-07-25 never reached the Reboot tree that ships.** It survives in
`_backup-reboot-src-20260725/`; the repo's `Project-Reboot-DLL/` was first committed on 07-26
(`c3b9ef2`) from an unfixed copy, and every release since was built from it. Every missing site is
byte-identical to that first commit — nothing was reverted on purpose. Memory and earlier notes
recorded these as fixed; for the shipped code they were not.

Found by nova-doctor (`.c_str()` of a temporary and the address-vs-value guard are two of its
static patterns), confirmed by reading the code, traced with `git log -S`, then inventoried
fix-by-fix against the backup.

**Restored now** — each a guard that only skips a bad read or write, so behaviour is unchanged
whenever offsets resolve:

| fix | where |
|---|---|
| `.c_str()` of a temporary `std::wstring` (use-after-free on every object lookup) | `structs.cpp` FindObject, `structs.h` StaticLoadObject |
| TickFlush tested the address `Get<T>()` returns, then passed a null value at match end | `server.cpp` |
| win-notify `Place` written through offset 0 (the PlayerState vtable) | `processevent.cpp` |
| `GetPlayersLeft` returned a bogus pointer; callers now handle null | `helper.cpp`, `processevent.cpp` |
| `bMarkedAlive`, team-member and `KillScore` writes through unchecked offsets | `processevent.cpp` |
| `IsBanned` dereferenced before a null check; `Unban` opened with `ios::ate` (never rewrote the file) | `moderation.cpp` |
| `a && b ? true : !c` tagged every non-Context definition a Trap | `loot.cpp` |
| null ability dereferenced while comparing specs (spawn path) | `abilities.cpp` |

**Held back on purpose — they change join, spawn or restart behaviour and need a played match to
verify** (the 7.40 build is missing from the dev PC):

- `HandleStartingNewPlayer` returns `false` after calling the original, so RestartPlayer runs twice
  per player (`processevent.cpp`, four sites). Proof after porting: one `[Spawn] SpawnDefaultPawnFor`
  per player.
- `GetPlayerStart` caches actors in a `static TArray` that dangles, never picks index 0/1 and can
  spin forever; must ship together with the null-PlayerStart guard in `SpawnDefaultPawnFor`.
- `Server::Listen` decrements the port per in-process restart (dedicated mode terminates instead,
  so this is latent).
- `edit.cpp` getters without an IsA/offset check, and the crash handler's one-shot latch (port with
  a dump cap; benign first-chance faults are routine).

**Repo is newer than the backup — do not copy backup files over it:** harvesting's ParamOffset
guards, the FName guards and offset instrumentation in `structs`, the locker guards in `helper`,
the crash.log stack walk and dump flags in `dllmain`, warmup tracking, and the 3-route
`GetQuickBars`.

**Verified:** builds clean (no warnings at any changed line); staged; backend 276/276, launcher
26/26, e2e replay 22/22, Cobalt emitter test; doctor re-scan against the saved baseline: the three
source findings gone, nothing new. **Not verified in a match.**

### `bumper-ran-in-gameserver` · CONFIRMED · **FIXED in source 2026-11-08** · *ships in 1.9.3*

Cobalt is loaded into BOTH Fortnite processes, and its bumper warm-up ran inside the headless
`-nullrhi` gameserver too: 30 `LogMediaUtils: Cannot play file … bumper.mp4: no media player
plug-ins` errors across the logged server sessions, and 19 `A null object was passed as a world
context object` script messages within 15 s of them (the music handling, with no world). Found by
the doctor's Root Cause Analyzer, which matched the two by timestamp.

**Fix:** `IsHeadlessServer()` in `ue4.cpp` (hand-rolled over `GetCommandLineW`, so the import table
stays at 9 — verified with dumpbin) skips the warm-up and the trigger. **Proof to look for** in a
gameserver session: `[UE4] headless gameserver (-nullrhi): skipping the bumper warm-up`, and no
`LogMediaUtils` errors in `FortniteGame_2.log`.

### `launcher-log-wrote-bearer-token` · CONFIRMED · **FIXED in source 2026-11-08** · *ships in 1.9.3*

`launcher-startup.log`, next to the launcher exe, recorded the player's **live bearer token** on every
launch: `carter.rs` logs the full Fortnite command line, and that includes
`-AUTH_PASSWORD=eg1~<token>`. 59 such lines were on the dev PC. Cobalt's log and the backend's had
been redacted since 2026-09-06; this file was the one nobody had covered, and it is the one players
are asked to share.

**Fix:** `dbg_log` in `main.rs`, the single function every line passes through, now runs the line
through the existing `ue4log::redact`. Fixing the call in `carter.rs` alone would leave the next
`dbg_log(&format!(…))` free to do it again. The account id stays readable; it is not a credential.

**Test that fails without it:** `dbg_log_writes_launcher_startup_log_without_the_token` writes through
the real `dbg_log` and reads the file back. With the old raw write it fails and prints the token.

**A wrong claim, withdrawn in the same session.** I first reported that `redact()` also leaked because
its token alphabet lacked `_` (JWTs are base64url). It does not: `"._~+/-="` has `_` as its second
character. The old-code run proved it — the underscore test passed without the change — so the change
was reverted and the test kept as a guard. The defect was only ever the unredacted `dbg_log`.

**Already-written tokens:** the 59 in `launcher-startup.log` and 76 older ones in `cobalt.log` (from
before Cobalt's redaction) were replaced in place with `eg1~<redacted>` on the dev PC. All had expired
(8-hour lifetime). Other machines keep theirs until their logs rotate. Note that both files also hold
runs of NUL bytes (1,509 and 6,188), the same unclean-shutdown signature as the 2026-09-19 nova-proxy
corruption.

### `muc-join-answered-with-silence` · CONFIRMED · **FIXED 2026-09-06** · *found by the dashboard, in a played session*

**Global chat did not work for an entire match, and the backend looked healthy the whole time.**

`xmpp.server.ts` keyed chat-room occupancy by ACCOUNT. The join handler's first act was
`if (members.find(m => m.accountId === accountId)) return;` — a bare return that sent nothing. XMPP
has no way to express "nothing to do" for a join: the client has an outstanding request and waits on
it forever.

**Why an account was already in the room.** On this build one account routinely holds two XMPP
connections. When a player hosts, the client and the headless gameserver sign in as the same account
with different resources — the same fact the bind-time eviction note in that file is about. The
second to join matched the first's accountId and was answered with silence.

**Measured, 2026-09-06 session:**

```
05:06:16.309  Attempting to join room Fortnite_Nova_global_03eebb6c
05:08:49.411  JoinChatRoom - InRoomId: Fortnite_Nova_global_03eebb6c, IsInChatRoom: 0   <- 2.5 min later
05:08:49.411  MUC: JoinPublicRoom failed. Another operation already pending for room ...
05:08:49.411  FOnlineChatMcp::JoinPublicRoom - failure - user(03eebb6c...) room()
              Will try requesting chatroom recommendations again in 159s / 216s / 265s
```

`IsInChatRoom: 0` two and a half minutes after the join is the tell: the first request never
resolved, so every later one collided with it.

**Fix.** Occupancy is keyed by `(accountId, resource)` — by the full JID, which is what an XMPP
occupant actually is — and a join is ALWAYS answered, including when the occupant is already in the
room. Re-answering is correct XMPP (a join for a room you occupy returns your own presence) and it
means a duplicate, a retry, or a membership left behind by a socket that died without saying goodbye
all resolve instead of wedging. Message delivery and the occupant roster resolve the exact session
too; matching on account alone sent a hosting player's messages twice to one connection and never to
the other.

**Tested by driving a real WebSocket through a real handshake** (`muc-join.test.ts`), because the
behaviour under test is what the server SENDS — a unit test of the membership array would have passed
against the broken code, since the array was updated correctly and only the response was missing.
Verified against the old code: 3 of the 5 tests fail before the fix, all 5 pass after.

---

### `bumper-media-texture-had-no-resource` · CONFIRMED · **FIXED — VERIFIED IN PLAY 2026-09-06 (1.8.3)** · *the cause of ten blank-video builds*

**The intro bumper decoded but drew white, for every build from 1.7.2 to 1.8.1.**

`ue4.cpp` constructed a `UMediaTexture` through `GameplayStatics.SpawnObject`. A texture made that way
has no rendering resource: the only thing that allocates one is `UTexture::UpdateResource`, a C++
virtual that no UFunction exposes. Slate sampled a texture with nothing behind it and drew white.
The control texture (`T-Icon-Logs`) proved the widget itself was fine, which is what finally isolated
the texture.

**1.8.0 tried to reach `UpdateResource` by walking vtable slots and checking `GetWidth() > 0`.** Slot
88 returned width 2 — the video is 854 wide — and the check accepted it. An arbitrary virtual had been
called, something was written that should not have been, and the game hung on the loading screen.
Reverted in 1.8.1. The test was the flaw, not just the range: a verification that accepts a value it
should reject converts "risky" into "worked" and ships it. **No vtable guessing, ever, in a DLL that
runs in other people's game.**

**Fix.** Use a texture the engine has already initialised: a pak asset goes through `PostLoad`, which
calls `UpdateResource`. `tools/paklist.mjs` (new; reads pak indexes with the 7.40 key) showed 7.40
ships `UI/Foundation/Movie/DefaultMediaTexture` + `DefaultMediaPlayer` — the machinery Fortnite's own
movie widget draws the STW clips through — plus `FortniteGame/AssetRegistry.bin`. So the load is
pure reflection: `AssetRegistryHelpers.GetAssetRegistry` → `AssetRegistry.GetAssetsByClass
("MediaTexture")` → `AssetRegistryHelpers.GetAsset(FAssetData)` → `MediaTexture.SetMediaPlayer(ours)`.
Every offset is read from the engine (UFunction parameters are properties outered to the function,
so `OffsetInStruct(fn, "ParamName")` gives them), and the layout is sanity-checked before anything is
loaded; a failure degrades to the old blank video, never to no widget.

**Proof to look for in cobalt.log:** `[UE4] assets: N MediaTexture asset(s) in the registry`, the
load line, and at teardown `texture reported 854 wide during playback`.

**1.8.2 result:** `assets: MISSING AssetRegistry.GetAssetsByClass` — on this build the registry's
query is not a UFunction (the helper class and the `AssetData` struct resolved; only the interface
call did not), so nothing was loaded and the video was blank again. **1.8.3 adds a second route:**
`ObjectLibrary.CreateLibrary(MediaTexture)` + `LoadAssetsFromPath("/Game/UI/Foundation/Movie")`,
which loads the two packages in that directory — `PostLoad` included — and then the texture is
found by its full path. The registry route is kept first; the log names whichever worked.

**1.8.3 played session, verified from cobalt.log:** `visibility read back 2 before AddToViewport, 2
after` (login and lobby reachable behind it) → on Battle Royale `audio started`, `shown - visibility
read back 0` → 7.5 s later `finished … texture reported 854 wide during playback`. Frames were drawn.
Note the texture was `already resident` in that session — the game had loaded `DefaultMediaTexture`
itself — so the object-library route was not exercised; it is the fallback for a session where it is
not, and the log will name it if it runs. The `MISSING AssetRegistry.GetAssetsByClass` line still
prints once per session from the listing step; it is noise on this build, to be silenced.

### `bumper-hide-looked-up-by-the-wrong-path` · CONFIRMED · **FIXED — VERIFIED IN PLAY 2026-09-06 (1.8.3)** · *1.8.2 locked players out of the login screen*

**1.8.2 showed the placeholder image over the login screen, full-screen, and no click got through.**

The widget was meant to be added hidden and shown on Battle Royale. Both calls resolved
`SetVisibility` by the path `/Script/UMG.UserWidget.SetVisibility` — but a function's path names the
class that DECLARES it, and `SetVisibility` is declared on `Widget`. The lookup returned null, the
call sat inside an `if`, and the hide silently never happened — in 1.8.1 as well. Because a
`Visible` full-screen Slate widget is hit-testable, every click ended in it.

**Fix.** `FindFunctionOn(obj, "SetVisibility")` walks the object's class chain, the way the engine
resolves a call; the hide is applied before and after `AddToViewport`, to the image as well, and
`GetVisibility` is read back and logged (`visibility read back 2 … after`). A silent `if` around a
lookup that can fail is the pattern to watch for: the log said "hidden" without ever checking.

### `host-demand-ignored-region` · CONFIRMED · **FIXED 2026-09-19 (ships in 1.9.0)** · *global self-hosting was region-blind*

**One gameserver anywhere in the world made every other region look served**, so no second host was
ever elected and distant players were routed across the planet.

`getHostDemand` decides whether a region needs a host, and it asks `hasLiveGameServer`, which asked
`resolveGameServer`. That function's last fallback is `pickBest(ready)` — deliberately region-blind,
because routing a player who is already on their way must never come back empty; a 300ms match beats
a dead connect. Correct for routing, and wrong for the demand question, which was reusing it.

The result is the kind of bug that reads as working code: the election in the same file weights
proximity at 65% and is carefully argued, and it was never reached, because the demand it reacts to
had already been answered by a server on another continent.

**Fix.** `resolveGameServer` takes a `regionStrict` flag. Strict callers still fall back past the
playlist, but only within the region; routing is untouched and still never returns null. Only
`hasLiveGameServer` — the "do we need a host here?" question — is strict.

Callers that send no region are unaffected: `regionOk` waves everything through when there is nothing
to match against, which is exactly what launchers from before regions existed send.

**Verified by tests that fail without the fix.** `regions-election.test.ts` (new, 13 tests) covers the
distance maths, lobby scoring, the election's own claim that a nearby mid-range PC beats a distant
powerhouse, and this regression. Against the old code the two region-demand tests fail and the other
eleven pass; with the fix all thirteen pass, inside a suite of 258.

**CORRECTION 2026-11-08 — "ships in 1.9.0" was only half true, and it was the wrong half.** Host
demand is decided on the **coordinator**; the launcher payload only runs it for a host agent's own
loopback. The coordinator was never updated: a content diff on 2026-11-08 found its
`matchmaking.routes.ts` without `regionStrict` (box file dated 2026-09-06, a fortnight before the
fix). So for seven weeks the live election was still region-blind while this entry said FIXED.
Deployed to the coordinator 2026-11-08 alongside the registration-secret change; box and repo now
match on all seven touched files. Same lesson as the 2026-09-05 deploy: a backend fix is not live
until the coordinator's content matches, and only a content diff shows that.

### `solo-lobby-waited-the-full-warmup` · **REVERTED 2026-09-19 in 1.9.1 — the fix was worse than the problem**

**A solo self-host sat in an empty lobby for the full 45s warmup**, which was the largest single slice
of the reported "two minutes to load" — and none of it was waiting for anything.

Measured from a played session (2026-09-19 01:27): game boot to injectable ~40s, injection to
joinable 13.2s, join to warmup ~11s, then a fixed 45s hold. About 110s in total.

The hold exists to cover the gap between the first player arriving and the last, so the honest signal
is whether anyone is still arriving — not a fixed number of seconds. `WarmupWaitSeconds` is now a
ceiling: each join re-arms `WarmupIdleSeconds` (15s), and the bus leaves when that runs out or the
ceiling hits, whichever is first. A lobby that keeps filling still runs to the full 45s.

Player count comes from `AGameModeBase::NumPlayers` via a tolerant offset lookup — on a build without
that property the count stays 0, the early start can never fire, and the behaviour is exactly the
fixed hold it was before.

**REVERTED, and the measurement that prompted it was measuring the wrong thing.** `NumPlayers` counts
a player the moment their connection is accepted. Their client then spends a long time streaming the
Athena map before it can render anything, and the warmup hold is most of that head start. Ending the
hold when the lobby "stopped filling" therefore did not make the match start sooner for the person
playing it — it moved the wait to a screen with no countdown on it.

Same machine, same build, back to back:

| hold | joined | bus | client head start |
|---|---|---|---|
| 45s (old) | 01:28:02 | 01:28:55 | **53s** — player went on to play |
| 15s (1.9.0) | 02:12:41 | 02:12:59 | **18s** — still loading through the whole flight, player quit |

Both reached `EnterAircraft` and `ExitAircraft`, so nothing looked wrong server-side; the difference
was only visible on screen. That is the trap: the server-side sequence was identical and healthy in
both, and the regression was entirely in what the player experienced.

`ServerReadyToStartMatch` is not a usable substitute either — it arrived ~20s before the bus in that
session and the client was demonstrably still streaming well after landing.

**What the load time actually is.** Dominated by client-side map streaming, which no server-side
timer can shorten. The player-count tracking is kept as instrumentation because a real fix needs to
wait on the CLIENT being able to render, which nothing on the server can currently observe.

**Lesson worth keeping:** a healthy-looking server log is not evidence that the player had a good
experience. This change was shipped on a server-side measurement and only a screenshot of a loading
screen revealed it.

### `client-stuck-on-loading-screen` · CONFIRMED · **FIXED — VERIFIED IN PLAY 2026-11-08 (1.9.7)** · *cause: Cobalt's persistent ProcessEvent hook*

**The cause, proven by one variable changed in a played session.** Cobalt's intro bumper hooked
`UObject::ProcessEvent` (MinHook inline) to get onto the game thread, and the hook stayed enabled for
the whole session, matches included. It was installed at the bumper's warm-up even with the bumper
switched off in Settings. Every failing session logs `[UE4] game-thread hook installed`. The fix:
a Cobalt build that skipped the warm-up when the bumper is off, installed locally, with nothing else
changed. In that session the client logged `SetUIState … Invalid to Athena` after joining, dropped the
loading screen 5s later, rode the bus and exited with a pawn (19:21 local, 2026-11-08). Mechanism
unknown: the detour is a plain pass-through, but with it in, the client's UI manager never transitions
to Athena.

**Fix (1.9.7):**
- The game-thread hook is enabled only while a task is pending and disabled right after the task runs.
  It is disabled, never removed, because the game thread may still be returning through the
  trampoline.
- The bumper is opt-in (`bumper.on`; the Settings switch writes it) until a played match with it on
  confirms the self-disabling hook is safe.

**What the earlier analyses got right and wrong, kept for the record:**
- 1.9.6 (quickbar gate `< 7.4`): a real bug that 7.40 needed fixed (the pickaxe now reaches the
  quickbar), but not the hang.
- The XMPP correlation: real (XMPP online suppresses rich presence), but not the cause.
  **XMPP restored to 3551 on the coordinator 2026-11-08 09:22 UTC** (with the chat/friends fixes
  deployed a minute earlier). Not yet verified in play with XMPP online. If the loading screen comes
  back, revert in `~/nova-backend/data/cloudstorage`:
  `cp DefaultEngine.ini.bak-xmpp-offline-20261108-092244 DefaultEngine.ini` (served per request,
  no restart).
- EnterAircraft/ExitAircraft in a log say nothing about the screen: the server drives the controller.

**Earlier analyses follow, kept for the record.**

### (superseded) `client-stuck-on-loading-screen` · REAL CAUSE FOUND 2026-11-08 — fixed in 1.9.6 · *the 1.9.2 fix did not take*

**Correction first.** The 1.9.2 analysis below found a real bug (the property name) but drew the
wrong conclusion from it, and the hang continued. Both sessions played on 2026-11-08 (1.9.4 and 1.9.5)
logged `Welcomed by server` → `Athena_Terrain`, then **zero** `LogFortLoadingScreen: Hiding loading
screen` lines, while lobby map changes log one every time. The player stayed on the loading screen
through warmup and the bus. `EnterAircraft`/`ExitAircraft` prove nothing about the screen, because the
server drives the controller. (A doctor regrade the same morning leaned on exactly that and was
reverted.)

What the client did have: `OnRep_bHasServerFinishedLoading 1`, `SetHasFinishedLoading 1 Client`,
`OnReadyToStartMatch`, `World Inventory received`. What it never got was a quickbar. Its last line is
`Attempting to add harvesting tool … to quickbar 2 in slot -3` (2 = Max_None, i.e. no quickbar).

**The 7.40 binary decides it.** Its compiled reflection names (plain text in the exe) include
`ClientQuickBars` and `ClientForceUpdateQuickbar`, and do **not** include a `QuickBars` or `QuickBar`
property, `OnRep_QuickBar`, or `OnRep_Primary/SecondaryQuickBar`. 7.40 builds its quickbars on the
client. Upstream Project Reboot gates the server-quickbar path at `Fortnite_Version < 7.4`, and so did
this tree on 2026-07-20 (backup in `Documents/backends/_backup-reboot-20260720-092843`). By the first
commit on 07-26 three sites read `< 7.41`, based on the GUID warnings and a 7.30 engine. From then on,
7.40 called functions that do not exist instead of `ClientForceUpdateQuickbar`.

A second bug made the 1.9.2 fallback useless. The join handler did `GetOffset("QuickBars")` → 0 on 7.40,
then read `*(PlayerController + 0)` (the vtable pointer) as "the quickbar", found it non-null, and never
spawned one. That is the doctor's P2 "a 0 offset reads the vtable" in a concrete case.

**Fix (1.9.6):** the three gates are back to `< 7.4` (`Inventory::Update`, the per-item slot add, and
the join-time spawn), and the spawn checks its offset. **It did not end the hang** (played the same
evening: still stuck). It was a real bug, but not this one.

**The actual trigger, found the same evening: XMPP presence being ONLINE.** Every game log on this PC
that got past the loading screen after joining (2026-07-20, 07-22, 07-25/26) has the game's XMPP
pointed at `ws://127.0.0.1:80`, where nothing listens. Its connection keeps dropping
(`HandleXmppConnectionRemoved`), the party stays local, and the client logs `Setting up first time
rich presence` and then `UIManager … states from: Invalid to Athena`, which is the switch that drops the
loading screen. On 2026-07-28 the coordinator's cloudstorage `DefaultEngine.ini` was corrected to
3551, so XMPP connects and the party becomes `Active`. From then on, no log on this PC shows rich
presence or the Athena UI switch, and no session got past the loading screen. The client's presence
code logs nothing at all on that path, neither "first time" nor "Updating rich presence with OSS".
It waits on something Nova's XMPP never completes; what exactly is not yet known.

**Workaround applied 2026-11-08 08:06 UTC (pending a played match):** the coordinator's
`data/cloudstorage/DefaultEngine.ini` XMPP address is back to `ws://127.0.0.1:80` (backup
`DefaultEngine.ini.bak-before-xmpp-offline-20261108-080650`), the exact setting of every working
session. The July sessions with it show no `ForceLogout`; the 07-28 note blaming it for "Fortnite was
not started correctly" did not reproduce in them. Cost: in-game chat, parties and friend presence are
offline, and those were already broken (FEATURES §5). **Real fix (ROADMAP Phase 1 step 0):** find what
the online party/presence path waits for, fix Nova's XMPP, then restore 3551. **Do not restore 3551
before that,** or every player is stuck on the loading screen again.

**The original 1.9.2 analysis follows, kept for the record.**

The client reaches the match (`Join succeeded`, `EnterAircraft`, `ExitAircraft` all present) while
still showing the loading screen, because it is still streaming the island. On the reported machine
it was still creating `LevelActorCluster`s ~36s after leaving the aircraft.

Two related symptoms sit alongside it and are NOT yet ruled in or out as causes:

- `ClientRestart_Implementation failed because WorldInventory is invalid` — 69-87 times in a ~0.5s
  burst, then it stops. See `worldinventory-race-at-spawn`.
- `Failed to find property 'QuickBars'` on the server. Already handled defensively (a missing offset
  returns null rather than the controller's vtable pointer), but it means the player's quickbars are
  never set up on this build.

**The cause was the QuickBars lookup, and the log had been saying so quietly for months.**

`Inventory::GetQuickBars` asked the controller for a property named `QuickBars`. On 7.40 there is no
such property, so it returned null — correctly refusing to read `*(Controller + 0)`, which an older
version of this code did and crashed on. But returning null meant `ServerAddItemInternal` was never
called for a single item, so nothing ever mapped an item GUID to a quickbar slot. The client said so
plainly, once per item:

```
AFortQuickBars::AddItemInternal could not find Item with GUID 092FF850...
World Inventory received                     <- the inventory itself arrived fine
Attempting to add harvesting tool ... to quickbar 2 in slot -3.
```

Then nothing. The player sat on the loading screen waiting for an inventory that could never be
built, while the server-side log showed only `Failed to find property 'QuickBars'` twice — which
reads like a harmless probe.

**The name was the bug, and the answer was already in the same file.** `Inventory::Update` calls
`FortPlayerController.OnRep_QuickBar` — **singular**. A UE4 rep notify is named after the property it
belongs to, so on this build the property is `QuickBar`.

**Fix (`inventory.cpp`).** Three routes, because the NAME is the thing that has already been wrong
once: `QuickBars`, then `QuickBar`, then the actor found by its owner — which cannot be misspelled.
The property result is checked with `IsA(FortQuickBars)` before use, so an offset that happens to
hold something else is ignored rather than handed to `ProcessEvent`; that is precisely the crash the
original comment in this function was written about. The first two lookups are quiet, and one line
records which route won, so the next log says what this build actually calls it.

**What this does NOT explain.** The `WorldInventory is invalid` burst is unrelated and self-heals —
`World Inventory received` appears right after it. And the client genuinely is slow to stream the
island; that part is real and unchanged. See `worldinventory-race-at-spawn`, still open.

**Not verified in play yet** — it needs a match.

### `bumper-music-mute-capped-at-eight-classes` · CONFIRMED · **FIXED — VERIFIED IN PLAY 2026-09-06 (1.8.5)** · *1.8.4 silenced nothing that mattered*

**1.8.4 was supposed to silence the lobby music under the bumper. The music played straight through
it and was merely restarted at the end.**

The mute loop was written `for (i = 0; i < total && gMutedClasses < 8; ++i)` — an arbitrary cap of
eight, added as a safety bound with no reason behind the number. The eight SoundClasses it reached
first were all stingers and point-source variants:

```
Fort_Cine_Music_Stinger   Fort_Music_Stinger_PSM     Fort_Music_Menu_PSM
Fort_Music_Boss_Stinger   Fort_Victory_Music_PSM     Fort_SubMenu_Music
Fort_PointSource_Music_PSM                           Fort_Music_MissionCritical_PSM
```

It stopped there, so `Fort_Music` — the base class the lobby cue actually routes through, per
`Sounds/FortSoundClassesAndModes/` in the pak index — never got the override. The `mix pushed ok`
line was true and meaningless: the mix contained nothing that was playing.

**The second flaw was matching the TRACK.** The component-restart step keyed on the sound's name
containing "music", which happens to hold for `MusicPack_Default_Cue` but is a guess at every pack a
player might equip (`MusicPack_Spooky_Cue`, `MusicPack_Twist_Cue`, …) and at whatever a later season
adds.

**Fix, both halves.** The class override is uncapped, so the base class is always covered. On top of
it, every AudioComponent actually playing music is stopped outright, so the result does not depend on
how the mix is routed. And "playing music" is judged by `USoundBase::SoundClassObject` — the game's
own routing, identical whichever pack is equipped — never by the track's name. At teardown the music
is restarted from the top and the mix popped.

**Proof to look for:** `music: overrode N music sound class(es)` with N well above 8,
`music: stopped MusicPack_X_Cue [Fort_Music]` naming the class, then
`music: restarted … from the top` and `mix popped ok`.

**1.8.5 result: the silencing worked** — 20 classes overridden including `Fort_Music`, and
`stopped Menu_SubgameSelect_Screen_Loop_Cue [Fort_Music_Menu_PSM]`. See the next entry for what it
got wrong at the other end.

### `bumper-restarted-music-the-game-had-finished-with` · CONFIRMED · **FIXED — VERIFIED IN PLAY 2026-09-06 (1.8.6)** · *two soundtracks at once*

**1.8.5 ended the bumper with two tracks playing over each other:** the game-mode selector's loop
and the lobby music.

At the trigger only one thing was playing — `Menu_SubgameSelect_Screen_Loop_Cue`, the selector
screen's loop — and it was correctly stopped. During the bumper's seven seconds the game moved on to
the lobby and started `MusicPack_Default_Cue` of its own accord, silent under the mix. At teardown the
restart list was **everything stopped on show, plus everything currently playing**, so both were
played from the top. The selector's loop belongs to a screen the player had already left; the game
had finished with it, and putting it back was the bug.

**Fix.** The game's own state decides. The restart list is only what the game *still* has playing;
anything it has moved on from stays stopped. One exception guards against a silent lobby: if nothing
at all is playing at teardown, what was stopped on show goes back (logged as `the game started
nothing of its own`).

The general shape, worth remembering: it is safe to take something away from the game for a moment,
and not safe to decide on the game's behalf that it should come back.

**1.8.6 played session: confirmed working by the player.** The bumper plays with its own sound, the
game's music is silent underneath it, and one track — the lobby's — starts from the top when the clip
ends. That closes the bumper feature: trigger, unskippable display, off-switch, audio and music
handover are all verified in play.

### `bumper-off-switch-never-worked` · CONFIRMED · **FIXED 2026-09-06 (ships in 1.8.2)**

`BumperEnabled()` built the marker path as `L"\ProjectNova\bumper.off"`. `\P` is an invalid escape
and `\b` is backspace, so it checked a garbled path and always answered "on". The compiler warned
(C4129) and the warning was in the build output of every release since 1.7.2. Fixed with `\\`; the
Settings switch that writes the marker (`bumper.rs`, new) lands in the same release, so this is the
first build in which the switch can do anything.

### `bumper-build-slept-on-the-game-thread` · CONFIRMED · **FIXED 2026-09-06 (ships in 1.8.2)**

The widget build ran on the game thread (via the ProcessEvent detour) and, finding no
PlayerController, did `Sleep(3000)` up to 40 times — on the thread that creates the PlayerController.
It did not deadlock in practice only because the task happened to be scheduled after the frontend was
up. The wait now lives on the worker in `ShowBumper`: the game-thread pass returns `kBuildNoPlayer`
and the worker reschedules it 3 s later.

---

### `worldinventory-race-at-spawn` · CONFIRMED · **open — mitigated, not fixed**

At every match spawn the client logs `ClientRestart_Implementation failed because WorldInventory is
invalid` — **342 times in a 3.5-second burst**, then stops. The six
`AFortQuickBars::AddItemInternal could not find Item with GUID` errors land in the same millisecond
the burst ends, so they are the tail of the same event rather than a separate bug.

`helper.cpp:705` already mitigates it: the controller's WorldInventory is `ForceNetUpdate`d before
`Possess`, because Possess fires `ClientRestart`. That is not sufficient — the inventory is a separate
actor on its own channel, and the client cannot resolve the controller's pointer until that channel
has opened.

**Why it is not being changed blind.** It is the spawn path. It self-heals in 3.5 seconds, and a
wrong change there means players do not spawn at all. Fixing it properly needs a way to reproduce and
measure in-match, not a plausible-looking edit.

---

### Findings from the same session that are NOT ours

Recorded so they are not re-investigated. All were captured by the dashboard and traced to source.

| symptom | count | verdict |
|---|---:|---|
| `SendToParty failure` / `UpdateParty request failure` | 10 | **Client startup race.** Both clusters fire ~400 ms BEFORE `OnLoggedIntoXmpp`, which then updates party data successfully. The client attempts a party config update before its own XMPP login completes. |
| `AFortPoiVolume::PostInitializeComponents … GetBrushComponent(): None` | 115 | **Headless-server artifact.** 115 on the gameserver, **0 on the client** — consistent with `-nullrhi`, which does not build brush components. A consequence of using the game client as a server. |
| `Couldn't find file for package …LootQuotaData` / `…LootPackages_Client` / `…GgAbilityModifier_Alt` | 12 | **Absent from the build.** Nothing of ours references them — grepped both the backend and Reboot. The client asks on its own and continues. |
| `unable to load AthenaProfile` | 1 | Once, 33 s into startup, before the profile had been fetched. Transient ordering. |
| `Invalid chunk size` / `Requested read of -N bytes` | 64 | Corrupt local replay files on that machine. Client-side, cosmetic. |

**And the headline the dashboard earned:** across a full played session, **BACKEND-source failures: 0**.
No 4xx, no 5xx, no unrouted path. Every diagnostic on the board came from the game engine.


### `curl-setopt-null-deref` · CONFIRMED · **FIXED 2026-09-06** · *new, found while fixing the above*
`InitializeCurlHook()` printed **"Failed to find CurlSetOptAddr! But we will go ahead.."** and
installed the detour anyway. That was not a degraded mode, it was a guaranteed crash:

```
CURLOPT_SSL_VERIFYPEER -> CurlSetOpt_(...) -> CurlSetOpt(data, option, arg)
CURLOPT_URL            -> CurlSetOpt_(...) -> CurlSetOpt(data, option, arg)
anything else          ->                     CurlSetOpt(data, tag, arg)
```

`CurlSetOpt` is a plain function pointer initialised to `nullptr` (`curlhook.h:13`) and **no path
checks it**. Installing the detour with it unresolved calls through null on the first
`curl_easy_setopt` the game makes — during startup, every time. Now refuses to install, sets the
failure status and raises `VERSION_MISMATCH`. The game then runs unredirected and says why, which is
recoverable; a null-deref inside a curl call is not, and looks like the game crashing on its own.

**Bearing on `nova-303-request-escape`: WITHDRAWN 2026-09-06, same day it was raised.** This was
offered as a candidate explanation for the unexplained 1.4.3 inline-hook crash — a null `CurlSetOpt`
being survivable under VEH but fatal under an inline hook. `git show 69ac12f` disproves it: 1.4.3
carried the same three `CurlSetOpt` fallback signatures the code has now, and the pointer resolves on
7.40 (redirection works), so it resolved then too. The guard stands on its own merits; it explains
nothing about 1.4.3.

### `minhook-null-aliases-all-hooks` · CONFIRMED · **FIXED 2026-09-06**
`MH_ALL_HOOKS` is `#define`d to `NULL` (`vendor/MinHook/MinHook.h:88`), so `MH_EnableHook(nullptr)`
means *enable every hook created so far*. `Hook()` now refuses a null target and reports it.

Worth recording precisely: it was **unreachable in the shipped build** — `USE_MINHOOK` is commented
out in `settings.h`, so the VEH branch is what compiles. The grade was right and the reachability was
never stated. Fixed anyway, because "safe because of one commented-out `#define`" is not a property
to rely on.

### `cobalt-reports-success-unverified` · CONFIRMED · **FIXED 2026-09-06**
`Hook()` returned `void` and discarded both MinHook status codes; `InitializeCurlHook()` returned an
unconditional `true`. So "Cobalt v0.1 initialized sucessfully" was printed whether or not anything
had been hooked. `Hook()` now returns a result, both status codes are checked and named, and the
caller's existing failure path — which was correct all along and simply unreachable — now runs.

### `cobalt-logs-bearer-tokens` · CONFIRMED · **FIXED 2026-09-06** · *both halves now closed*
The remaining half was the plaintext token in `cobalt.log` **on disk** — a file players are routinely
asked to send when something breaks, which is exactly when a live token gets pasted into a chat.

`Cobalt::Log::WriteLine` now redacts every line through `Nova::Diag::Redact`. That is the only choke
point needed: `std::cout` is redirected into `QueueStreamBuf`, which calls `WriteLine` per line, and
**both** consumers — the file blob and the JSON upload body — are built from the queue it fills.
Reuses the existing redactor rather than adding a second: `tests/test_redact.cpp` covers it (11 cases
plus a Cobalt/Reboot drift check, all passing), and two implementations would drift.

### `cobalt-stamp-frozen` · CONFIRMED · **FIXED 2026-09-06**
The banner used `__DATE__ " " __TIME__`, which is **log.cpp's** compile time — and log.cpp changes far
less often than dllmain.cpp, so two genuinely different builds introduced themselves identically.
Now reads the DLL's own last-write time via `GetModuleHandleEx` + `GetFileAttributesEx`, which
changes whenever the linker runs regardless of which source file caused it. Falls back to the macros
if the module path cannot be read.

This matters more than a P3 usually would: this project's recurring failure is a component being
older than everyone assumes, and the banner is the one place that should have said so.



### `trap8-systemic-unguarded-offsets` · CONFIRMED · **INSTRUMENTED 2026-09-06 · still open**
307 lookup sites (re-counted; the register said 299) treat `GetOffset`'s return of **0** as a usable
offset. It means both *"this member does not exist on this build"* and *"it exists and it is the
first one"*, and the caller cannot tell which — so the standard pattern silently reads the start of
the struct and then dereferences it.

**Not theoretical:** `harvesting-wrong-property-name` was exactly this shape, and cars could never
yield materials because of it.

**Why this is not "fixed" by editing 307 call sites.** That is a mechanical change across a
gameserver that cannot be tested in this environment, where a wrong offset is a crash on a player's
machine. The change would be far more dangerous than the bug. So the work done is the part that
makes fixing them *possible*, and none of it alters a single decision the code makes:

| | |
|---|---|
| **All failures are now recorded** | `GetProperty` and `GetPropertySlow` call `Offsets::NoteMissing()` on every miss — **including when the caller suppressed the warning**, which is how probes hid theirs. Deduplicated by (owner, member), thread-safe. |
| **And reported, once, after startup** | `Offsets::Report()` runs from `dllmain.cpp` right after `"Initialized"` and prints every distinct miss with the owning class named. |
| **The owner is resolved LATE, on purpose** | `NoteMissing` stores the `UObject*`, not its name. `GetName()` is a `ProcessEvent` into `KismetSystemLibrary`, and the record path runs from `static auto` initialisers whose timing is arbitrary — possibly before the engine can service that call. Doing engine work on an error path, to describe the error, is how a diagnostic becomes the outage. |
| **A safe accessor exists for migration** | `UObject::GetOffsetChecked()` returns **-1** for an absent member (not 0, which is valid), asks `GetProperty` rather than inferring from a returned 0, and returns -1 rather than crashing on a null `this` — `FindObject` returns null for a class a build lacks, and calling straight through it is the easiest mistake here. |
| **One site migrated** | `harvesting.cpp`'s `ParamOffset` now uses it, so there is one implementation of the pattern rather than two. |

The old warning text was `"Failed to find3 <member>"` — no owner, a tag nobody can grep, and one
line in a log full of them. Now `"Failed to find property 'X' (see the offset report)"`, with the
owner in the report where naming it is safe.

**What is still open:** the other ~306 sites. **The next step is not to edit them blindly** — it is
to run a match, read the report, and migrate the ones that actually fail on 7.40. That list has never
existed before; now it does. Note that not every entry will be a defect: a lookup on a class that
legitimately lacks an optional member appears too.

### `harvesting-guard-disabled-all-harvesting` · CONFIRMED · **REGRESSION I SHIPPED IN 1.6.4 · FIXED 2026-09-06**
The self-guarding rewrite of `harvesting.cpp` in 1.6.3/1.6.4 included `DamageOffset < 0` in its
refuse-to-read guard. On 7.40, `/Script/FortniteGame.BuildingActor.OnDamageServer` has no findable
`Damage` property — proven by the shipped build's own log, which is the instrumentation working
exactly as intended and immediately catching its author:

```
[Harvest] BuildingActor.Damage: neither 'Damage' nor '(none)' found - harvesting disabled for it
```

**`BuildingActor` is every tree, wall and rock in the game**, so that guard disabled ALL harvesting
for anyone who took 1.6.4.

**Why the guard was wrong, and it is a reasoning error not a typo.** `Damage` feeds exactly one
thing — `bHitWeakspot = Damage == 100.f` — while the material amount comes from the game's own
`PotentialResourceCount`. A missing `Damage` therefore means *"cannot tell whether that was a weak
spot"*, not *"do not harvest"*. The previous code read offset 0 and worked fine, because an
unreliable weak-spot flag is the entire cost. **I treated a cosmetic value as fatal, which was
strictly worse than the bug being guarded against.**

Fixed by splitting the guard along what is actually dereferenced:

- `InstigatedBy` and `DamageCauser` are read as `UObject*` and handed to `IsA()`. A bad offset there
  is a garbage pointer and a dead match — still fatal, still refuses.
- `Damage` is read as a float for one comparison. Unusable offset now yields `0.f`: not a weak spot,
  and no out-of-bounds read either — better than the old code, which dereferenced offset 0 blind.

Also removed `!Damage` from the null test: it was a pointer computed as `(Parameters + offset)`,
which can never be null, so that condition tested nothing.

**The lesson, which is the part worth keeping:** a guard has to be justified per-field by what the
value is *used for*, not applied uniformly because all three came from the same helper. And the
reason this was caught within hours rather than by a player report is that the same change shipped
the logging that named it.

### `harvesting-wrong-property-name` · CONFIRMED · **FIXED 2026-09-06** · *consequence upgraded from PLAUSIBLE to certain*
All six Car parameter lookups in `harvesting.cpp` asked for `"InstigatedBy"`. The commented-out
originals beside them named `DamageCauser` and `Damage`, and the `BuildingActor` block immediately
below does it correctly — so the intent was never in doubt.

**The consequence is not "likely no materials", it is unconditional.** `DamageCauserOffset` equalled
`InstigatedByOffset`, so:

```cpp
auto InstigatedBy = *(UObject**)(Parameters + InstigatedByOffset);   // the controller
auto DamageCauser = *(UObject**)(Parameters + DamageCauserOffset);   // the SAME controller
...
if (!DamageCauser->IsA(FortWeaponPickaxeAthenaClass) && !DamageCauser->IsA(MeleeClass))
    return false;
```

`InstigatedBy` has just passed `Helper::IsPlayerController` on the line above, and a PlayerController
is never a pickaxe or a melee weapon — so that early return fired on **every** car hit and `Harvest`
was unreachable for `Car_DEFAULT` and `Car_Copper`. `Damage` pointed at the same slot too, making a
`float*` out of half a UObject pointer; it escaped being dereferenced only because the function
returned above it, which would have become a live crash the moment the class check alone was fixed.

Independently confirmed against the shipped binary: it contains the string `DamageCauser` exactly
**once** — the single correct `BuildingActor` lookup. The rebuilt DLL contains it four times.

**SELF-GUARDING, because none of this can be tested here.** A match cannot be run in this
environment and a wrong offset in the gameserver is a crash on a player's machine, so the fix is
built to be safe when it is wrong. New `ParamOffset()` helper:

| hazard | old code | now |
|---|---|---|
| `FindObject` returns null on a build without that blueprint | `Fn->GetOffset(...)` — null dereference | returns -1, logs |
| `GetOffset` returns 0 for both *absent* and *first member* (`trap8-systemic-unguarded-offsets`) | indistinguishable | asks `GetProperty` first, which is null only when genuinely absent |
| the correct name may not exist on some build | n/a | falls back to `"InstigatedBy"` — **exactly today's behaviour**, so a build without the field is no worse off |
| an unusable offset reaching the read | would index before the struct and dereference garbage | `-1` sentinel (not 0, which is a valid offset) checked at the point of use |

So on a build that has `DamageCauser`/`Damage`, cars harvest. On one that does not, behaviour is
byte-for-byte what it was. Neither path can read wild memory.

### `cobalt-sigscan-hangs-forever` · CONFIRMED · **FIXED 2026-09-06**
`dllmain.cpp` `InitializeCurlHook()` retried the `curl_easy_setopt` signature in
`while (!addr) { addr = sigscan(same); Sleep(200); }` — **unbounded**. On any build the signature was
not written for, the game did not fail, it **hung silently forever**. The `if (!CurlEasySetOptAddr)`
check below it was unreachable, and its author had marked it `// impossibel ol`. The caller already
implemented a proper failure path — status line plus message box — which could never run.

Now bounded to 100 × 200 ms (20 s, far longer than module mapping takes), then it logs
"This build is probably not 7.40", sets the failure status, and raises a `VERSION_MISMATCH`
diagnostic from `Source::Version` so an unsupported build appears on the coordinator dashboard as
what it is rather than as a network fault. Built and verified: the new strings are present in
`Cobalt.dll` with a positive and a negative control in the same scan.

### `reboot-dll-present-always-false-for-players` · CONFIRMED · **FIXED 2026-09-06**
`tailscale.rs` `reboot_dll_present()` checked **one absolute path on the developer's machine** and
nothing else:

```
C:\Users\Admin\Documents\backends\_extracted\Project-Reboot-main\Project Reboot\x64\Release\Project Reboot.dll
```

On that machine it answered `true`. **On every real installation it answered `false`** — reporting
the gameserver DLL as missing while it sat correctly bundled under `resources/`. `inject_reboot`
resolved the same file properly (`beside_exe` first), so two functions answered the same question
differently and only one of them was right. Both now share `host::resolve_reboot_dll()`.

### `reboot-authoritative-tree-was-not-the-one-referenced` · CONFIRMED · **FIXED 2026-09-06**
The hardcoded path above pointed into `Documents\backends\_extracted\`, which is **not** where the
shipped DLL comes from. There are five Project Reboot checkouts on this machine:

| tree | built DLL |
|---|---|
| **`Project Nova/Project-Reboot-DLL/`** (in this repo, git-tracked) | **`25011fc5c3de` · 796,672 · 5 Sep — this is what ships** |
| `backends/_extracted/Project-Reboot-main/` | `1f97f85d999e` · 778,752 · 26 Jul |
| `backends/_extracted/Project-Reboot-main_backup-nova/` | — |
| `backends/_backup-reboot-20260720-092843/` | — |
| `backends/Fortnite-GS-Archive-release3/Project Reboot (S3-S18)/` | — |

`DEFAULT_REBOOT_DLL` is gone; the dev-tree fallback resolves `Project-Reboot-DLL/` relative to the
exe. Also corrected in memory, which named the wrong tree.

### `reboot-dll-stale-beside-dev-exe` · CONFIRMED · **FIXED 2026-09-06**
The same defect as `cobalt-dll-three-live-copies`, in a third component and found the same way.
`beside_exe()` is asked first, so a dev-tree launcher injected
`target/release/Project Reboot.dll` — the **26 July** build — while players got the 5 September
bundle. The developer was testing a different gameserver from the one that ships.

`tools/stage-cobalt.mjs` now covers both native DLLs:

```bash
node tools/stage-cobalt.mjs --check           # Cobalt
node tools/stage-cobalt.mjs reboot --check    # Project Reboot
```

**Three components have now had this exact bug** — backend payload, Cobalt, Reboot. The pattern is
always: built to one path, loaded from another, nothing comparing them. Any new bundled artefact
needs its `--check` in the same commit.

### `cobalt-dll-three-live-copies` · CONFIRMED · **FIXED 2026-09-06**
The same "fixed in source, not shipped" failure as `stale-dist-preferred`, in a second component.
`build.ps1 -Deploy` copied `Cobalt.dll` to `target/release` and `target/debug` only — **not** to
`resources/`, which is what `tauri.conf.json` bundles. And `carter.rs` resolves via
`beside_exe("Cobalt.dll")` **first**, so the build output was the one copy guaranteed not to load.

Three different builds were live simultaneously:

| hash | date | path | who loads it |
|---|---|---|---|
| `a62d20cc` | 2026-09-06 | `cobalt/x64/Release/` | nobody |
| `22c87f01` | 2026-09-05 | `src-tauri/resources/` | an installed launcher; shipped in 1.6.0 |
| `84622a61` | **2026-07-25** | `src-tauri/target/release/` | **a dev-tree launcher, first** |

Fixed by `tools/stage-cobalt.mjs`, mirroring `stage-backend.mjs`: it copies the build output to all
five consumed locations and `--check` exits 1 if any differs. Wired into RELEASING.md next to the
backend check.

**The pattern, now seen twice:** a component is built to one path and loaded from another, with
nothing comparing them. When adding any new bundled artefact, add its `--check` at the same time.

Everything in this section is done and tested in source. It reaches players only when a launcher
installer is next built and released. Recorded separately because conflating the two is exactly the
mistake that produced NOVA-AUDIT-013.

| fix | reaches players via | status |
|---|---|---|
| NOVA-AUDIT-014 self-check reads the real game log; NOVA-307 reads `nova-agent.log` | next installer (Rust) | pending |
| NOVA-AUDIT-015 port identity probe | next installer (Rust) | pending |
| all backend fixes on a player's own host agent | next installer, after `node tools/stage-backend.mjs` | payload staged, **release pending** |
| all backend fixes on the coordinator | direct deploy | **DONE 2026-09-05** |

### The coordinator deploy, 2026-09-05 — and a correction

`~/nova-backend` is **not a git checkout**; it was populated by file copy, so "it runs `tsx src/`"
never meant "it is current". Checked rather than assumed on 2026-09-05: it had the 2026-08-15 work
and **none** of the 2026-08-31 work — no `diagnostics.ts`, no `latent.routes.ts`, no URL redaction,
and **no friends ownership guard**. Tailscale Funnel publishes `:8443 → 127.0.0.1:3551` to the open
internet, so `unauth-route-families` was live and remotely reachable, not bounded to localhost as
this document previously implied.

Deployed and verified the same day. Probes against the live box afterwards:

| probe | before | after |
|---|---|---|
| unauth `POST /friends/api/public/friends/{victim}/{attacker}` | wrote the friendship | **401**, nothing persisted |
| unauth `POST /friends/api/v1/{victim}/friends/{attacker}` | wrote it | **401** |
| unauth `POST /epic/friends/v1/{dep}/users/{victim}/blocked/{x}` | wrote it | **401** |
| `eg1~` canary in a URL path, read back from unauthenticated `/nova/api/logs` | served raw | **`eg1~<redacted>`** |
| same canary through `/nova/api/logs/ingest` (NOVA-AUDIT-012) | served raw | **`eg1~<redacted>`** |

Unchanged controls in the same run: timeline 2 408 B, lightswitch 330 B, `versioncheck`
`{"type":"NO_UPDATE"}`, catalog 8 630 B, `oauth/token` still mints. `/nova/api/diagnostics` answers
for the first time on that box. Procedure and probes: [coordinator/README.md](coordinator/README.md).

---

## Do not "fix" these

Recorded because each has already been proposed and rejected on evidence.

- **The 45 s warmup vs 60 s join window.** Shrinking `JOIN_WINDOW_MS` looks obviously right and is
  wrong. `hasLiveGameServer()` feeds both the MMS release and `decideHost`; a shorter window means
  the next player to press Play is **elected host and spins up a second server** instead of joining
  the live one. On a two-person server that converts "B is a bit late" into "A and B never play
  together". It cannot fail safe. Fix the stale comment, not the value.
- **Returning 404 from the not-found handler.** The `200 {}` / `204` shapes are load-bearing. The
  cure for the invisibility is the diagnostics store, not an error.
- **Gating `dedicated_server` behind `REGISTER_SECRET`.** It defaults to `''` and the established
  idiom `if (Config.REGISTER_SECRET && …)` **fails open**, so this closes the finding while leaving
  the route open.

---

## Closed

### `mesh-wrong-tailnet` · CONFIRMED · FIXED 2026-08-15
The launcher decided "connected to the mesh" by testing whether its IP starts with `100.`
(`tailscale.rs:162`). `100.64.0.0/10` is shared CGNAT space, so a machine on *someone else's* tailnet
passed, announced itself, won election, and registered an address nobody could route to. Proven with
a control: `tailscale ping` to the working PC returned a pong in 1 ms; to the laptop, "no matching
peer". Fixed coordinator-side by checking announced addresses against the authoritative Tailscale
device list, **failing open** if the API key is absent or the API is unreachable, and logging once
when verification is off.

### `mcp-unauth-mutation` · CONFIRMED · FIXED 2026-08-15
The `dedicated_server` and `public` MCP route families dispatched the full mutating operation switch
with no auth. Reproduced against a scratch database: an unauthenticated POST rewrote another
account's locker and persisted it; another moved its currency; a third created a profile on disk for
an account that had never registered. Fixed with a `readOnly` mode returning a well-formed empty
envelope. Deployed to the live coordinator and confirmed by positive signal with a control.

### NOVA-AUDIT-001 — `logs-serve-live-bearer-tokens` · CONFIRMED · FIXED 2026-08-31
See [REGRESSION_HISTORY.md](REGRESSION_HISTORY.md).

### NOVA-AUDIT-002 — `diagnostics-evicted-before-readable` · CONFIRMED · FIXED 2026-08-31
### NOVA-AUDIT-003 — `reading-the-log-pollutes-the-log` · CONFIRMED · FIXED 2026-08-31
### NOVA-AUDIT-004 — `deliberate-errors-never-classified` · CONFIRMED · FIXED 2026-08-31

---


---

## Audit — MCP operation coverage vs the 7.40 client

Measured 2026-09-06 by scanning the shipping client for all 149 operation names the endpoint corpus
documents, with controls in both directions (`QueryProfile`, `ClientQuestLogin`, `CreateNewIsland`
PRESENT; `ProtoJuno_CreateWorld` ABSENT). Reproduce with:

```bash
node tools/binscan.js <exe> count $(ls <corpus>/FN-Service/Game/Profile/Operations | sed 's/\.md$//')
```

**84 of 149 exist in 7.40. Nova handles 35** (34 when this was measured; `SetItemArchivedStatusBatch`, for later
versions, was added on 2026-12-26 and is absent from 7.40). The two-way diff is the useful part.

### Nova handles it, but 7.40 does not have it — 7 operations · CONFIRMED · not a defect

`AthenaPinQuest` · `CompletePlayerSurvey` · `CopyCosmeticLoadout` · `DeleteCosmeticLoadout` ·
`SetCosmeticLockerBanner` · `SetCosmeticLockerSlot` · `SetHardcoreModifier`

Mostly *correct* and worth stating as such: `SetCosmeticLockerSlot` / `SetCosmeticLockerBanner` are
the later-era locker path, and Nova also implements 7.40's own `EquipBattleRoyaleCustomization` /
`SetBattleRoyaleBanner`. That is real cross-version support that already existed and was undocumented.

One genuine oddity: **`AthenaPinQuest` is handled and is absent from 7.40**, while
`AthenaTrackQuests` — which the corpus says replaced it — is *not* handled. So the quest-pinning
handler covers a middle era and neither end of the range. Harmless today (nothing calls it), recorded
because it looks like support and is not.

### 7.40 has it, Nova does not handle it — 63 operations · CONFIRMED · mostly correct

These fall to the `default:` branch, which returns an empty-success envelope rather than a 404. That
is the deliberate and right answer for almost all of them: **the large majority are Save the World**
(expeditions, homebase, squads, collection book, crafting, research, world items) **or Creative**
(islands, plot permissions), and Nova is a Battle Royale backend. A 404 would be worse.

The ones that are *not* obviously out of scope, listed so the decision is explicit rather than
implicit:

| operation | note |
|---|---|
| `QueryPublicProfile` | other players' profiles — BR-relevant |
| `ClaimQuestReward` · `UpdateQuests` · `UpdateQuestClientObjectives` | BR challenges. Compare `clientquestlogin-grants-nothing` in P3: quest state is never created, so there is nothing for these to act on either. Same root cause. |
| `EndBattleRoyaleGame` | match-end stats. Corpus marks it **`DedicatedServer ONLY`**, and Nova's `dedicated_server` route deliberately refuses unauthenticated mutations, so this is gated by an existing security decision rather than missing. `EndBattleRoyaleGameV2` is ABSENT from 7.40 — this build is on the V1 side of that boundary. |
| `LockProfileForWrite` · `UnlockProfileForWrite` | also **`DedicatedServer ONLY`**. Empty success is defensible for a backend with no concurrent profile writers. |
| `SetGameplayStats` · `ServerQuestLogin` · `SetMtxPlatform` · `SkipTutorial` | never observed in a session; no evidence any of them is needed. |

### The corpus itself is modern-biased — worth knowing before trusting it on Chapter 1

Scanning the 34 operations Nova handles directly against the client (rather than deriving them by
set arithmetic against the corpus) turned up two that are **in 7.40 and not documented in the corpus
at all**: `EquipBattleRoyaleCustomization` and `SetBattleRoyaleBanner` — which are precisely 7.40's
own locker and banner paths, the ones this deployment depends on every session.

So the 149-operation list is not a superset of what old builds use, and absence from it is not
evidence of anything. Of Nova's 34 handlers, **22 are present in 7.40 and 12 are absent**;
`operations.test.ts` pins both sets and fails if a handler is added or removed without the audit
moving with it.

**Nothing here is being implemented on this evidence.** A literal in a shipping binary proves the
build knows the name, not that any reachable path calls it — and none of these appear in the observed
request log. Recorded so that "Nova handles 34 MCP operations" is not mistaken for coverage.

## Cannot be answered from current evidence

> **Updated 2026-09-05.** Two long-standing items below moved, and one new limit appeared.


1. **Anything about the laptop.** No laptop artifact has ever been examined. Every cross-machine
   claim is a mechanism read out of PC-side code.
2. **Whether a two-machine session has ever worked.** The only end-to-end success on record is the PC
   connecting to *itself* over its own tailnet address.
3. ~~**Whether `social.routes.ts` / `eos.routes.ts` are exploitable in practice.**~~ **Answered
   2026-08-31: yes, and both are now fixed.** Note the shape of the mistake — the finding sat at
   PLAUSIBLE for two weeks because probing it was deferred, and it turned out to be a real P1 that
   took one afternoon to confirm. The remaining unprobed items below deserve the same suspicion.
4. ~~**Whether the coordinator and a host agent can open the same `DB_PATH` concurrently, and
   `database.ts` (999 lines) has never been audited.**~~ **Both answered 2026-08-31.** Measured with
   two real processes on one file: no corruption, no `SQLITE_BUSY` — but **393 of 800 increments
   silently lost** to a read-modify-write, now fixed and re-measured at 800/800. The audit also found
   the tokens table was never purged (201 rows, 100% expired) and a timestamp-format split that makes
   date comparisons in SQL unsafe. See [REGRESSION_HISTORY.md](REGRESSION_HISTORY.md) NOVA-AUDIT-009
   and -010, and [ARCHITECTURE.md](ARCHITECTURE.md) §4.
5. ~~**Whether 7.40 sends the `xmpp` WebSocket subprotocol.**~~ **Partly answered 2026-08-31.** The
   client binary contains `Sec-WebSocket-Protocol` and 27/28 occurrences of `xmpp`, so the machinery
   exists (STRONGLY SUPPORTED). That is not the same as observing the header on the wire for the
   XMPP connection specifically, so `ws-root-path-fabricates-matchmaking` stays open — but the
   cheap remaining step is now just logging `Sec-WebSocket-Protocol` on upgrade in
   `xmpp.server.ts`, not a two-machine experiment.
6. ~~**Endpoint coverage for flows the six retained sessions never exercised.**~~ **Answered
   2026-08-31** — the client's full 83-fragment endpoint table was extracted from the binary; see
   [VERSION_COMPATIBILITY.md](VERSION_COMPATIBILITY.md) §2a. 44 routed, 39 latent-and-unrouted, none
   of them a bug today. Also self-answering at runtime via
   `GET /nova/api/diagnostics?category=MISSING`.

7. ~~**Why the escaped request escapes.**~~ **ANSWERED — and it always was.** The mechanism is
   documented in Cobalt's own source and has been since 2026-08-01: the VEH page-guard hook has a
   one-shot guard bit and a deferred re-arm, so there is a window in which the function is unhooked
   for every thread. See `nova-303-request-escape` above. **The lesson is about method, not about
   curl:** this sat recorded as "cannot be answered" for a day because the investigation searched
   logs and binaries and did not read the source of the component being investigated.

8. **The per-service config key names.** The 7.40 binary has `OnlineSubsystemMcp.OnlineFriendsMcp`
   and friends, so service base URLs are configurable — which would make the redirect independent of
   the hook. The KEY names inside those sections are not established, and guessing them would be a
   Rule 5 violation. **What would settle it:** UTF-16 string extraction around those section names,
   or a 7.40-era `DefaultEngine.ini` from any source that used them.

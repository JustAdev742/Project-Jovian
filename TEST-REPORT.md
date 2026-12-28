# TEST-REPORT

What is verified, how, and what is not. Update with every release. Newest first.

## 2026-12-28 (2.3.0: players in a browser tab can join a host)

**Automated:** backend tests (495 passed) and launcher tests (55 passed, 3 ignored). The browser layer: its test programs and network test give the same
output as on Windows, and 400 generated programs show no difference.

**Verified with the real 1.10 build** (throwaway server, hidden host, the player in a headless Chrome on the same PC)
- the player's own 1.10 ran inside the tab. It signed in, pressed Play and joined through the relay, with no helper program
- it went through the warm-up, rode the bus, jumped out with Space, opened its glider, landed and was still connected 170 s later
- the match server kept 60 updates a second, usual worst gap about 20 ms
- pictures a second on a Ryzen 7 250 with its built-in graphics, 1920 x 1080, lowest settings: 56 in the lobby, 29 to 31 on the island,
  17 to 24 in the air, 30 after landing. As a weak device (1280 x 720, told it has 2 GB): 58 in the lobby, 22 to 30 in the air, 34 on the ground
- a hidden host that waits for players hands back memory it doesn't use when the PC is short: 2.2 to 2.6 GB down to about 0.2 GB

**Fixed on the way**
- the tab froze for good when the bus started, because the layer never told the game where memory ends
- everything in the shade was black: the game couldn't read one size of a picture while drawing another
- the game stopped when it asked again whether something was visible before the last answer had come

**Not verified**
- a tab player on the live server with a real account; host and tab on different PCs; a match played to its end
- real phones and old laptops. Sound doesn't exist in the tab yet
- 7.40: there is no 7.40 on the dev PC

## 2026-12-27 (2.2.1: 1.10 matches play past the lobby)

**Automated, all passing:** backend 483 tests, launcher 54 unit tests.

**Verified with the real 1.10 build** (`tools/buildprobe`, throwaway server, hidden desktop)
- **two games in one match, judged by what the player's game knows:** it joins, the bus opens, it jumps, lands and sees the storm.
  58 to 60 updates a second, usual worst gap 18 to 20 ms. In 2.2.0 the player's game heard of no change after joining
- 100 health and 0 of 100 shield in the lobby, right after the jump and to the end. The game asked for 440 and 172 again at the jump
  and was corrected
- the match keeps running after the player leaves. In 2.2.0 it crashed
- that run used the test build of the match server. The released file differs only by its missing test and log lines; it was run on
  its own: a match opened after 40 s and was still running at 150 s

**Not verified**
- a person playing a 1.10 match to the end; host and players on different PCs
- 7.40: there is no 7.40 on the dev PC
- every version other than 1.10 and 7.40

## 2026-12-26 (2.2.0: 1.10 without teleporting, chat on 1.10, any version can be added)

**Automated, all passing:** backend 483 tests, launcher 54 unit tests. New: `pinned.test.ts` (what 7.40 and 1.10 are sent
must not change by accident), `eras.test.ts` (what each season is sent), `old-chat.test.ts` (chat over plain TCP),
`party.test.ts` (parties on the server, with stand-in players).

**Verified with the real 1.10 build** (`tools/buildprobe`, throwaway server, hidden desktop)
- one game: signs in with the new server code, 27 requests, still running after 45 s
- the hosting chain with chat on: a match is open after 39 s, the 1.10 player is sent there, a 7.40 player is not, chat signs in
- **two games in one match, on the finished 2.2.0 build, with chat on:** the second game joins, loads the island, gets its character,
  walks through the warm-up, rides the bus and jumps out. 56 to 60 updates a second throughout, one correction in about two
  minutes (just after the bus). Before: 21 to 27 updates and 13 to 29 corrections every 10 s. Each game sees the other online in chat
- **the same with all 16 threads of the PC kept busy for 45 s** (17 s of it walking, the rest on the bus): 59 to 60 updates a
  second, no corrections. The build before the last change to `keep_up.rs` dropped to 39 to 44 there. One run

**Not verified**
- two players chatting, or in one party, in game
- a person playing a 1.10 match to the end; host and players on different PCs
- 7.40: there is no 7.40 on the dev PC. `pinned.test.ts` shows that the sign-in settings, lobby, season and profile it is sent
  are the same as before
- every version other than 1.10 and 7.40. The launcher reads the version and picks how to start it; what the game then does
  is not known. Hosting is refused for 2.5, 3.0 to 3.3, 19.40 and Chapter 4

## 2026-12-25 (2.1.1: a 1.10 player gets into the match)

**Automated:** backend `npm test`, all passing (462 tests). New: `everyone-left.test.ts`, a match everyone has left is
replaced instead of keeping the next player waiting.

**Verified with two real 1.10 games on one PC** (`signin.mjs --join`: throwaway server, hidden desktop, joining 127.0.0.1)
- the second game joins, loads the island, gets its character, its own skin and its own pickaxe
- it stays in through the 45 s warm-up and the whole bus ride (about 2 min 15 s), is put out of the bus at the end of the
  route, and is still connected when the storm phase begins (one run watched that far). No crash in the last four joins
- the last of those used the finished 2.1.1 build, watched until the bus was under way
- before the fixes the same test showed both faults: "InvalidParams", then the match server crashing as the player spawned

**Freezes of 5 to 10 s in two of those runs were not Nova.** Another program was using 28 threads on this 16-thread PC. In
the run that recorded it, there was no freeze from the warm-up until its second copy started, and the freezes began then.

**Not verified**
- joining from the player's own launcher through the live server and Tailscale: the test goes straight to the match
- jumping, landing, looting, building, damage, the storm closing, the end of a match
- a host and players on different PCs; more than one player
- 7.40 with this match server: there is no 7.40 on the dev PC. The new hooks are not installed there, and the changed
  replication is not used there

**Known, not fixed:** about 40 world objects per joining player are sent before that player's game has loaded their part of the
island (*"Static actor failed to load"*), mostly building foundations. What a player notices of that is not known.

## 2026-12-25 (2.1.0: Fortnite 1.10 on trial, versions kept apart, Epic's window)

**Automated, all passing**
- backend `npm test`: 453 tests in 34 files. New: a 1.10 player and a 7.40 player never share a server, a host
  or a reservation; each gets their own build id back; 1.7.2 to 2.5 identified by changelist
- launcher unit tests: 1.10 identified from its program file, other 2017 builds still refused; an older
  version's settings are swapped in and the usual ones come back, also after a launcher that closed mid-game

**Verified with the real 1.10 build (`tools/buildprobe`, throwaway server, hidden desktop)**
- signs in: account, party, shop; still running after 60 s. Chat does NOT connect (*"Xmpp IS NOT connected"* in the
  first real session; an earlier version of this line said it did)
- hosts: the match server loads, all but one of the 24 functions it needs are found, UDP 7777 opens about 10 s later
- the whole hosting chain (`signin.mjs --agent`): a 1.10 and a 7.40 player queue, the agent starts the build by
  itself, the 1.10 player is sent to that match and the 7.40 player is not, and stopping it takes under a second
- found by repeating that chain: in one run of five the match server crashed as the match opened. Fixed, and proven
  with a build that forces the same order of events every time (KNOWN_ISSUES, `host-starts-the-match-in-the-menu`)
- a 1.10 host shows a 1536x960 window if started like a 7.40 one, because it ignores `-nullrhi`. Started
  through `hidden_run.rs` nothing appears

**Verified on this PC:** Epic's launcher window is hidden without closing the program (run against the real one).

**First real try, same evening:** the player stayed in the queue for good, although the match was open and they had been
sent "Play". The test's 1.10 player was a stand-in for the queue, so it could not catch this. 1.10 joins only when the
server closes the queue socket with 1000. Fixed on the server (no new launcher); `matchmaker-play.test.ts` covers it over
a real socket, and the real game moved on to finding its match the moment the socket closed with 1000.

**Not verified**
- a person joining and playing a 1.10 match: bus, building, loot, damage, the end. Building edits will not work
  (`ReplaceBuildingActor` is not known for 1.10)
- the hidden Epic window during a real launch from Nova
- the new Cobalt (nine NVIDIA Aftermath functions added for 1.10) on 7.40: there is no 7.40 on the dev PC
- what hosting 1.10 costs once players are in the match. Empty, on the dev PC (16 threads): 21% of the processor,
  5% of the graphics card, 2.4 GB of memory

## 2026-12-25 (2.0.0: community, modes, version check)

**Automated, all passing**
- backend `npm test`: 447 tests in 34 files (community store, routes, admin page and projections; mode matching;
  a used or busy server is never restarted for another mode)
- `fort_version.rs` unit tests: 7.40 accepted; 7.401, 27.11, 44.00 and 2017 builds refused; unreadable builds let
  through; a version split across two reads still found
- accesslint on the running pages: launcher Community screen (a player who can vote, one who cannot), admin
  page, and its vote and event dialogs: no violations

**Verified by use, on a throwaway server (`tools/community-demo.mjs`)**
- launcher: vote, change the vote, sign up for an event, a refused save put back with a message, an
  ineligible player, the smallest window (880×620)
- admin page: duplicate choices refused, the "nobody could vote" warning, HTML in a title shown as text, a
  team switch
- the version check on real folders: the 2017 1.10 build and the live game (44.00) are both refused
- live server start after sleep: 6 s from process start to listening (Render's own start-up comes on top and
  is not in the log)

**Not verified: needs a 7.40 client, and there is none on the dev PC**
- the 2.0.0 game server DLL in a real match. With no mode set it asks for Solo the way it always has, and
  hooks nothing new
- any mode but Solo; separate teams; the match ending on the last team
- whether 7.40 accepts the generated mode menu, news, urgent notice, login message and header
- anything with two players

## 2026-11-08 (1.9.4 → 1.9.6, Phase 0)

**Automated, all passing**
- backend `npm test`: 300 tests (incl. pre-warm 5, boot marker 2, doctor 17)
- doctor `node --test doctor/test/*.test.mjs`: 58
- `node doctor/nova-doctor.mjs verify`: all 8 checks PASS (backend tests + typecheck, staging gates,
  method audit 33/33, 7.40 session replay 22/22, launcher ue4log 26, Cobalt emitter + Reboot drift)
- `tools/fleet-e2e.mjs`: coordinator + agent + live doctor with real processes; a 10-line burst arrives
  as one line ×10
- release checks for 1.9.4, 1.9.5, 1.9.6: served `latest.json` = written, signature = `.sig`, zip md5
  = local build

**Verified in played sessions (this PC hosting and playing)**
- fleet doctor: live lines reach the dashboard (1.9.4)
- lobby pre-warm: server elected from the lobby, ready before Play; queue 62s → 22s (1.9.5)
- phantom host player: the server's own controller gets no pawn (1.9.5)
- 60 Hz: `[Nova] NetServerMaxTickRate 60 -> 60` (1.9.6)
- coordinator deploys: content-diffed identical, probes with a bogus-path control

**Fixed and verified in play (1.9.7 build, installed locally first)**
- loading screen after joining: Athena UI switch, loading screen dropped, bus, exit with pawn
  (2026-11-08 19:21 local). Cause: Cobalt's persistent ProcessEvent hook.

**Also seen working in that match:** chests (loot spawned, weapon picked up and fired), dynamite, the bus and drop.

**Failing in played sessions**
- none known in the solo flow; two-player flows untested

**Not verified**
- anything with two players (parties, duos, global chat between accounts, Solo team damage)
- the injection-on-readiness timing in isolation (it ran; the hang hides whether the match is right)
- any build other than 7.40
- voice (not built)

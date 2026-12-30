# Nova's 64-bit layer

Runs 64-bit Windows programs inside a web page. It turns their machine code into WebAssembly one function at a time, the
first time each function is called. The browser's own compiler then turns that into code for the processor it is on. Around
that sits the part of Windows a program sees: memory, files, DLLs, a window, keyboard and mouse. It is written from
scratch in plain JavaScript and uses nothing from other projects.

**The real 1.10 joins a match in it.** It starts inside a browser tab, signs in to a Nova server, opens its Battle Royale lobby
and joins a match through the relay on a Nova server. The player walks and jumps on the island. It has sound. A whole match hasn't been played to its end. See [How far 1.10 gets](#how-far-110-gets).

## Where it stands (29 December 2026)

**Whole programs work.** Six ordinary Windows programs, built by Microsoft's compiler, print exactly what they print on
Windows: `probe` (the C++ library, files, maths), `crowd` (threads, locks and events), `faults` (deliberate errors), `places`
(the size of the desktop, outlines and who has the mouse), `sounds` (see below) and `hills` (Nova Hills, a landscape with its own window). Nova Hills also runs in a browser tab, with keyboard and mouse.

| Nova Hills, pictures a second | |
|---|---|
| On Windows | 154 to 172 |
| Through the layer | 73 to 132, the lower ones while the PC was busy |

**3D graphics work.** A program's Direct3D 11 calls become WebGPU calls, and its compiled shaders are translated to the
browser's own shader language. Nova Lanterns is a test program for that: shadows, fog, glass, several kinds of texture, compute
and geometry shaders. It reads its pictures and buffers back and prints them as numbers. In the tab, all 240 lines of those
match what the same program prints on Windows with Microsoft's own Direct3D.

| Nova Lanterns, pictures a second | |
|---|---|
| On Windows | 3,660 to 3,994 |
| In the tab | 1,917 |

**Sound works.** A program's XAudio2 2.7 and X3DAudio calls are answered by the layer's own mixer (`sound.mjs`, `mixer.mjs`). All voices lie in
memory that the program and the browser's sound thread share. That thread mixes 128 frames at a time (`page/speaker.mjs`) and waits for nobody, so a slow picture
doesn't make the sound stutter. A test program with 204 lines about voices, loops, filters, effects and directions prints the same as on Windows. The
equalizer matches Windows' own within 0.1 dB. The echo is our own design: tuned beside Windows' reverb, it is within about 1 dB in loudness and about 20 % in length,
but not the same echo. 32 sounds at once with filters and an echo take about 9 % of one processor core. If the browser allows no sound, the voices move on in silence, so a game never waits for one that doesn't end.

Windows tells a program in the middle of its own mixing that a piece of music has ended, and what the program submits right then still plays without a gap. 1.10 counts on that:
it submits each next piece at that moment. A browser's sound thread can't wait for an answer, so the layer announces the end 250 ms ahead. Only the function that is told sees the
piece as over. The music on 1.10's sign-in screen and in its lobby was recorded in the tab and compared with the game's own files, decoded by Chrome: a likeness of 0.99 to 1.00, no
gaps in 15 seconds, and in time to the end.

In whole matches of 1.10, from the lobby over the bus to the glider, 33 voices sounded at once. Recordings of 12 to 14 seconds on the bus, in the fall and after it have no gap. The sound
only breaks for up to 0.1 seconds when the game stands still for seconds, as it does while it loads the lobby or the island. With several cores the game works out its sounds on the
helper core. How much time that leaves to the main one hasn't been measured. With one core they took a sixth of the speed. So there the game plays 16 sounds at once instead of 32
(`au.SetAudioChannelCount`, its own setting), and what is left costs about a twentieth.

**Connections work**, and so do the datagrams (UDP) that a match sends. A tab can't open either itself, so a second worker carries
them. A test program that uses both prints the same 49 lines as on Windows. There are two ways out of the tab:

- **From Nova's server, with nothing else on the PC.** The part of the launcher's proxy that 1.10 needs runs inside the tab
  (`door.mjs`) and talks to Nova directly. When several players share a match, its datagrams go through a relay on Nova's server.
- **From `serve.mjs` on the player's own PC.** A small go-between there passes on what is meant for Nova, and nothing else.

**It gives the same answers as the real processor.** More than 100,000 random pieces of machine code since the last large
change, with one difference that is not a mistake (see "not a number" under the limits).

**Speed.** Measured in Node, which has the same WebAssembly engine as Chrome, on a Ryzen 7 250:

| Test | What it does | Share of the PC's full speed |
|---|---|---|
| mixing | 64-bit multiplying | 109 % |
| blocks | copying and comparing memory | 98 % |
| physics | decimal numbers one at a time | 93 % |
| primes | whole numbers and memory | 79 % |
| sorting | branches that are hard to guess | 87 % |
| calling | a function that calls itself | 89 % |
| matrices | 4x4 matrices, a call for each | 51 % |
| objects | calls through pointers, as Unreal's objects make | 46 % |
| together | | 79 % |

These move by about 10 % from run to run. Above 100 % means that the browser's compiler did better on that loop than
Microsoft's. The first call of a function is slower, because it is translated then.

What keeps it quick:

- **Calls follow Windows' own rules.** Through a pointer, a function gets four numbers and four decimals, and hands the other
  registers back as they were. Code that keeps to this stores only what the rules say can be looked at, and saved registers that nobody
  misses are never written to the stack. Code that was unpacked while running, or that ends in an unusual way, still stores everything.
- **Graphics programs are compiled beside the game.** Only the thread that draws with a new one waits. The list of them stays in the
  browser, and the next visit compiles them while the game loads.
- **Files are brought beside the game.** Only the thread that reads waits, and the next piece is on its way already.
- **Small buffers share pages.** The graphics card sets aside at least 64 KB for each buffer, and 1.10 makes about 38,000. Packed together they
  took the graphics process from 3.2 to 1.3 GB at the same point of a match.
- **Only the used part of a large buffer goes to the graphics card.** The lobby sends 355 KB for a picture, down from 2,446 KB.
- **Text search is WebAssembly**, 80 times faster than before. Microsoft's C library uses it all the time.

## How far 1.10 gets

`node serve.mjs 3572 <your 1.10 folder>` offers the player's own copy on the page. It stays on their PC: the tab reads the pieces it
needs, and no file of the game is in this repository. Nova's server has a page like it at `/play`. In the tab, 1.10 has:

1. unpacked its own code and passed its own checks,
2. started Unreal Engine 4.19, with 24 threads,
3. opened its .pak files and loaded its settings and languages,
4. loaded its own DLLs (PhysX and others),
5. opened its window and drawn its start-up screen,
6. started Direct3D 11 through the layer,
7. finished starting the engine and loaded its lobby map,
8. shown its loading picture, then its first 3D screen ("Patching…"),
9. **signed in to a Nova server**, with its profile, friends, chat and party. This was tried with a test server on the same PC,
10. shown a welcome message from Nova, at about 48 pictures a second,
11. **reacted to the mouse**: its messages close, and its game select screen opens,
12. **opened the Battle Royale lobby**, with the player's character, and its Locker tab,
13. **joined a real match** on a hidden host, through the relay of a test copy of Nova's server on the same PC. The island, the map, the timer,
    health and items are drawn, and the player walks and jumps,
14. **rode the bus, jumped out, opened its glider and landed** in that match,
15. been **played with fingers** on a phone-sized screen, from the small copy that a phone keeps: menus, walking, looking, jumping, building,
16. **run a match by itself**, with no launcher and no other PC: island, bus, jump, glider, landing and the storm.

See [How fast it is](#how-fast-it-is) for the speeds.

The first message took between one and a half and three and a half minutes to appear. The translated code stays in the browser,
and is only used while both the layer and the game's code are unchanged.

Still to build, roughly in this order:

- **A whole match.** Nobody has played one to its end in the tab yet.
- **Shadows of lamps.** Four of the lobby's geometry shaders draw all six sides of a lamp's shadow at once. The layer can't do that
  yet and leaves those shadows out.
- **C++ exceptions** (`catch` and `__try`). Handlers that a program registers itself already work.
- **Controllers and the microphone.** The game is told there are none.
- **Memory.** A tab gives a program 4 GB at most. The game's own blocks reached 1.5 GB while it loaded the island.

**What it needs.** Measured on a PC with 15 GB. In a match with three cores, the tab reached 4.6 GB and the browser's graphics process 2.3 GB. In phone mode with
one core it was 3.5 GB and 2.3 GB. Sound adds about 0.3 GB. The game's own data is about 1.9 GB of that, so a match can't get below 2 GB. Phones with less than 6 GB will probably run out.

On a device with less than 4 GB for the browser, or with four processor threads or fewer, the game gets a smaller screen: 1280 × 720 on a computer, and on a phone 1280 dots across in the
shape of its own screen. It is also told how little memory there is, and the layer keeps fewer pieces of files at hand. The browser has to support pausing WebAssembly
(JSPI) and WebGPU. Without them the page can't run the game. Chrome on Android 12 or newer has both on most phones.

**Safari.** Safari 27 has both too, but it can't pause a program behind a jump from one WebAssembly module into another: it stops with
"JSPI stack scan failed" on a PC, and on an iPhone the tab closes. So `jumps.mjs` knows Safari by its name and writes every jump there as a call. An iPhone counts
as a device with 3 GB and one core, because Safari doesn't say how much memory there is. No iPhone has shown the game's picture yet.

Safari also gives a worker little call stack, about 512 KB on an iPhone. So a function only takes room for the registers it uses, branches are
written from a list instead of one call inside another, and on Safari the program pauses while a new function is translated, which gives that a
call stack of its own. `test/deep.mjs` checks the branches.

And Safari cleans up a worker's used memory only when it has grown by about as much as was there before, counting the 2 GB of the program: more
than 1 GB of rubbish piles up first, and an iPhone closes the tab. `tidy.mjs` gives buffers back at once and gets the browser to clean up.

**How long it takes to load.** About two minutes to the first window of the lobby on the first visit, and one minute after that. The first start
after a change to the layer takes twice as long, because everything is translated again.

### How fast it is

Pictures a second of the real 1.10, on a Ryzen 7 250 with its small built-in graphics chip, lowest settings, with the match server on the same PC:

| | Computer, 1920 × 1080, three cores | Phone mode, 1280 × 576, one core |
|---|---|---|
| Lobby | 56 to 58 | 47 to 59 |
| On the bus | 54 | 42 to 46 |
| Jumping out, with over 2,000 draws | 34 | 28 to 35 |
| In the air and on the ground | 40 | 32 to 53, by how much is in view |

These were measured before there was sound. With sound, and while another program was compiling on the same PC, it was 58 to 60 in the lobby, 29 to 37 on the bus, 37 to 47 high in the air and 25 to 34 low over trees (up to 2,700 draws) on a
computer with three cores (held to 4 GB of memory), and 24 to 31 in busy views in phone mode. The bus was
slower than in the table. The views differed and the other program took part of the processor, so this doesn't say how much of that is the sound.

With the picture stepped down to 1200 × 672, computer mode ran at 51 to 58 on the starting island, with 1,520 draws. Gliding over open sea, with about 430 draws, it is 58 to 59. "Phone mode" is this PC held to what a phone gets. A phone's processor is slower, and **no real phone or old
laptop has been tried.**

What made the difference:

- **Several cores** (`core.mjs`, `common.mjs`). The game's own thread, the one that draws, and its helpers each get a processor core. This is on for
  computers with four threads and 4 GB or more. `#cores=1` to `#cores=4` at the end of the address chooses. ARM processors, so phones, keep one: they order
  memory in another way than the game expects, and that can't be tested here.
- **A painter of its own** (`brush.mjs`, `painter.mjs`). The game writes its drawing down in shared memory, and another worker carries it out.
- **No waiting for what is hidden.** Unreal asks the graphics card which things are behind others, and with one card it waits for the answer about the picture before.
  That cost up to 3.3 of every 5 seconds. The layer tells it that there are two cards, and then it uses the answers from one picture earlier and never waits.
- **The picture follows the chip** (`page/pace.mjs`). If the graphics chip is what holds the game up, and it is slower than 45 a second, the picture gets smaller in steps, down to 62 %. It grows back when there is time to spare.

Chrome picks the small graphics chip of a laptop that has two. Windows changes that under Settings > System > Display > Graphics, for Chrome.

## The page: your own copy, kept in the browser

The page needs neither the launcher nor an account:

1. The player chooses the folder of their own copy once. `fort.mjs` says which version it is.
2. `page/keeper.mjs` saves it in the browser's own storage. Every 256 KB is compressed by itself (`pack.mjs`), so any part can be read
   alone. Parts that no match needs are left out (`page/pieces-1.10.json`), with films, anti-cheat and crash files: 17.4 GB become 3.5 GB on a computer. Saving can stop at
   any moment and goes on from there. Nothing is uploaded, and Nova never hands out a game.
3. **Play** starts it. Without signing in, the player is a guest: Nova's server makes up an account that is never copied to the
   lasting database and is cleared after a day (`Main backend/src/services/play/guest.routes.ts`). Signing in keeps the progress.

A browser without room for the copy, or without that kind of storage, plays from the folder.

**On a phone** (`page/carry.mjs`, `page/share.mjs`). A phone can't hold the game's folder, so a computer that has the game saved sends it a smaller copy of 2.2 GB, with pictures in the
format of phone chips. The two find each other with a code. Nova's server only introduces them (`pair.routes.ts`): the game goes from one to the other directly, on the
same network, or by way of a file. In a match there are buttons for fingers (`page/touch.mjs`). They step aside when the game shows a menu.
1.10 has no touch controls of its own to switch on. Its program holds only Unreal's general touch code, and the pictures for that aren't in the game's files.

**Hosting.** The tab runs the match itself. No PC and no launcher are needed. Pressing Play loads Nova's match server (`match/1.10.dll`, built from
`Project-Reboot-DLL` with `NOVA_PLAY` and `NOVA_TAB`) into the game that is already running, and the player is both host and player.

- The match server has to take over functions of the game. On Windows it rewrites the game's code. Here it asks the layer (`NovaTurn`), which
  sends the call elsewhere while translating. `turns.mjs` lists the places where 1.10 needs that.
- `matchmaker.mjs` answers the game's matchmaker inside the tab. If somebody else's match can still be joined, the tab joins that one instead.
- Others can join until the bus leaves. Their traffic goes through the relay on Nova's server (`home` in `carrier.mjs`).

## When something is missing

An instruction that the layer doesn't know gives the program the error that a real processor gives. A Windows function that is
not there answers that it failed. A function whose code can't be translated is tried again by itself, and then counts as an
instruction that does not exist. A thread that the game can do without ends alone. Each of these is reported once
(`tab-missing` in Nova's doctor), and the page lists them under **Details** when a game stops. The tests run without this, so there a gap still stops at once.

## Trying it

It needs Node 24 and Visual Studio 2022 with C++. From this folder:

```
bench\build.cmd
programs\build.cmd
node test/prove.mjs
node test/windows.mjs
node test/network.mjs
node test/door.mjs
node test/fort.mjs
node --experimental-wasm-jspi test/rare.mjs
node --experimental-wasm-jspi test/known.mjs
node --experimental-wasm-jspi test/lost.mjs
node --stack-size=200 test/deep.mjs
node test/pack.mjs
node test/pace.mjs
node test/touch.mjs
node test/sound.mjs
node --experimental-wasm-jspi test/mouse.mjs
node --experimental-wasm-jspi test/cores.mjs 3
node --import "data:text/javascript,globalThis.novaJumps=false" test/prove.mjs
node bench/run.mjs
node serve.mjs
```

The last one shows the page at `http://127.0.0.1:3572/page/`, on this PC only. **Open a program** runs an `.exe` of your own;
choose the files it needs at the same time. The browser must be able to pause WebAssembly (JSPI), as Chrome and Edge do.

`prove.mjs` makes random machine code, runs it on the real processor and through the layer, and compares every register,
defined flag and byte of memory. When something differs it names the instruction. Run it before believing any speed.

`rare.mjs` checks the instructions that programs hardly ever use against Intel's manual, `known.mjs` that every instruction the layer can
read can also be carried out, `lost.mjs` that one function the browser refuses doesn't end the program, and `pack.mjs` the saved copy of a game.

`pace.mjs` checks the picture's size, `touch.mjs` the buttons for fingers, `mouse.mjs` when a game has the mouse to itself, and `cores.mjs` runs the example programs on several cores.
`carry.mjs` and `repack.mjs` (the copy for a phone) run in a browser: `new Worker('../test/carry.mjs', { type: 'module' })` in the page's console.

`network.mjs` runs a small program that opens connections, on Windows and through the layer, against the same small server on this PC.

`missing.mjs` finds the instructions in a program that the layer doesn't know, without running it. A program that is packed on disk,
as 1.10 is, needs a copy of its unpacked memory (`--memory <file>`).

After a change to the page or the layer, `node ../tools/stage-play.mjs` copies them into the server. A server test fails if they differ.

Node has no WebGPU, so the graphics test runs in the browser. Open the page and enter this in its console:

```
const w = new Worker('../test/graphics.mjs', { type: 'module' }); w.onmessage = (e) => e.data.done && console.log(e.data); w.postMessage({})
```

It compares Nova Lanterns with `bench/out/lanterns-windows.txt`, which `lanterns.exe --check` writes on Windows. For a report of
what each thread is doing while a program runs, open the page with `#watch` at the end of its address and look at `threads` and
`said` in the console.

## The files

| File | Job |
|---|---|
| `decode.mjs` | reads one instruction |
| `flow.mjs` | finds a function's code, its loops, which registers and flags matter where, and small functions to put inside others |
| `translate.mjs` | writes the WebAssembly for one function |
| `rare.mjs` | instructions that programs hardly ever use, done outside WebAssembly: x87, MMX, strings that run backwards |
| `core.mjs`, `common.mjs` | which processor core this is, and what all of them share |
| `wasm.mjs` | the WebAssembly file format |
| `machine.mjs` | memory, loading programs and DLLs, translating on first use, code that changes itself |
| `threads.mjs` | whose turn it is, and what each thread waits for |
| `windows.mjs`, `system.mjs` | Windows' own functions, as far as they exist here |
| `objects.mjs` | objects that Windows hands out (COM), such as its image reader |
| `modules.mjs` | the list of loaded programs and DLLs, laid out in memory as Windows does, for programs that read it themselves |
| `direct3d.mjs` | Direct3D 11 and DXGI, as the program sees them |
| `interfaces.mjs`, `formats.mjs` | the order of Direct3D's functions, and its picture formats |
| `shaders.mjs` | turns a compiled shader (DXBC) into WebGPU's language (WGSL) |
| `gpu.mjs` | the WebGPU side: pictures, buffers, pipelines, drawing, reading back |
| `brush.mjs`, `painter.mjs` | drawing in a worker of its own: what is written down, and what carries it out |
| `drawing.mjs` | drawing without a graphics card (GDI), for start-up windows |
| `network.mjs` | Windows' network functions (Winsock) |
| `wire.mjs`, `carrier.mjs`, `between.mjs` | how a connection leaves the tab: shared memory, a worker with a WebSocket, and the go-between on the PC |
| `door.mjs`, `chat.mjs` | the launcher's proxy, inside the tab: Nova's server is reached with nothing else on the PC |
| `fort.mjs` | which Fortnite a folder holds, by the launcher's rules, and what Nova knows about it |
| `report.mjs` | sends what goes wrong to Nova while it happens, as the launcher does, without logins or names |
| `space.mjs` | hands out the program's memory |
| `redirect.mjs` | sends the game's requests to Nova, as the launcher does on a PC |
| `saved.mjs` | remembers translated code for the next start |
| `pack.mjs`, `repack.mjs` | the player's copy of a game, compressed, in the browser's storage, and its pictures made fit for a phone |
| `page/keeper.mjs`, `page/shelf.mjs` | saves that copy, and the translated code |
| `page/carry.mjs`, `page/share.mjs` | brings the copy to a phone |
| `page/pace.mjs`, `page/touch.mjs` | the picture's size, and playing with fingers |
| `page/pieces-1.10.json` | which parts of 1.10 a match needs, made by `../tools/pick-pieces.mjs`. Numbers only, nothing of the game |
| `page/`, `serve.mjs` | the web page, and a small server to try it |
| `programs/` | the example programs |

## Known limits

- Instructions still missing: AVX, SHA and AES, which programs are told this processor doesn't have. The old floating-point
  unit (x87) counts with 64 bits, not 80.
- Several cores only where the processor orders memory as x86 does. On others, threads take turns on one core. Memory stops at 4 GB.
- Direct3D: no tessellation, and geometry shaders only when all they do is choose a layer. 16-bit normalised pictures are read
  without smoothing where the browser can't smooth them.
- "Not a number" results have many bit patterns, and WebAssembly does not promise which one comes out. A program that looks
  at those bits can see a difference.
- `rcpps` and `rsqrtps` give exact answers, where real processors give about 12 correct bits.
- It notices changed code when a program asks Windows to make it writable, or runs code that could not be read before. A
  program that rewrites its code without either keeps running the old version.
- A shader can't read the size and layer of a picture that is being drawn on, as in Direct3D. Other sizes and layers of the same
  picture can be read: that is how games make smaller copies, and how 1.10 works out the light of its sky.
- It trusts a program not to overwrite its own saved registers or return addresses through a stray pointer.
- The network: only Nova's addresses and the match a player was given. The relay drops datagrams when it falls behind, and allows each
  player 96 KB a second and each match 100 players.
- Where a browser won't give a program the mouse, dragging looks around instead.

# Nova's 64-bit layer

Runs 64-bit Windows programs inside a web page. It turns their machine code into WebAssembly one function at a time, the
first time each function is called. The browser's own compiler then turns that into code for the processor it is on. Around
that sits the part of Windows a program sees: memory, files, DLLs, a window, keyboard and mouse. It is written from
scratch in plain JavaScript and uses nothing from other projects.

**The real 1.10 joins a match in it.** It starts inside a browser tab, signs in to a Nova server, opens its Battle Royale lobby
and joins a match through the relay on a Nova server. The player walks and jumps on the island. There is no sound yet, and a whole match hasn't been played to its end. See [How far 1.10 gets](#how-far-110-gets).

## Where it stands (28 December 2026)

**Whole programs work.** Five ordinary Windows programs, built by Microsoft's compiler, print exactly what they print on
Windows: `probe` (the C++ library, files, maths), `crowd` (threads, locks and events), `faults` (deliberate errors), `places`
(the size of the desktop, outlines and who has the mouse) and `hills` (Nova Hills, a landscape with its own window). Nova Hills also runs in a browser tab, with keyboard and mouse.

| Nova Hills, pictures a second | |
|---|---|
| On Windows | 154 to 172 |
| Through the layer | 73 to 132, the lower ones while the PC was busy |

**3D graphics work.** A program's Direct3D 11 calls become WebGPU calls, and its compiled shaders are translated to the
browser's own shader language. Nova Lanterns is a test program for that: shadows, fog, glass, several kinds of texture, compute
and geometry shaders. It reads its pictures and buffers back and prints them as numbers. In the tab, all 230 lines of those
match what the same program prints on Windows with Microsoft's own Direct3D.

| Nova Lanterns, pictures a second | |
|---|---|
| On Windows | 3,660 to 3,994 |
| In the tab | 1,917 |

**Connections work**, and so do the datagrams (UDP) that a match sends. A tab can't open either itself, so a second worker carries
them. A test program that uses both prints the same 49 lines as on Windows. There are two ways out of the tab:

- **From Nova's server, with nothing else on the PC.** The part of the launcher's proxy that 1.10 needs runs inside the tab
  (`door.mjs`) and talks to Nova directly. A match's datagrams go through a relay on Nova's server to the PC that hosts it.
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
14. **rode the bus, jumped out, opened its glider and landed** in that match: 17 to 24 pictures a second in the air and about 30 on the ground,
    at 1920 × 1080.

The first message took between one and a half and three and a half minutes to appear. The translated code stays in the browser,
and is only used while both the layer and the game's code are unchanged.

Still to build, roughly in this order:

- **A whole match.** Nobody has played one to its end in the tab yet. The host needs launcher 2.3.0 or newer.
- **Hosting in a tab.** Not started. The match server is a DLL that needs C++ exceptions and Windows' HTTP functions (WinHTTP). It also
  patches the game's code while it runs, and in the layer 1.10 closes when its code has changed.
- **Shadows of lamps.** Four of the lobby's geometry shaders draw all six sides of a lamp's shadow at once. The layer can't do that
  yet and leaves those shadows out.
- **C++ exceptions** (`catch` and `__try`). Handlers that a program registers itself already work.
- **Sound and controllers.** The game is told there are none.
- **More than one processor core.** Written, and the test programs give the same answers as on Windows with two cores. The
  real game has not been tried with it, so the page uses one core unless its address ends in `#cores=2` (up to 4). In a match
  one core is full, and the game's thread and its drawing thread need about the same share of it: this is the largest gain left.
- **Memory.** A tab gives a program 4 GB at most. The game's own blocks reached 1.5 GB while it loaded the island.

**What it needs.** Measured on a PC with 15 GB: in the lobby, the tab uses 2.2 GB and the browser's graphics process 1.0 GB. In a match it is
3.3 GB and 1.8 GB. The game's own data is 1.85 GB of that, so a match can't get far below 2 GB. The lobby also opened with the tab held to
2.6 GB of real memory and the rest on the SSD, but then it drew only about 8 pictures a second.

On a device with less than 4 GB, or with four processor threads or fewer, the game gets a 1280 × 720 screen. It is also told how little memory
there is, and the layer keeps fewer pieces of files at hand. Played that way on the same PC, a match ran at 22 to 30 pictures a second in the air
and 34 on the ground. The tab still asked for 3.6 GB and the graphics process for 1.8 GB, so this helps the speed and hardly the memory. No real
phone or old laptop has been tried. The browser has to support pausing WebAssembly (JSPI) and WebGPU. Without them
the page can't run the game.

**How long it takes to load.** 110 seconds to the first window of the lobby on the first visit, and 58 seconds on the second.

**How fast it is.** On a Ryzen 7 250 with its built-in graphics, at 1920 × 1080 with the lowest settings: about 54 pictures a second in the
lobby, which has 225 draws in each, and 31 to 35 on the island before the bus, with 540 to 700 draws. In a match, one processor core is busy
all the time, and two thirds of that is the game's own code. An older laptop's core is slower, and the speed falls with it. All of the game's
threads share that one core. Giving each its own is the largest gain left.

## The page: your own copy, kept in the browser

**This part is new and has not run in a browser yet.** The page no longer needs the launcher or an account:

1. The player chooses the folder of their own copy once. `fort.mjs` says which version it is.
2. `page/keeper.mjs` saves it in the browser's own storage. Every 256 KB is compressed by itself (`pack.mjs`), so any part can be read
   alone. In samples from all of 1.10's large files, the pieces shrank to 48 % of their size. Films, anti-cheat and crash files are left out. Saving can stop at
   any moment and goes on from there. Nothing is uploaded, and Nova never hands out a game.
3. **Play** starts it. Without signing in, the player is a guest: Nova's server makes up an account that is never copied to the
   lasting database and is cleared after a day (`Main backend/src/services/play/guest.routes.ts`). Signing in keeps the progress.

A browser without room for the copy, or without that kind of storage, plays from the folder.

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
node test/pack.mjs
node bench/run.mjs
node serve.mjs
```

The last one shows the page at `http://127.0.0.1:3572/page/`, on this PC only. **Open a program** runs an `.exe` of your own;
choose the files it needs at the same time. The browser must be able to pause WebAssembly (JSPI), as Chrome and Edge do.

`prove.mjs` makes random machine code, runs it on the real processor and through the layer, and compares every register,
defined flag and byte of memory. When something differs it names the instruction. Run it before believing any speed.

`rare.mjs` checks the instructions that programs hardly ever use against Intel's manual, `known.mjs` that every instruction the layer can
read can also be carried out, `lost.mjs` that one function the browser refuses doesn't end the program, and `pack.mjs` the saved copy of a game.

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
| `drawing.mjs` | drawing without a graphics card (GDI), for start-up windows |
| `network.mjs` | Windows' network functions (Winsock) |
| `wire.mjs`, `carrier.mjs`, `between.mjs` | how a connection leaves the tab: shared memory, a worker with a WebSocket, and the go-between on the PC |
| `door.mjs`, `chat.mjs` | the launcher's proxy, inside the tab: Nova's server is reached with nothing else on the PC |
| `fort.mjs` | which Fortnite a folder holds, by the launcher's rules, and what Nova knows about it |
| `report.mjs` | sends what goes wrong to Nova while it happens, as the launcher does, without logins or names |
| `space.mjs` | hands out the program's memory |
| `redirect.mjs` | sends the game's requests to Nova, as the launcher does on a PC |
| `saved.mjs` | remembers translated code for the next start |
| `pack.mjs` | the player's copy of a game, compressed, in the browser's storage |
| `page/`, `serve.mjs` | the web page, and a small server to try it |
| `programs/` | the example programs |

## Known limits

- Instructions still missing: AVX, SHA and AES, which programs are told this processor doesn't have. The old floating-point
  unit (x87) counts with 64 bits, not 80.
- Threads take turns on one processor core unless `#cores=` says otherwise, though programs are told there are two. Memory stops at 4 GB.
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

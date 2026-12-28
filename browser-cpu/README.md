# Nova's 64-bit layer

Runs 64-bit Windows programs inside a web page. It turns their machine code into WebAssembly one function at a time, the
first time each function is called. The browser's own compiler then turns that into code for the processor it is on. Around
that sits the part of Windows a program sees: memory, files, DLLs, a window, keyboard and mouse. It is written from
scratch in plain JavaScript and uses nothing from other projects.

**You cannot play a match in it yet.** The real 1.10 starts inside a browser tab, signs in to a Nova server and opens its
Battle Royale lobby, which reacts to the mouse. It has joined a match once, and stopped just after the island opened. See [How far 1.10 gets](#how-far-110-gets).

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
and geometry shaders. It reads its pictures and buffers back and prints them as numbers. In the tab, all 185 lines of those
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
| mixing | 64-bit multiplying | 110 % |
| blocks | copying and comparing memory | 105 % |
| physics | decimal numbers one at a time | 90 % |
| primes | whole numbers and memory | 85 % |
| sorting | branches that are hard to guess | 79 % |
| calling | a function that calls itself | 78 % |
| matrices | 4x4 matrices, a call for each | 49 % |
| objects | calls through pointers, as Unreal's objects make | 37 % |
| together | | 75 % |

These move by about 10 % from run to run. Above 100 % means that the browser's compiler did better on that loop than
Microsoft's. The first call of a function is slower, because it is translated then.

## How far 1.10 gets

`node serve.mjs 3572 <your 1.10 folder>` offers the player's own copy on the page. It stays on their PC: the tab reads the pieces it
needs, and no file of the game is in this repository. Nova's server has the same page at `/play`. There the player chooses the folder
of their own copy, and the browser remembers which one it was. It asks for permission to read it, and nothing is uploaded. The page asks for a
Nova account first, the same one as in the launcher. The password goes to Nova's server and is not kept. In the tab, 1.10 has:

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
13. **joined a real match** on a hidden host on the same PC ("Join succeeded") and opened the island. Then it stopped, because the layer
    didn't know two instructions (`rcl` and `rcr`). It knows them now, but the match hasn't been tried again since.

The first message took between one and a half and three and a half minutes to appear. The translated code stays in the browser,
and is only used while both the layer and the game's code are unchanged.

Still to build, roughly in this order:

- **Staying in a match.** The next try starts from the island. Joining through the relay on Nova's server is only tested with small
  programs so far, not with the game. The host needs a launcher newer than 2.2.1.
- **Hosting in a tab.** Not started. The match server patches the game's code, and 1.10 closes when its code has changed.
- **Shadows of lamps.** Four of the lobby's geometry shaders draw all six sides of a lamp's shadow at once. The layer can't do that
  yet and leaves those shadows out.
- **C++ exceptions** (`catch` and `__try`). Handlers that a program registers itself already work.
- **Sound and controllers.** The game is told there are none.
- **More than one processor core.** Threads take turns on one for now.
- **Memory.** A tab gives a program 4 GB at most. The game's own blocks reached 1.5 GB while it loaded the island.

**What it needs.** In the lobby, the tab held 0.8 GB of real memory and the browser's graphics process 2 GB. Small functions share
WebAssembly modules, which cut the compiled code from 742 to 171 MB. Loading needs more for a while. On a PC that is short of it, Windows can be told to give the tab less, and the rest then goes to
the SSD: the lobby also opened with the tab held to 2.6 GB. It drew about 8 pictures a second then. Its speed without that limit
hasn't been measured.

Nobody knows yet how fast a match would be. A game spends much of its time on the two slowest rows of the table above.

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
node bench/run.mjs
node serve.mjs
```

The last one shows the page at `http://127.0.0.1:3572/page/`, on this PC only. **Open a program** runs an `.exe` of your own;
choose the files it needs at the same time. The browser must be able to pause WebAssembly (JSPI), as Chrome and Edge do.

`prove.mjs` makes random machine code, runs it on the real processor and through the layer, and compares every register,
defined flag and byte of memory. When something differs it names the instruction. Run it before believing any speed.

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
| `page/`, `serve.mjs` | the web page, and a small server to try it |
| `programs/` | the example programs |

## Known limits

- An instruction or Windows function it does not know stops the program and names it. It never guesses. Missing so far: AVX
  and a few rare packed instructions.
- Threads take turns on one processor core, though programs are told there are two. Memory stops at 4 GB.
- Direct3D: no tessellation, and geometry shaders only when all they do is choose a layer. 16-bit normalised pictures are read
  without smoothing where the browser can't smooth them.
- "Not a number" results have many bit patterns, and WebAssembly does not promise which one comes out. A program that looks
  at those bits can see a difference.
- `rcpps` and `rsqrtps` give exact answers, where real processors give about 12 correct bits.
- It notices changed code when a program asks Windows to make it writable, or runs code that could not be read before. A
  program that rewrites its code without either keeps running the old version.
- It trusts a program not to overwrite its own saved registers or return addresses through a stray pointer.
- The network: only Nova's addresses and the match a player was given. The relay drops datagrams when it falls behind, and allows each
  player 96 KB a second and each match 100 players.
- Where a browser won't give a program the mouse, dragging looks around instead.

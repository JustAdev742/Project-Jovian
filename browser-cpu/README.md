# Nova's 64-bit layer

Runs 64-bit Windows programs inside a web page. It turns their machine code into WebAssembly one function at a time, the
first time each function is called. The browser's own compiler then turns that into code for the processor it is on. Around
that sits the part of Windows a program sees: memory, files, DLLs, a window, keyboard and mouse. It is written from
scratch in plain JavaScript and uses nothing from other projects.

**You cannot play Fortnite in it yet.** The real 1.10 starts inside a browser tab and shows its own start-up screen. It stops
where it asks for the graphics card. See [How far 1.10 gets](#how-far-110-gets).

## Where it stands (28 December 2026)

**Whole programs work.** Four ordinary Windows programs, built by Microsoft's compiler, print exactly what they print on
Windows: `probe` (the C++ library, files, maths), `crowd` (threads, locks and events), `faults` (deliberate errors) and `hills`
(Nova Hills, a landscape with its own window). Nova Hills also runs in a browser tab, with keyboard and mouse.

| Nova Hills, pictures a second | |
|---|---|
| On Windows | 154 to 172 |
| Through the layer | 73 to 132, the lower ones while the PC was busy |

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
needs, and no file of the game is in this repository. Without that, the page asks for the folder. In the tab, 1.10 has:

1. unpacked its own code and passed its own checks,
2. started Unreal Engine 4.19, with 24 threads,
3. opened its .pak files and loaded its settings and languages,
4. loaded its own DLLs (PhysX and others),
5. **opened its window and drawn its start-up screen**,
6. asked for the graphics card (`CreateDXGIFactory1`), where the layer stops.

That takes 37 seconds the first time and 20 after that. The translated code, about 58 MB, stays in the browser, and is only used
while both the layer and the game's code are unchanged.

Still to build, roughly in this order:

- **Direct3D 11**, turned into WebGPU, with every shader translated. Nothing after the start-up screen shows without it.
- **C++ exceptions** (`catch` and `__try`). Handlers that a program registers itself already work.
- **Sound, controllers and the network.** The game is told there are none.
- **More than one processor core.** Threads take turns on one for now.
- **Memory.** A tab gives a program 4 GB at most, and nobody knows yet whether a match fits.

Nobody knows yet how fast it would be. A game spends much of its time on the two slowest rows of the table above.

## Trying it

It needs Node 24 and Visual Studio 2022 with C++. From this folder:

```
bench\build.cmd
programs\build.cmd
node test/prove.mjs
node test/windows.mjs
node bench/run.mjs
node serve.mjs
```

The last one shows the page at `http://127.0.0.1:3572/page/`, on this PC only. **Open a program** runs an `.exe` of your own;
choose the files it needs at the same time. The browser must be able to pause WebAssembly (JSPI), as Chrome and Edge do.

`prove.mjs` makes random machine code, runs it on the real processor and through the layer, and compares every register,
defined flag and byte of memory. When something differs it names the instruction. Run it before believing any speed.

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
| `drawing.mjs` | drawing without a graphics card (GDI), for start-up windows |
| `saved.mjs` | remembers translated code for the next start |
| `page/`, `serve.mjs` | the web page, and a small server to try it |
| `programs/` | the example programs |

## Known limits

- An instruction or Windows function it does not know stops the program and names it. It never guesses. Missing so far: AVX
  and a few rare packed instructions.
- One processor core, and 4 GB of memory.
- "Not a number" results have many bit patterns, and WebAssembly does not promise which one comes out. A program that looks
  at those bits can see a difference.
- `rcpps` and `rsqrtps` give exact answers, where real processors give about 12 correct bits.
- It notices changed code when a program asks Windows to make it writable, or runs code that could not be read before. A
  program that rewrites its code without either keeps running the old version.
- It trusts a program not to overwrite its own saved registers or return addresses through a stray pointer.
- Where a browser won't give a program the mouse, dragging looks around instead.

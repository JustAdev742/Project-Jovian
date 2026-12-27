# Nova's 64-bit layer

Runs 64-bit Windows programs inside a web page. It turns their machine code into WebAssembly one function at a time, the
first time each function is called. The browser's own compiler then turns that into code for the processor it is on. Around
that sits the part of Windows a program sees: memory, files, DLLs, a window, keyboard and mouse. It is written from
scratch in plain JavaScript and uses nothing from other projects.

**It cannot run Fortnite yet.** The real 1.10 program starts in it and stops where it starts a second thread. See
[How far 1.10 gets](#how-far-110-gets).

## Where it stands (27 December 2026)

**Whole programs work.** Two ordinary Windows programs, built by Microsoft's compiler, print exactly what they print on
Windows: `probe` (the C++ library, files, maths) and `hills` (Nova Hills, a landscape with its own window). Nova Hills also
runs in a browser tab, with keyboard and mouse.

| Nova Hills, pictures a second | |
|---|---|
| On Windows | 131 to 169 |
| Through the layer | 92 to 115 |

**It gives the same answers as the real processor.** More than 100,000 random pieces of machine code since the last large
change, with one difference that is not a mistake (see "not a number" under the limits).

**Speed.** Measured in Node, which has the same WebAssembly engine as Chrome, on a Ryzen 7 250:

| Test | What it does | Share of the PC's full speed |
|---|---|---|
| mixing | 64-bit multiplying | 114 % |
| blocks | copying and comparing memory | 104 % |
| physics | decimal numbers one at a time | 87 % |
| sorting | branches that are hard to guess | 81 % |
| primes | whole numbers and memory | 80 % |
| calling | a function that calls itself | 80 % |
| matrices | 4x4 matrices, a call for each | 48 % |
| objects | calls through pointers, as Unreal's objects make | 36 % |
| together | | 74 % |

These move by about 10 % from run to run. Above 100 % means that the browser's compiler did better on that loop than
Microsoft's. The first call of a function is slower, because it is translated then.

## How far 1.10 gets

`node test/windows.mjs <your 1.10 folder>\FortniteClient-Win64-Shipping.exe` runs the player's own copy. No file of the game is
in this repository. After 6 to 8 seconds and 387,627 translated instructions in 9,293 functions it has:

1. unpacked its own code,
2. started Microsoft's C and C++ libraries from its own folder,
3. set up Unreal Engine's memory, locks and events,
4. asked Windows for a second thread, where the layer stops.

Still to build, roughly in this order:

- **Threads.** Unreal uses many. Each needs a worker of its own, sharing memory and translated code.
- **The rest of Windows.** The game asks for 787 functions before it starts and 359 more later. About 300 of the first group are missing.
- **Direct3D 11**, turned into WebGPU, with every shader translated.
- **Errors.** C++ exceptions and Windows' own error handling.
- **The files.** 1.10 is 17.3 GB, read from the player's own folder.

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
choose the files it needs at the same time.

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
| `windows.mjs` | Windows' own functions, as far as they exist here |
| `page/`, `serve.mjs` | the web page, and a small server to try it |
| `programs/` | the example programs |

## Known limits

- An instruction or Windows function it does not know stops the program and names it. It never guesses. Missing so far: AVX
  and a few rare packed instructions.
- One thread, and 4 GB of memory.
- "Not a number" results have many bit patterns, and WebAssembly does not promise which one comes out. A program that looks
  at those bits can see a difference.
- `rcpps` and `rsqrtps` give exact answers, where real processors give about 12 correct bits.
- It notices changed code when a program asks Windows to make it writable, or runs code that could not be read before. A
  program that rewrites its code without either keeps running the old version.
- It trusts a program not to overwrite its own saved registers or return addresses through a stray pointer.
- Where a browser won't give a program the mouse, dragging looks around instead.

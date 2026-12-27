# Nova's 64-bit layer

Runs 64-bit Windows machine code inside a web page, by turning it into WebAssembly one function at a time, the first
time each function is called. The browser's own compiler then turns that into code for the processor it is on. It is
written from scratch in plain JavaScript and uses nothing from other projects.

**It cannot run Fortnite.** It is only the processor part. The game also needs Windows' own functions, Direct3D 11,
threads and error handling, and none of those exist here. To play 1.10 in a tab today, use the way in
[PLAY-IN-A-BROWSER.md](../docs/PLAY-IN-A-BROWSER.md), where the game runs directly on the PC.

## Where it stands (27 December 2026)

The first version ran all eight speed tests and gave the same answers as the real processor. Speeds were measured once,
in Node, which has the same WebAssembly engine as Chrome, while two copies of the game were using the PC. Take them as rough:

| Test | What it does | Share of the PC's full speed |
|---|---|---|
| blocks | copying and comparing memory | 137 % |
| mixing | 64-bit multiplying | 110 % |
| sorting | branches that are hard to guess | 82 % |
| physics | decimal numbers one at a time | 80 % |
| primes | whole numbers and memory | 77 % |
| matrices | 4x4 matrices, a call for each | 42 % |
| objects | calls through pointers, as Unreal's objects make | 36 % |
| calling | a function that calls itself | 29 % |

Results above 100 % mean that the browser's compiler did better on that loop than Microsoft's, or that the measurement was noisy.

Calls were the slow part, so how they work was rewritten the same day. **The new version has never been run**, and neither
have the correctness tests. Until both have, expect mistakes, and do not quote a speed for it.

## What the rewrite changed

- **Calls** hand over the stack pointer and four registers directly. Before, every register went through memory, twice.
- **Saved registers**: the layer proves that a function puts them back, so its caller need not read them again.
- **A quick way out** of a function no longer pays for registers that only the slow way needs.
- **Calls through pointers** look the function up in a list by address, with no collisions.
- **Switches** become a jump inside the function. Before, each case was treated as a separate function.

## Trying it

It needs Node 24 and Visual Studio 2022 with C++. From this folder:

```
bench\build.cmd
node test/prove.mjs
node bench/run.mjs
```

`prove.mjs` makes random machine code, runs it on the real processor and through the layer, and compares every register,
defined flag and byte of memory. When something differs it names the instruction. It then does the same with ten small
programs, each built with and without optimising. Run it before believing any speed.

## The files

| File | Job |
|---|---|
| `decode.mjs` | reads one instruction |
| `flow.mjs` | finds a function's code, its loops, and which registers and flags matter where |
| `translate.mjs` | writes the WebAssembly for one function |
| `wasm.mjs` | the WebAssembly file format |
| `machine.mjs` | memory, loading a program, translating on first use |

## Known limits

- An instruction it does not know stops the program with its address. It never guesses. Missing so far: AVX, `cpuid`,
  `rcl` and `rcr`, a few packed ones, and access to the thread's own data.
- One thread, and 4 GB of memory.
- `rcpps` and `rsqrtps` give exact answers, where real processors give about 12 correct bits.
- It trusts a program not to overwrite its own saved registers or return addresses through a stray pointer.
- A function's first call is slow: it is translated, and the browser starts with a quick, unoptimised build of it.

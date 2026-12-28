// The layer runs on one processor core, or on several at once: then each has a worker of its own, with its own copy of
// everything here, and only the program's memory belongs to all of them. Which core this is has to be known before the rest
// is loaded, for the places where a core keeps its registers become part of the translated code. A page says it with the name
// of the worker (see team()), and a test with globalThis.novaCore.
//
// The first megabyte of memory belongs to the layer:
//   0x00000 + 0x20000 for each core   registers, where translated code is, the running thread's own block
//   0x12000                           what Windows tells every thread about the program (the same for all cores)
//   0x80000                           what the cores share, see CELL
//   0xa8000 to 0xf0000                a small stack for each core
const said = /^core (\d) of (\d) since ([\d.]+)$/.exec(typeof globalThis.name === 'string' ? globalThis.name : ''), own = globalThis.novaCore ?? (said ? { index: +said[1], count: +said[2], origin: +said[3] } : { index: 0, count: 1 });
export const team = (count) => Array.from({ length: count }, (_, k) => (count > 1 ? `core ${k} of ${count} since ${performance.timeOrigin}` : ''));
export const CORE = own.index, COUNT = own.count, MANY = COUNT > 1, MOST = 4;
export const LEFT = CORE * 0x20000 + 0x3c8; // set when a lock is free again but somebody still has to be told
export const PROCESS = 0x12000; // what Windows tells every thread about the program
export const BASE = CORE * 0x20000, STACK = 0xf0000 - CORE * 0x18000, COMMON = 0x80000;

// Numbers that all cores see, each 4 bytes, by their place in Machine.cells.
const at = COMMON / 4;
export const CELL = {
  TOP: at, SIZE: at + 1, // how many pieces of 64 KB are handed out, and how many the memory has
  LOCK: at + 2, WIDE: at + 3, // held for a moment: for the tables below, and for changing 16 bytes at once
  FENCE: at + 18, // only touched so that what was written before is seen by the others first
  HOSTS: at + 4, NAMES: at + 5, // functions of the host: how many, and where their names are
  NEWS: at + 6, LAST: at + 7, FIRST: at + 8, // what every core must hear about: how many pieces, the newest and the oldest
  SLOTS: at + 9, // numbers given out by TlsAlloc
  HANDLES: at + 10, HANDLE: at + 11, UNUSED: at + 12, // things to wait for: the table, how many were ever made, the first free one
  PAGES: at + 13, THREADS: at + 14, CALLS: at + 15, // tables: every piece of 64 KB, every thread, a call to another core for each thread
  IDLE: at + 16, // a bit for each core that sleeps
  PLACES: at + 17, // how many threads there were at most
  BELL: at + 32, // for each core: changes when something may have happened that it waits for
  FREED: at + 40, // for each core: the first of the blocks that others gave back to it
  TAIL: at + 48, HEAD: at + 56, // for each core: calls that wait for it
  RING: at + 64, // MOST x 256 of them
  CLEAN: at + 64 + 1024, // 256 x 8 bytes: what to call for a thread's own values when it ends
  VIEWS: at + 64 + 1536, // 8 x 3: windows and how large they are
};

// The time in milliseconds, the same on every core: each worker counts from when it began, so all go by the first one.
const SHIFT = own.origin ? performance.timeOrigin - own.origin : 0;
export const now = SHIFT ? () => performance.now() + SHIFT : performance.now.bind(performance);

// The program itself cannot go on. Any other error comes from this layer, and then only the function that had it has failed.
export class Stop extends Error {}

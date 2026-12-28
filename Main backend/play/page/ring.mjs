// The shared memory between the page and the worker, in 32-bit numbers: three counters, then places for what the player did.
// BELL counts whatever may wake a program that waits: the player, or the network.
export const WRITTEN = 0, READ = 1, SHOWN = 2, BELL = 3, FIRST = 16, EACH = 8, PLACES = 1024;

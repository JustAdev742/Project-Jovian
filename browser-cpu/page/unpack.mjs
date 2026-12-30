// Has the saved game (see pack.mjs) and unpacks its pieces on a processor core of its own, to where the program's worker finds them (hatch.mjs).
import { Pack } from '../pack.mjs';
import { serve, unpack } from './hatch.mjs';
const open = Pack.open(); open.then(() => postMessage({ ready: true }), (e) => postMessage({ ready: false, wrong: e.message, busy: /access|lock|modif/i.test(`${e.name} ${e.message}`) }));
serve(self, async (n, size, room, at) => { const pack = await open, p = pack.part(n, size); if (p) unpack(room, p, at, size); else { room.bytes.fill(0, at, at + size); postMessage({ gaps: pack.gaps.splice(0) }); } });

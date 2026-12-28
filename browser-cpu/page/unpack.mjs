// Brings pieces of the saved game (see pack.mjs) on a processor core of its own, so that the program goes on meanwhile.
import { Pack } from '../pack.mjs';
const open = Pack.open(); open.then(() => postMessage({ ready: true }), () => postMessage({ ready: false }));
self.onmessage = async ({ data: { id, file, from, to } }) => { try { const b = (await open).read(file, from, to); postMessage({ id, bytes: b }, [b.buffer]); } catch (e) { postMessage({ id, wrong: e.message }); } };

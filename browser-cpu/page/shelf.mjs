// What stays in this browser so that a program starts faster the next time: its translated code, and the programs of the
// graphics card. It is only used by the same version of this layer, and only where the program's own code is still the same
// (see saved.mjs).
import { CORE, COUNT, MANY } from '../core.mjs';

export async function shelf(program, size, kind = 'code', files = ['core', 'decode', 'rare', 'flow', 'translate', 'wasm', 'machine', 'windows', 'saved', 'ledger']) {
  try {
    const parts = await Promise.all(files.map(async (n) => (await fetch(`../${n}.mjs`)).text()));
    const sum = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts.join('\n'))))].slice(0, 8).map((n) => n.toString(16).padStart(2, '0')).join('');
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(kind, { create: true }), start = `${program.toLowerCase()}-${size}-${MANY ? `${CORE}of${COUNT}-` : ''}`, name = start + sum;
    for await (const old of folder.keys()) if (old.startsWith(start) && old !== name && (MANY || !/\dof\d-/.test(old))) await folder.removeEntry(old).catch(() => {});
    const own = await folder.getFileHandle(name, { create: true });
    for (let k = 0; ; k++) try { return await own.createSyncAccessHandle(); } catch (e) { // a tab that the browser has just closed may hold on to its file for a moment: without the file everything would be translated again
      if (k === 5 || !/NoModification|InvalidState/.test(e.name)) throw e; await new Promise((r) => setTimeout(r, 300));
    }
  } catch { return null; } // private windows, a full disk, or the same program in another tab: it works without
}
export const box = (file) => ({
  size: () => file.getSize(), cut: (n) => { file.truncate(n); file.flush(); },
  read(at, n) { const b = new Uint8Array(n); if (file.read(b, { at }) !== n) throw new Error('the saved code ends too early'); return b; },
  write(at, b) { if (file.write(b, { at }) !== b.length) throw new Error('no room to save code'); },
});

// The player's game folder. The browser asks once whether this page may read it, and remembers which folder it was, so that
// the next time one press is enough. The files are read where they are: nothing is copied or sent anywhere.
const NAME = 'nova-folder', open = () => new Promise((yes, no) => { const q = indexedDB.open(NAME, 1); q.onupgradeneeded = () => q.result.createObjectStore('kept'); q.onsuccess = () => yes(q.result); q.onerror = () => no(q.error); });
const kept = async (mode, use) => { const db = await open(); try { return await new Promise((yes, no) => { const q = use(db.transaction('kept', mode).objectStore('kept')); q.onsuccess = () => yes(q.result); q.onerror = () => no(q.error); }); } finally { db.close(); } };

export const able = 'showDirectoryPicker' in globalThis;
export const last = async () => { try { return (able && await kept('readonly', (s) => s.get('game'))) || null; } catch { return null; } };
export const forget = async () => { try { await kept('readwrite', (s) => s.delete('game')); } catch { /* there was none */ } };
export async function choose() { const folder = await showDirectoryPicker({ id: 'fortnite', mode: 'read' }); try { await kept('readwrite', (s) => s.put(folder, 'game')); } catch { /* then it is asked again next time */ } return folder; }
export const allowed = async (folder) => (await folder.queryPermission({ mode: 'read' })) === 'granted' || (await folder.requestPermission({ mode: 'read' })) === 'granted';

const NOT_NEEDED = /^(EasyAntiCheat|BattlEye|NVaftermath|\.egstore|\.tmp\.drive(up|down)load)$/i;
export async function files(folder) {
  const all = [];
  const walk = async (dir, path) => {
    const files = [], dirs = [];
    for await (const [name, h] of dir.entries()) if (h.kind === 'file') files.push(h.getFile().then((file) => all.push({ path: path + name, size: file.size, file }))); else if (!NOT_NEEDED.test(name)) dirs.push([h, `${path}${name}/`]);
    await Promise.all(files); for (const [h, p] of dirs) await walk(h, p);
  };
  await walk(folder, `${folder.name}/`); return all;
}

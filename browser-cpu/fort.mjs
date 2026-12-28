// Which Fortnite a folder holds, read from the game's own program, and what Nova knows about that version. The same rules
// as in the launcher (Launcher/src-tauri/src/fort_version.rs, where the reasons are); test/fort.mjs keeps the two alike.
export const PLAYED = ['7.40', '1.10']; // a match was really played on these, in the launcher
export const IN_A_TAB = ['1.10']; // and these have really run in a tab
export const BRANCH_BUILDS = { 3700114: '1.7.2', 3724489: '1.8', 3729133: '1.8.1', 3741772: '1.8.2', 3757339: '1.9', 3775276: '1.9.1', 3790078: '1.10', 3807424: '1.11', 3825894: '2.1', 3841827: '2.2', 3847564: '2.3', 3858292: '2.4', 3870737: '2.4.2', 3889387: '2.5' };
const LAST_MAJOR = 27, LAST_HOSTED = 22, MARK = '++Fortnite+Release-', TAIL = 128, PIECE = 4 << 20;

// Every version the program names itself with. read(from, to) gives a piece of the file, now or later.
export async function versionsIn(size, read) {
  const found = [], mark = Uint8Array.from([...MARK].flatMap((c) => [c.charCodeAt(0), 0]));
  for (let from = 0; from < size; from += PIECE) {
    const b = await read(from, Math.min(size, from + PIECE + TAIL)), last = Math.min(b.length, PIECE);
    next: for (let k = b.indexOf(43); k >= 0 && k < last; k = b.indexOf(43, k + 1)) { // 43 is "+"
      for (let j = 1; j < mark.length; j++) if (b[k + j] !== mark[j]) continue next;
      let text = ''; for (let j = k + mark.length; text.length < 24 && b[j + 1] === 0 && b[j] > 32 && b[j] < 127; j += 2) text += String.fromCharCode(b[j]);
      const branch = /^[^\d].*?-CL-(\d+)/.exec(text), version = branch ? BRANCH_BUILDS[branch[1]] ?? '' : /^[\d.]*/.exec(text)[0].slice(0, 12);
      if (version.includes('.') && !found.includes(version)) found.push(version);
    }
  }
  return found;
}

// null for anything that is not a version of Chapters 1 to 4.
export function profile(version) {
  if (!/^\d{1,2}(\.\d{1,2}){1,2}$/.test(version)) return null;
  const [major, minor] = version.split('.').map(Number); if (major < 1 || major > LAST_MAJOR) return null;
  const [chapter, before] = major <= 10 ? [1, 0] : major <= 18 ? [2, 10] : major <= 22 ? [3, 18] : [4, 22];
  const crashes = (major === 2 && minor === 5) || (major === 3 && minor <= 3) || (major === 19 && minor === 40); // Nova's match server does, with these
  return { version, chapter, season: major - before, played: PLAYED.includes(version), tab: IN_A_TAB.includes(version), canHost: major <= LAST_HOSTED && !crashes };
}

// { profile } when Nova can try it (null: it could not be told which version this is), or { refused: why }.
export async function check(size, read) {
  const found = await versionsIn(size, read), known = found.map(profile).filter(Boolean), one = known.find((p) => p.played) ?? known[0];
  if (one) return { profile: one };
  return found.length ? { refused: `This folder is Fortnite ${found[0]}. Nova is for Chapters 1 to 4, so it leaves other versions alone.` } : { profile: null };
}
// One sentence to show before it starts, or '' when there is nothing to say.
export const warning = (p) => (!p ? 'Nova can’t tell which version this is, so it may not work.' : p.tab ? '' : `This is Fortnite ${p.version}. Nobody has tried it in a tab yet, so it may stop at any point.`);

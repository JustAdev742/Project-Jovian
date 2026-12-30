/**
 * The community layer as the GAME reads it: the mode menu, the news page, the lobby notices.
 *
 * Every function is a pure function of the store and the time. With nothing set up in the admin page
 * each one returns exactly what Nova served before this existed, so an empty community changes nothing.
 */
import * as s from './store';

const BR_SECTION = '[/Script/FortniteGame.FortGameInstance]';

/**
 * The mode menu. The format, including `!…=ClearArray`, is copied from the notes and entries in the
 * DefaultGame.ini that ships inside 7.40's own paks.
 *
 * ONLY WHEN THERE IS SOMETHING TO ADD. ClearArray empties the menu before the entries refill it, so a
 * client that rejected our lines would be left with no modes. With only Solo on offer the shipped menu
 * is left alone, which also makes "remove the extra modes" a complete undo.
 */
export function withModeMenu(ini: string, now = Date.now()): string {
  const offered = s.offeredModes(now);
  if (offered.length <= 1 || !ini.includes(BR_SECTION)) return ini;
  const featured = new Set(s.featuredAt(now).map((f) => f.mode));
  const eol = ini.includes('\r\n') ? '\r\n' : '\n';
  // Featured modes go last with a "New" badge, as the shipped menu does with its limited-time ones.
  const line = (mode: string, i: number) => `+FrontEndPlaylistData=(PlaylistName=${mode}, PlaylistAccess=(bEnabled=true, bIsDefaultPlaylist=${!featured.has(mode)}, `
    + `bVisibleWhenDisabled=false, AdvertiseType=${featured.has(mode) ? 'New' : 'None'}, bDisplayAsLimitedTime=${featured.has(mode)}, DisplayPriority=${i}))`;
  return ini.replace(BR_SECTION, () => [BR_SECTION, '!FrontEndPlaylistData=ClearArray', ...offered.map(line)].join(eol));
}

const WELCOME = { title: 'Welcome to Project Nova', body: 'Drop in with friends!' };

/** The news shown in the lobby: announcements first, then what is on, then the welcome. */
export function newsItems(now = Date.now(), quiet = false): { id: string; title: string; body: string; adspace: string }[] {
  const out = s.currentAnnouncements('news', now).map((a) => ({ id: a.id, title: a.title, body: a.body, adspace: 'NEWS' }));
  for (const e of s.allEvents()) {
    if (e.status === 'live') out.push({ id: e.id, title: e.title, body: e.summary || e.body || 'On now.', adspace: 'ON NOW' });
  }
  for (const v of s.allVotes()) {
    if (v.status === 'open') out.push({ id: v.id, title: v.title, body: `Vote in the Nova launcher: ${v.options.map((o) => o.label).join(', ')}.`, adspace: 'VOTE' });
  }
  return quiet ? out.slice(0, 6) : [...out.slice(0, 5), { id: 'nova-motd-1', ...WELCOME, adspace: 'NOVA' }];
}

const message = (title: string, body: string) => ({ image: '', _type: 'CommonUI Simple Message', title, body });

/** The parts of /content/api/pages/fortnite-game that the community layer decides. */
export function contentPage(now = Date.now(), quiet = false) { // quiet: for a game that puts each of these in front of the player as a box to click away (1.x). It gets them only when they say something
  const news = newsItems(now, quiet);
  const login = s.currentAnnouncements('login', now)[0];
  const header = s.currentAnnouncements('matchmaking', now)[0]?.title || s.featuredAt(now).map((f) => `Featured: ${f.label}`)[0] || '';
  const extra = s.offeredModes(now).filter((m) => m !== s.SOLO);
  return {
    messages: news.map((n) => ({ image: '', hidden: false, _type: 'CommonUI Simple Message Base', adspace: n.adspace, title: n.title, body: n.body, spotlight: false })),
    motds: news.map((n) => ({
      entryType: 'Text', image: '', tileImage: '', hidden: false, tabTitleOverride: n.title.slice(0, 20), _type: 'CommonUI Simple Message MOTD',
      title: n.title, body: n.body, spotlight: false, id: n.id,
    })),
    emergency: s.currentAnnouncements('urgent', now).slice(0, 2).map((a) => ({ hidden: false, _type: 'CommonUI Simple Message Base', title: a.title, body: a.body })),
    login: login ? message(login.title, login.body) : quiet ? null : message('Project Nova', 'Welcome.'),
    headerText: header.slice(0, 60),
    playlists: extra.map((m) => ({
      image: '', playlist_name: m, hidden: false, _type: 'FortPlaylistInfo', special_border: 'None',
      violator: s.featuredAt(now).some((f) => f.mode === m) ? 'FEATURED' : '',
    })),
  };
}

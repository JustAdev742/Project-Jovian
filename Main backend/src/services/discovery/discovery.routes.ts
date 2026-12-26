/**
 * The list of modes, for versions that ask the server for it (from about season 17) instead of reading playlists.
 *
 * Without an answer the list is empty and there is no way to press Play. Two forms: the older one carries every mode
 * whole, the later one ("v2") carries codes and has the client look them up. Shapes: docs/research/06 §3.5; no client
 * that asks has run on Nova yet. Only the modes a Nova match server can hold are offered.
 */
import { FastifyInstance } from 'fastify';

const MODES = [
  { code: 'playlist_defaultsolo', title: 'Solo', tagline: 'Everyone for themselves.' },
  { code: 'playlist_defaultduo', title: 'Duos', tagline: 'Two to a team.' },
  { code: 'playlist_defaultsquad', title: 'Squads', tagline: 'Four to a team.' },
];
const PANEL = 'ByEpicWoven'; // the panel the client puts first; the name is its own

/** What a mode code stands for, or null if it is not one of ours. */
export function modeLink(code: string): any | null {
  const mode = MODES.find((m) => m.code === String(code).toLowerCase());
  return mode && {
    namespace: 'fn', mnemonic: mode.code, linkType: 'BR:Playlist', active: true, disabled: false, version: 1,
    moderationStatus: 'Unmoderated', accountId: 'epic', creatorName: 'Nova', descriptionTags: [], discoveryIntent: 'PUBLIC',
    metadata: {
      image_url: '', locale: 'en', title: mode.title, tagline: mode.tagline, introduction: mode.tagline,
      matchmaking: { override_playlist: mode.code },
    },
  };
}

const whole = () => MODES.map((m) => ({ linkData: modeLink(m.code), lastVisited: null, linkCode: m.code, isFavorite: false }));
const codes = () => MODES.map((m) => ({
  lastVisited: null, linkCode: m.code, isFavorite: false, globalCCU: 1, lockStatus: 'UNLOCKED', lockStatusReason: 'NONE', isVisible: true,
}));

export async function discoveryRoutes(fastify: FastifyInstance): Promise<void> {
  const v1 = async () => ({ Panels: [{ PanelName: PANEL, Pages: [{ results: whole(), hasMore: false }] }], TestCohorts: ['nova'], ModeSets: {} });
  const v2 = async () => ({
    Panels: ['Homebar_V1', PANEL].map((PanelName) => ({
      PanelName, FeatureTags: ['col:5'], FirstPage: { results: codes(), hasMore: false, panelTargetName: null },
      PanelType: 'CuratedList', PlayHistoryType: null,
    })),
    TestCohorts: ['nova'], ModeSets: {},
  });
  fastify.post('/fortnite/api/game/v2/creative/discovery/surface/:accountId', v1);
  fastify.post('/api/v1/discovery/surface/:surface', v1);
  fastify.post('/api/v2/discovery/surface/:surface', v2);

  // A pass for the discovery service. That is this server, which does not ask for one.
  fastify.get('/fortnite/api/discovery/accessToken/:branch', async (request) =>
    ({ branchName: (request.params as any).branch, appId: 'Fortnite', token: 'nova' }));

  fastify.post('/api/v1/links/lock-status/:accountId/check', async (request) => {
    const asked = (request.body as any)?.linkCodes;
    return {
      results: (Array.isArray(asked) ? asked.slice(0, 200) : []).map((linkCode: any) => ({
        playerId: (request.params as any).accountId, linkCode: String(linkCode), lockStatus: 'UNLOCKED', lockStatusReason: 'NONE', isVisible: true,
      })),
      hasMore: false,
    };
  });
}

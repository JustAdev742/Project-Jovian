import { FastifyInstance } from 'fastify';
import { generateUUID } from '../../utils/uuid';
import { getFriends, logTelemetry } from '../../database';
import { Config } from '../../config';
import { requireAuth } from '../../middleware/auth.middleware';
import { Errors, sendEpicError } from '../../utils/error-handler';
import { MUCs } from '../xmpp/xmpp.server';
import { requestFriendship, endFriendship, blockAccount as blockFriend, unblockAccount as unblockFriend, isoTime, epicDirection } from './friends';

/** The one global chat room every player shares (see reserveGeneralChatRooms). */
export const GLOBAL_CHAT_ROOM = 'Fortnite_Nova_global';

/** Friends, Party, Social, and miscellaneous gameplay routes */
export async function socialRoutes(fastify: FastifyInstance): Promise<void> {

  // ═══════════════════════════════════════════════
  //  FRIENDS SERVICE (DB-backed)
  // ═══════════════════════════════════════════════

  /** Friends summary — returns categorized friend lists */
  fastify.get('/friends/api/v1/:accountId/summary', async (request, reply) => {
    const { accountId } = request.params as { accountId: string };
    const allFriends = getFriends(accountId);

    const friends = allFriends.filter(f => f.status === 'accepted').map(f => ({
      accountId: f.friend_id,
      groups: [],
      mutual: 0,
      alias: '',
      note: '',
      favorite: false,
      created: isoTime(f.created_at),
    }));

    const incoming = allFriends.filter(f => f.status === 'pending' && f.direction === 'incoming').map(f => ({
      accountId: f.friend_id,
      created: isoTime(f.created_at),
    }));

    const outgoing = allFriends.filter(f => f.status === 'pending' && f.direction === 'outgoing').map(f => ({
      accountId: f.friend_id,
      created: isoTime(f.created_at),
    }));

    const blocklist = allFriends.filter(f => f.status === 'blocked').map(f => ({
      accountId: f.friend_id,
      created: isoTime(f.created_at),
    }));

    return reply.send({
      friends,
      incoming,
      outgoing,
      suggested: [],
      blocklist,
      settings: { acceptInvites: 'public' },
    });
  });

  /**
   * The friends list 7.40 fetches — always as `?includePending=true` (174 of 174 calls on the
   * coordinator). Pending rows used to be filtered out regardless, so a recipient never saw an
   * incoming request and accepting one from the UI was impossible (report 01 §E).
   */
  function friendsList(accountId: string, includePending: boolean) {
    return getFriends(accountId)
      .filter(f => f.status === 'accepted' || (includePending && f.status === 'pending'))
      .map(f => ({
        accountId: f.friend_id,
        status: f.status === 'accepted' ? 'ACCEPTED' : 'PENDING',
        // Epic's enum is INBOUND/OUTBOUND. The DB stores 'incoming'/'outgoing', so toUpperCase()
        // emitted INCOMING/OUTGOING, which the client's friend deserialiser does not recognise.
        direction: epicDirection(f.direction),
        created: isoTime(f.created_at),
        favorite: false,
      }));
  }

  fastify.get('/friends/api/public/friends/:accountId', async (request, reply) => {
    const { accountId } = request.params as { accountId: string };
    const { includePending } = (request.query || {}) as { includePending?: string };
    return reply.send(friendsList(accountId, includePending === 'true'));
  });

  fastify.get('/friends/api/v1/:accountId/friends', async (request, reply) => {
    const { accountId } = request.params as { accountId: string };
    const { includePending } = (request.query || {}) as { includePending?: string };
    return reply.send(friendsList(accountId, includePending === 'true'));
  });

  fastify.get('/friends/api/public/blocklist/:accountId', async (request, reply) => {
    const { accountId } = request.params as { accountId: string };
    const allFriends = getFriends(accountId);
    return reply.send({
      blockedUsers: allFriends.filter(f => f.status === 'blocked').map(f => f.friend_id),
    });
  });

  fastify.get('/friends/api/v1/:accountId/blocklist', async (request, reply) => {
    const { accountId } = request.params as { accountId: string };
    const allFriends = getFriends(accountId);
    return reply.send(allFriends.filter(f => f.status === 'blocked').map(f => ({
      accountId: f.friend_id,
      created: isoTime(f.created_at),
    })));
  });

  fastify.get('/friends/api/public/list/fortnite/:accountId/recentPlayers', async (request, reply) => {
    return reply.send([]);
  });

  fastify.get('/friends/api/v1/:accountId/recent/fortnite', async (request, reply) => {
    return reply.send([]);
  });

  fastify.get('/friends/api/v1/:accountId/settings', async (request, reply) => {
    return reply.send({ acceptInvites: 'public' });
  });

  // ── Friends CRUD — DB-backed ───────────────────────────────────────────────────────────────
  //
  // TWO PATH FAMILIES, ONE SET OF HANDLERS.
  //
  // Only the `/friends/api/v1/...` forms existed here, and 7.40 does not use them for CRUD.
  //
  // The justification here USED to be "a scan finds `friends/api/v1` zero times". That is true and
  // it proves nothing: the client stores path FRAGMENTS and prepends the service base URL at
  // runtime, so no full path is ever a contiguous literal. The control that shows the method is
  // broken: `fortnite/api/game/v2` is also absent, and 7.40 calls it 229 times per session.
  //
  // Re-derived 2026-09-06 the right way, by enumerating fragments (UTF-16LE, backtick-prefixed
  // placeholders). The friends service fragments this binary actually contains are, in full:
  //
  //     /api/public/friends/`id                      /api/public/blocklist/`id
  //     /api/public/friends/`id/`friend              /api/public/blocklist/`id/`block
  //     /api/public/friends/`id?includePending=true
  //     /api/v1/`id/settings
  //
  // So the conclusion stands and is now actually supported: every CRUD path is a `public` form,
  // and the ONLY v1 fragment is the settings GET — which reconciles with the 59 calls to
  // GET /friends/api/v1/{acct}/settings in the observed surface (VERSION_COMPATIBILITY.md 2).
  //
  // The mutating forms this build actually calls —
  // POST/DELETE /friends/api/public/friends/:accountId/:friendId and the blocklist equivalent,
  // both documented in the endpoint corpus under FriendsService/Old — had NO route, so they fell
  // to the catch-all, which answers a POST with 204. The client saw success and nothing happened.
  // Adding a friend in game could never work, and nothing said so.
  //
  // OWNERSHIP IS NOW ENFORCED on both families. Before this, every one of these was reachable with
  // no Authorization header at all, taking the victim's accountId straight from the path. Proven
  // against a scratch database, surviving a process restart: an unauthenticated caller could put a
  // friend request on someone else's account, add arbitrary entries to their blocklist, and delete
  // an existing mutual friendship.
  //
  // Requiring auth here CANNOT make things worse, which is what makes it the safe direction: the
  // `public` forms did nothing at all before, and the `v1` forms are not on 7.40's path. If a
  // caller does turn out to need one and has no token, it now fails visibly as an AUTH_FAILURE
  // diagnostic instead of silently succeeding while doing nothing.

  /** Verify the caller holds a valid token FOR THE ACCOUNT NAMED IN THE PATH.
   *  Returns false once a response has been sent, so handlers just `return`. */
  async function ownsAccount(request: any, reply: any, pathAccountId: string): Promise<boolean> {
    await requireAuth(request, reply);
    if (reply.sent) return false;
    if (request.accountId !== pathAccountId) {
      console.warn(`[Friends] Refusing ${request.method} on ${pathAccountId} from token for ${request.accountId}`);
      Errors.unauthorized(reply, 'The token does not belong to the account being modified.');
      return false;
    }
    return true;
  }

  // The rules (consent, blocks, XMPP pushes) live in ./friends.ts, shared with the EOS routes.
  async function sendFriendRequest(request: any, reply: any) {
    const { accountId, friendId } = request.params as { accountId: string; friendId: string };
    if (!(await ownsAccount(request, reply, accountId))) return;
    const outcome = requestFriendship(accountId, friendId);
    console.log(`[Friends] ${accountId} -> ${friendId}: ${outcome}`);
    switch (outcome) {
      case 'self':
        return sendEpicError(reply, 400, 'errors.com.epicgames.friends.self_friendship', 'You cannot be friends with yourself.');
      case 'no-such-account':
        return sendEpicError(reply, 404, 'errors.com.epicgames.friends.account_not_found', `Account ${friendId} does not exist.`);
      case 'already-friends':
        return sendEpicError(reply, 409, 'errors.com.epicgames.friends.duplicate_friendship', `You are already friends with ${friendId}.`);
      case 'you-blocked-them':
        // Not a code seen in a capture; the client shows a generic failure for any 4xx here.
        return sendEpicError(reply, 409, 'errors.com.epicgames.friends.blocked_by_you', `Unblock ${friendId} before sending a friend request.`);
      default:
        // requested, accepted, already-requested, and dropped (blocked by the recipient: answered
        // the same way so the block is not revealed).
        return reply.status(204).send();
    }
  }

  async function deleteFriend(request: any, reply: any) {
    const { accountId, friendId } = request.params as { accountId: string; friendId: string };
    if (!(await ownsAccount(request, reply, accountId))) return;
    if (endFriendship(accountId, friendId)) console.log(`[Friends] ${accountId} removed ${friendId}`);
    return reply.status(204).send();
  }

  async function blockAccount(request: any, reply: any) {
    const { accountId, blockedId } = request.params as { accountId: string; blockedId: string };
    if (!(await ownsAccount(request, reply, accountId))) return;
    if (blockFriend(accountId, blockedId)) console.log(`[Friends] ${accountId} blocked ${blockedId}`);
    return reply.status(204).send();
  }

  async function unblockAccount(request: any, reply: any) {
    const { accountId, blockedId } = request.params as { accountId: string; blockedId: string };
    if (!(await ownsAccount(request, reply, accountId))) return;
    if (unblockFriend(accountId, blockedId)) console.log(`[Friends] ${accountId} unblocked ${blockedId}`);
    return reply.status(204).send();
  }

  // The forms 7.40 actually calls (FriendsService/Old in the endpoint documentation).
  fastify.post('/friends/api/public/friends/:accountId/:friendId', sendFriendRequest);
  fastify.delete('/friends/api/public/friends/:accountId/:friendId', deleteFriend);
  fastify.post('/friends/api/public/blocklist/:accountId/:blockedId', blockAccount);
  fastify.delete('/friends/api/public/blocklist/:accountId/:blockedId', unblockAccount);

  // The v1 forms, kept for any later build that uses them.
  fastify.post('/friends/api/v1/:accountId/friends/:friendId', sendFriendRequest);
  fastify.delete('/friends/api/v1/:accountId/friends/:friendId', deleteFriend);
  fastify.post('/friends/api/v1/:accountId/blocklist/:blockedId', blockAccount);
  fastify.delete('/friends/api/v1/:accountId/blocklist/:blockedId', unblockAccount);

  // ═══════════════════════════════════════════════
  //  PARTY SERVICE
  // ═══════════════════════════════════════════════

  /** GET user parties */
  fastify.get('/party/api/v1/Fortnite/user/:accountId', async (request, reply) => {
    const { accountId } = request.params as { accountId: string };
    return reply.send({
      current: [],
      pending: [],
      invites: [],
      pings: [],
    });
  });

  /**
   * Undelivered ping/invite counts, and privacy settings.
   *
   * 7.40 is a party-V1 build: its party system is XMPP-only and it makes no /party HTTP calls at all
   * (the string `party/api` does not appear in the client binary). These two stubs exist because
   * backends targeting old builds ship them anyway — a 404 here is worth avoiding and costs nothing.
   * The party itself is NOT served over HTTP on this build; see the XMPP server.
   */
  fastify.get('/party/api/v1/Fortnite/user/:accountId/notifications/undelivered/count', async (_request, reply) => {
    return reply.send({ pings: 0, invites: 0 });
  });

  fastify.get('/party/api/v1/Fortnite/user/:accountId/settings/privacy', async (_request, reply) => {
    return reply.send({ current: [], pending: [], invites: [], pings: [] });
  });

  /** Create party */
  fastify.post('/party/api/v1/Fortnite/parties', async (request, reply) => {
    const partyId = generateUUID();
    const body = request.body as any;
    const now = new Date().toISOString();

    // The Fortnite client posts the creator as `join_info.connection` (carrying its XMPP JID), NOT a
    // `members` array. The old code read `body.members` — always absent — so the created party came
    // back with NO captain and no connection JID, breaking the client's own party state (member list,
    // invites, party-leader matchmaking readiness). Build the single CAPTAIN from join_info.
    const conn = body?.join_info?.connection || {};
    const connId = String(conn.id || '');
    const captainAccountId = (connId.includes('@') ? connId.split('@')[0] : connId) || 'nova-player';
    const members = [{
      account_id: captainAccountId,
      meta: body?.join_info?.meta || {},
      connections: [{
        id: connId,
        connected_at: now,
        updated_at: now,
        yield_leadership: false,
        meta: conn.meta || {},
      }],
      revision: 0,
      updated_at: now,
      joined_at: now,
      role: 'CAPTAIN',
    }];

    return reply.send({
      id: partyId,
      created_at: now,
      updated_at: now,
      config: {
        type: 'DEFAULT', joinability: 'OPEN', discoverability: 'ALL',
        sub_type: 'default', max_size: 16, invite_ttl: 14400,
        join_confirmation: false,
        intention_ttl: 60,
        ...(body?.config || {}),
      },
      members,
      applicants: [],
      meta: body?.meta || {},
      invites: [],
      revision: 0,
      intentions: [],
    });
  });

  /** PATCH party — update party config/meta */
  fastify.patch('/party/api/v1/Fortnite/parties/:partyId', async (request, reply) => {
    return reply.status(204).send();
  });

  /** PATCH party member meta */
  fastify.patch('/party/api/v1/Fortnite/parties/:partyId/members/:accountId/meta', async (request, reply) => {
    return reply.status(204).send();
  });

  /** POST join party */
  fastify.post('/party/api/v1/Fortnite/parties/:partyId/members/:accountId/join', async (request, reply) => {
    return reply.send({ status: 'JOINED', party_id: (request.params as any).partyId });
  });

  /** DELETE leave party */
  fastify.delete('/party/api/v1/Fortnite/parties/:partyId/members/:accountId', async (request, reply) => {
    reply.status(204).send();
  });

  /** POST promote party member */
  fastify.post('/party/api/v1/Fortnite/parties/:partyId/members/:accountId/promote', async (request, reply) => {
    reply.status(204).send();
  });

  /** POST party invite */
  fastify.post('/party/api/v1/Fortnite/parties/:partyId/invites/:accountId', async (request, reply) => {
    reply.status(204).send();
  });

  /** POST party pings */
  fastify.post('/party/api/v1/Fortnite/user/:accountId/pings/:pingerId', async (request, reply) => {
    return reply.send({
      sent_by: (request.params as any).pingerId,
      sent_to: (request.params as any).accountId,
      sent_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 60000).toISOString(),
      meta: {},
    });
  });

  /** DELETE party pings */
  fastify.delete('/party/api/v1/Fortnite/user/:accountId/pings/:pingerId', async (request, reply) => {
    reply.status(204).send();
  });

  // ═══════════════════════════════════════════════
  //  PRESENCE SERVICE
  // ═══════════════════════════════════════════════

  fastify.get('/presence/api/v1/_/:accountId/settings/subscriptions', async (request, reply) => {
    return reply.send([]);
  });

  fastify.post('/presence/api/v1/_/:accountId/settings/subscriptions', async (request, reply) => {
    reply.status(204).send();
  });

  fastify.get('/presence/api/v1/_/:accountId/last-online', async (request, reply) => {
    return reply.send([]);
  });

  // ═══════════════════════════════════════════════
  //  FORTNITE GAMEPLAY ENDPOINTS
  // ═══════════════════════════════════════════════

  /** Enabled features */
  /**
   * enabled_features — one of the very few endpoints the corpus documents with BOTH an old and a
   * current response, so the difference is CONFIRMED rather than reasoned:
   *
   *   FortniteEndpointsDocumentation EpicGames/FN-Service/Game/EnabledFeatures.md
   *     Example Response          -> []
   *     Example Response (2017)   -> ["store"]
   *
   * WHERE THE BOUNDARY GOES IS **INFERRED**, and deliberately not dressed up as more. The corpus
   * says "2017" — a calendar year, not a build. Only two majors existed in 2017 (Chapter 1 Season 1
   * from October, Season 2 from 14 December), so major <= 2 is the set of builds that could have
   * seen the old response. Season 2 ran on into February 2018, so its upper edge is a judgement
   * call, not a measurement; nothing here distinguishes December 2017 from February 2018.
   *
   * 7.40 is unaffected and must stay [] — see the golden baseline in version.test.ts.
   */
  fastify.get('/fortnite/api/game/v2/enabled_features', async (request, reply) => {
    const major = Number((request as any).gameVersion?.major);
    return reply.send(major >= 1 && major <= 2 ? ['store'] : []);
  });

  /** Twitch linking */
  fastify.get('/fortnite/api/game/v2/twitch/:accountId', async (_, reply) => reply.send({}));

  /** Receipts */
  fastify.get('/fortnite/api/receipts/v1/account/:accountId/receipts', async (_, reply) => reply.send([]));

  /** Privacy settings */
  fastify.get('/fortnite/api/game/v2/privacy/account/:accountId', async (request, reply) => {
    return reply.send({ accountId: (request.params as any).accountId, optOutOfPublicLeaderboards: false });
  });

  fastify.post('/fortnite/api/game/v2/privacy/account/:accountId', async (request, reply) => {
    return reply.send({ accountId: (request.params as any).accountId, optOutOfPublicLeaderboards: false });
  });

  /** Try play on platform — must return true (text/plain) */
  fastify.all('/fortnite/api/game/v2/tryPlayOnPlatform/account/:accountId', async (request, reply) => {
    const { accountId } = request.params as { accountId: string };
    console.log(`[SOCIAL] tryPlayOnPlatform hit for ${accountId}`);
    reply.header('Content-Type', 'text/plain');
    return reply.send('true');
  });

  /** Grant access — allows game to launch */
  fastify.post('/fortnite/api/game/v2/grant_access/:accountId', async (request, reply) => {
    reply.status(204).send();
  });

  /** Profile Token Verify — prevents "Fortnite was not started correctly" kick */
  fastify.all('/fortnite/api/game/v2/profileToken/verify/:accountId', async (request, reply) => {
    return reply.status(204).send();
  });

  // ═══════════════════════════════════════════════
  //  EVENTS & TOURNAMENTS
  // ═══════════════════════════════════════════════

  fastify.get('/api/v1/events/Fortnite/download/:accountId', async (request, reply) => {
    return reply.send({
      player: { accountId: (request.params as any).accountId, tokens: [], teamId: null, pendingPayouts: [], pendingPenalties: {}, persistentScores: {} },
      events: [],
      templates: [],
    });
  });

  fastify.get('/api/v1/leaderboards/Fortnite/:eventId/:windowId/:accountId', async (request, reply) => {
    return reply.send({ entries: [], maxSize: 1000 });
  });

  // ═══════════════════════════════════════════════
  //  EULA, TELEMETRY, WAITING ROOM
  // ═══════════════════════════════════════════════

  /** Eulatracking — must return 204 or client loops */
  fastify.post('/eulatracking/api/public/agreements/fn/account/:accountId', async (_, reply) => reply.status(204).send());
  fastify.get('/eulatracking/api/public/agreements/fn/account/:accountId', async (_, reply) => reply.status(204).send());
  fastify.put('/eulatracking/api/shared/agreements/fn', async (_, reply) => reply.status(204).send());

  /** Datarouter — telemetry sink, stores events for analytics */
  fastify.post('/datarouter/api/v1/public/data', async (request, reply) => {
    try {
      const body = request.body as any;
      if (body && typeof body === 'object') {
        const events = body.Events || body.events || [];
        if (Array.isArray(events)) {
          for (const event of events.slice(0, 50)) { // Cap at 50 events per batch
            logTelemetry(
              event.AccountId || event.accountId || null,
              event.EventName || event.eventName || 'unknown',
              event
            );
          }
        } else {
          logTelemetry(null, 'raw_telemetry', { size: JSON.stringify(body).length });
        }
      }
    } catch {}
    // NOTE: do NOT flushDb() here. datarouter is the single highest-frequency endpoint the client
    // hits, and flushDb() bypasses the write debounce to do a SYNCHRONOUS full-DB export + writeFileSync,
    // stalling the event loop. On the coordinator (with Tailscale latency added) that stall can push a
    // concurrent oauth/verify or profile refresh past the client's timeout, which the client turns into
    // a "Fortnite was not started correctly" force-logout. Telemetry is bounded (5000 rows) and analytics-
    // only, so it does not need durable flushing — the debounced saveDb on real mutations + the exit hook
    // persist it opportunistically.
    return reply.status(204).send();
  });

  /** Affiliate validation */
  fastify.post('/affiliate/api/v2/affiliates/slug/validate', async (_, reply) => {
    return reply.send({ verified: true, id: 'nova', slug: 'nova', displayName: 'Nova', status: 'ACTIVE' });
  });

  // ═══════════════════════════════════════════════
  //  CONTENT PAGES & NEWS
  // ═══════════════════════════════════════════════

  /** Content pages (news, etc.) */
  fastify.get('/content/api/pages/fortnite-game', async (request, reply) => {
    // Same source as the timeline, so the lobby stage and the advertised season never disagree.
    const lobbySeason = Number((request as any).gameVersion?.major) || Config.SEASON_NUMBER;

    const now = new Date().toISOString();
    return reply.send({
      _title: 'Fortnite Game',
      _activeDate: now,
      lastModified: now,
      _locale: 'en-US',
      // 7.40 reads news.messages (and platform_messages); `motds` is a later-season key the 7.40
      // binary does not even contain, so the BR news panel was empty (report 01 #7). Both are sent:
      // each build reads its own key and ignores the other. Shape matches LawinServer's 7.x pages.
      battleroyalenews: {
        news: {
          _type: 'Battle Royale News',
          messages: [{
            image: '', hidden: false, _type: 'CommonUI Simple Message Base',
            adspace: 'NOVA', title: 'Welcome to Project Nova', body: 'Chapter 1 Season 7. Drop in with friends!',
            spotlight: false,
          }],
          platform_messages: [],
          motds: [{
            entryType: 'Text', image: '', tileImage: '', hidden: false,
            tabTitleOverride: 'Nova', _type: 'CommonUI Simple Message MOTD',
            title: 'Welcome to Project Nova', body: 'Chapter 1 Season 7. Drop in with friends!',
            spotlight: false, id: 'nova-motd-1',
          }],
        },
        _title: 'battleroyalenews', header: '', style: 'None', _noIndex: false, alwaysShow: false,
        _activeDate: '2018-08-17T16:00:00.000Z', lastModified: '2026-11-08T00:00:00.000Z', _locale: 'en-US',
      },
      emergencynotice: { news: { _type: 'CommonUI Simple Message Base', messages: [] } },
      emergencynoticeoverride: {},
      subgameinfo: {
        battleroyale: {
          _type: 'CommonUI Simple Message Base',
          message: { image: '', _type: 'CommonUI Simple Message', title: 'Battle Royale', body: 'Project Nova' },
        },
        savetheworld: {
          _type: 'CommonUI Simple Message Base',
          message: { image: '', _type: 'CommonUI Simple Message', title: 'Save the World', body: '' },
        },
        creative: {
          _type: 'CommonUI Simple Message Base',
          message: { image: '', _type: 'CommonUI Simple Message', title: 'Creative', body: '' },
        },
      },
      savetheworldnews: { news: { _type: 'CommonUI Simple Message Base', messages: [] } },
      loginmessage: { loginmessage: { _type: 'CommonUI Simple Message Base', message: { image: '', _type: 'CommonUI Simple Message', title: 'Project Nova', body: 'Welcome.' } } },
      survivalmessage: { overrideablemessage: { _type: 'CommonUI Simple Message Base', message: { image: '', _type: 'CommonUI Simple Message', title: '', body: '' } } },
      athenamessage: { overrideablemessage: { _type: 'CommonUI Simple Message Base', message: { image: '', _type: 'CommonUI Simple Message', title: '', body: '' } } },
      tournamentinformation: { tournament_info: { tournaments: [] } },
      dynamicbackgrounds: {
        backgrounds: {
          backgrounds: [
            { stage: 'defaultnotifications', _type: 'DynamicBackground', key: 'lobby' },
            // Driven by the REQUESTING BUILD, not by Config. Hardcoding season 8 once gave a 7.40
            // client a stage it has no assets for and a blank lobby; using Config.SEASON_NUMBER
            // fixed that for 7.40 and reintroduced the same fault for every other build, since a
            // Chapter 2 client was still told `lobbyseason7`. Found by diffing this endpoint across
            // four builds after the version model landed — it reported as version-varying because
            // OTHER fields varied, while this one silently did not.
            //
            // The MAJOR, matching the timeline's seasonNumber. See calendar.seasonNumber.isMajor.
            { stage: `lobbyseason${lobbySeason}`, _type: 'DynamicBackground', key: 'lobby' },
          ],
        },
      },
      playlistinformation: {
        frontend_matchmaking_header_style: 'None',
        frontend_matchmaking_header_text: '',
        playlist_info: {
          playlists: [
            { image: '', playlist_name: 'Playlist_DefaultSolo', hidden: false, _type: 'FortPlaylistInfo' },
            { image: '', playlist_name: 'Playlist_DefaultDuo', hidden: false, _type: 'FortPlaylistInfo' },
            { image: '', playlist_name: 'Playlist_DefaultSquad', hidden: false, _type: 'FortPlaylistInfo' },
            { image: '', playlist_name: 'Playlist_ShowdownAlt_Solo', hidden: false, _type: 'FortPlaylistInfo' },
            { image: '', playlist_name: 'Playlist_ShowdownAlt_Duos', hidden: false, _type: 'FortPlaylistInfo' },
          ],
        },
      },
    });
  });

  // ═══════════════════════════════════════════════
  //  WAITING ROOM & VERSION CHECK
  // ═══════════════════════════════════════════════

  /** Waitingroom — must say disabled or client waits forever */
  fastify.get('/waitingroom/api/waitingroom', async (_, reply) => reply.status(204).send());

  /** Version check */
  fastify.get('/fortnite/api/v2/versioncheck/:platform', async (_, reply) => {
    return reply.send({ type: 'NO_UPDATE' });
  });
  fastify.get('/fortnite/api/versioncheck', async (_, reply) => {
    return reply.send({ type: 'NO_UPDATE' });
  });

  // ═══════════════════════════════════════════════
  //  CALENDAR / TIMELINE
  // ═══════════════════════════════════════════════

  /** Calendar / timeline — critical for season configuration */
  fastify.get('/fortnite/api/calendar/v1/timeline', async (request, reply) => {
    const now = new Date().toISOString();
    // Advertise the season the CLIENT is actually on (parsed from its build by versionRouter), so a
    // 7.40 client gets S7 and an 8.x client gets S8 — the "S7/S8" project can serve both at once.
    // Falls back to Config.SEASON_NUMBER only when the build can't be parsed.
    // The MAJOR, not the chapter-relative season. Epic's timeline uses continuous numbering:
    // Calendar.md shows seasonNumber 24 / athenaseason24 for what the build registry places at
    // Chapter 4 Season 2. Identical to the old value for every Chapter 1 build.
    const season = Number((request as any).gameVersion?.major) || Config.SEASON_NUMBER;

    // Base season flags plus that season's limited-time-mode / event flags, so the LTM tiles and
    // in-lobby event decorations for S7 (14 Days of Fortnite, Frostnite, Festivus, …) / S8 (Spring
    // 2019, High Stakes, Booty Bay, …) light up instead of only core Solo/Duo/Squad. (Ported from
    // the Reload reference's per-season flag lists.)
    const FAR = '9999-12-31T23:59:59.999Z';
    const SINCE = '2019-02-28T14:00:00Z';
    const seasonEventFlags: { eventType: string; activeUntil: string; activeSince: string }[] = [
      { eventType: `EventFlag.Season${season}`, activeUntil: FAR, activeSince: SINCE },
      { eventType: `EventFlag.LobbySeason${season}`, activeUntil: FAR, activeSince: SINCE },
    ];
    const LTM_FLAGS: Record<number, string[]> = {
      7: ['EventFlag.Frostnite', 'EventFlag.LTM_14DaysOfFortnite', 'EventFlag.LTE_Festivus', 'EventFlag.LTM_WinterDeimos', 'EventFlag.LTE_S7_OverTime'],
      8: ['EventFlag.Spring2019', 'EventFlag.Spring2019.Phase1', 'EventFlag.Spring2019.Phase2', 'EventFlag.LTM_Ashton', 'EventFlag.LTM_Goose', 'EventFlag.LTM_HighStakes', 'EventFlag.LTE_BootyBay'],
    };
    for (const flag of (LTM_FLAGS[season] || [])) {
      seasonEventFlags.push({ eventType: flag, activeUntil: FAR, activeSince: SINCE });
    }

    return reply.send({
      channels: {
        'standalone-store': {
          states: [{
            validFrom: '2019-01-01T00:00:00.000Z',
            activeEvents: [],
            state: {
              activePurchaseLimitingEventIds: [],
              storeDenyList: [],
              activeStorefronts: [],
              catalogVersion: 1,
              sectionStoreEnds: {},
              activateLoadoutPrivileges: [],
            },
          }],
          cacheExpire: '9999-12-31T23:59:59.999Z',
        },
        'client-matchmaking': {
          states: [{
            validFrom: '2019-01-01T00:00:00.000Z',
            activeEvents: [],
            state: {
              region: {
                NAE: { eventFlagsForceBinaryEqual: '', allowedPlatforms: 'Windows' },
                NAW: { eventFlagsForceBinaryEqual: '', allowedPlatforms: 'Windows' },
                EU: { eventFlagsForceBinaryEqual: '', allowedPlatforms: 'Windows' },
                OCE: { eventFlagsForceBinaryEqual: '', allowedPlatforms: 'Windows' },
                BR: { eventFlagsForceBinaryEqual: '', allowedPlatforms: 'Windows' },
                ASIA: { eventFlagsForceBinaryEqual: '', allowedPlatforms: 'Windows' },
                ME: { eventFlagsForceBinaryEqual: '', allowedPlatforms: 'Windows' },
              },
            },
          }],
          cacheExpire: '9999-12-31T23:59:59.999Z',
        },
        'client-events': {
          states: [{
            validFrom: '2019-01-01T00:00:00.000Z',
            activeEvents: seasonEventFlags,
            state: {
              seasonNumber: season,
              seasonTemplateId: `AthenaSeason:athenaseason${season}`,
              matchXpBonusPoints: 0,
              seasonBegin: '2019-02-28T14:00:00Z',
              seasonEnd: '9999-12-31T23:59:59.999Z',
              seasonDisplayedEnd: '9999-12-31T23:59:59.999Z',
              weeklyStoreEnd: '9999-12-31T23:59:59.999Z',
              stwEventStoreEnd: '9999-12-31T23:59:59.999Z',
              stwWeeklyStoreEnd: '9999-12-31T23:59:59.999Z',
              dailyStoreEnd: '9999-12-31T23:59:59.999Z',
              sectionStoreEnds: {},
            },
          }],
          cacheExpire: '9999-12-31T23:59:59.999Z',
        },
      },
      eventsTimeOffsetHrs: 0,
      cacheIntervalMins: 15,
      currentTime: now,
    });
  });

  // EOS SDK config, account lookup, and epic-settings are now
  // handled by the EOS translation layer in services/eos/eos.routes.ts.

  // ═══════════════════════════════════════════════
  //  MISC ENDPOINTS (from LawinServer main.js)
  //  Stats/feedback/world endpoints are in stats.routes.ts
  // ═══════════════════════════════════════════════

  fastify.post('/fortnite/api/game/v2/events/v2/setSubgroup/*', async (_, reply) => {
    return reply.status(204).send();
  });

  fastify.post('/fortnite/api/game/v2/chat/:accountId/recommendGeneralChatRooms/pc', async (_, reply) => {
    return reply.send({});
  });

  fastify.get('/fortnite/api/game/v2/leaderboards/cohort/*', async (_, reply) => {
    return reply.send([]);
  });

  fastify.get('/persona/api/public/account/lookup', async (_, reply) => {
    return reply.send({ id: 'unknown', displayName: 'Unknown', externalAuths: {} });
  });

  fastify.get('/api/v1/search/:accountId', async (_, reply) => {
    return reply.send([]);
  });

  // ═══════════════════════════════════════════════
  //  CHAT ROOMS (prevents [UNHANDLED] log spam)
  // ═══════════════════════════════════════════════

  /**
   * Reserve general chat rooms — the client expects a valid chatroom response.
   *
   * REGISTERED FOR BOTH GET AND POST, BECAUSE THE METHOD IS GENUINELY UNKNOWN.
   *
   * 7.40 calls this 81 times a session — it is the 9th busiest endpoint in the observed surface —
   * and nothing available establishes which verb it uses:
   *
   *   - `cobalt.log` records 81 of these, but Cobalt hooks `curl_easy_setopt(CURLOPT_URL, ...)`,
   *     which carries the URL and NOT the method. So the observed data cannot say.
   *   - VERSION_COMPATIBILITY.md §2 prints it as `GET`. That column was inferred, not measured —
   *     corrected there 2026-09-06.
   *   - The endpoint corpus does not document this route at all.
   *
   * It was registered POST-only. If the client actually sends GET, all 81 calls 404 every session,
   * and the failure is quiet: the client logs chat trouble, not a routing error.
   *
   * The handler is read-only — it returns a static descriptor and touches no state — so answering
   * both verbs cannot break the case that already works and removes the risk of the other. That is
   * the right trade when the cost of guessing wrong is 81 failed calls and the cost of covering both
   * is one line. Narrow it if a capture ever settles the method.
   */
  fastify.route({
    method: ['GET', 'POST'],
    url: '/fortnite/api/game/v2/chat/:accountId/reserveGeneralChatRooms/:subGame/:platform',
    handler: async (request, reply) => {
      const { accountId } = request.params as { accountId: string };
      // ONE room for everyone. It used to be named after the caller's own account id, so every player
      // was alone in a private "global" room (report 01 #2). The key 7.40 knows is FounderChatRooms
      // (case-insensitive); the five flags below are all in the 7.40 binary and were omitted, which
      // left NeedsPaidAccess unset and sent the client into a re-reserve loop every few minutes
      // (report 01 §H). Founder chat is off: it is a Save-the-World founders' perk Nova has no use for.
      const room = GLOBAL_CHAT_ROOM;
      return reply.send({
        globalChatRooms: [
          {
            roomName: room,
            currentMembersCount: MUCs[room]?.members.length ?? 0,
            maxMembersCount: 1000,
            publicFacingShortName: 'Nova Global',
            ownerAccountId: accountId,
            locale: 'en',
            description: 'Nova General Chat',
            members: [],
          },
        ],
        founderChatRooms: [],
        bNeedsPaidAccessForGlobalChat: false,
        bNeedsPaidAccessForFounderChat: true,
        bIsGlobalChatDisabled: false,
        bIsFounderChatDisabled: true,
        bIsSubGameGlobalChatDisabled: false,
      });
    },
  });
}

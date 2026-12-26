import { FastifyInstance } from 'fastify';
import { requireAuth } from '../../middleware/auth.middleware';
import { handleQueryProfile } from './operations/QueryProfile';
import {
  queryAthenaProfile,
  equipBattleRoyaleCustomization,
  setCosmeticLockerSlot,
  setCosmeticLockerBanner,
  setBattleRoyaleBanner,
  setItemFavorite,
  setItemsArchived,
  markItemSeen,
  grantAthenaItems,
  fitEnvelope,
  profileRevisionOf,
} from './profiles/athena';
import { BASE_VERSION, compactEnvelope } from './profiles/compact';
import { findCatalogOffer } from '../storefront/storefront.routes';
import { Errors, sendEpicError } from '../../utils/error-handler';
import { getCurrency, updateCurrency } from '../../database';
import { buildDeterministicGuid } from '../../utils/uuid';

/** The only MCP operations that read a profile without writing to stored state.
 *
 *  Everything else in the switch below mutates: the locker blob (EquipBattleRoyaleCustomization,
 *  SetCosmeticLockerSlot, …), the currency row (PurchaseCatalogEntry, RefundMtxPurchase), or the
 *  item set (grantAthenaItems). Only the `client` route proves who the caller is, so only it may
 *  reach those. See the `readOnly` guard in handleMcpOperation. */
const READ_ONLY_MCP_OPERATIONS = new Set(['QueryProfile', 'SetMCPEnabled', 'ClientQuestLogin']);

/** Minimal valid MCP envelope for ops that don't mutate a profile. */
function emptyEnvelope(profileId: string, rvn: number): any {
  const r = rvn > 0 ? rvn : 1;
  return {
    profileRevision: r,
    profileId,
    profileChangesBaseRevision: r,
    profileChanges: [],
    profileCommandRevision: r,
    serverTime: new Date().toISOString(),
    responseVersion: 1,
  };
}

/**
 * MCP Routes — Handles ALL profile operations.
 * POST /fortnite/api/game/v2/profile/:accountId/client/:operation
 */
export async function mcpRoutes(fastify: FastifyInstance): Promise<void> {

  /** Core MCP handler — shared by client + dedicated_server + public routes.
   *
   *  `readOnly` is set by the two route families that carry NO proof of identity. Without it the
   *  same mutation switch was reachable unauthenticated: a POST to
   *  /fortnite/api/game/v2/profile/<any account>/dedicated_server/EquipBattleRoyaleCustomization
   *  with no Authorization header rewrote that account's locker and persisted it, and
   *  .../public/PurchaseCatalogEntry moved its currency — reproduced against a scratch database
   *  during the 2026-08-15 audit. `public` does not constrain the damage either: it only picks a
   *  DEFAULT profileId, which ?profileId=athena overrides. */
  async function handleMcpOperation(
    request: any,
    reply: any,
    isPublic: boolean = false,
    readOnly: boolean = false,
  ) {
    const { accountId, operation } = request.params as { accountId: string; operation: string };
    const query = request.query as Record<string, string>;
    const profileId = query.profileId || (isPublic ? 'common_public' : 'athena');
    const rvn = parseInt(query.rvn || '-1', 10);
    const era = (request as any).gameVersion;
    const athenaRvn = profileId === 'athena' ? profileRevisionOf(accountId, rvn, era) : rvn;
    const body = request.body || {};

    // Answer with a well-formed envelope rather than an error. This deliberately mirrors the
    // `default` branch below and its "never return a 404 for unknown operations" rule: a caller we
    // cannot identify is told nothing happened, in a shape the client can still parse. Failing
    // closed with a 403 here would be the unsafe direction — nothing in the repo calls these routes
    // (grep finds `dedicated_server` only in route definitions, and cobalt.log has zero such calls),
    // but that is an absence argument, and NOVA-303 means a real call could escape unlogged.
    if (readOnly && !READ_ONLY_MCP_OPERATIONS.has(operation)) {
      console.warn(`[MCP] Refusing unauthenticated mutating operation ${operation} on ${accountId} (profile ${profileId})`);
      return reply.send(emptyEnvelope(profileId, rvn));
    }

    try {
      let response: any;

      switch (operation) {
        case 'QueryProfile':
        case 'SetMCPEnabled':
          response = profileId === 'athena'
            ? queryAthenaProfile(accountId, athenaRvn, era)
            : handleQueryProfile(accountId, profileId, rvn);
          break;
        case 'ClientQuestLogin':
          // Route through the real profile path. The standalone handler echoed the client's own
          // rvn back (rvn=-1 => profileRevision:-1, since `rvn || 1` does not filter -1), so the
          // client cached a negative revision and every later op force-resynced.
          response = profileId === 'athena'
            ? queryAthenaProfile(accountId, athenaRvn, era)
            : handleQueryProfile(accountId, profileId, rvn);
          break;

        // ── Locker / cosmetics — LawinServer-style blob handlers (athena) ──
        case 'EquipBattleRoyaleCustomization':
          response = equipBattleRoyaleCustomization(accountId, athenaRvn, body);
          break;
        case 'SetCosmeticLockerSlot':
          response = setCosmeticLockerSlot(accountId, athenaRvn, body);
          break;
        case 'SetCosmeticLockerBanner':
          response = setCosmeticLockerBanner(accountId, athenaRvn, body);
          break;
        case 'SetBattleRoyaleBanner':
          response = setBattleRoyaleBanner(accountId, athenaRvn, body);
          break;
        case 'SetItemFavoriteStatus':
        case 'SetItemFavoriteStatusBatch':
          response = setItemFavorite(accountId, athenaRvn, body);
          break;
        case 'SetItemArchivedStatusBatch':
          response = profileId === 'athena' ? setItemsArchived(accountId, athenaRvn, body) : emptyEnvelope(profileId, rvn);
          break;
        case 'MarkItemSeen':
          response = profileId === 'athena'
            ? markItemSeen(accountId, athenaRvn, body)
            : emptyEnvelope(profileId, rvn);
          break;

        // ═══════════════════════════════════════════════
        //  REAL OPERATIONS (DB-backed)
        // ═══════════════════════════════════════════════

        case 'PurchaseCatalogEntry': {
          const offerId = body.offerId || '';
          const quantity = Math.max(1, Number(body.purchaseQuantity) || 1);
          // The catalog offer — NOT the request body — is the authority on what is granted and what
          // it costs. The client's PurchaseCatalogEntry payload carries only offerId/quantity/price;
          // it never sends itemGrants, and its expectedTotalPrice must not be trusted as the charge.
          const offer = findCatalogOffer(offerId);
          // An offer that is not in today's (or yesterday's) shop used to be charged the client's
          // expectedTotalPrice and grant nothing. Refuse it; the client refreshes its catalog.
          if (!offer) {
            console.warn(`[MCP] Refused purchase of unknown offer ${offerId || '(none)'} from ${accountId}`);
            return sendEpicError(reply, 400, 'errors.com.epicgames.modules.gamesubcatalog.catalog_out_of_date', `Offer ${offerId} is not in the current shop.`);
          }
          const purchasePrice = offer.finalPrice * quantity;
          const currency = getCurrency(accountId);
          const totalMtx = currency.mtx_purchased + currency.mtx_earned;
          const baseRvn = rvn > 0 ? rvn : 1;

          if (purchasePrice > 0 && totalMtx < purchasePrice) {
            response = {
              profileRevision: baseRvn,
              profileId,
              profileChangesBaseRevision: baseRvn,
              profileChanges: [],
              profileCommandRevision: baseRvn,
              serverTime: new Date().toISOString(),
              responseVersion: 1,
              errorCode: 'errors.com.epicgames.modules.gamesubcatalog.purchase_not_allowed',
              errorMessage: 'Insufficient V-Bucks',
            };
            break;
          }

          if (purchasePrice > 0) updateCurrency(accountId, -purchasePrice);

          // Grant the offer's items into the athena blob (the locker's source of truth), delivered
          // to the client as a `multiUpdate` athena entry. The currency delta stays on this
          // common_core response and a CatalogPurchase notification drives the reward popup.
          const templateIds = (offer?.itemGrants || []).map(g => g.templateId).filter(Boolean);
          const grant = templateIds.length ? grantAthenaItems(accountId, templateIds) : null;

          const newCurrency = getCurrency(accountId);
          const mtxGuid = buildDeterministicGuid(`${accountId}:Currency:MtxPurchased`);

          response = {
            profileRevision: baseRvn + 1,
            profileId,
            profileChangesBaseRevision: baseRvn,
            profileChanges: [{
              changeType: 'itemQuantityChanged',
              itemId: mtxGuid,
              quantity: newCurrency.mtx_purchased + newCurrency.mtx_earned,
            }],
            profileCommandRevision: baseRvn + 1,
            serverTime: new Date().toISOString(),
            responseVersion: 1,
            notifications: [{
              type: 'CatalogPurchase',
              primary: true,
              lootResult: {
                items: (offer?.itemGrants || []).map(g => ({
                  itemType: g.templateId,
                  itemGuid: g.templateId,
                  itemProfile: 'athena',
                  quantity: g.quantity || 1,
                })),
              },
            }],
            ...(grant ? {
              multiUpdate: [{
                profileRevision: grant.profileRevision,
                profileId: 'athena',
                profileChangesBaseRevision: grant.baseRevision,
                profileChanges: grant.changes,
                profileCommandRevision: grant.commandRevision,
              }],
            } : {}),
          };
          console.log(`[MCP] Purchase: ${accountId} bought ${offerId || '(unknown offer)'} for ${purchasePrice} V-Bucks (${templateIds.length} item(s))`);
          break;
        }

        case 'RefundMtxPurchase':
          // REFUSED. Nothing records a purchase, so there is nothing to refund against: the old
          // handler credited whatever `expectedTotalPrice` the CLIENT named and never took the item
          // back, i.e. it minted V-Bucks on request (report 01 §C). The client only offers refunds
          // from purchase history, which Nova keeps empty, and every shop offer is refundable:false.
          console.warn(`[MCP] Refused RefundMtxPurchase from ${accountId}: no purchase history to refund against`);
          return sendEpicError(reply, 400, 'errors.com.epicgames.fortnite.refund_not_allowed', 'Refunds are not available on Nova.');

        case 'GiftCatalogEntry':
          // REFUSED rather than answered with an empty success: that made the client report the
          // gift as sent while the recipient received nothing. The shop advertises gifting as off
          // (giftInfo.bIsEnabled false), so this is only reachable by a hand-made request.
          return sendEpicError(reply, 400, 'errors.com.epicgames.fortnite.gifting_disabled', 'Gifting is not available on Nova.');

        // Operations that just need an empty valid MCP response
        case 'MarkNewQuestNotificationSent':
        case 'FortRerollDailyQuest':
        case 'AthenaPinQuest':
        case 'RefreshExpeditions':
        case 'GetMcpTimeForLogin':
        case 'IncrementNamedCounterStat':
        case 'SetAffiliateName':
        case 'SetReceiveGiftsEnabled':
        case 'RemoveGiftBox':
        case 'ClaimMfaEnabled':
        case 'CopyCosmeticLoadout':
        case 'DeleteCosmeticLoadout':
        case 'PopulatePrerolledOffers':
        case 'ClaimLoginReward':
        case 'VerifyRealMoneyPurchase':
        case 'SetMatchmakingBans':
        case 'SetHardcoreModifier':
        case 'AssignGadgetToLoadout':
        case 'SetPinnedQuests':
        case 'CompletePlayerSurvey':
        case 'ApplyConsumable':
          // These are no-ops on Nova (progression is already maxed / everything unlocked), so they
          // must NOT advance the revision. Bumping profileRevision by +1 without persisting a change
          // (the old behaviour) pushed the client's rvn ahead of the stored profile, forcing a full
          // fullProfileUpdate resync on the very next real op. Echo the current revision unchanged.
          response = emptyEnvelope(profileId, rvn);
          break;

        default:
          // CRITICAL: Never return a 404 for unknown operations — return empty success
          console.warn(`[MCP] Unknown operation: ${operation} for profile ${profileId}`);
          response = {
            profileRevision: rvn > 0 ? rvn : 1,
            profileId,
            profileChangesBaseRevision: rvn > 0 ? rvn : 1,
            profileChanges: [],
            profileCommandRevision: rvn > 0 ? rvn : 1,
            serverTime: new Date().toISOString(),
            responseVersion: 1,
          };
      }

      // A nova-proxy that already holds the base locker gets only what differs (see compact.ts).
      response = fitEnvelope(response, era);
      const compact = request.headers['x-nova-edge'] === BASE_VERSION ? compactEnvelope(response) : null;
      if (compact) reply.header('x-nova-compact', BASE_VERSION);
      return reply.send(compact || response);
    } catch (error) {
      console.error(`[MCP] Error in operation ${operation}:`, error);
      return Errors.serverError(reply, `MCP operation ${operation} failed`);
    }
  }

  // Client operations (requires auth)
  // requireAuth only proves the caller holds *a* valid token — it does NOT prove the token belongs
  // to :accountId. Without this check any player's token could read or mutate any other account:
  // verified exploitable by rewriting a second account's locker via EquipBattleRoyaleCustomization
  // (and the same route reaches PurchaseCatalogEntry, i.e. draining their V-Bucks).
  fastify.post('/fortnite/api/game/v2/profile/:accountId/client/:operation', {
    preHandler: requireAuth,
  }, async (request, reply) => {
    const tokenAccountId = (request as any).accountId as string | null;
    const { accountId } = request.params as { accountId: string };
    if (tokenAccountId && accountId !== tokenAccountId) {
      return Errors.unauthorized(reply, 'Token does not grant access to this account.');
    }
    return handleMcpOperation(request, reply);
  });

  // Dedicated server operations (game server → backend). READ-ONLY: this route carries no token,
  // so it must never reach the mutation switch — see handleMcpOperation's `readOnly` guard.
  fastify.post('/fortnite/api/game/v2/profile/:accountId/dedicated_server/:operation', async (request, reply) => {
    return handleMcpOperation(request, reply, false, true);
  });

  // Public operations (no auth required). READ-ONLY for the same reason.
  fastify.post('/fortnite/api/game/v2/profile/:accountId/public/:operation', async (request, reply) => {
    return handleMcpOperation(request, reply, true, true);
  });
}

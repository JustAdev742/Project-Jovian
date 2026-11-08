/**
 * Friendships: the one place the rules live, shared by the legacy routes 7.40 calls
 * (`/friends/api/public/...`) and the EOS routes.
 *
 * WHAT WAS WRONG (research report 01 §E, all CONFIRMED by reading the code):
 *
 *   1. CONSENT. The "they already asked me, so this accepts" check looked for ANY pending row on the
 *      other side. `addFriend` writes both directions, so after A asked B, B's row about A was
 *      pending too — and A sending a second time "accepted" on B's behalf. The check must be on the
 *      direction: only a request that came IN to the caller can be accepted by the caller.
 *   2. BLOCKS WERE ERASABLE. `addFriend` is INSERT OR REPLACE, so a blocked player sending a request
 *      overwrote the blocker's block row with a pending one. (removeFriend had the same flaw; it is
 *      fixed in database.ts.)
 *   3. NOTHING WAS PUSHED. Epic's friends service tells both sides over XMPP when a request arrives,
 *      is accepted or is removed. Nova sent nothing, and the client fetches the list about once per
 *      login, so a request was invisible to its recipient until they relogged.
 *   4. A re-send to an existing friend reset the friendship to pending (INSERT OR REPLACE again).
 */
import { getFriends, addFriend, acceptFriend, removeFriend, blockUser, unblockUser, getAccount } from '../../database';
import { sendFriendsServiceMessage, exchangePresence } from '../xmpp/xmpp.server';

export const FRIEND_TYPE = 'com.epicgames.friends.core.apiobjects.Friend';
export const FRIEND_REMOVAL_TYPE = 'com.epicgames.friends.core.apiobjects.FriendRemoval';
export const BLOCK_ADDED_TYPE = 'com.epicgames.friends.core.apiobjects.BlockListEntryAdded';
export const BLOCK_REMOVED_TYPE = 'com.epicgames.friends.core.apiobjects.BlockListEntryRemoved';

/**
 * SQLite's `datetime('now')` is `YYYY-MM-DD HH:MM:SS` (UTC, no `T`, no zone). Epic's friends JSON
 * carries ISO 8601, and the list endpoints were passing the SQLite form straight through.
 */
export function isoTime(stored: string | undefined): string {
  if (!stored) return new Date().toISOString();
  const d = new Date(stored.includes('T') ? stored : `${stored.replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

/** Epic's enum is INBOUND/OUTBOUND; the DB stores incoming/outgoing. */
export function epicDirection(direction: string | undefined): 'INBOUND' | 'OUTBOUND' {
  return direction === 'incoming' ? 'INBOUND' : 'OUTBOUND';
}

function rowAbout(owner: string, other: string) {
  return getFriends(owner).find(f => f.friend_id === other);
}

/** Push `owner`'s row about `other`, as the list endpoint would show it. */
function pushFriend(owner: string, other: string, status: 'PENDING' | 'ACCEPTED'): void {
  const r = rowAbout(owner, other);
  sendFriendsServiceMessage(owner, FRIEND_TYPE, {
    accountId: other,
    status,
    direction: epicDirection(r?.direction),
    created: isoTime(r?.created_at),
    favorite: false,
  });
}

function pushRemoval(a: string, b: string): void {
  // "DELETED" for every removal, as LawinServer sends. Epic also has REJECTED/ABORTED, but whether
  // this build parses those is unverified; DELETED is known to work on real clients.
  sendFriendsServiceMessage(a, FRIEND_REMOVAL_TYPE, { accountId: b, reason: 'DELETED' });
  sendFriendsServiceMessage(b, FRIEND_REMOVAL_TYPE, { accountId: a, reason: 'DELETED' });
}

export type RequestOutcome =
  | 'requested'          // new pending request; both sides told
  | 'accepted'           // the caller accepted a request that had come in to them
  | 'already-requested'  // the caller had already asked; nothing changed
  | 'already-friends'
  | 'you-blocked-them'   // the caller must unblock first
  | 'dropped'            // the recipient blocked the caller: accepted silently, nothing stored or sent
  | 'self'
  | 'no-such-account';

/** POST friends/{from}/{to}: send a request, or accept one that came in from `to`. */
export function requestFriendship(from: string, to: string): RequestOutcome {
  if (from === to) return 'self';
  if (!getAccount(to)) return 'no-such-account';
  const mine = rowAbout(from, to);
  const theirs = rowAbout(to, from);

  if (mine?.status === 'blocked') return 'you-blocked-them';
  // Don't reveal a block by answering differently; just don't deliver.
  if (theirs?.status === 'blocked') return 'dropped';
  if (mine?.status === 'accepted') return 'already-friends';

  if (mine?.status === 'pending') {
    if (mine.direction === 'outgoing') return 'already-requested';
    // It came IN to the caller: this is the caller accepting.
    acceptFriend(from, to);
    pushFriend(from, to, 'ACCEPTED');
    pushFriend(to, from, 'ACCEPTED');
    exchangePresence(from, to);
    return 'accepted';
  }

  addFriend(from, to, 'pending');
  pushFriend(from, to, 'PENDING');
  pushFriend(to, from, 'PENDING');
  return 'requested';
}

/** DELETE friends/{from}/{to}: remove a friend, decline a request, or cancel one. Idempotent. */
export function endFriendship(from: string, to: string): boolean {
  const mine = rowAbout(from, to);
  if (!mine || mine.status === 'blocked') return false;
  removeFriend(from, to);
  pushRemoval(from, to);
  return true;
}

/** POST blocklist/{from}/{to}. Ends any friendship or request first, and tells both sides so. */
export function blockAccount(from: string, to: string): boolean {
  if (from === to) return false;
  const mine = rowAbout(from, to);
  const hadFriendship = !!mine && mine.status !== 'blocked';
  blockUser(from, to);
  if (hadFriendship) pushRemoval(from, to);
  sendFriendsServiceMessage(from, BLOCK_ADDED_TYPE, { accountId: to });
  return true;
}

/** DELETE blocklist/{from}/{to}. Lifts only the caller's block. */
export function unblockAccount(from: string, to: string): boolean {
  if (rowAbout(from, to)?.status !== 'blocked') return false;
  unblockUser(from, to);
  sendFriendsServiceMessage(from, BLOCK_REMOVED_TYPE, { accountId: to });
  return true;
}

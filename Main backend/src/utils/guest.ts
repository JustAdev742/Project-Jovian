/**
 * Guests: people who play in the browser without an account. A guest's id begins with eight fixed
 * digits, so every part of the server can tell from the id alone, also after a restart, and nothing
 * has to be looked up. Nothing about a guest is kept: durable.ts leaves these rows out of the saved
 * copy, and sweepGuests() clears them from this disk.
 */
import { randomBytes, randomInt } from 'crypto';

export const GUEST = '9e570000';
export const isGuest = (accountId: string | null | undefined): boolean => typeof accountId === 'string' && accountId.startsWith(GUEST);
export const newGuestId = (): string => GUEST + randomBytes(12).toString('hex');
export const newGuestName = (): string => `Guest-${randomInt(1000, 100000)}`;

/**
 * The picture behind the lobby, which each season names differently.
 *
 * A name the game does not have gives a plain blue backdrop and stops nobody. Sources and grades per row:
 * docs/research/06-chapters-1-to-4-plan.md §3.6. Up to 9.21 the client does not read it, and gets what it always got.
 */
import type { Asking } from './settings';

/** Names that are not simply the season, by version. */
const NAMED: Record<string, string> = {
  '9.30': 'summer', '9.40': 'summer', '9.41': 'worldcup',
  '11.31': 'winter19', '11.40': 'winter19', '19.01': 'winter2021', '21.30': 'season2130',
};

export interface LobbyLook { stage: string; /** 9.30 to 10.20 read `lobby.stage` instead of the list of backgrounds. */ single: boolean }

export function lobbyLook(v: Asking | null | undefined, fallbackSeason: number): LobbyLook {
  const major = Number(v?.major) || fallbackSeason;
  const minor = Number(v?.minor) || 0;
  const plain = { stage: `lobbyseason${major}`, single: false };
  if (!v || !v.confidence || v.confidence === 'UNKNOWN') return plain;
  const n = major * 100 + minor;
  if (n < 930) return plain;
  const named = NAMED[`${major}.${String(minor).padStart(2, '0')}`];
  if (n <= 1020) return { stage: named ?? 'seasonx', single: true };
  if (major === 10) return { stage: 'seasonx', single: false };
  if (named) return { stage: named, single: false };
  if (major === 27) return { stage: 'rufus', single: false };
  return { stage: major >= 21 ? `season${major}00` : `season${major}`, single: false };
}

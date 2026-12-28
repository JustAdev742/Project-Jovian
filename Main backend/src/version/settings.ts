/**
 * The settings a client downloads when it signs in, fitted to its version.
 *
 * One set was written for 7.40 and sent to everybody. Four things in it are wrong for other eras; which version
 * needs which is recorded in features.ts, with its source. A client that cannot be identified gets the set as it is.
 *
 * The list and the download must agree to the byte (the client throws everything away over one wrong hash), so both
 * go through here.
 */
import { stateAt } from './features';

export interface Asking { major: number; minor: number; confidence?: string }

/** Where nova-proxy/old-chat.js listens, on the player's own PC. */
export const OLD_CHAT_PORT = 3553;

/** Time to load the island before a match gives up on a player, in seconds. */
export const LOADING_SECONDS = 240;

const known = (v?: Asking | null): v is Asking => !!v && !!v.confidence && v.confidence !== 'UNKNOWN';
/** 19.30 → 1930, so that minors can be compared: the table itself only knows majors. */
const at = (v: Asking) => v.major * 100 + v.minor;
const has = (feature: string, v: Asking) => stateAt(feature, v.major)?.change === 'ADDED';

/** Files a version needs that are not in the folder. */
export function extraSettings(v?: Asking | null): string[] {
  return known(v) && has('lobby.subgame.select', v) && at(v) >= 1930 ? ['DefaultRuntimeOptions.ini'] : [];
}

export function fitSettings(name: string, text: string, v?: Asking | null): string {
  if (!known(v)) return text;
  const file = name.toLowerCase();
  let out = text;
  if (file === 'defaultengine.ini') {
    if (has('chat.xmpp.tcp', v)) {
      out = out
        .replace(/^ServerAddr=.*$/gm, 'ServerAddr="127.0.0.1"')
        .replace(/^ServerPort=.*$/gm, `ServerPort=${OLD_CHAT_PORT}`)
        .replace(/^bEnableWebsockets=.*$/gm, 'bEnableWebsockets=false');
    }
    const switches = [
      ...(has('session.encryption.required', v) ? ['net.AllowEncryption=0'] : []),
      ...(has('session.content.beacon', v) ? ['FortMatchmakingV2.EnableContentBeacon=0', 'FortMatchmakingV2.ContentBeaconFailureCancelsMatchmaking=0', 'Fort.ShutdownWhenContentBeaconFails=0'] : []),
    ];
    // How long a match keeps the place of a player whose game is still loading the island. The game's own 48 seconds are
    // too few for a slow PC and for a browser tab; measured on 1.10, where the match gave the place away meanwhile.
    if (v.major === 1) out = `${out.trimEnd()}\n\n[/Script/OnlineSubsystemUtils.IpNetDriver]\nInitialConnectTimeout=${LOADING_SECONDS}\nConnectionTimeout=${LOADING_SECONDS}\n`;
    if (switches.length) out = `${out.trimEnd()}\n\n[ConsoleVariables]\n${switches.join('\n')}\n`;
  }
  if (file === 'defaultruntimeoptions.ini' && extraSettings(v).length) {
    out = `${out.trimEnd()}\n\n[/Script/FortniteGame.FortRuntimeOptions]\nbForceBRMode=true\nbSkipSubgameSelect=true\n`.trimStart();
  }
  return out;
}

// src/community.ts
// Votes, events and announcements: what the server says, and the player's own part in it.
//
// Two requests on purpose. What everybody sees is one page the server builds once and shares, so
// asking for it costs next to nothing. What this player voted for and signed up to is private, and is
// only asked for on the Community screen.
import axios from "axios";
import { useCallback, useEffect, useRef, useState } from "react";
import { authBase } from "./auth";
import { pollWhileActive } from "./activity";

export type VoteOption = { id: string; label: string; description: string; votes: number | null };
export type Vote = {
  id: string; title: string; description: string; kind: "mode" | "poll";
  opensAt: string; closesAt: string; status: "open" | "upcoming" | "counting" | "done";
  options: VoteOption[]; winner: string | null; featureHours: number;
};
export type CommunityEvent = {
  id: string; title: string; summary: string; body: string; status: "scheduled" | "live";
  startsAt: string; endsAt: string; modes: { mode: string; label: string }[]; going: number; players: number;
};
export type Feed = {
  announcements: { id: string; title: string; body: string; at: string }[];
  events: CommunityEvent[];
  votes: Vote[];
  modes: { mode: string; label: string; until: string | null }[];
};
export type Mine = { votes: Record<string, { eligible: boolean; reason: string; choice: string | null }>; going: string[] };

/** Kept between screens, so coming back to one shows it at once instead of a loading state. */
let lastFeed: Feed | null = null;
let lastMine: { token: string; mine: Mine } | null = null;

const headers = (token?: string) => (token ? { Authorization: `bearer ${token}` } : undefined);

/** The server's own words when it has some, because it knows why; a plain fallback when it doesn't. */
export function reasonFor(e: unknown): string {
  if (axios.isAxiosError(e)) {
    if (e.response?.status === 401) return "Your sign-in has run out. Sign out, then sign in again.";
    const said = e.response?.data?.message;
    if (typeof said === "string" && said) return said;
    if (!e.response) return "Nova’s servers didn’t answer. Try again in a minute.";
  }
  return "That didn’t work. Try again in a minute.";
}

/** What everyone sees. `failed` is only set while there is nothing older to show. */
export function useCommunityFeed(everyMs: number) {
  const [feed, setFeed] = useState<Feed | null>(lastFeed);
  const [failed, setFailed] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const { data } = await axios.get<Feed>(`${authBase()}/nova/api/community`, { timeout: 15_000 });
      lastFeed = data;
      setFeed(data);
      setFailed(null);
    } catch (e) {
      if (!lastFeed) setFailed(reasonFor(e));
    }
  }, []);
  useEffect(() => pollWhileActive(load, everyMs), [load, everyMs]);
  return { feed, failed, reload: load };
}

/**
 * This player's votes and sign-ups, changed the moment they press and put back if the server refuses.
 *
 * `votesKey` names the votes on screen: a vote that opens while the screen is up needs a fresh answer
 * about whether this player may take part.
 */
export function useMine(token: string | undefined, votesKey: string, onError: (message: string) => void) {
  const [mine, setMine] = useState<Mine | null>(lastMine && lastMine.token === token ? lastMine.mine : null);
  const [failed, setFailed] = useState<string | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const busy = useRef(new Set<string>());

  const keep = useCallback((change: (m: Mine) => Mine) => setMine((m) => {
    if (!m || !token) return m;
    const next = change(m);
    lastMine = { token, mine: next };
    return next;
  }), [token]);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const { data } = await axios.get<Mine>(`${authBase()}/nova/api/community/me`, { headers: headers(token), timeout: 15_000 });
      if (busy.current.size) return; // a press is on its way, and this answer may predate it
      lastMine = { token, mine: data };
      setMine(data);
      setFailed(null);
    } catch (e) {
      setFailed(reasonFor(e));
    }
  }, [token]);
  useEffect(() => { void load(); }, [load, votesKey]);

  /** One change at a time per item, so two quick presses can't arrive in the wrong order. */
  const change = useCallback(async (id: string, apply: (m: Mine) => Mine, undo: (m: Mine) => Mine, send: () => Promise<void>) => {
    if (busy.current.has(id)) return;
    busy.current.add(id);
    keep(apply);
    try { await send(); } catch (e) { keep(undo); onError(reasonFor(e)); } finally { busy.current.delete(id); }
  }, [keep, onError]);

  const vote = useCallback((v: Vote, optionId: string) => {
    const before = mine?.votes[v.id];
    if (!before || before.choice === optionId) return;
    const set = (choice: string | null) => (m: Mine): Mine => ({ ...m, votes: { ...m.votes, [v.id]: { ...before, choice } } });
    void change(v.id, set(optionId), set(before.choice), async () => {
      await axios.post(`${authBase()}/nova/api/community/votes/${v.id}/ballot`, { optionId }, { headers: headers(token), timeout: 15_000 });
    });
  }, [mine, change, token]);

  const rsvp = useCallback((e: CommunityEvent, going: boolean) => {
    const set = (on: boolean) => (m: Mine): Mine => ({ ...m, going: on ? [...m.going.filter((x) => x !== e.id), e.id] : m.going.filter((x) => x !== e.id) });
    void change(e.id, set(going), set(!going), async () => {
      const { data } = await axios.post(`${authBase()}/nova/api/community/events/${e.id}/rsvp`, { going }, { headers: headers(token), timeout: 15_000 });
      setCounts((c) => ({ ...c, [e.id]: data.count }));
      // The shared page can be a minute behind this answer; after that it is the better number.
      window.setTimeout(() => setCounts(({ [e.id]: _, ...rest }) => rest), 125_000);
    });
  }, [change, token]);

  return { mine, failed, counts, vote, rsvp, reload: load };
}

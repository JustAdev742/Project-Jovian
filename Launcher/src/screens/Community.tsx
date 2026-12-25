// src/screens/Community.tsx
// What the players of Nova decide and turn up to.
//
// Ordered by what can still be acted on: a vote you can cast, then events you can join, then things to
// read. A finished vote drops to the bottom. Amber stays out of it: in this launcher that colour means
// "your PC is hosting", so a live event uses the accent.
import { useCallback, useId } from "react";
import { motion } from "motion/react";
import { Check, Megaphone, RotateCw } from "lucide-react";
import { Badge, Button, Card, EmptyState, Skeleton } from "../ui/primitives";
import { useToast } from "../ui/toast";
import { springSnappy, stageItemVariants, stageVariants } from "../motion";
import { formatDate, formatFromNow, formatHours, formatWhen } from "../format";
import { useCommunityFeed, useMine, type CommunityEvent, type Feed, type Mine, type Vote } from "../community";
import type { Session } from "../auth";

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** The heading says what is going on, so the screen answers before anything is read. */
function headline(feed: Feed): string {
  const open = feed.votes.filter((v) => v.status === "open").length;
  const live = feed.events.filter((e) => e.status === "live");
  const parts = [
    live.length === 1 ? `${live[0].title} is live` : live.length ? `${live.length} events are live` : "",
    open === 1 ? "voting is open" : open ? `${open} votes are open` : "",
  ].filter(Boolean);
  if (parts.length) { const s = parts.join(" and "); return s[0].toUpperCase() + s.slice(1) + "."; }
  const next = feed.events.find((e) => e.status === "scheduled");
  return next ? `Next up: ${next.title}, ${formatFromNow(next.startsAt)}.` : "Nothing is running right now.";
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <motion.section variants={stageItemVariants} aria-labelledby={id}>
      <h2 id={id} className="font-display text-lg text-text mb-3">{title}</h2>
      {children}
    </motion.section>
  );
}

/* ── Votes ──────────────────────────────────────────────────────────────────────────────────── */

function OpenVote({ vote, mine, failed, onVote }: { vote: Vote; mine?: Mine["votes"][string]; failed: boolean; onVote: (id: string) => void }) {
  const id = useId();
  const canVote = !!mine?.eligible;
  const status = failed ? ""
    : !mine ? "Checking whether you can vote…"
    : !mine.eligible ? `You can’t vote in this one. ${mine.reason}`
      : mine.choice ? "Your vote is in. You can change it until voting closes."
        : "Choose one. Results appear when voting closes.";
  return (
    <Card className="p-5">
      <h3 id={id} className="font-display text-md text-text text-balance wrap-anywhere">{vote.title}</h3>
      {vote.description && <p className="text-sm text-text-2 mt-1 leading-relaxed wrap-anywhere">{vote.description}</p>}

      {/* Someone who can't vote gets a list to read, not a row of buttons that do nothing. */}
      {mine && !canVote ? (
        <ul className="mt-3 grid gap-1.5 list-disc pl-5 marker:text-text-3">
          {vote.options.map((o) => (
            <li key={o.id} className="text-base text-text wrap-anywhere">{o.label}{o.description && <span className="block text-sm text-text-2">{o.description}</span>}</li>
          ))}
        </ul>
      ) : (
      /* Buttons, not radio buttons: pressing one casts the vote, and arrow keys must not. */
      <div role="group" aria-labelledby={id} className="mt-4 grid gap-2">
        {vote.options.map((o) => {
          const chosen = mine?.choice === o.id;
          return (
            <button
              key={o.id}
              type="button"
              aria-pressed={chosen}
              disabled={!canVote}
              onClick={() => onVote(o.id)}
              className={[
                "flex items-center gap-3 min-h-12 px-4 py-2.5 text-left rounded-[var(--radius-md)] border transition-colors duration-[var(--dur-base)]",
                canVote ? "cursor-pointer" : "cursor-default opacity-60",
                chosen ? "border-accent bg-accent/12" : "border-edge/70 bg-surface-2",
                canVote && !chosen ? "hover:border-edge hover:bg-surface-3" : "",
              ].join(" ")}
            >
              <span className={`size-5 shrink-0 grid place-items-center rounded-full border ${chosen ? "bg-accent border-accent text-bg" : "border-edge"}`} aria-hidden>
                {chosen && <motion.span initial={{ scale: 0.5, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={springSnappy}><Check size={13} strokeWidth={3} /></motion.span>}
              </span>
              <span className="min-w-0">
                <span className="block text-base text-text wrap-anywhere">{o.label}</span>
                {o.description && <span className="block text-sm text-text-2 wrap-anywhere">{o.description}</span>}
              </span>
            </button>
          );
        })}
      </div>
      )}

      <p className="text-sm text-text-2 mt-3 leading-relaxed" role="status">{status}</p>
      <p className="text-sm text-text-3 mt-1">
        Closes {formatWhen(vote.closesAt)} ({formatFromNow(vote.closesAt)}).
        {vote.kind === "mode" && ` The winner is switched on for ${formatHours(vote.featureHours)}.`}
      </p>
    </Card>
  );
}

function FinishedVote({ vote, choice }: { vote: Vote; choice?: string | null }) {
  const total = vote.options.reduce((n, o) => n + (o.votes ?? 0), 0);
  const winner = vote.options.find((o) => o.id === vote.winner);
  return (
    <li className="py-4 first:pt-0 last:pb-0">
      <h3 className="text-base font-semibold text-text wrap-anywhere">{vote.title}</h3>
      <p className="text-sm text-text-2 mt-0.5">
        {vote.status === "counting" ? "Voting has closed. The result is being checked."
          : winner ? `${winner.label} won, with ${plural(total, "vote")} cast.` : "No result."}
      </p>
      {vote.status === "done" && total > 0 && (
        <ul className="mt-3 grid gap-2">
          {vote.options.map((o) => (
            <li key={o.id} className="grid grid-cols-[minmax(0,10rem)_1fr_2.5rem] items-center gap-3 text-sm">
              <span className={`wrap-anywhere ${o.id === vote.winner ? "text-text font-medium" : "text-text-2"}`}>
                {o.label}{o.id === choice && <span className="text-text-3 font-normal"> (your vote)</span>}
              </span>
              <span className="h-2 rounded-full bg-surface-3 overflow-hidden" aria-hidden>
                <span className={`block h-full rounded-full ${o.id === vote.winner ? "bg-accent" : "bg-edge"}`} style={{ width: `${((o.votes ?? 0) / total) * 100}%` }} />
              </span>
              <span className="text-text-2 tabular-nums text-right">{(o.votes ?? 0).toLocaleString()}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/* ── Events ─────────────────────────────────────────────────────────────────────────────────── */

function EventRow({ event, going, count, ready, onRsvp }: {
  event: CommunityEvent; going: boolean; count: number; ready: boolean; onRsvp: (going: boolean) => void;
}) {
  const live = event.status === "live";
  const starts = new Date(event.startsAt);
  return (
    <li className="py-4 first:pt-0 last:pb-0 flex gap-4">
      <time dateTime={event.startsAt} className="w-12 shrink-0 text-center leading-none pt-0.5">
        <span className="block text-xs text-text-2">{new Intl.DateTimeFormat(undefined, { month: "short" }).format(starts)}</span>
        <span className="block font-display text-2xl text-text tabular-nums mt-1">{starts.getDate()}</span>
      </time>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <h3 className="text-base font-semibold text-text wrap-anywhere min-w-0">{event.title}</h3>
          {live && <Badge tone="accent">Live now</Badge>}
        </div>
        {event.summary && <p className="text-sm text-text-2 mt-0.5 leading-relaxed wrap-anywhere">{event.summary}</p>}
        <p className="text-sm text-text-3 mt-1">
          {live ? `Ends ${formatWhen(event.endsAt)} (${formatFromNow(event.endsAt)}).` : `Starts ${formatWhen(event.startsAt)} (${formatFromNow(event.startsAt)}).`}
          {count > 0 && ` ${plural(count, "player")} going.`}
        </p>
        {event.modes.length > 0 && <p className="text-sm text-text-3">Modes: {event.modes.map((m) => m.label).join(", ")}.</p>}
        {event.body && (
          <details className="mt-1.5 text-sm">
            <summary className="text-accent hover:text-accent-hi cursor-pointer w-fit py-1">More about this event</summary>
            <p className="text-text-2 leading-relaxed whitespace-pre-line wrap-anywhere mt-1">{event.body}</p>
          </details>
        )}
      </div>
      <Button
        size="sm"
        variant={going ? "primary" : "secondary"}
        aria-pressed={going}
        aria-label={`I’m going to ${event.title}`}
        disabled={!ready}
        icon={going ? <Check aria-hidden size={15} /> : undefined}
        onClick={() => onRsvp(!going)}
        className="shrink-0 self-start"
      >
        I’m going
      </Button>
    </li>
  );
}

/* ── Screen ─────────────────────────────────────────────────────────────────────────────────── */

export default function Community({ user }: { user: Session | null }) {
  const { notify } = useToast();
  const { feed, failed, reload } = useCommunityFeed(60_000);
  const votesKey = feed?.votes.map((v) => v.id + v.status).join() ?? "";
  const onError = useCallback((body: string) => { notify({ kind: "error", title: "Couldn’t save that", body }); }, [notify]);
  const me = useMine(user?.token, votesKey, onError);

  const open = feed?.votes.filter((v) => v.status === "open") ?? [];
  const upcoming = feed?.votes.filter((v) => v.status === "upcoming") ?? [];
  const finished = feed?.votes.filter((v) => v.status === "counting" || v.status === "done") ?? [];
  const nothing = feed && !feed.votes.length && !feed.events.length && !feed.announcements.length;

  return (
    <motion.div variants={stageVariants} initial="initial" animate="animate" className="px-8 py-8 pb-12 max-w-5xl wrap-anywhere">
      <motion.header variants={stageItemVariants} className="mb-7">
        <h1 className="font-display text-3xl text-text">Community</h1>
        <p className="text-sm text-text-2 mt-1.5">{feed ? headline(feed) : failed ? "Couldn’t load this screen." : "Loading…"}</p>
      </motion.header>

      {!feed && failed && (
        <Card>
          <EmptyState
            icon={<Megaphone aria-hidden size={20} />}
            title="Couldn’t reach the community"
            body={failed}
            action={<Button variant="secondary" icon={<RotateCw aria-hidden size={15} />} onClick={() => { void reload(); void me.reload(); }}>Try again</Button>}
          />
        </Card>
      )}
      {!feed && !failed && <div className="grid gap-4"><Skeleton className="h-52" /><Skeleton className="h-32" /></div>}

      {feed && (
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_17rem] lg:gap-10 items-start">
          <div className="grid gap-8 min-w-0">
            {/* Votes and sign-ups both need this answer, so say it once, above both, with a way out. */}
            {me.failed && !me.mine && (
              <div role="alert" className="flex items-center gap-3 rounded-[var(--radius-md)] border border-danger/25 bg-danger/10 px-4 py-3">
                <p className="min-w-0 flex-1 text-sm text-danger">Couldn’t load your votes and sign-ups. {me.failed}</p>
                <Button size="sm" variant="secondary" onClick={() => void me.reload()}>Try again</Button>
              </div>
            )}
            {nothing && (
              <Card>
                <EmptyState icon={<Megaphone aria-hidden size={20} />} title="Nothing planned yet" body="Votes on new modes, game nights and announcements will show up here." />
              </Card>
            )}

            {(open.length > 0 || upcoming.length > 0) && (
              <Section title={open.length ? "Vote" : "Coming votes"}>
                <div className="grid gap-3">
                  {open.map((v) => <OpenVote key={v.id} vote={v} mine={me.mine?.votes[v.id]} failed={!!me.failed && !me.mine} onVote={(o) => me.vote(v, o)} />)}
                </div>
                {upcoming.length > 0 && (
                  <ul className={`grid gap-1 text-sm text-text-2 ${open.length ? "mt-3" : ""}`}>
                    {upcoming.map((v) => <li key={v.id} className="wrap-anywhere"><span className="text-text">{v.title}</span> opens {formatWhen(v.opensAt)} ({formatFromNow(v.opensAt)}).</li>)}
                  </ul>
                )}
              </Section>
            )}

            {feed.events.length > 0 && (
              <Section title="Events">
                <ul className="divide-y divide-hairline">
                  {feed.events.map((e) => (
                    <EventRow key={e.id} event={e} going={!!me.mine?.going.includes(e.id)} count={me.counts[e.id] ?? e.going} ready={!!me.mine} onRsvp={(g) => me.rsvp(e, g)} />
                  ))}
                </ul>
              </Section>
            )}

            {finished.length > 0 && (
              <Section title="Finished votes">
                <ul className="divide-y divide-hairline">
                  {finished.map((v) => <FinishedVote key={v.id} vote={v} choice={me.mine?.votes[v.id]?.choice} />)}
                </ul>
              </Section>
            )}
          </div>

          <div className="grid gap-8 min-w-0">
            {feed.announcements.length > 0 && (
              <Section title="News">
                <ul className="grid gap-5">
                  {feed.announcements.map((a) => (
                    <li key={a.id}>
                      <h3 className="text-base font-semibold text-text wrap-anywhere">{a.title}</h3>
                      <p className="text-sm text-text-2 mt-1 leading-relaxed whitespace-pre-line wrap-anywhere">{a.body}</p>
                      <p className="text-xs text-text-3 mt-1.5">{formatDate(a.at)}</p>
                    </li>
                  ))}
                </ul>
              </Section>
            )}
            <Section title="Modes you can play">
              <ul className="grid gap-2">
                {feed.modes.map((m) => (
                  <li key={m.mode} className="text-sm flex justify-between gap-3">
                    <span className="text-text min-w-0 wrap-anywhere">{m.label}</span>
                    <span className="text-text-3 text-right shrink-0">{m.until ? `Ends ${formatFromNow(m.until)}` : "Always on"}</span>
                  </li>
                ))}
              </ul>
              <p className="text-sm text-text-3 mt-3 leading-relaxed">Choose the mode in the game’s lobby.</p>
            </Section>
          </div>
        </div>
      )}
    </motion.div>
  );
}

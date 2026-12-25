// src/activity.ts
// Is anyone actually looking at the launcher?
//
// The server sleeps when nobody needs it, and every request keeps it awake. A launcher left open
// overnight used to ask it something every few seconds, forever, on behalf of nobody. Polling now
// stops while the window is hidden or untouched for ten minutes, and picks up the instant someone
// comes back, so a person using the launcher never sees a difference.

const IDLE_AFTER_MS = 10 * 60_000;

let lastInput = Date.now();
const resume = new Set<() => void>();

function touch(): void {
  lastInput = Date.now();
  resume.forEach((f) => f());
}

for (const event of ["pointerdown", "pointermove", "keydown", "wheel", "focus"]) {
  window.addEventListener(event, touch, { passive: true });
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) touch(); });

export function isActive(): boolean {
  return !document.hidden && Date.now() - lastInput < IDLE_AFTER_MS;
}

/** Run `fn` now and then every `ms`, but only while someone is here. Returns a stop function. */
export function pollWhileActive(fn: () => unknown, ms: number): () => void {
  let timer = 0;
  let stopped = false;
  let parked = false;

  const run = async () => {
    if (stopped) return;
    if (!isActive()) { parked = true; return; }
    parked = false;
    try { await fn(); } catch { /* the next round tries again */ }
    if (!stopped) timer = window.setTimeout(run, ms);
  };
  const onReturn = () => { if (parked) { parked = false; void run(); } };

  resume.add(onReturn);
  void run();
  return () => { stopped = true; window.clearTimeout(timer); resume.delete(onReturn); };
}

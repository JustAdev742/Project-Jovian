// src/format.ts
// Dates and times, formatted the way the player's own machine writes them.
//
// These used to be `iso.slice(0, 10)`, which hardcodes American-style ISO ordering for everyone.
// Nova's players are not all in one country, and "2026-07-26" is not how most of them write a date.
// Intl asks the OS instead of guessing.

/** e.g. "26 Jul 2026" / "Jul 26, 2026" — whichever the player's locale uses. */
export function formatDate(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso.includes("T") ? iso : iso.replace(" ", "T") + "Z");
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(d);
}

/** Date plus the time of day, for "last signed in". */
export function formatDateTime(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso.includes("T") ? iso : iso.replace(" ", "T") + "Z");
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(d);
}

/** Just the clock, for log lines where the date is almost always today. */
export function formatClock(iso?: string | null): string {
  if (!iso) return "--:--:--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--:--:--";
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).format(d);
}

/** "Thursday 3:24 PM" this week, "31 Dec, 3:24 PM" further out. */
export function formatWhen(iso: string): string {
  const d = new Date(iso);
  const days = Math.abs(d.getTime() - Date.now()) / 86_400_000;
  return new Intl.DateTimeFormat(undefined, {
    ...(days < 6 ? { weekday: "long" as const } : { day: "numeric" as const, month: "short" as const }),
    hour: "numeric", minute: "2-digit",
  }).format(d);
}

/** "in 5 hours", "in 3 days", "2 hours ago". */
export function formatFromNow(iso: string): string {
  const rel = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const minutes = (new Date(iso).getTime() - Date.now()) / 60_000;
  const size = Math.abs(minutes);
  if (size < 60) return rel.format(Math.round(minutes), "minute");
  if (size < 48 * 60) return rel.format(Math.round(minutes / 60), "hour");
  return rel.format(Math.round(minutes / 1440), "day");
}

/** "a week", "3 days", "12 hours": how long something lasts. */
export function formatHours(hours: number): string {
  const [n, unit] = hours >= 48 && hours % 24 === 0 ? [hours / 24, "day"] : [hours, "hour"];
  return new Intl.NumberFormat(undefined, { style: "unit", unit, unitDisplay: "long" }).format(n);
}

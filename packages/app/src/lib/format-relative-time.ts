const MAX_CLOCK_LEAD_MS = 60_000;

/** Format `timestamp` (epoch ms) relative to `now` (epoch ms) as a short "Nd/h/m ago" string. */
export function formatRelativeTime(now: number, timestamp: number): string {
  // `now` is 0 on the server snapshot (useSyncExternalStore's SSR fallback,
  // before the client clock hydrates). Render a neutral placeholder until
  // `now` is real, so the first client render matches.
  if (now <= 0) return "—";
  // useNow ticks once a minute, so a write from the last minute can carry a
  // timestamp up to a minute ahead of it: that is fresh. Further ahead means
  // the clocks disagree, and "just now" would be a claim we cannot back.
  const lead = timestamp - now;
  if (lead > MAX_CLOCK_LEAD_MS) return "—";
  const diff = Math.max(0, -lead);
  const seconds = Math.floor(diff / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days}d ago`;
  if (hours > 0) return `${hours}h ago`;
  if (minutes > 0) return `${minutes}m ago`;
  return "just now";
}

/**
 * `formatRelativeTime` with a leading verb ("updated 2h ago"). An unknown time
 * stays a bare "—": "updated —" would read as a value.
 */
export function formatRelativeTimeWithVerb(
  verb: string,
  now: number,
  timestamp: number,
): string {
  const time = formatRelativeTime(now, timestamp);
  return time === "—" ? time : `${verb} ${time}`;
}

let cachedTimeZone: string | undefined;
let cachedAbsoluteDate: Intl.DateTimeFormat | undefined;
let cachedAbsoluteDateTime: Intl.DateTimeFormat | undefined;
let cachedMonthDay: Intl.DateTimeFormat | undefined;

function getLocalFormatters() {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (
    !cachedAbsoluteDate ||
    !cachedAbsoluteDateTime ||
    !cachedMonthDay ||
    cachedTimeZone !== timeZone
  ) {
    cachedTimeZone = timeZone;
    cachedAbsoluteDate = new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone,
    });
    cachedAbsoluteDateTime = new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    });
    cachedMonthDay = new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      timeZone,
    });
  }
  return {
    date: cachedAbsoluteDate,
    dateTime: cachedAbsoluteDateTime,
    monthDay: cachedMonthDay,
  };
}

/** An app timestamp (epoch ms) as a local calendar date: "Dec 9, 2026". */
export function formatAbsoluteDate(timestamp: number): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime())
    ? "—"
    : getLocalFormatters().date.format(date);
}

/** An app timestamp with its local time: "Dec 9, 2026, 3:04 PM". */
export function formatAbsoluteDateTime(timestamp: number): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime())
    ? "—"
    : getLocalFormatters().dateTime.format(date);
}

const DAY_MS = 86_400_000;

function localDayStart(timestamp: number): number {
  const date = new Date(timestamp);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime();
}

/**
 * A compact "when" for list cells: "5m ago" / "3h ago" within a day, then
 * "Yesterday", then "Nov 28" (with the year once it is not this year's).
 */
export function formatRecentTime(now: number, timestamp: number): string {
  const relative = formatRelativeTime(now, timestamp);
  if (relative === "—" || now - timestamp < DAY_MS) return relative;
  const days = Math.round(
    (localDayStart(now) - localDayStart(timestamp)) / DAY_MS,
  );
  if (days === 1) return "Yesterday";
  const sameYear =
    new Date(now).getFullYear() === new Date(timestamp).getFullYear();
  return sameYear
    ? getLocalFormatters().monthDay.format(new Date(timestamp))
    : formatAbsoluteDate(timestamp);
}

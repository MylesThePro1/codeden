import type { Session, SessionStatus, SubagentStats } from "@codeden/contracts";

/** "now", "3m", "2h", "4d" — compact age for dense lists. */
export function ageShort(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 45) return "now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

/** "just now", "3 min ago", "2 h ago", "yesterday". */
export function ago(iso: string, now = Date.now()): string {
  const short = ageShort(iso, now);
  if (short === "now") return "just now";
  if (short.endsWith("m")) return `${short.slice(0, -1)} min ago`;
  if (short.endsWith("h")) return `${short.slice(0, -1)} h ago`;
  const d = Number(short.slice(0, -1));
  return d === 1 ? "yesterday" : `${d} days ago`;
}

/** "09:00": the time of day, 24-hour. */
const hourMinute = (d: Date) =>
  d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

/** "in 38 min", "in 2 h 30 min", "tomorrow 09:00", "Mon 09:00". */
export function until(iso: string, now = Date.now()): string {
  const target = new Date(iso);
  const mins = Math.round((target.getTime() - now) / 60_000);
  if (mins <= 0) return "now";
  if (mins < 60) return `in ${mins} min`;
  if (mins < 6 * 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m ? `in ${h} h ${m} min` : `in ${h} h`;
  }
  const time = hourMinute(target);
  const today = new Date(now);
  const tomorrow = new Date(now + 86_400_000);
  if (target.toDateString() === today.toDateString()) return `today ${time}`;
  if (target.toDateString() === tomorrow.toDateString()) return `tomorrow ${time}`;
  // A weekday alone is ambiguous from a week out.
  if (mins >= 6 * 24 * 60)
    return `${target.toLocaleDateString([], { day: "numeric", month: "short" })} ${time}`;
  return `${target.toLocaleDateString([], { weekday: "short" })} ${time}`;
}

/** When something happened: "14:32" today, "yesterday 14:32", "Mon 14:32", "3 Dec 14:32". */
export function clockTime(iso: string, now = Date.now()): string {
  const target = new Date(iso);
  const time = hourMinute(target);
  const today = new Date(now);
  if (target.toDateString() === today.toDateString()) return time;
  // By calendar day, not 24 h back, so a DST change doesn't skip or repeat a day.
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (target.toDateString() === yesterday.toDateString()) return `yesterday ${time}`;
  // A weekday alone is ambiguous from a week back.
  if (now - target.getTime() < 6 * 86_400_000)
    return `${target.toLocaleDateString([], { weekday: "short" })} ${time}`;
  const year = target.getFullYear() === today.getFullYear() ? undefined : "numeric";
  return `${target.toLocaleDateString([], { day: "numeric", month: "short", year })} ${time}`;
}

/** Where the viewer is: their locale and time zone (`undefined`: the browser's own). */
export interface TimeZoneOptions {
  locale?: string;
  timeZone?: string;
}

/** What a conversation timestamp shows. */
export interface MessageTime {
  /** The time in the viewer's zone: `6:49 PM`, with the date on another day: `Mon, Nov 30, 6:49 PM`. */
  time: string;
  /** How long ago, in the app's own words: `just now`, `3 min ago`, `yesterday`, `5 days ago`. */
  relative: string;
  /** The full date and time with the zone's name, for the tooltip. */
  full: string;
  /** The instant as ISO 8601, for `<time dateTime>`. */
  dateTime: string;
}

const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function dateFormatter(
  { locale, timeZone }: TimeZoneOptions,
  kind: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  // A formatter keeps the zone it was made in: key it by the zone in effect now, so a viewer who
  // changes the system's time zone gets new ones.
  const zone = timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const key = `${locale ?? ""}|${zone}|${kind}`;
  let f = dateFormatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, { ...options, timeZone: zone });
    dateFormatters.set(key, f);
  }
  return f;
}

/**
 * The calendar day of `ms` in the zone, as a day count (UTC midnight of that date / one day).
 * Read with a fixed locale, Gregorian calendar and Latin digits, whatever the viewer's locale
 * writes, so the numbers always parse.
 */
function dayNumber(ms: number, { timeZone }: TimeZoneOptions): { day: number; year: number } {
  const parts = dateFormatter({ locale: "en-US-u-ca-gregory-nu-latn", timeZone }, "ymd", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(ms);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const year = get("year");
  return { day: Date.UTC(year, get("month") - 1, get("day")) / 86_400_000, year };
}

/**
 * The timestamp of a message or a turn: its time in the viewer's zone and locale (12- or 24-hour
 * as the locale has it), the date only when it isn't today (the year only when it isn't this
 * year), and how long ago (`ago`). `now` is the page's clock; a time ahead of it (a skewed clock)
 * reads "just now", never "in 2 min". An absent or unreadable time gives `null`: nothing is
 * shown. Pure: the same inputs always give the same strings.
 */
export function messageTime(
  iso: string | null | undefined,
  now = Date.now(),
  zone: TimeZoneOptions = {},
): MessageTime | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const at = dayNumber(ms, zone);
  const today = dayNumber(now, zone);
  const clock = { hour: "numeric", minute: "2-digit" } as const;
  const time =
    at.day === today.day
      ? dateFormatter(zone, "time", clock).format(ms)
      : at.year === today.year
        ? dateFormatter(zone, "day", {
            weekday: "short",
            day: "numeric",
            month: "short",
            ...clock,
          }).format(ms)
        : dateFormatter(zone, "year", {
            day: "numeric",
            month: "short",
            year: "numeric",
            ...clock,
          }).format(ms);
  return {
    time,
    relative: ago(iso, Math.max(now, ms)),
    full: dateFormatter(zone, "full", { dateStyle: "full", timeStyle: "long" }).format(ms),
    dateTime: new Date(ms).toISOString(),
  };
}

/** "850ms", "4.2s", "1m 36s", "1h 4m". */
export function duration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60 && s < 10) return `${s.toFixed(1)}s`;
  const totalSeconds = Math.round(s);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  if (totalSeconds < 3600) {
    return `${Math.floor(totalSeconds / 60)}m ${totalSeconds % 60}s`;
  }
  const totalMinutes = Math.round(totalSeconds / 60);
  return `${Math.floor(totalMinutes / 60)}h ${totalMinutes % 60}m`;
}

export function compact(n: number): string {
  return new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

export function usd(n: number): string {
  return new Intl.NumberFormat("en", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: n < 10 ? 2 : 0,
  }).format(n);
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * A finished subagent's figures, only those its provider reported:
 * `["48.2k tokens", "23 tool calls", "1m 12s"]`; empty when there are none.
 */
export function subagentStatsParts(stats: SubagentStats | undefined): string[] {
  if (!stats) return [];
  const parts: string[] = [];
  const { totalTokens: tokens, toolUses, durationMs } = stats;
  if (tokens !== undefined)
    parts.push(`${compact(tokens).replace("K", "k")} ${tokens === 1 ? "token" : "tokens"}`);
  if (toolUses !== undefined) parts.push(plural(toolUses, "tool call"));
  if (durationMs !== undefined) parts.push(duration(durationMs));
  return parts;
}

/**
 * The same figures unrounded, for a tooltip:
 * `"48,213 tokens · 23 tool calls · 1m 12s (72,000 ms)"`; empty when there are none.
 */
export function subagentStatsTitle(stats: SubagentStats | undefined): string {
  if (!stats) return "";
  const exact = (n: number) => n.toLocaleString("en");
  const { totalTokens: tokens, toolUses, durationMs } = stats;
  const parts: string[] = [];
  if (tokens !== undefined) parts.push(`${exact(tokens)} ${tokens === 1 ? "token" : "tokens"}`);
  if (toolUses !== undefined)
    parts.push(`${exact(toolUses)} ${toolUses === 1 ? "tool call" : "tool calls"}`);
  if (durationMs !== undefined) parts.push(`${duration(durationMs)} (${exact(durationMs)} ms)`);
  return parts.join(" · ");
}

export type Tone = "running" | "waiting" | "done" | "failed" | "idle";

export const statusTone: Record<SessionStatus, Tone> = {
  created: "idle",
  queued: "idle",
  starting: "running",
  running: "running",
  waiting: "waiting",
  idle: "idle",
  interrupted: "waiting",
  completed: "done",
  failed: "failed",
  stopped: "idle",
};

export const statusLabel: Record<SessionStatus, string> = {
  created: "Created",
  queued: "Queued",
  starting: "Starting",
  running: "Working",
  waiting: "Needs you",
  idle: "Idle",
  interrupted: "Interrupted",
  completed: "Done",
  failed: "Failed",
  stopped: "Stopped",
};

/**
 * The label shown for a session: "Limited" while the limited state stands (#89 — retries
 * exhausted, off, or reset unknown), else its status's label. The status itself stays `idle`.
 */
export function sessionStatusLabel(session: Pick<Session, "status" | "limited">): string {
  return session.limited ? "Limited" : statusLabel[session.status];
}

/** Sessions that count as live work for Now / Next. */
export function isActive(status: SessionStatus): boolean {
  return (
    status === "running" || status === "waiting" || status === "starting" || status === "queued"
  );
}

/** `1.4 KB`, `2.1 MB`. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

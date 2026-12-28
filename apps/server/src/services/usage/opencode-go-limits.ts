import type { RateLimitWindow } from "@codeden/contracts";
import { dayKey, dayStart } from "./aggregate";
import { windowLabel } from "./alerts";

/** OpenCode Go's published usage limits (USD), as an estimate from CodeDen's own records. */
export const OPENCODE_GO_PROVIDER = "opencode-go";
export const OPENCODE_GO_LIMITS = {
  fiveHoursUsd: 40,
  weeklyUsd: 100,
  monthlyUsd: 200,
  monthlyRenewalDay: 11,
} as const;

const PREFIX = "opencode-go/";
const HOUR_MS = 3_600_000;
const FIVE_HOURS_MS = 5 * HOUR_MS;
const WEEK_MS = 7 * 24 * HOUR_MS;

export interface OpenCodeGoLedgerRow {
  model: string;
  reportedCostUsd: number | null;
  ts: string;
  updatedAt: string;
}

interface Spend {
  at: number;
  usd: number;
}

/**
 * Estimated OpenCode Go limit windows from the reported costs in the usage ledger. Only
 * `opencode-go/*` rows with a provider-reported USD cost count; estimated token costs do not.
 * The 5-hour and weekly limits are rolling; the monthly period renews on the 11th at local
 * midnight. CodeDen sees only its own recorded turns, so these read lower than the provider's
 * dashboard when the same account is used elsewhere.
 */
export function opencodeGoLimitWindows(
  ledgerRows: readonly OpenCodeGoLedgerRow[],
  now: number,
  timeZone: string,
): RateLimitWindow[] {
  const rows: Spend[] = [];
  for (const row of ledgerRows) {
    if (!row.model.startsWith(PREFIX) || row.reportedCostUsd === null) continue;
    if (!Number.isFinite(row.reportedCostUsd) || row.reportedCostUsd < 0) continue;
    const at = Date.parse(row.updatedAt || row.ts);
    if (!Number.isFinite(at)) continue;
    rows.push({ at, usd: row.reportedCostUsd });
  }
  if (rows.length === 0) return [];
  const observedAt = new Date(now).toISOString();
  return [
    rollingWindow(rows, now, FIVE_HOURS_MS, OPENCODE_GO_LIMITS.fiveHoursUsd, "5h", observedAt),
    rollingWindow(rows, now, WEEK_MS, OPENCODE_GO_LIMITS.weeklyUsd, "weekly", observedAt),
    monthlyWindow(rows, now, timeZone, observedAt),
  ];
}

function rollingWindow(
  rows: readonly Spend[],
  now: number,
  durationMs: number,
  limitUsd: number,
  windowId: string,
  observedAt: string,
): RateLimitWindow {
  const cutoff = now - durationMs;
  let spent = 0;
  let last: number | undefined;
  for (const row of rows) {
    // A row exactly one window old has left it; future-dated rows are not counted yet.
    if (row.at <= cutoff || row.at > now) continue;
    spent += row.usd;
    if (last === undefined || row.at > last) last = row.at;
  }
  const resetsAt = last === undefined ? null : new Date(last + durationMs).toISOString();
  return windowOf(windowId, spent, limitUsd, resetsAt, observedAt);
}

function monthlyWindow(
  rows: readonly Spend[],
  now: number,
  timeZone: string,
  observedAt: string,
): RateLimitWindow {
  const { start, end } = renewalPeriod(dayKey(now, timeZone), OPENCODE_GO_LIMITS.monthlyRenewalDay);
  const startMs = dayStart(start, timeZone).getTime();
  const endMs = dayStart(end, timeZone).getTime();
  let spent = 0;
  for (const row of rows) {
    if (row.at >= startMs && row.at < endMs && row.at <= now) spent += row.usd;
  }
  return windowOf(
    "monthly",
    spent,
    OPENCODE_GO_LIMITS.monthlyUsd,
    new Date(endMs).toISOString(),
    observedAt,
  );
}

/** The local dates of the monthly period containing `day`: [renewal day, next renewal day). */
function renewalPeriod(day: string, renewalDay: number): { start: string; end: string } {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  const offset = date >= renewalDay ? 0 : -1;
  const iso = (y: number, m: number, d: number) =>
    new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
  return {
    start: iso(year, month - 1 + offset, renewalDay),
    end: iso(year, month - 1 + offset + 1, renewalDay),
  };
}

function windowOf(
  windowId: string,
  spentUsd: number,
  limitUsd: number,
  resetsAt: string | null,
  observedAt: string,
): RateLimitWindow {
  const raw = (spentUsd / limitUsd) * 100;
  const usedPercent = Math.min(100, Math.round(raw * 10) / 10);
  return {
    provider: OPENCODE_GO_PROVIDER,
    windowId,
    label: windowLabel(windowId),
    status: spentUsd >= limitUsd ? "limited" : "ok",
    usedPercent,
    usedPercentAt: observedAt,
    resetsAt,
    observedAt,
    stale: false,
    estimated: true,
  };
}

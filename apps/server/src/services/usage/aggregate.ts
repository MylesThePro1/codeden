import type {
  CostSource,
  ModelPrice,
  Role,
  SubagentModelUsage,
  TurnKind,
  UsageDimension,
  UsageQuery,
  UsageSeries,
  UsageSource,
  UsageTotals,
} from "@codeden/contracts";
import { modelKey, reportedModel } from "./free-prices";
import { costOf } from "./prices";
import { atOnce, each, type Job } from "./slices";

/** A ledger row as reports see it: tokens, attribution, priced cost and local day. */
export interface PricedRow {
  sessionId: string;
  turnId: string;
  projectId: string | null;
  provider: string;
  model: string;
  role: Role;
  source: UsageSource;
  automationId: string | null;
  /** What the turn was for (`TurnKind`): goal turns are ledgered as `goal` (#85). */
  kind: TurnKind;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  reportedCostUsd: number | null;
  costUsd: number;
  costSource: CostSource;
  /** Part of `costUsd` that is only shown and never counts towards a limit (`countedUsd`). */
  notionalUsd: number;
  /** Some of its tokens have no price and no reported cost: `costUsd` leaves them out. */
  unpriced: boolean;
  /** The turn reported no token usage or cost at all (its provider reports none). */
  unreported: boolean;
  /** The turn's token counts are estimated from its transcript. */
  tokensEstimated: boolean;
  ts: string;
  /** Local day (YYYY-MM-DD) in the report timezone. */
  day: string;
  /** One day's share of a turn that ran past midnight, which has a row for each of its days. */
  shared?: boolean;
}

export type LedgerRow = Omit<
  PricedRow,
  "costUsd" | "costSource" | "notionalUsd" | "unpriced" | "unreported" | "day" | "shared"
> & {
  /** The tokens `reportedCostUsd` doesn't cover, by model, while there are any. */
  uncosted?: SubagentModelUsage[] | null;
};

const dayFormats = new Map<string, Intl.DateTimeFormat>();

/** The local day (YYYY-MM-DD) an instant falls on in `timeZone`. */
export function dayKey(ts: string | number | Date, timeZone: string): string {
  let fmt = dayFormats.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    dayFormats.set(timeZone, fmt);
  }
  return fmt.format(new Date(ts));
}

const QUARTER_MS = 15 * 60_000;
const daysByQuarter = new Map<string, Map<number, string>>();

/**
 * `dayKey` for many timestamps. Local midnight falls on a quarter of an hour in every timezone,
 * so each quarter is worked out once.
 */
export function dayOf(ts: string, timeZone: string): string {
  const quarter = Math.floor(Date.parse(ts) / QUARTER_MS);
  const days = daysByQuarter.get(timeZone) ?? new Map<number, string>();
  if (days.size === 0) daysByQuarter.set(timeZone, days);
  let day = days.get(quarter);
  if (day === undefined) {
    if (days.size > 50_000) days.clear();
    day = dayKey(quarter * QUARTER_MS, timeZone);
    days.set(quarter, day);
  }
  return day;
}

/** The instant a local day begins. */
export function dayStart(day: string, timeZone: string): Date {
  const from = Date.parse(`${day}T00:00:00.000Z`) - 15 * 3_600_000;
  let low = 0;
  let high = (30 * 3_600_000) / QUARTER_MS;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (dayKey(from + mid * QUARTER_MS, timeZone) >= day) high = mid;
    else low = mid + 1;
  }
  return new Date(from + low * QUARTER_MS);
}

/** `day` moved by `n` days (calendar arithmetic, no timezone involved). */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Every day from `from` to `to`, inclusive (capped at 400). */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}

/** True when a row has no token counts and no reported cost: its provider reported no usage. */
export function isUnreported(row: {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reportedCostUsd: number | null;
}): boolean {
  return (
    row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens === 0 &&
    row.reportedCostUsd === null
  );
}

/** Price a ledger row and stamp the local day of its first report. */
export function priceRow(row: LedgerRow, prices: ModelPrice[], timeZone: string): PricedRow {
  const { uncosted, ...rest } = row;
  const r = { ...rest, model: reportedModel(rest.provider, rest.model) };
  return {
    ...r,
    ...costOf({ ...r, uncosted }, prices),
    unreported: isUnreported(r),
    day: dayOf(r.ts, timeZone),
  };
}

/** Rows inside the query's days and filters. */
export function* filterRows(rows: PricedRow[], q: UsageQuery): Job<PricedRow[]> {
  const out: PricedRow[] = [];
  const model = q.model ? modelKey(q.model) : null;
  yield* each(rows, (r) => {
    const wanted =
      r.day >= q.from &&
      r.day <= q.to &&
      (!q.projectId || r.projectId === q.projectId) &&
      (!q.provider || r.provider === q.provider) &&
      (!model || modelKey(r.model) === model) &&
      (!q.role || r.role === q.role) &&
      (!q.source || r.source === q.source);
    if (wanted) out.push(r);
  });
  return out;
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;

/** What a row counts towards budgets and limits. */
export const countedUsd = (r: { costUsd: number; notionalUsd?: number }): number =>
  r.costUsd - (r.notionalUsd ?? 0);

export function tokensOf(r: PricedRow): number {
  return r.inputTokens + r.outputTokens + r.cacheReadTokens + r.cacheWriteTokens;
}

/** Counts turns by their rows: one that ran past midnight has several, and counts once. */
class TurnCount {
  private whole = 0;
  private readonly shared = new Set<string>();

  add(r: PricedRow): void {
    if (r.shared) this.shared.add(`${r.sessionId}\n${r.turnId}`);
    else this.whole++;
  }

  get value(): number {
    return this.whole + this.shared.size;
  }
}

/** Totals over a few rows. */
export const totalsOf = (rows: PricedRow[]): UsageTotals => atOnce(totals(rows));

/** Totals over rows. A day's share can be negative (`DayShares`), a total never is. */
export function* totals(rows: PricedRow[]): Job<UsageTotals> {
  const t = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    costUsd: 0,
    estimatedCostUsd: 0,
    notionalCostUsd: 0,
  };
  const turns = new TurnCount();
  const unpriced = new TurnCount();
  const unreported = new TurnCount();
  const estimated = new TurnCount();
  const sessions = new Set<string>();
  yield* each(rows, (r) => {
    t.inputTokens += r.inputTokens;
    t.outputTokens += r.outputTokens;
    t.cacheReadTokens += r.cacheReadTokens;
    t.cacheWriteTokens += r.cacheWriteTokens;
    t.reasoningTokens += r.reasoningTokens;
    t.costUsd += r.costUsd;
    if (r.costSource === "estimated") t.estimatedCostUsd += r.costUsd;
    t.notionalCostUsd += r.notionalUsd;
    turns.add(r);
    if (r.unpriced) unpriced.add(r);
    if (r.unreported) unreported.add(r);
    if (r.tokensEstimated) estimated.add(r);
    sessions.add(r.sessionId);
  });
  for (const key of Object.keys(t) as (keyof typeof t)[]) t[key] = Math.max(0, t[key]);
  const prompt = t.inputTokens + t.cacheReadTokens + t.cacheWriteTokens;
  return {
    ...t,
    costUsd: round(t.costUsd),
    estimatedCostUsd: round(t.estimatedCostUsd),
    notionalCostUsd: round(t.notionalCostUsd),
    turns: turns.value,
    unpricedTurns: unpriced.value,
    unreportedTurns: unreported.value,
    estimatedTokenTurns: estimated.value,
    sessions: sessions.size,
    cacheHitRate: prompt > 0 ? t.cacheReadTokens / prompt : null,
  };
}

/** The key a row has along a dimension. */
export function keyOf(r: PricedRow, dim: UsageDimension): string {
  switch (dim) {
    case "provider":
      return r.provider;
    case "model":
      return modelKey(r.model);
    case "project":
      return r.projectId ?? "";
    case "role":
      return r.role;
    case "source":
      return r.source;
  }
}

/** Daily cost and tokens per value of a dimension, largest first. */
export function* seriesOf(
  rows: PricedRow[],
  days: string[],
  dim: UsageDimension,
  labelOf: (key: string) => string,
): Job<UsageSeries[]> {
  const index = new Map(days.map((d, i) => [d, i]));
  const byKey = new Map<
    string,
    UsageSeries & {
      sessionSet: Set<string>;
      count: TurnCount;
      unreported: TurnCount;
      estimated: TurnCount;
    }
  >();
  yield* each(rows, (r) => {
    const key = keyOf(r, dim);
    let s = byKey.get(key);
    if (!s) {
      s = {
        key,
        label: labelOf(key),
        costUsd: 0,
        estimatedCostUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        tokens: 0,
        turns: 0,
        unreportedTurns: 0,
        estimatedTokenTurns: 0,
        sessions: 0,
        dailyCostUsd: days.map(() => 0),
        dailyTokens: days.map(() => 0),
        dailyInputTokens: days.map(() => 0),
        dailyOutputTokens: days.map(() => 0),
        dailyCacheReadTokens: days.map(() => 0),
        dailyCacheWriteTokens: days.map(() => 0),
        sessionSet: new Set(),
        count: new TurnCount(),
        unreported: new TurnCount(),
        estimated: new TurnCount(),
      };
      byKey.set(key, s);
    }
    const i = index.get(r.day);
    const tokens = tokensOf(r);
    s.costUsd += r.costUsd;
    if (r.costSource === "estimated") s.estimatedCostUsd += r.costUsd;
    s.inputTokens += r.inputTokens;
    s.outputTokens += r.outputTokens;
    s.cacheReadTokens += r.cacheReadTokens;
    s.cacheWriteTokens += r.cacheWriteTokens;
    s.reasoningTokens += r.reasoningTokens;
    s.tokens += tokens;
    s.count.add(r);
    if (r.unreported) s.unreported.add(r);
    if (r.tokensEstimated) s.estimated.add(r);
    s.sessionSet.add(r.sessionId);
    if (i !== undefined) {
      s.dailyCostUsd[i] = (s.dailyCostUsd[i] ?? 0) + r.costUsd;
      s.dailyTokens[i] = (s.dailyTokens[i] ?? 0) + tokens;
      s.dailyInputTokens[i] = (s.dailyInputTokens[i] ?? 0) + r.inputTokens;
      s.dailyOutputTokens[i] = (s.dailyOutputTokens[i] ?? 0) + r.outputTokens;
      s.dailyCacheReadTokens[i] = (s.dailyCacheReadTokens[i] ?? 0) + r.cacheReadTokens;
      s.dailyCacheWriteTokens[i] = (s.dailyCacheWriteTokens[i] ?? 0) + r.cacheWriteTokens;
    }
  });
  return [...byKey.values()]
    .map(({ sessionSet, count, unreported, estimated, ...s }) => ({
      ...s,
      inputTokens: Math.max(0, s.inputTokens),
      outputTokens: Math.max(0, s.outputTokens),
      cacheReadTokens: Math.max(0, s.cacheReadTokens),
      cacheWriteTokens: Math.max(0, s.cacheWriteTokens),
      reasoningTokens: Math.max(0, s.reasoningTokens),
      tokens: Math.max(0, s.tokens),
      turns: count.value,
      unreportedTurns: unreported.value,
      estimatedTokenTurns: estimated.value,
      sessions: sessionSet.size,
      dailyTokens: s.dailyTokens.map((n) => Math.max(0, n)),
      dailyInputTokens: s.dailyInputTokens.map((n) => Math.max(0, n)),
      dailyOutputTokens: s.dailyOutputTokens.map((n) => Math.max(0, n)),
      dailyCacheReadTokens: s.dailyCacheReadTokens.map((n) => Math.max(0, n)),
      dailyCacheWriteTokens: s.dailyCacheWriteTokens.map((n) => Math.max(0, n)),
    }))
    .sort((a, b) => b.costUsd - a.costUsd || b.tokens - a.tokens)
    .map((s) => ({
      ...s,
      costUsd: Math.max(0, round(s.costUsd)),
      estimatedCostUsd: Math.max(0, round(s.estimatedCostUsd)),
      dailyCostUsd: s.dailyCostUsd.map((n) => Math.max(0, round(n))),
    }));
}

export interface SessionTotals {
  sessionId: string;
  costUsd: number;
  estimated: boolean;
  tokens: number;
  turns: number;
  unreportedTurns: number;
  estimatedTokenTurns: number;
  lastAt: string;
  first: PricedRow;
}

/** Per-session totals, most expensive first. */
export function* sessionTotals(rows: PricedRow[]): Job<SessionTotals[]> {
  const map = new Map<
    string,
    Omit<SessionTotals, "turns" | "unreportedTurns" | "estimatedTokenTurns"> & {
      count: TurnCount;
      unreported: TurnCount;
      estimatedTokens: TurnCount;
    }
  >();
  yield* each(rows, (r) => {
    const s = map.get(r.sessionId) ?? {
      sessionId: r.sessionId,
      costUsd: 0,
      estimated: false,
      tokens: 0,
      count: new TurnCount(),
      unreported: new TurnCount(),
      estimatedTokens: new TurnCount(),
      lastAt: r.ts,
      first: r,
    };
    s.costUsd += r.costUsd;
    s.estimated ||= r.costSource !== "reported";
    s.tokens += tokensOf(r);
    s.count.add(r);
    if (r.unreported) s.unreported.add(r);
    if (r.tokensEstimated) s.estimatedTokens.add(r);
    if (r.ts > s.lastAt) s.lastAt = r.ts;
    map.set(r.sessionId, s);
  });
  return [...map.values()]
    .map(({ count, unreported, estimatedTokens, ...s }) => ({
      ...s,
      costUsd: Math.max(0, round(s.costUsd)),
      tokens: Math.max(0, s.tokens),
      turns: count.value,
      unreportedTurns: unreported.value,
      estimatedTokenTurns: estimatedTokens.value,
    }))
    .sort((a, b) => b.costUsd - a.costUsd);
}

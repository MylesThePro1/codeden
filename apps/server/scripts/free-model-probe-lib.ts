/**
 * Pure parsing and aggregation for the free-model concurrency probe
 * (`free-model-probe.ts`): error classification, percentiles, per-level summaries, the
 * knee rule and machine-load helpers. Kept apart from the CLI so fixtures can test it
 * without starting a server or a model.
 */
import os from "node:os";

/** The error classes the probe reports. `timeout` is the probe's own deadline. */
export type ProbeErrorClass =
  | "rate_limited"
  | "endpoint_unavailable"
  | "model_unavailable"
  | "context"
  | "auth"
  | "timeout"
  | "other";

/** An error as the provider or the probe's HTTP call reported it. */
export interface RawError {
  type?: string;
  message: string;
  status?: number;
  retryAfterMs?: number;
}

/** A classified error, keeping the provider's own type and message verbatim. */
export interface ProbeError {
  class: ProbeErrorClass;
  type?: string;
  status?: number;
  message: string;
  retryAfterMs?: number;
}

/**
 * Classify one provider or HTTP error. Status codes decide first (they are the provider's
 * own answer), then the type and message text; the exact message is kept for the report.
 */
export function classifyProbeError(raw: RawError): ProbeError {
  const text = `${raw.type ?? ""} ${raw.message}`.toLowerCase();
  const status = raw.status;
  const base = {
    ...(raw.type ? { type: raw.type } : {}),
    ...(status !== undefined ? { status } : {}),
    message: raw.message,
    ...(raw.retryAfterMs !== undefined ? { retryAfterMs: raw.retryAfterMs } : {}),
  };
  if (
    status === 401 ||
    status === 403 ||
    /unauthor|forbidden|invalid (api )?(key|token)|auth(entication|orization)? failed|not logged in/.test(
      text,
    )
  )
    return { ...base, class: "auth" };
  if (
    /context (length|window)|too many tokens|token limit|maximum context|input is too long/.test(
      text,
    )
  )
    return { ...base, class: "context" };
  if (
    status === 429 ||
    /rate.?limit|too many requests|quota (exceeded|reached)|resource exhausted|retry after/.test(
      text,
    )
  )
    return { ...base, class: "rate_limited" };
  if (
    status === 404 ||
    /model.*(not found|unavailable|deprecated|does not exist|not supported)|no such model/.test(
      text,
    )
  )
    return { ...base, class: "model_unavailable" };
  if (
    status === 0 ||
    (status !== undefined && status >= 500) ||
    /unavailable|overloaded|connection (refused|reset)|econn|fetch failed|socket hang up|bad gateway|gateway timeout/.test(
      text,
    )
  )
    return { ...base, class: "endpoint_unavailable" };
  return { ...base, class: "other" };
}

/**
 * Whether an error says the account itself is out (a hard limit or a refused credential):
 * the probe stops everything instead of climbing further. A plain rate limit is not this.
 */
export function isHardLimit(error: ProbeError): boolean {
  if (error.class === "auth") return true;
  return (
    error.class === "rate_limited" &&
    /hard limit|daily|weekly|monthly|quota (exceeded|reached|exhausted)|usage limit|account.*limit|out of (credits|requests)/.test(
      error.message.toLowerCase(),
    )
  );
}

/** Retry-After (seconds or an HTTP date) as milliseconds from `nowMs`; clamped to >= 0. */
export function parseRetryAfter(
  value: string | null | undefined,
  nowMs: number,
): number | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  if (/^\d+(\.\d+)?$/.test(text)) return Math.max(0, Math.round(Number(text) * 1000));
  const at = Date.parse(text);
  if (Number.isNaN(at)) return undefined;
  return Math.max(0, at - nowMs);
}

export interface Percentiles {
  p50: number;
  p95: number;
  count: number;
}

/** Nearest-rank p50/p95 of the values (0 for an empty list). */
export function percentiles(values: readonly number[]): Percentiles {
  if (values.length === 0) return { p50: 0, p95: 0, count: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (fraction: number) =>
    sorted[
      Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))
    ] as number;
  return { p50: at(0.5), p95: at(0.95), count: sorted.length };
}

/** One concurrent turn: the provider's queue-to-start and prompt-to-terminal times. */
export interface TurnResult {
  index: number;
  ok: boolean;
  startMs?: number;
  turnMs: number;
  error?: ProbeError;
}

/** A `session.retry.scheduled` event: the provider's own backoff before an attempt. */
export interface RetryEvent {
  attempt: number;
  at?: number;
  error: ProbeError;
}

export interface ErrorGroup {
  class: ProbeErrorClass;
  count: number;
  messages: { message: string; count: number }[];
}

/** Errors grouped by class, each class's messages in first-seen order with their counts. */
export function groupErrors(errors: readonly ProbeError[]): ErrorGroup[] {
  const groups = new Map<ProbeErrorClass, { count: number; messages: Map<string, number> }>();
  for (const error of errors) {
    const group = groups.get(error.class) ?? { count: 0, messages: new Map() };
    group.count += 1;
    group.messages.set(error.message, (group.messages.get(error.message) ?? 0) + 1);
    groups.set(error.class, group);
  }
  return [...groups].map(([cls, group]) => ({
    class: cls,
    count: group.count,
    messages: [...group.messages].map(([message, count]) => ({ message, count })),
  }));
}

export interface MachineSample {
  cpuPercent: number;
  freeRamMb: number;
  totalRamMb: number;
  openCodeServers: number;
}

export interface LatencyPoint {
  concurrency: number;
  p50TurnMs: number;
  p95TurnMs: number;
}

/**
 * The knee rule: turn latency growing faster than concurrency is superlinear. It needs
 * both a ratio above the concurrency ratio (with a margin, so one noisy p95 does not trip
 * it) and a minimum absolute increase.
 */
export function kneeReason(
  previous: LatencyPoint | undefined,
  current: LatencyPoint,
  opts: { minDeltaMs?: number; margin?: number } = {},
): string | undefined {
  if (!previous || previous.p95TurnMs <= 0) return undefined;
  const concurrencyRatio = current.concurrency / previous.concurrency;
  const latencyRatio = current.p95TurnMs / previous.p95TurnMs;
  const minDeltaMs = opts.minDeltaMs ?? 500;
  const margin = opts.margin ?? 1.25;
  if (
    latencyRatio > concurrencyRatio * margin &&
    current.p95TurnMs - previous.p95TurnMs >= minDeltaMs
  )
    return `p95 turn latency grew ${latencyRatio.toFixed(2)}x while concurrency grew ${concurrencyRatio.toFixed(2)}x (superlinear)`;
  return undefined;
}

export interface LevelInput {
  model: string;
  concurrency: number;
  turns: readonly TurnResult[];
  machine: MachineSample;
  retryEvents?: readonly RetryEvent[];
  previous?: LatencyPoint;
}

export interface LevelResult {
  model: string;
  concurrency: number;
  requested: number;
  succeeded: number;
  failed: number;
  startLatency: Percentiles;
  turnLatency: Percentiles;
  errors: ErrorGroup[];
  retryEvents: RetryEvent[];
  machine: MachineSample;
  hardLimit: boolean;
  stopLadder: boolean;
  kneeReason?: string;
  /** The provider's backoff to respect before anything else runs (0 when none was given). */
  backoffMs: number;
}

/** Aggregate one N-concurrent level and decide whether the ladder can climb past it. */
export function summarizeLevel(input: LevelInput): LevelResult {
  const errors = input.turns.flatMap((t) => (t.error ? [t.error] : []));
  const retryErrors = (input.retryEvents ?? []).map((r) => r.error);
  const all = [...errors, ...retryErrors];
  const startLatency = percentiles(
    input.turns.flatMap((t) => (t.startMs === undefined ? [] : [t.startMs])),
  );
  const turnLatency = percentiles(input.turns.map((t) => t.turnMs));
  const hardLimit = all.some(isHardLimit);
  const rateLimited = all.some((e) => e.class === "rate_limited");
  const backoffMs = Math.max(0, ...all.map((e) => e.retryAfterMs ?? 0));
  const knee = kneeReason(input.previous, {
    concurrency: input.concurrency,
    p50TurnMs: turnLatency.p50,
    p95TurnMs: turnLatency.p95,
  });
  const reason = rateLimited ? "the provider rate limited a turn" : (knee ?? undefined);
  return {
    model: input.model,
    concurrency: input.concurrency,
    requested: input.turns.length,
    succeeded: input.turns.filter((t) => t.ok).length,
    failed: input.turns.filter((t) => !t.ok).length,
    startLatency,
    turnLatency,
    errors: groupErrors(all),
    retryEvents: [...(input.retryEvents ?? [])],
    machine: input.machine,
    hardLimit,
    stopLadder: hardLimit || rateLimited || knee !== undefined,
    ...(reason ? { kneeReason: reason } : {}),
    backoffMs,
  };
}

export interface CpuTimes {
  idle: number;
  total: number;
}

/** Per-CPU cumulative times from an `os.cpus()`-shaped list. */
export function snapshotCpu(
  cpus: readonly {
    times: { user: number; nice: number; sys: number; idle: number; irq: number };
  }[],
): CpuTimes[] {
  return cpus.map((cpu) => {
    const t = cpu.times;
    return { idle: t.idle, total: t.user + t.nice + t.sys + t.idle + t.irq };
  });
}

/** CPU busy percent between two snapshots (0 when no time passed). */
export function cpuPercentBetween(before: readonly CpuTimes[], after: readonly CpuTimes[]): number {
  let idle = 0;
  let total = 0;
  for (let i = 0; i < Math.min(before.length, after.length); i++) {
    const b = before[i] as CpuTimes;
    const a = after[i] as CpuTimes;
    idle += Math.max(0, a.idle - b.idle);
    total += Math.max(0, a.total - b.total);
  }
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, (1 - idle / total) * 100));
}

/** The current per-CPU times of this machine. */
export function currentCpu(): CpuTimes[] {
  return snapshotCpu(os.cpus());
}

/**
 * How many OpenCode servers the process table shows: command lines that run `opencode`
 * with `serve`. Counting is by command line, since the npm shim runs as node on Windows.
 */
export function countOpenCodeServers(commandLines: readonly string[]): number {
  return commandLines.filter(
    (line) =>
      /(^|[\\/\s"'])opencode(\.(cmd|exe|js|mjs))?(["'\s]|$)/i.test(line) && /\bserve\b/i.test(line),
  ).length;
}

/** Whether a catalog id is the one asked for, by full id or by its tail (`subq-savant-1.4-free`). */
export function matchesModelId(id: string, wanted: string): boolean {
  return id === wanted || id.endsWith(`/${wanted}`);
}

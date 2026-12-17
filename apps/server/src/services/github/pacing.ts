/**
 * GitHub sync pacing: every tick, poll-interval and PR-refresh constant in one place, tied to
 * the quota math below. Pure and deterministic (no `Math.random`): the per-project phase and
 * jitter come from a stable hash of the project id, so tests and restarts are reproducible.
 *
 * Quota math (worked example). GitHub allows 5,000 GraphQL points/hour and 5,000 REST
 * requests/hour per account; a batched GraphQL request costs at least 1 point, and one poll
 * of one project issues at most `ceil(open PRs / PR_BATCH_SIZE)` such requests for the PRs it
 * refreshes. The numbers below assume at most `PR_BATCH_SIZE` (20) due PRs per poll, so a
 * poll with anything due costs one batched request; a larger due set scales by
 * `ceil(due / 20)`. Old cadence, steady state with 9 projects whose sessions hold open PRs (the
 * 15 s active interval, 240 polls/project/hour, GraphQL refresh of every session-linked PR
 * on every poll): 9 × 240 = 2,160 GraphQL requests/hour, plus 2,160 conditional REST
 * listings (a 304 costs no quota, so the GraphQL requests were the budget killer, together
 * with any `gh` CLI use by agents on the same account, which pacing cannot govern).
 * New cadence, same steady state: a settled session-linked PR refreshes every
 * `SESSION_LINKED_REFRESH_EVERY_POLLS` polls (60 s at the active interval), an idle linked
 * PR every 8, an unlinked settled PR every 16, while changed, linkable and unsettled
 * (checks pending / mergeability unknown) PRs still refresh on the next poll. What that
 * bounds, honestly: 540/hour (9 × 240 / 4) is the bound for the settled tiers only — the
 * session-linked settled tier is the tightest settled tier, and idle-linked (270/hour for
 * 9) and unlinked (135/hour) cost less. It is NOT a bound on total sync: the every-poll
 * tiers (changed, linkable, unsettled-linked, and unsettled-unlinked at pace 1) still cost
 * up to 240/hour per project while they last, i.e. up to 2,160/hour for 9 projects when
 * every open PR is in an every-poll tier (transient: checks pending, a listing change, or
 * a branch a session just started on). A mixed example at pace 1 — 3 projects unsettled-linked
 * (240/hr each), 3 session-linked settled (60/hr), 3 unlinked settled (15/hr) — costs
 * 720 + 180 + 45 = 945 GraphQL requests/hour; the measured-reduction tests assert these
 * figures from the constants below (`refreshEveryPolls`). When the quota runs low,
 * `paceMultiplier` stretches every interval (and the settled tiers further) before the
 * limit is hit.
 */

/** How often the scheduler checks for due projects. */
export const SYNC_TICK_MS = 5_000;
/** Poll interval while a session has an open PR. */
export const ACTIVE_INTERVAL_MS = 15_000;
/** Poll interval with no session PR open. */
export const IDLE_INTERVAL_MS = 60_000;
/** Settled PRs linked to a live session: refresh every Nth poll (60 s at the active interval). */
export const SESSION_LINKED_REFRESH_EVERY_POLLS = 4;
/** PRs linked to an ended/missing session: refresh every Nth poll. */
export const IDLE_LINKED_REFRESH_EVERY_POLLS = 8;
/** Unlinked settled PRs: refresh every Nth poll (was every 4th poll of any PR). */
export const UNLINKED_REFRESH_EVERY_POLLS = 16;
/** Largest proportional stretch of a poll interval as the quota empties. */
export const MAX_PACE_MULTIPLIER = 8;
/** Spread added to a normal reschedule so projects do not poll in lockstep. */
export const STAGGER_WINDOW_MS = 10_000;
/** Spread added after a rate-limit reset so projects do not stampede together at reset time. */
export const RESET_STAGGER_WINDOW_MS = 60_000;
/** Minimum pause after a rate-limit error even if GitHub reports an earlier reset. */
export const MIN_RATE_LIMIT_BACKOFF_MS = 60_000;

/** Which freshness tier an open PR belongs to for one poll (highest priority first). */
export type PrRefreshTier =
  | "changed"
  | "unsettled-linked"
  | "unsettled-unlinked"
  | "linkable"
  | "session-linked"
  | "idle-linked"
  | "unlinked";

/**
 * Polls between refreshes for a tier at a pace multiplier. Changed, linkable and
 * session-linked unsettled PRs refresh on the next poll at any pace (freshness where it
 * matters, and they are transient/event-driven); the settled tiers stretch with the pace,
 * unlinked first.
 */
export function refreshEveryPolls(tier: PrRefreshTier, pace: number): number {
  const p = Math.max(1, Math.round(pace));
  switch (tier) {
    case "changed":
    case "linkable":
    case "unsettled-linked":
      return 1;
    case "unsettled-unlinked":
      return p;
    case "session-linked":
      return SESSION_LINKED_REFRESH_EVERY_POLLS * p;
    case "idle-linked":
      return IDLE_LINKED_REFRESH_EVERY_POLLS * p;
    case "unlinked":
      return UNLINKED_REFRESH_EVERY_POLLS * p;
  }
}

/** Stable FNV-1a hash of a string: the one source of per-project phase and jitter. */
export function stableHash(value: string): number {
  let hash = 0x81_1c_9d_c5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01_00_01_93);
  }
  return hash >>> 0;
}

/** A project's phase within `modulo` polls, so projects refresh in different polls. */
export function projectOffset(projectId: string, tier: PrRefreshTier, modulo: number): number {
  if (modulo <= 1) return 0;
  return stableHash(`${projectId}:${tier}`) % modulo;
}

/** Whether a tier is due on poll `tick`, given the project's phase for it. */
export function refreshDue(
  projectId: string,
  tier: PrRefreshTier,
  tick: number,
  pace: number,
): boolean {
  const every = refreshEveryPolls(tier, pace);
  if (every <= 1) return true;
  const offset = projectOffset(projectId, tier, every);
  return (tick + offset) % every === 0;
}

/** Deterministic jitter in `[0, windowMs)` for one project's `sequence`-th reschedule. */
export function deterministicJitterMs(
  projectId: string,
  sequence: number,
  windowMs: number,
): number {
  if (windowMs <= 0) return 0;
  return stableHash(`${projectId}:jitter:${sequence}`) % windowMs;
}

/**
 * The rate-limit headers GitHub reported on the most recent response of one bucket, when it
 * reported any. Buckets are separate quotas (`core`, `graphql`, `search`, `integration`, …):
 * a healthy bucket must never mask an exhausted one, so snapshots are tracked per resource
 * and pacing reads the binding (worst) bucket CodeDen actually draws from.
 */
export interface RateLimitSnapshot {
  /** The `x-ratelimit-resource` bucket (the call-site hint when GitHub does not say; else `core`). */
  resource: string;
  limit: number | null;
  remaining: number | null;
  /** Epoch ms when the current window resets. */
  resetAt: number | null;
}

/** Buckets sync draws from, and therefore paces on. Others are tracked but never bind pacing. */
export const PACING_RESOURCES: ReadonlySet<string> = new Set(["core", "graphql"]);

/**
 * Parse `x-ratelimit-*` headers (a `Headers` instance or a plain record); null when absent.
 * `resourceHint` is the bucket the call site knows it drew from (the GraphQL PR fetch knows
 * it is `graphql`): it takes precedence over a MISSING `x-ratelimit-resource` header, so a
 * headerless GraphQL response lands in the graphql bucket instead of polluting core. An
 * explicit resource header always wins over the hint; with neither, the bucket is `core`
 * (only correct for REST paths, which is why REST call sites pass that hint explicitly).
 */
export function parseRateLimitHeaders(
  headers: { get(name: string): string | null } | Record<string, string | number | undefined>,
  resourceHint?: string,
): RateLimitSnapshot | null {
  const getMethod = (headers as { get?: unknown }).get;
  const get =
    typeof getMethod === "function"
      ? (name: string) => (getMethod as (n: string) => string | null).call(headers, name)
      : (name: string) => {
          const record = headers as Record<string, string | number | undefined>;
          const value = record[name] ?? record[name.toLowerCase()];
          return value === undefined ? null : String(value);
        };
  const limit = numberHeader(get("x-ratelimit-limit"));
  const remaining = numberHeader(get("x-ratelimit-remaining"));
  const resetSeconds = numberHeader(get("x-ratelimit-reset"));
  if (limit === null && remaining === null && resetSeconds === null) return null;
  const resource =
    get("x-ratelimit-resource")?.trim().toLowerCase() ||
    resourceHint?.trim().toLowerCase() ||
    "core";
  return {
    resource,
    limit,
    remaining,
    resetAt: resetSeconds === null ? null : resetSeconds * 1000,
  };
}

/**
 * Whether `incoming` may replace the stored snapshot of its bucket. Responses settle bucket
 * state out of order (a slow poll's response lands after a fresher one), so a snapshot whose
 * window resets EARLIER than the stored one is stale and must not overwrite it — e.g. a late
 * healthy core report must not resurrect quota, and a late exhausted one must not re-pause a
 * bucket whose window already rolled. A dateless incoming snapshot never replaces a dated
 * stored one. Equal resets are the same window, and remaining quota only falls within a
 * window, so a HIGHER remaining there is also an older response: keep the lower figure (a
 * missing one never replaces a known one).
 */
export function acceptsRateLimitSnapshot(
  stored: RateLimitSnapshot | undefined,
  incoming: RateLimitSnapshot,
): boolean {
  if (!stored) return true;
  if (incoming.resetAt === null) return stored.resetAt === null;
  if (stored.resetAt === null) return true;
  if (incoming.resetAt !== stored.resetAt) return incoming.resetAt > stored.resetAt;
  if (incoming.remaining === null) return false;
  if (stored.remaining === null) return true;
  return incoming.remaining <= stored.remaining;
}

function numberHeader(value: string | null): number | null {
  if (value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * The bucket that binds pacing: among the buckets sync draws from, the lowest remaining
 * fraction (ties go to the earliest reset). A snapshot whose window already reset is stale
 * (GitHub refills it) and binds nothing. Null when no drawn-from bucket has reported yet.
 */
export function bindingRateLimit(
  snapshots: RateLimitSnapshot[] | RateLimitSnapshot | null,
  nowMs: number,
): RateLimitSnapshot | null {
  const list = snapshots === null ? [] : Array.isArray(snapshots) ? snapshots : [snapshots];
  let binding: RateLimitSnapshot | null = null;
  for (const snapshot of list) {
    if (!PACING_RESOURCES.has(snapshot.resource)) continue;
    if (snapshot.remaining === null || snapshot.limit === null || snapshot.limit <= 0) continue;
    if (snapshot.resetAt !== null && snapshot.resetAt <= nowMs) continue;
    if (!binding || bindsBefore(snapshot, binding)) binding = snapshot;
  }
  return binding;
}

function bindsBefore(a: RateLimitSnapshot, b: RateLimitSnapshot): boolean {
  const fractionA = (a.remaining ?? 0) / (a.limit ?? 1);
  const fractionB = (b.remaining ?? 0) / (b.limit ?? 1);
  if (fractionA !== fractionB) return fractionA < fractionB;
  return (a.resetAt ?? Infinity) < (b.resetAt ?? Infinity);
}

/**
 * How far to stretch intervals for the quota left in the binding bucket. Nothing above half
 * left; then 2×–8× as the remaining fraction falls, so sync slows proportionally instead of
 * hitting zero. A healthy bucket never overwrites an exhausted one: the worst bucket wins.
 */
export function paceMultiplier(
  snapshots: RateLimitSnapshot[] | RateLimitSnapshot | null,
  nowMs: number,
): number {
  const binding = bindingRateLimit(snapshots, nowMs);
  if (!binding || binding.remaining === null || binding.limit === null) return 1;
  const fraction = binding.remaining / binding.limit;
  if (fraction >= 0.5) return 1;
  if (fraction >= 0.25) return 2;
  if (fraction >= 0.1) return 4;
  return MAX_PACE_MULTIPLIER;
}

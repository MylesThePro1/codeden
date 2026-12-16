import { type ModelTarget, targetKey } from "./role-fallback";

/**
 * Per provider+model health (#80): a model that hits a usage limit or whose endpoint stays
 * unavailable is benched for a cooldown, then probed cheaply (never with a real turn) before
 * any session moves back up to it. The registry is global — every session shares what one
 * learned — and persisted through `ModelHealthStorePort`, so a restart neither loses a bench
 * nor instantly re-hammers a dead endpoint (a bench that expired while down is staggered).
 *
 * Cooldowns grow exponentially with consecutive failures (2 min, doubling, capped at 30 min):
 * a persistently dead free endpoint is probed at most a handful of times an hour, while a
 * model that recovers is picked up within minutes. The failure count is reset only by a real
 * turn that completes on the model, not by a probe answering — a probe that says "up" followed
 * by a real failure benches it for longer than the first time, which is what stops flapping.
 * A usage limit's own reset time always wins when it is later than the cooldown.
 *
 * Turn-limit waits (#3, a shared slot) and other non-health waits never reach this registry:
 * only `usage_limit` and `endpoint_unavailable` turn failures are recorded, and only the
 * switch-triggering one benches. A bounded endpoint retry in between marks the model suspect.
 */

export type ModelHealthState = "healthy" | "suspect" | "benched";

export interface ModelHealthRecord {
  provider: string;
  /** Null: the provider's default model. */
  model: string | null;
  state: ModelHealthState;
  /** Until when a benched model is skipped; null when not benched. */
  benchedUntil: string | null;
  consecutiveFailures: number;
  lastFailureAt: string | null;
  lastProbeAt: string | null;
  lastProbeOk: boolean | null;
  reason: string;
  updatedAt: string;
}

/** What the registry writes through to (the `model_health` table; none in tests' memory). */
export interface ModelHealthStorePort {
  all(): ModelHealthRecord[];
  put(record: ModelHealthRecord): void;
}

/** First bench after a failure; each further consecutive failure doubles it. */
export const HEALTH_BASE_COOLDOWN_MS = 2 * 60_000;
/** No bench lasts longer than this, however often the model keeps failing. */
export const HEALTH_MAX_COOLDOWN_MS = 30 * 60_000;
/** How often the probe loop wakes (each due model is also staggered by its key). */
export const HEALTH_PROBE_INTERVAL_MS = 30_000;
/**
 * Recorded probes per tick at most, one in flight per model. A provider that cannot be
 * probed at all (probe resolves undefined) spends none of this budget.
 */
export const HEALTH_MAX_PROBES_PER_TICK = 3;
/** A session stays on the model it switched to at least this long before moving back up. */
export const HEALTH_DWELL_MS = 5 * 60_000;

/** The cooldown for the n-th consecutive bench (1-based), capped. */
export function healthCooldownMs(consecutiveFailures: number): number {
  const steps = Math.max(0, Math.min(consecutiveFailures - 1, 10));
  return Math.min(HEALTH_BASE_COOLDOWN_MS * 2 ** steps, HEALTH_MAX_COOLDOWN_MS);
}

/** A stable 0..PROBE_INTERVAL offset per target, so benches expiring together probe staggered. */
export function healthStaggerMs(key: string): number {
  let hash = 0;
  for (const ch of key) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return hash % HEALTH_PROBE_INTERVAL_MS;
}

export interface ModelHealthDeps {
  store?: ModelHealthStorePort;
  now?: () => number;
}

export class ModelHealth {
  private readonly records = new Map<string, ModelHealthRecord>();
  /** Earliest probe time per key in this process (restart stagger); in memory only. */
  private readonly staggerUntil = new Map<string, number>();

  constructor(private readonly deps: ModelHealthDeps = {}) {
    const loadedAt = this.now();
    for (const record of deps.store?.all() ?? []) {
      this.records.set(targetKey(record), record);
      // A bench that expired while the server was down is not probed at once on restart:
      // its first probe waits out the stagger, so a restart never hammers a dead endpoint.
      if (record.state === "benched") {
        const until = record.benchedUntil ? Date.parse(record.benchedUntil) : 0;
        if (until <= loadedAt)
          this.staggerUntil.set(targetKey(record), loadedAt + healthStaggerMs(targetKey(record)));
      }
    }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private save(record: ModelHealthRecord): void {
    this.records.set(targetKey(record), record);
    this.deps.store?.put(record);
  }

  /** The record for a target, or undefined when nothing is known about it (assumed healthy). */
  get(target: Pick<ModelTarget, "provider" | "model">): ModelHealthRecord | undefined {
    return this.records.get(targetKey(target));
  }

  /** Every record the registry knows, oldest bench first (the probe loop's order). */
  all(): ModelHealthRecord[] {
    return [...this.records.values()].sort((a, b) =>
      (a.benchedUntil ?? "").localeCompare(b.benchedUntil ?? ""),
    );
  }

  /**
   * Whether the target is skipped right now: benched until a time still ahead — or, just
   * after a restart, still inside the stagger before its first probe, so an expired bench
   * is not selected (down or up) before that probe has had its chance.
   */
  isBenched(target: Pick<ModelTarget, "provider" | "model">, now = this.now()): boolean {
    const record = this.get(target);
    if (record?.state !== "benched") return false;
    if (record.benchedUntil !== null && Date.parse(record.benchedUntil) > now) return true;
    return now < (this.staggerUntil.get(targetKey(record)) ?? 0);
  }

  /**
   * Whether the target counts as probe-recovered *now* (promotion evidence, #112 review):
   * the latest probe answered, that answer is not older than the last recorded failure, and
   * no bench is in force. A failure after a good probe revokes it (see `recordFailure`), and
   * the timestamp order also refuses rows persisted before that revocation existed.
   */
  probeRecovered(target: Pick<ModelTarget, "provider" | "model">, now = this.now()): boolean {
    const record = this.get(target);
    if (record?.lastProbeOk !== true || !record?.lastProbeAt) return false;
    if (record.lastFailureAt && Date.parse(record.lastProbeAt) < Date.parse(record.lastFailureAt))
      return false;
    return !this.isBenched(target, now);
  }

  /**
   * A turn failed on the target for a health reason. `bench` benches it (the failure that
   * switches the work); without it the model is only marked suspect (a bounded endpoint
   * retry is still to come). A usage limit's `retryAt`, when later, sets the bench end. Any
   * failure revokes a good probe's promotion evidence until a newer probe answers.
   */
  recordFailure(
    target: ModelTarget,
    opts: { bench: boolean; retryAt?: string | null; reason: string },
  ): ModelHealthRecord {
    const now = this.now();
    const at = new Date(now).toISOString();
    const prev = this.get(target);
    const failures = (prev?.consecutiveFailures ?? 0) + 1;
    if (!opts.bench) {
      const record: ModelHealthRecord = {
        provider: target.provider,
        model: target.model ?? null,
        state: prev?.state === "benched" ? "benched" : "suspect",
        benchedUntil: prev?.state === "benched" ? (prev.benchedUntil ?? null) : null,
        consecutiveFailures: failures,
        lastFailureAt: at,
        lastProbeAt: prev?.lastProbeAt ?? null,
        // A failure after a good probe revokes it: promotion needs a probe newer than this.
        lastProbeOk: null,
        reason: opts.reason,
        updatedAt: at,
      };
      this.save(record);
      return record;
    }
    let until = now + healthCooldownMs(failures);
    const reset = opts.retryAt ? Date.parse(opts.retryAt) : Number.NaN;
    if (Number.isFinite(reset) && reset > until) until = reset;
    const record: ModelHealthRecord = {
      provider: target.provider,
      model: target.model ?? null,
      state: "benched",
      benchedUntil: new Date(until).toISOString(),
      consecutiveFailures: failures,
      lastFailureAt: at,
      lastProbeAt: prev?.lastProbeAt ?? null,
      // A failure after a good probe revokes it: promotion needs a probe newer than this.
      lastProbeOk: null,
      reason: opts.reason,
      updatedAt: at,
    };
    this.save(record);
    return record;
  }

  /**
   * A probe answered (or did not). Answering clears the bench so the target is a candidate
   * again, but the failure count stays until a real turn completes on it. Not answering
   * re-benches from now with the next, longer cooldown.
   */
  recordProbe(target: Pick<ModelTarget, "provider" | "model">, ok: boolean): ModelHealthRecord {
    const now = this.now();
    const at = new Date(now).toISOString();
    const prev = this.get(target);
    // A failed probe is another consecutive failure, so the next bench is longer again.
    const failures = (prev?.consecutiveFailures ?? 0) + (ok ? 0 : 1);
    const record: ModelHealthRecord = {
      provider: target.provider,
      model: target.model ?? null,
      state: ok ? "healthy" : "benched",
      benchedUntil: ok ? null : new Date(now + healthCooldownMs(failures)).toISOString(),
      consecutiveFailures: failures,
      lastFailureAt: prev?.lastFailureAt ?? null,
      lastProbeAt: at,
      lastProbeOk: ok,
      reason: ok ? "probe succeeded" : "probe failed",
      updatedAt: at,
    };
    this.staggerUntil.delete(targetKey(target));
    this.save(record);
    return record;
  }

  /**
   * A real turn completed on the target: it works, so its failure streak ends. Only a known
   * bad record is rewritten (a healthy model that keeps working writes nothing).
   */
  recordSuccess(target: Pick<ModelTarget, "provider" | "model">): void {
    const prev = this.get(target);
    if (!prev || (prev.state === "healthy" && prev.consecutiveFailures === 0)) return;
    const at = new Date(this.now()).toISOString();
    this.save({
      ...prev,
      state: "healthy",
      benchedUntil: null,
      consecutiveFailures: 0,
      reason: "turn completed",
      updatedAt: at,
    });
  }

  /** Benched targets whose cooldown has expired and that may be probed now, bench-end first. */
  dueForProbe(now = this.now()): ModelHealthRecord[] {
    return this.all().filter((record) => {
      if (record.state !== "benched" || !record.benchedUntil) return false;
      if (Date.parse(record.benchedUntil) > now) return false;
      const { staggerUntil } = this;
      if (now < (staggerUntil.get(targetKey(record)) ?? 0)) return false;
      // A probe that just failed re-benches until its own (longer) time, handled above.
      return true;
    });
  }
}

/**
 * Adaptive budgets for the session-start path (#114): no single fixed wall decides whether a
 * merely-slow start failed. Each layer of the path (the OpenCode server-ready wait on the
 * runner, the runner's `openSession`, the server's `session.start` request) sizes its budget
 * from the same load signals — the recent measured start latency, how many starts are active
 * or waiting ahead of this one, and the machine's core count — within a floor and a cap for
 * that layer. The layers stack: each layer's floor outlasts the worst case of the layer
 * inside it, so the innermost retry logic gets room to work before an outer layer gives up.
 *
 * The clock for a start's budget begins when its boot begins (its start slot is taken),
 * never while it waits in the queue for a slot: time queued behind other boots is not
 * charged against the start's own budget (see `deadlineFromBootBegin`).
 */

/** A ring of recent start durations, for sizing the next start's budget from measured load. */
export class StartLatencyWindow {
  private readonly values: number[] = [];

  constructor(private readonly max = 32) {}

  push(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    this.values.push(ms);
    if (this.values.length > this.max) this.values.shift();
  }

  get count(): number {
    return this.values.length;
  }

  /** The 95th percentile of recent starts, or undefined before the first start is measured. */
  p95(): number | undefined {
    if (this.values.length === 0) return undefined;
    const sorted = [...this.values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
  }
}

export interface AdaptiveStartBudgetInput {
  /** Never smaller than this, however fast recent starts were. */
  floorMs: number;
  /** Never larger than this, however loaded the machine is. */
  capMs: number;
  /** Recent measured start latency (p95), when the layer has measured any. */
  measuredP95Ms?: number;
  /** Starts currently opening on this machine/runner, this one included when known. */
  activeStarts?: number;
  /** Starts waiting for a slot behind in-flight boots (queue depth). */
  waitingStarts?: number;
  /** Usable cores; fewer cores start slower, so they are given more room. */
  cores?: number;
}

/**
 * One layer's start budget from the load signals. Monotonic in every signal: a higher
 * measured latency, more starts active or waiting, or fewer cores never shrink the budget.
 * The measured latency sizes the budget (three times the recent p95 — a start three times
 * slower than almost all recent starts is suspicious, not merely slow); concurrency and
 * core count scale it on top, bounded by the cap.
 */
export function adaptiveStartBudgetMs(input: AdaptiveStartBudgetInput): number {
  const { floorMs, capMs } = input;
  let ms = floorMs;
  if (input.measuredP95Ms !== undefined && input.measuredP95Ms > 0) {
    ms = Math.max(ms, input.measuredP95Ms * 3);
  }
  const active = Math.max(0, input.activeStarts ?? 0);
  const waiting = Math.max(0, input.waitingStarts ?? 0);
  const concurrencyFactor = Math.min(2.5, 1 + active * 0.15 + waiting * 0.05);
  const cores = input.cores ?? 4;
  const coresFactor = cores >= 4 ? 1 : Math.min(2, 4 / Math.max(1, cores));
  ms *= concurrencyFactor * coresFactor;
  return Math.round(Math.min(capMs, Math.max(floorMs, ms)));
}

/**
 * What remains of a start's budget once the part already spent since its boot began (slot
 * taken) is deducted. Queue time before the slot was taken is never in `elapsedSinceBootMs`,
 * so a start queued behind slow boots keeps its whole budget for its own boot. A minimum
 * slice is always left for the step about to run, so work done preparing the workspace
 * cannot starve the open itself.
 */
export function remainingStartBudgetMs(budgetMs: number, elapsedSinceBootMs: number): number {
  const minSlice = Math.min(60_000, budgetMs);
  return Math.max(budgetMs - Math.max(0, elapsedSinceBootMs), minSlice);
}

/** The step/elapsed/budget/attempt line every start-timeout path reports (#114). */
export function startTimeoutDetail(input: {
  step: string;
  elapsedMs: number;
  budgetMs: number;
  attempt: number;
  maxAttempts?: number;
}): string {
  const attempt =
    input.maxAttempts !== undefined
      ? `attempt=${input.attempt}/${input.maxAttempts}`
      : `attempt=${input.attempt}`;
  return (
    `step=${input.step} elapsed=${Math.round(input.elapsedMs)}ms ` +
    `budget=${Math.round(input.budgetMs)}ms ${attempt}`
  );
}

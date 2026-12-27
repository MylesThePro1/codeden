import { availableParallelism } from "node:os";

/**
 * How many sessions may be opened at the same moment on one runner (issue #5): starting an
 * agent is the heaviest thing CodeDen asks a machine to do (a provider process, its MCP
 * servers, git and setup), so a burst of starts waits its turn instead of pushing an
 * already overloaded machine into timeouts. When the shared turn limit (#3) lands, its
 * "machine busy" answer belongs in `busy()` too.
 */
export function defaultStartSlots(cores = availableParallelism()): number {
  return Math.max(1, Math.min(4, Math.floor(cores / 2)));
}

/** A test or an operator can size the pool (`CODEDEN_PARALLEL_STARTS`). */
export function startSlotsFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env.CODEDEN_PARALLEL_STARTS);
  return Number.isInteger(value) && value > 0 ? value : defaultStartSlots();
}

export interface AcquireStartSlot {
  /** Told how many starts are ahead, once, when this one ends up waiting. */
  onWait?: (ahead: number) => void;
  /**
   * Ends the wait: a start whose session was stopped, or that ran out of its deadline, must
   * leave the line instead of taking a slot later and opening then. A slot granted in the
   * same instant is passed on, never leaked.
   */
  signal?: AbortSignal;
}

interface Waiter {
  grant: () => void;
}

/**
 * The start slots of each runner (keyed by its id): a start holds one from the moment it
 * begins preparing its workspace until its agent is open. Waiters are served in order
 * (across projects: one line per runner), and a released slot passes straight to the next
 * one, so a new start can't slip ahead.
 */
export class StartSlots {
  private readonly active = new Map<string, number>();
  private readonly waiting = new Map<string, Waiter[]>();

  /** `crowded`: the computer has nothing to spare, so agents start one at a time. */
  constructor(
    private readonly limitValue = startSlotsFromEnv(),
    private readonly crowded: () => boolean = () => false,
  ) {}

  /** Slots currently held on this runner: a load signal for adaptive start budgets (#114). */
  activeFor(key: string): number {
    return this.active.get(key) ?? 0;
  }

  /** How many may start at once on a runner right now. */
  get limit(): number {
    return this.crowded() ? 1 : this.limitValue;
  }

  /** No slot is free, or starts wait for one: the machine is busy. */
  busy(key: string): boolean {
    return (this.active.get(key) ?? 0) >= this.limit || (this.waiting.get(key)?.length ?? 0) > 0;
  }

  /** Starts waiting for a slot on this runner, this one included. */
  waitingFor(key: string): number {
    return this.waiting.get(key)?.length ?? 0;
  }

  /**
   * Take a slot, waiting in line for one when they are all held. `onWait` is told how many
   * starts are ahead, once, when this one ends up waiting. The returned release is idempotent.
   * An aborted wait rejects with the signal's reason and leaves the line.
   */
  async acquire(key: string, opts: AcquireStartSlot = {}): Promise<() => void> {
    const { signal } = opts;
    if (signal?.aborted) throw abortReason(signal);
    const active = this.active.get(key) ?? 0;
    const ahead = this.waiting.get(key)?.length ?? 0;
    if (active < this.limit && ahead === 0) {
      this.active.set(key, active + 1);
      return this.releaser(key);
    }
    opts.onWait?.(ahead);
    await new Promise<void>((resolve, reject) => {
      const line = this.waiting.get(key) ?? [];
      const waiter: Waiter = {
        grant: () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        },
      };
      const onAbort = () => {
        const index = line.indexOf(waiter);
        // Still in line: leave it, so the next release does not hand this slot to a start
        // that will never open. Granted already: the check after the await passes it on.
        if (index >= 0) line.splice(index, 1);
        if (line.length === 0) this.waiting.delete(key);
        reject(abortReason(signal as AbortSignal));
      };
      line.push(waiter);
      this.waiting.set(key, line);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    // Aborted in the same instant the slot was granted: hand it to the next start.
    if (signal?.aborted) {
      this.releaser(key)();
      throw abortReason(signal);
    }
    return this.releaser(key);
  }

  private releaser(key: string): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      let active = Math.max(0, (this.active.get(key) ?? 1) - 1);
      const line = this.waiting.get(key) ?? [];
      // To the next in line, and to more of them when the limit has gone up again meanwhile.
      const { limit } = this;
      const next = line.splice(0, Math.max(0, limit - active));
      active += next.length;
      this.active.set(key, active);
      if (line.length === 0) this.waiting.delete(key);
      for (const waiter of next) waiter.grant();
    };
  }
}

/** The reason a wait was aborted (a start's own error when it gave one). */
function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("Start slot wait cancelled");
}

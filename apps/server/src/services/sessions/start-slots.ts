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

/**
 * The start slots of each runner (keyed by its id): a start holds one from the moment it
 * begins preparing its workspace until its agent is open. Waiters are served in order, and a
 * released slot passes straight to the next one, so a new start can't slip ahead.
 */
export class StartSlots {
  private readonly active = new Map<string, number>();
  private readonly waiting = new Map<string, Array<() => void>>();

  constructor(private readonly limitValue = startSlotsFromEnv()) {}

  /** Slots currently held on this runner: a load signal for adaptive start budgets (#114). */
  activeFor(key: string): number {
    return this.active.get(key) ?? 0;
  }

  /** The per-runner limit of this pool. */
  get limit(): number {
    return this.limitValue;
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
   */
  async acquire(key: string, onWait?: (ahead: number) => void): Promise<() => void> {
    const active = this.active.get(key) ?? 0;
    const ahead = this.waiting.get(key)?.length ?? 0;
    if (active < this.limit && ahead === 0) {
      this.active.set(key, active + 1);
      return this.releaser(key);
    }
    onWait?.(ahead);
    await new Promise<void>((resolve) => {
      const line = this.waiting.get(key) ?? [];
      line.push(resolve);
      this.waiting.set(key, line);
    });
    return this.releaser(key);
  }

  private releaser(key: string): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      // The slot passes to the next start in line; only a free one lowers the count.
      const next = this.waiting.get(key)?.shift();
      if (next) {
        next();
        return;
      }
      this.active.set(key, Math.max(0, (this.active.get(key) ?? 1) - 1));
    };
  }
}

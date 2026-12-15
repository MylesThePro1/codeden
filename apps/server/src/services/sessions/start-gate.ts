import { availableParallelism } from "node:os";

/**
 * How many agent sessions may be opening at once. Opening an agent is heavy (a CLI handshake,
 * an `opencode serve` with its own MCP servers), and a burst of them on a busy computer starves
 * each other until every start looks stuck. A few at a time keeps each one moving.
 */
export function defaultStartLimit(): number {
  return Math.max(1, Math.min(3, Math.floor(availableParallelism() / 2)));
}

/**
 * The slots for opening agents, shared by every session of this server. It is not the turn
 * limit (issue #3, the shared limit on running turns): an opened agent releases its start slot
 * and later waits for a turn slot like any other. Starts waiting here show it as their step.
 */
export class StartGate {
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(readonly limit: number = defaultStartLimit()) {}

  /** Slots in use, and starts waiting for one. */
  get inUse(): number {
    return this.active;
  }
  get waitingCount(): number {
    return this.waiting.length;
  }

  /**
   * Take a slot: resolves at once while one is free, else when an earlier start releases one.
   * The returned release gives it back (once; calling it again does nothing).
   */
  acquire(): Promise<() => void> {
    if (this.active < this.limit) {
      this.active++;
      return Promise.resolve(this.release());
    }
    return new Promise((resolve) => {
      this.waiting.push(() => {
        this.active++;
        resolve(this.release());
      });
    });
  }

  private release(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      this.waiting.shift()?.();
    };
  }
}

/** A build waiting in line was cancelled before it started. */
export class BuildCancelled extends Error {
  constructor() {
    super("The build was cancelled before it started");
    this.name = "BuildCancelled";
  }
}

interface Waiter {
  grant: () => void;
  cancel: () => void;
}

/**
 * At most a project's limit of heavy builds at once, the rest waiting in line, first come first
 * served. One queue per key (a project's repository root), so different projects never wait on
 * each other. A waiting build can be cancelled (a stopped session, a cancelled check): it is
 * taken out of the line and never starts.
 */
export class BuildQueue {
  private readonly running = new Map<string, number>();
  private readonly limits = new Map<string, number>();
  private readonly waiting = new Map<string, Waiter[]>();

  constructor(private readonly log?: (message: string) => void) {}

  /** How many builds of `key` run and wait now (tests, logs). */
  size(key: string): { running: number; waiting: number } {
    return { running: this.running.get(key) ?? 0, waiting: this.waiting.get(key)?.length ?? 0 };
  }

  /** Run `fn` once a slot of `key`'s limit (at most `limit`) is free. */
  async run<T>(
    key: string,
    limit: number,
    signal: AbortSignal | undefined,
    fn: () => Promise<T>,
  ): Promise<T> {
    this.limits.set(key, Math.max(1, limit));
    await this.admit(key, signal);
    try {
      return await fn();
    } finally {
      this.release(key);
    }
  }

  private admit(key: string, signal: AbortSignal | undefined): Promise<void> {
    if (signal?.aborted) return Promise.reject(new BuildCancelled());
    const limit = this.limits.get(key) ?? 1;
    const running = this.running.get(key) ?? 0;
    if (running < limit && (this.waiting.get(key)?.length ?? 0) === 0) {
      this.running.set(key, running + 1);
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const queue = this.waiting.get(key) ?? [];
      const cleanup = () => signal?.removeEventListener("abort", onAbort);
      const waiter: Waiter = {
        grant: () => {
          cleanup();
          resolve();
        },
        cancel: () => {
          cleanup();
          reject(new BuildCancelled());
        },
      };
      const onAbort = () => {
        const list = this.waiting.get(key);
        const at = list?.indexOf(waiter) ?? -1;
        if (at >= 0) list?.splice(at, 1);
        waiter.cancel();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      queue.push(waiter);
      this.waiting.set(key, queue);
      this.log?.(`build waiting for a slot (${running} of ${limit} running)`);
    });
  }

  private release(key: string): void {
    this.running.set(key, Math.max(0, (this.running.get(key) ?? 1) - 1));
    const limit = this.limits.get(key) ?? 1;
    const queue = this.waiting.get(key) ?? [];
    while (queue.length > 0 && (this.running.get(key) ?? 0) < limit) {
      const next = queue.shift() as Waiter;
      this.running.set(key, (this.running.get(key) ?? 0) + 1);
      next.grant();
    }
  }
}

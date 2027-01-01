/**
 * Tracks HTTP requests so background work (search backfill, cold session archiving) can wait for
 * a quiet gap between batches instead of holding the event loop or the database while someone
 * is waiting for a response (#640).
 */
export interface RequestPaceOptions {
  /** How long no request may have been active before background work starts a batch. */
  quietMs?: number;
  /** Never wait longer than this for a request to finish (a slow request must not stop upkeep). */
  maxWaitMs?: number;
  pollMs?: number;
  now?: () => number;
}

export class RequestPace {
  private active = 0;
  private lastActivity = 0;
  private readonly quietMs: number;
  private readonly maxWaitMs: number;
  private readonly pollMs: number;
  private readonly now: () => number;

  constructor(opts: RequestPaceOptions = {}) {
    this.quietMs = opts.quietMs ?? 25;
    // Default stays below the 250 ms health budget: a busy request still gets progress (#640).
    this.maxWaitMs = opts.maxWaitMs ?? 250;
    this.pollMs = opts.pollMs ?? 5;
    this.now = opts.now ?? Date.now;
  }

  /** Mark a request as started; call the returned function when it finishes. */
  begin(): () => void {
    this.active++;
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.active = Math.max(0, this.active - 1);
      this.lastActivity = this.now();
    };
  }

  /** Number of requests currently being handled. */
  get busy(): number {
    return this.active;
  }

  /**
   * Resolves once no request has been active for `quietMs`, or after `maxWaitMs` so a long
   * request (a streaming download, a slow tool) cannot starve maintenance forever.
   */
  async waitForQuiet(): Promise<void> {
    const started = this.now();
    for (;;) {
      const at = this.now();
      if (this.active === 0 && at - this.lastActivity >= this.quietMs) return;
      if (at - started >= this.maxWaitMs) return;
      await new Promise<void>((resolve) => setTimeout(resolve, this.pollMs));
    }
  }
}

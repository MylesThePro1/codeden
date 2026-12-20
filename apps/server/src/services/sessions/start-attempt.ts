import { startTimeoutDetail, type WorkspaceStartStep } from "@codeden/contracts";
import type { SessionRepo } from "./repo";
import { clearStartStep, setStartStep, startStepText } from "./start-progress";

/**
 * One start's supervision (#5, #114): a hard deadline for the whole start, a budget for each
 * step it enters, and an abort signal every await in the start races against. A start can
 * never be eternal: whichever step hangs, its timer ends the attempt, and the caller cancels
 * the runner-side work and releases the start slot.
 *
 * The progress marker (`setStartStep`) is written as each step begins, so the UI shows the
 * real step and the stall sweep measures from the last real progress.
 */

/** A start that ran past a step's (or the whole start's) deadline. */
export class StartDeadlineError extends Error {
  readonly code = "start_timeout";
  constructor(
    readonly step: WorkspaceStartStep,
    readonly stepDetail: string | undefined,
    readonly elapsedMs: number,
    readonly budgetMs: number,
  ) {
    super(
      `Starting this session timed out after ${minutes(elapsedMs)} while ${startStepText({ step, ...(stepDetail ? { detail: stepDetail } : {}) })}. ` +
        "The attempt was cancelled, its start slot released and any agent process it opened was stopped. " +
        `Retry continues this same session. (${startTimeoutDetail({ step, elapsedMs, budgetMs, attempt: 1, maxAttempts: 1 })})`,
    );
    this.name = "StartDeadlineError";
  }
}

/** A start whose session was stopped, archived or superseded while it ran: not a failure. */
export class StartCancelledError extends Error {
  readonly code = "start_cancelled";
  constructor(readonly reason: StartCancelReason) {
    super(`Start cancelled (${reason})`);
    this.name = "StartCancelledError";
  }
}

export type StartCancelReason = "stopped" | "superseded";

export interface StartAttemptOptions {
  repo: SessionRepo;
  sessionId: string;
  /** The hard wall for the whole attempt, from now. */
  hardMs: number;
  log?: (message: string) => void;
  /** Called once when a step or the hard deadline runs out (the attempt is aborted). */
  onDeadline?: () => void;
}

export class StartAttempt {
  private readonly controller = new AbortController();
  private readonly hardDeadline: number;
  private hardTimer: NodeJS.Timeout | undefined;
  private stepTimer: NodeJS.Timeout | undefined;
  private current?: {
    step: WorkspaceStartStep;
    detail?: string;
    began: number;
    budgetMs: number;
  };
  private expiry?: "timeout" | StartCancelReason;
  /** What the deadline was, for the error (the step's budget or the hard wall). */
  private expiredAt?: { elapsedMs: number; budgetMs: number };
  private ended = false;

  constructor(private readonly opts: StartAttemptOptions) {
    this.hardDeadline = Date.now() + opts.hardMs;
    this.hardTimer = setTimeout(() => this.expire("hard"), opts.hardMs);
    this.hardTimer.unref?.();
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** Aborted by its own deadline or a cancel. */
  get aborted(): boolean {
    return this.expiry !== undefined;
  }

  /**
   * Enter a step: show it, and arm its budget (never past the start's hard deadline). A step
   * entered after the attempt ended changes nothing.
   */
  begin(step: WorkspaceStartStep, detail: string | undefined, budgetMs: number): void {
    if (this.ended || this.expiry) return;
    // Never past the hard wall: its own timer is the backstop, this keeps the step honest.
    const budget = Math.max(1, Math.min(budgetMs, this.hardDeadline - Date.now()));
    this.current = { step, ...(detail ? { detail } : {}), began: Date.now(), budgetMs: budget };
    setStartStep(this.opts.repo, this.opts.sessionId, step, detail);
    clearTimeout(this.stepTimer);
    this.stepTimer = setTimeout(() => this.expire("step"), budget);
    this.stepTimer.unref?.();
  }

  /** What is left of the whole attempt's hard deadline (never negative). */
  remaining(): number {
    return Math.max(0, this.hardDeadline - Date.now());
  }

  /**
   * `work`, or a rejection as soon as the attempt expires or is cancelled. `work` keeps
   * running: `onLate` gets its value if it still succeeds, so a late open can be stopped
   * instead of becoming a zombie.
   */
  run<T>(work: Promise<T>, onLate?: (value: T) => void): Promise<T> {
    const late = () =>
      void work.then(
        (value) => onLate?.(value),
        () => undefined,
      );
    if (this.expiry) {
      late();
      return Promise.reject(this.error());
    }
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const finish = (settle: () => void) => {
        if (settled) return;
        settled = true;
        this.controller.signal.removeEventListener("abort", onAbort);
        settle();
      };
      const onAbort = () => {
        finish(() => reject(this.error()));
        late();
      };
      this.controller.signal.addEventListener("abort", onAbort, { once: true });
      work.then(
        (value) => finish(() => resolve(value)),
        (error) => finish(() => reject(error)),
      );
    });
  }

  /** Abort the attempt: the session was stopped/archived, or a newer start supersedes it. */
  cancel(reason: StartCancelReason = "stopped"): void {
    if (this.ended || this.expiry) return;
    this.expiry = reason;
    this.controller.abort(new StartCancelledError(reason));
    // Superseded: nobody else is stopping what may still be opening on the runner.
    if (reason === "superseded") {
      try {
        this.opts.onDeadline?.();
      } catch {
        // A cleanup handler that fails must not keep the start's timers alive.
      }
    }
  }

  private expire(cause: "step" | "hard"): void {
    if (this.ended || this.expiry) return;
    this.expiry = "timeout";
    const current = this.current;
    const elapsedMs =
      cause === "hard" ? this.opts.hardMs : Date.now() - (current?.began ?? Date.now());
    const budgetMs = cause === "hard" ? this.opts.hardMs : (current?.budgetMs ?? this.opts.hardMs);
    this.expiredAt = { elapsedMs, budgetMs };
    if (current) {
      this.opts.log?.(
        `session ${this.opts.sessionId}: start deadline (${startTimeoutDetail({
          step: current.step,
          elapsedMs,
          budgetMs,
          attempt: 1,
          maxAttempts: 1,
        })})`,
      );
    }
    this.controller.abort(this.error());
    try {
      this.opts.onDeadline?.();
    } catch {
      // A deadline handler that fails must not keep the start's timers alive.
    }
  }

  private error(): Error {
    if (this.expiry === "stopped" || this.expiry === "superseded") {
      return new StartCancelledError(this.expiry);
    }
    const current = this.current;
    const at = this.expiredAt ?? { elapsedMs: this.opts.hardMs, budgetMs: this.opts.hardMs };
    return new StartDeadlineError(
      current?.step ?? "workspace",
      current?.detail,
      at.elapsedMs,
      at.budgetMs,
    );
  }

  /** The attempt is over: no timer stays armed and the progress marker is cleared. */
  end(): void {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.hardTimer);
    clearTimeout(this.stepTimer);
    this.hardTimer = undefined;
    this.stepTimer = undefined;
    clearStartStep(this.opts.repo, this.opts.sessionId);
  }
}

function minutes(ms: number): string {
  const value = Math.max(1, Math.round(ms / 60_000));
  return `${value} minute${value === 1 ? "" : "s"}`;
}

/**
 * `work`, or `fallback` after `ms`: for a cleanup step outside an attempt, which must not be
 * able to keep a session in "starting" on its own. The work keeps running.
 */
export async function within<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), Math.max(1, ms));
    timer.unref?.();
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

import { startTimeoutDetail, type WorkspaceStartStep } from "@codeden/contracts";
import type { SessionRepo } from "./repo";
import { clearStartStep, setStartStep, startStepText } from "./start-progress";

/**
 * One start's supervision (#5, #114): a hard deadline for the start's real work, a budget for
 * each timed step it enters, and an abort signal every await in the start races against. A start
 * can never be eternal: whichever real step hangs, its timer ends the attempt, and the caller
 * cancels the runner-side work and releases the start slot.
 *
 * Waiting for a start slot is not a timed step (#633): it is shown with `show`, has no timer,
 * and the hard clock starts only when the slot is taken (`armHard`). Queue time never counts.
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
  /** The hard wall for the start's real work, counted from when its slot is taken (`armHard`). */
  hardMs: number;
  log?: (message: string) => void;
  /** Called once when a step or the hard deadline runs out (the attempt is aborted). */
  onDeadline?: () => void;
}

export class StartAttempt {
  private readonly controller = new AbortController();
  /** When the hard wall ends; undefined until the start slot is taken (`armHard`). */
  private hardDeadline: number | undefined;
  private hardTimer: NodeJS.Timeout | undefined;
  private stepTimer: NodeJS.Timeout | undefined;
  private current?: {
    step: WorkspaceStartStep;
    detail?: string;
    began: number;
    /** Absent while showing an untimed step (`show`). */
    budgetMs?: number;
  };
  private expiry?: "timeout" | StartCancelReason;
  /** What the deadline was, for the error (the step's budget or the hard wall). */
  private expiredAt?: { elapsedMs: number; budgetMs: number };
  private ended = false;

  constructor(private readonly opts: StartAttemptOptions) {}

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** Aborted by its own deadline or a cancel. */
  get aborted(): boolean {
    return this.expiry !== undefined;
  }

  /**
   * Enter a timed step: show it, and arm its budget (never past the start's hard deadline once
   * that runs). A step entered after the attempt ended changes nothing.
   */
  begin(step: WorkspaceStartStep, detail: string | undefined, budgetMs: number): void {
    if (this.ended || this.expiry) return;
    // Once the hard clock runs, never past the hard wall: its own timer is the backstop, this
    // keeps the step honest. Before it (waiting for a slot, a pre-slot step), the budget stands.
    const budget =
      this.hardDeadline === undefined
        ? Math.max(1, budgetMs)
        : Math.max(1, Math.min(budgetMs, this.hardDeadline - Date.now()));
    this.current = { step, ...(detail ? { detail } : {}), began: Date.now(), budgetMs: budget };
    setStartStep(this.opts.repo, this.opts.sessionId, step, detail);
    clearTimeout(this.stepTimer);
    this.stepTimer = setTimeout(() => this.expire("step"), budget);
    this.stepTimer.unref?.();
  }

  /**
   * Show a step with no deadline (waiting for a start slot): it clears the step budget, and
   * the step ends only when the attempt is cancelled. The hard clock does not run until
   * `armHard`.
   */
  show(step: WorkspaceStartStep, detail?: string): void {
    if (this.ended || this.expiry) return;
    this.current = { step, ...(detail ? { detail } : {}), began: Date.now() };
    setStartStep(this.opts.repo, this.opts.sessionId, step, detail);
    clearTimeout(this.stepTimer);
    this.stepTimer = undefined;
  }

  /**
   * Start the hard wall clock: the start's slot was taken and its real work begins. Time
   * spent waiting for a slot is never charged against it.
   */
  armHard(): void {
    if (this.ended || this.expiry || this.hardDeadline !== undefined) return;
    this.hardDeadline = Date.now() + this.opts.hardMs;
    this.hardTimer = setTimeout(() => this.expire("hard"), this.opts.hardMs);
    this.hardTimer.unref?.();
  }

  /** What is left of the hard deadline once armed (the whole wall before, never negative). */
  remaining(): number {
    return this.hardDeadline === undefined
      ? this.opts.hardMs
      : Math.max(0, this.hardDeadline - Date.now());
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

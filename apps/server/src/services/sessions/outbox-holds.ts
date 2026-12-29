import type { QueuedMessageHold } from "@codeden/contracts";
import { ServiceError } from "../errors";
import { runnerErrorCode } from "../runner-port";

/**
 * Runner failures worth retrying: the runner is away, restarting (draining) or slow, not
 * refusing the message.
 */
export function isTransientRunnerError(error: unknown): boolean {
  const code = runnerErrorCode(error);
  return code === "runner_unavailable" || code === "timeout" || code === "draining";
}

/** The session's workspace is being moved (by a rewind or a sibling's start); it settles by itself. */
export function isWorkspaceBusyError(error: unknown): boolean {
  return error instanceof ServiceError && error.code === "workspace_busy";
}

/** The provider's words when it refuses a turn because one is running. */
export const TURN_RUNNING_TEXT = /(?:turn is already running|conversation is still running)/i;

/**
 * The runner has no folder at the session's workspace (a worktree removed behind the
 * session's record, a path that moved): the runner names it instead of a spawn ENOENT.
 */
export function isWorkspaceMissingError(error: unknown): boolean {
  return runnerErrorCode(error) === "cwd_missing";
}

/**
 * The runner refused a new turn because the provider is still running one, which the server
 * had not seen yet. Not a failure: the message waits for that turn to end. Runners before
 * `turn_running` report it as `command_failed` with the provider's message.
 */
export function isTurnRunningError(error: unknown): boolean {
  const code = runnerErrorCode(error);
  if (code === "turn_running") return true;
  return (
    code === "command_failed" && error instanceof Error && TURN_RUNNING_TEXT.test(error.message)
  );
}

/** The provider has no running turn after all (it ended while the steer was on its way). */
export function isNoTurnError(error: unknown): boolean {
  return runnerErrorCode(error) === "no_turn";
}

/**
 * A failure that needs the user's sign-in (a 401, "not logged in", a missing key), not the end
 * of the session: the message waits until the login works. A 403 denying access to a model is
 * not a sign-in problem, so it is left to fail with its own explanation.
 */
export function isSigninError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error ?? "");
  if (/forbidden|permission|access denied|not allowed/i.test(text)) return false;
  return /\bauth|unauthori[sz]ed|not logged in|log ?in required|sign ?in|api key|credential/i.test(
    text,
  );
}

/** A hold's reason and when it retries (what the queued-message tray shows). */
export type HoldInfo = QueuedMessageHold;

/**
 * Sessions whose queued-message delivery failed. The message went back in its place and
 * delivery pauses, so a failing send never loops on the status change it causes. A hold
 * retries with a delay that doubles per failure up to a cap, for a bounded number of
 * attempts: after that (or when the failure cannot be retried by itself, `fail`) the hold is
 * terminal (`state: "failed"`), the tray says why and offers one Retry, and nothing retries
 * on its own. It resumes early when the runner is ready again (`releaseAll`, retrying holds
 * only) or once the user retries or any message reaches the session (`release`).
 */
export class OutboxHolds {
  private readonly held = new Map<string, { timer?: NodeJS.Timeout; info: HoldInfo }>();
  /** Failures in a row per session, kept across the retry cycles a hold schedules. */
  private readonly attempts = new Map<string, number>();

  constructor(
    private readonly opts: {
      /** First retry delay (default 30 s). */
      retryMs?: number;
      /** The longest retry delay (default 5 min). */
      maxRetryMs?: number;
      /** Failures before a hold stops retrying by itself (default 6). */
      maxAttempts?: number;
      /** Retry delivery for a session whose hold ran out. */
      onRetry: (sessionId: string) => void;
    },
  ) {}

  isHeld(sessionId: string): boolean {
    return this.held.has(sessionId);
  }

  /** The hold on a session's delivery, for the tray; undefined when it is not held. */
  info(sessionId: string): HoldInfo | undefined {
    return this.held.get(sessionId)?.info;
  }

  /**
   * Pause delivery after a failure. `retry` false means the failure looked permanent (a
   * blocked model, a refusal): it still retries, starting further back, until its attempts
   * run out.
   */
  hold(sessionId: string, retry: boolean, reason = "Delivery failed"): void {
    const attempts = (this.attempts.get(sessionId) ?? 0) + 1;
    const previous = this.held.get(sessionId);
    if (previous?.timer) clearTimeout(previous.timer);
    this.held.delete(sessionId);
    const maxAttempts = this.opts.maxAttempts ?? 6;
    if (attempts >= maxAttempts) {
      this.fail(sessionId, reason, attempts);
      return;
    }
    this.attempts.set(sessionId, attempts);
    const base = this.opts.retryMs ?? 30_000;
    const max = this.opts.maxRetryMs ?? 5 * 60_000;
    const delay = Math.min(base * 2 ** (attempts - 1) * (retry ? 1 : 4), max);
    const timer = setTimeout(() => {
      this.held.delete(sessionId);
      this.opts.onRetry(sessionId);
    }, delay);
    timer.unref?.();
    this.held.set(sessionId, {
      timer,
      info: {
        reason,
        retryAt: new Date(Date.now() + delay).toISOString(),
        attempts,
        state: "retrying",
      },
    });
  }

  /**
   * Stop retrying a session's delivery by itself: the hold stays visible (with why) until the
   * user retries (`release`) or the queue empties, but no timer starts another attempt.
   */
  fail(sessionId: string, reason: string, attempts?: number): void {
    const seen = attempts ?? this.attempts.get(sessionId) ?? 1;
    this.attempts.set(sessionId, seen);
    const hold = this.held.get(sessionId);
    if (hold?.timer) clearTimeout(hold.timer);
    this.held.set(sessionId, {
      info: {
        reason,
        retryAt: new Date().toISOString(),
        attempts: seen,
        state: "failed",
      },
    });
  }

  /** Drop the hold (and its failure count): a message went, or the user retried. */
  release(sessionId: string): void {
    const hold = this.held.get(sessionId);
    if (hold?.timer) clearTimeout(hold.timer);
    this.held.delete(sessionId);
    this.attempts.delete(sessionId);
  }

  /**
   * Release every hold, or only those of the sessions `which` picks. Used when a runner is
   * ready again: the environment changed, so even a terminal hold gets one fresh attempt (it
   * stops again by itself if it still can't be delivered).
   */
  releaseAll(which?: (sessionId: string) => boolean): void {
    for (const id of [...this.held.keys()]) if (!which || which(id)) this.release(id);
  }
}

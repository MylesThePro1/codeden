import { runnerErrorCode } from "../runner-port";

/**
 * Runner failures worth retrying: the runner is away, restarting (draining) or slow, not
 * refusing the message.
 */
export function isTransientRunnerError(error: unknown): boolean {
  const code = runnerErrorCode(error);
  return code === "runner_unavailable" || code === "timeout" || code === "draining";
}

/** The provider's words when it refuses a turn because one is running. */
export const TURN_RUNNING_TEXT = /turn is already running/i;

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

/**
 * Sessions whose queued-message delivery failed. The message went back in its place and
 * delivery pauses, so a failing send never loops on the status change it causes. It resumes
 * after `retryMs` when the failure was transient, or after the longer `stuckRetryMs` when it
 * was not (a checkout in use, a sign-in) - never silently forever - when the runner is ready
 * again (`releaseAll`), or once any message reaches the session (`release`).
 */
export class OutboxHolds {
  private readonly held = new Map<string, NodeJS.Timeout | undefined>();

  constructor(
    private readonly opts: {
      /** Wait before retrying a transient failure (default 30 s). */
      retryMs?: number;
      /** Wait before retrying a failure that needs the user or another task to clear (default 5 min). */
      stuckRetryMs?: number;
      /** Retry delivery for a session whose hold ran out. */
      onRetry: (sessionId: string) => void;
    },
  ) {}

  isHeld(sessionId: string): boolean {
    return this.held.has(sessionId);
  }

  /** Pause delivery; it resumes on its own after the wait that fits the failure. */
  hold(sessionId: string, retry: boolean): void {
    this.release(sessionId);
    const delay = retry ? (this.opts.retryMs ?? 30_000) : (this.opts.stuckRetryMs ?? 5 * 60_000);
    const timer = setTimeout(() => {
      this.held.delete(sessionId);
      this.opts.onRetry(sessionId);
    }, delay);
    timer.unref?.();
    this.held.set(sessionId, timer);
  }

  release(sessionId: string): void {
    const timer = this.held.get(sessionId);
    if (timer) clearTimeout(timer);
    this.held.delete(sessionId);
  }

  /** Release every hold, or only those of the sessions `which` picks. */
  releaseAll(which?: (sessionId: string) => boolean): void {
    for (const id of [...this.held.keys()]) if (!which || which(id)) this.release(id);
  }
}

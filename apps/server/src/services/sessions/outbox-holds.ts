import type { QueuedMessageHold } from "@codeden/contracts";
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
 * always retries, with a delay that doubles per failure up to a cap: a failure that looked
 * permanent (a provider error, a blocked model) can never strand a message silently for
 * days. It resumes early when the runner is ready again (`releaseAll`) or once any message
 * reaches the session (`release`), and the tray shows `info` while it waits.
 */
export class OutboxHolds {
  private readonly held = new Map<string, { timer: NodeJS.Timeout; info: HoldInfo }>();

  constructor(
    private readonly opts: {
      /** First retry delay (default 30 s). */
      retryMs?: number;
      /** The longest retry delay (default 5 min). */
      maxRetryMs?: number;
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
   * blocked model, a refusal): it still retries, starting further back.
   */
  hold(sessionId: string, retry: boolean, reason = "Delivery failed"): void {
    const attempts = (this.held.get(sessionId)?.info.attempts ?? 0) + 1;
    this.release(sessionId);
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
      info: { reason, retryAt: new Date(Date.now() + delay).toISOString(), attempts },
    });
  }

  release(sessionId: string): void {
    const hold = this.held.get(sessionId);
    if (hold) clearTimeout(hold.timer);
    this.held.delete(sessionId);
  }

  /** Release every hold, or only those of the sessions `which` picks. */
  releaseAll(which?: (sessionId: string) => boolean): void {
    for (const id of [...this.held.keys()]) if (!which || which(id)) this.release(id);
  }
}

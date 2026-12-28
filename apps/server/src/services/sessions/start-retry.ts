import type { Session, UserInput } from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import { errorMessage } from "../errors";
import type { RunnerDeps } from "../runner-port";
import { runnerForSession } from "../runner-port";
import type { SessionLauncher } from "./launcher";
import type { SessionRepo, StoredStartMeta } from "./repo";
import type { StartSlots } from "./start-slots";

/** Waits before the 1st, 2nd and 3rd automatic retry of a start that failed only because the PC was busy. */
export const START_RETRY_DELAYS_MS: readonly number[] = [60_000, 180_000, 600_000];
/** How many times such a start is retried. */
export const START_RETRY_MAX = 3;
/** Only starts that failed in this window are retried after a restart. */
export const START_RETRY_WINDOW_MS = 30 * 60_000;

export interface StartRetryDeps extends RunnerDeps {
  repo: SessionRepo;
  launcher: SessionLauncher;
  /** The per-runner start slot pool; only a free slot is tried. */
  slots: Pick<StartSlots, "busy">;
  now?: () => number;
  store: EventStore;
  /** Overrides the default retry delays (tests). */
  delaysMs?: readonly number[];
  log?: (message: string) => void;
}

/** What is known about a failed start: the session and its stored metadata. */
interface FailedStart {
  session: Session;
  attempts: number;
  /** The session's original first message, so a retry sends it once. */
  input: UserInput;
}

/**
 * Restarts a session start that failed only because the PC was busy: a session whose start was
 * refused with a `transient` error (the provider never got to run, so its first message never
 * reached a turn) is started again with its original first message, up to three times, waiting
 * 1, 3 and 10 minutes between tries, and only while there is a free start slot. A start the
 * user stopped, an archived session, or any other kind of failure is never retried, and a
 * first message is never sent twice when a turn already began.
 *
 * The attempt count is kept with the session's start metadata (`startRetry`), so after a
 * server restart the service finds the failed sessions again and continues the same
 * schedule.
 */
export class StartRetry {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private unsubscribe?: () => void;
  private stopped = false;

  constructor(private readonly deps: StartRetryDeps) {}

  start(): void {
    this.stopped = false;
    for (const session of this.deps.repo.list({ status: ["failed"] })) {
      this.schedule(session.id);
    }
    this.unsubscribe?.();
    this.unsubscribe = this.deps.store.subscribe((events) => {
      for (const e of events) {
        if (e.sessionId && e.type === "session.updated") {
          const session = (e.payload as { session?: Session } | undefined)?.session;
          if (session?.status === "failed" && session.startError?.kind === "transient") {
            this.schedule(e.sessionId);
          }
        }
      }
    });
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private delays(): readonly number[] {
    return this.deps.delaysMs ?? START_RETRY_DELAYS_MS;
  }

  /** Is this a start that can still be retried? */
  private findRetryable(sessionId: string): FailedStart | null {
    const found = this.deps.repo.find(sessionId);
    if (!found) return null;
    const { session } = found;
    if (session.archivedAt || session.status !== "failed") return null;
    if (session.startError?.kind !== "transient") return null;
    // A turn already began: its first message must not be sent again.
    if (this.deps.repo.rootTurnIds(session).length > 0) return null;
    // Never retry without the original first message.
    const input = found.startMeta?.startRetry?.input;
    if (!input) return null;
    return {
      session,
      attempts: found.startMeta?.startRetry?.attempts ?? 0,
      input,
    };
  }

  private schedule(sessionId: string): void {
    if (this.stopped) return;
    const found = this.findRetryable(sessionId);
    if (!found) {
      this.pruneStartRetry(sessionId);
      return;
    }
    if (found.attempts >= START_RETRY_MAX) return;
    // Only starts that failed in the last 30 minutes (so a restart picks up recent ones).
    const updatedAt = Date.parse(found.session.updatedAt);
    if (!Number.isFinite(updatedAt) || this.now() - updatedAt > START_RETRY_WINDOW_MS) return;
    const delay = this.delays()[found.attempts] ?? this.delays()[this.delays().length - 1] ?? 0;
    const at = updatedAt + delay;
    const wait = Math.max(0, at - this.now());
    const existing = this.timers.get(sessionId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => void this.fire(sessionId), Math.min(wait, 2 ** 31 - 1));
    timer.unref?.();
    this.timers.set(sessionId, timer);
  }

  /** Forget a startRetry that no longer applies (turn began, stop, other failure). */
  private pruneStartRetry(sessionId: string): void {
    const found = this.deps.repo.find(sessionId);
    if (!found?.startMeta?.startRetry) return;
    if (this.findRetryable(sessionId)) return;
    const { startRetry: _ignored, ...rest } = found.startMeta!;
    this.deps.repo.setStartMeta(sessionId, () => rest);
  }

  private async fire(sessionId: string): Promise<void> {
    this.timers.delete(sessionId);
    if (this.stopped) return;
    const found = this.findRetryable(sessionId);
    if (!found || found.attempts >= START_RETRY_MAX) return;
    // Only while a start slot is free.
    const runner = runnerForSession(this.deps, sessionId);
    if (this.deps.slots.busy(runner.runnerId() ?? "home")) {
      const timer = setTimeout(() => void this.fire(sessionId), 30_000);
      timer.unref?.();
      this.timers.set(sessionId, timer);
      return;
    }
    // Keep the attempt count in the session's own startRetry metadata.
    this.deps.repo.setStartMeta(sessionId, (meta) => {
      const base = meta ?? {
        workspaceMode: "worktree",
        workspaceFallback: null,
        forced: null,
        queuedBehind: [],
      };
      const current = base.startRetry ?? {};
      return { ...base, startRetry: { ...current, attempts: (current.attempts ?? 0) + 1 } };
    });
    // A retry reopens a session that is still marked failed: move it to "starting" first,
    // so a successful open lands on "running" instead of staying "failed".
    this.deps.repo.update(sessionId, (s) => ({ ...s, status: "starting" }));
    // The start again, with its original first message.
    try {
      await this.deps.launcher.resume(found.session, found.input);
    } catch (error) {
      // The retry did not open it: put it back where it was.
      this.deps.repo.update(sessionId, (s) =>
        s.status === "starting" ? { ...s, status: "failed" } : s,
      );
      this.deps.log?.(`start-retry: ${sessionId}: ${errorMessage(error)}`);
    }
  }
}

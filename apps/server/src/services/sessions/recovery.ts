import type { ProviderInfo, Session } from "@codeden/contracts";
import { errorMessage } from "../errors";
import { type RunnerDeps, type RunnerPort, runnerForSession } from "../runner-port";
import { lastCompaction } from "./compact";
import type { SessionLauncher } from "./launcher";
import { isTurnRunningError } from "./outbox-holds";
import type { SessionRepo } from "./repo";
import type { SessionService } from "./session-service";

/** The message sent to an agent whose turn was cut off by a restart (§4.2). */
export const RESTART_CONTINUE_MESSAGE =
  "You were interrupted by a CodeDen restart; continue where you left off.";

/** The message sent when a turn's end never reached the server (the runner runs no turn). */
export const LOST_TURN_CONTINUE_MESSAGE =
  "The end of your last turn never reached CodeDen; continue where you left off.";

/** How often the lost-turn sweep runs, and how long a session must be untouched to count. */
export const LOST_TURN_SWEEP_MS = 60_000;
export const LOST_TURN_GRACE_MS = 3 * 60_000;

export interface RecoveryDeps extends RunnerDeps {
  repo: SessionRepo;
  sessions: SessionService;
  launcher: SessionLauncher;
  /**
   * After recovery: hide the provider conversations a crash or kill left in a provider's own
   * apps, skipping sessions given to `skip` (`ProviderHistoryService.sweep`).
   */
  sweepVendorHistory?: (
    runner: RunnerPort,
    skip: (sessionId: string) => boolean,
  ) => Promise<{ hidden: string[]; failed: number }>;
  log?: (message: string) => void;
}

const CUT_OFF = ["running", "waiting", "interrupted"] as const;
const isCutOff = (status: string) => (CUT_OFF as readonly string[]).includes(status);

/**
 * After a runner (re)connects: resume its sessions whose turn was cut off by a runner drain,
 * restart or crash, with an automatic "continue" message (not when that turn was a compaction:
 * those go idle), and deliver messages that were queued before a server restart. Idle sessions
 * are resumed lazily on their next message.
 * Only sessions that runner hosts (`sessions.runnerId`, else the home runner) are touched.
 * It also sweeps while everything stays connected (`sweep`): a turn end that never arrived
 * leaves a session running with no turn behind it, and nothing else would notice.
 */
export class SessionRecovery {
  private readonly running = new Map<string, Promise<void>>();
  /** The vendor-history sweep in progress (or queued) for each runner. */
  private readonly sweeping = new Map<string, Promise<void>>();
  /** The lost-turn sweep's timer, and whether one is running. */
  private timer: NodeJS.Timeout | undefined;
  private sweepingTurns = false;

  constructor(private readonly deps: RecoveryDeps) {}

  /**
   * Look for lost turn ends every so often (`sweep`). An unref'd timer: it never keeps the
   * process alive on its own.
   */
  start(sweepMs = LOST_TURN_SWEEP_MS): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.sweep(), sweepMs);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /**
   * Settle sessions whose turn end never arrived: the server has the session running, but the
   * runner runs no turn for it (it lost the event, or the process died without a word) and
   * nothing touched it for the grace period. It closes the orphaned turn and continues the
   * work exactly as recovery does after a reconnect, so a lost event can't strand a session.
   * A turn the runner still runs is left alone, and one sweep runs at a time.
   */
  async sweep(now = Date.now()): Promise<void> {
    if (this.sweepingTurns) return;
    this.sweepingTurns = true;
    try {
      const candidates = this.deps.repo
        .list({ status: [...CUT_OFF] })
        .filter((s) => !this.deps.sessions.launching.has(s.id))
        .filter((s) => !this.deps.sessions.isDelivering(s.id))
        // A session with queued messages is the queue watchdog's to settle
        // (`SessionService.reconcileQueued`), which also delivers them; this sweep only
        // covers sessions with nothing queued that would notice a lost turn end.
        .filter((s) => !this.deps.sessions.hasOutbox(s.id))
        .filter((s) => now - Date.parse(s.updatedAt) >= LOST_TURN_GRACE_MS);
      if (candidates.length === 0) return;
      const byRunner = new Map<RunnerPort, Session[]>();
      for (const session of candidates) {
        const runner = runnerForSession(this.deps, session.id);
        byRunner.set(runner, [...(byRunner.get(runner) ?? []), session]);
      }
      for (const [runner, list] of byRunner) await this.settleLostTurns(runner, list);
    } finally {
      this.sweepingTurns = false;
    }
  }

  private async settleLostTurns(runner: RunnerPort, list: Session[]): Promise<void> {
    const { repo, sessions } = this.deps;
    let states: Map<string, string> | undefined;
    try {
      const status = await runner.request({ name: "runner.status" }, 10_000);
      states = new Map(status.sessions.map((s) => [s.sessionId, s.state]));
    } catch (error) {
      this.deps.log?.(`recovery: runner status failed: ${errorMessage(error)}`);
      return;
    }
    for (const session of list) {
      if (states.get(session.id) === "running") continue;
      // Read again: it may have moved while runner.status was in flight.
      const current = repo.find(session.id)?.session;
      if (
        !current ||
        !isCutOff(current.status) ||
        sessions.launching.has(session.id) ||
        sessions.isDelivering(session.id)
      ) {
        continue;
      }
      this.deps.log?.(
        `recovery: session ${session.id} is ${current.status} but the runner runs no turn for it; settling it`,
      );
      repo.closeOrphanedTurns(session.id);
      const after = repo.find(session.id)?.session;
      if (!after || !isCutOff(after.status)) continue;
      if (lastCompaction(repo, after)) {
        this.settleCompaction(after);
        continue;
      }
      await this.resume(after, runner.providers(), LOST_TURN_CONTINUE_MESSAGE);
    }
    sessions.releaseOutboxes((id) => list.some((s) => s.id === id));
    for (const session of list) {
      await sessions.flushOutbox(session.id).catch(() => undefined);
    }
  }

  /**
   * Called when a current runner is connected and configured; `runnerId` is its journal id
   * (omitted: the home runner). Resolves once recovery is done; the sweep that follows runs on
   * its own, so it never holds recovery up, and a runner that reconnects meanwhile is recovered
   * again rather than waiting on it. Never throws.
   */
  onRunnerReady(runnerId?: string): Promise<void> {
    const key = runnerId ?? "";
    let running = this.running.get(key);
    if (!running) {
      running = this.recover(runnerId).finally(() => this.running.delete(key));
      this.running.set(key, running);
    }
    return running;
  }

  private async recover(runnerId: string | undefined): Promise<void> {
    const { repo, sessions } = this.deps;
    const runner =
      runnerId && this.deps.runners ? this.deps.runners.forRunnerId(runnerId) : this.deps.runner;
    const onThisRunner = (id: string) => runnerForSession(this.deps, id) === runner;
    // Only sessions that were cut off before this runner was ready. A session started on it
    // meanwhile can turn `running` while `runner.status` is in flight (its first events can
    // arrive in the same read as the reply) and must not be mistaken for a cut-off one.
    // An archived session is done: carrying it on would bring back an agent nobody watches
    // (messaging it is what brings it back, and archiving stops it).
    const candidates = repo
      .list({ status: [...CUT_OFF] })
      .filter((s) => !s.archivedAt && !sessions.launching.has(s.id) && onThisRunner(s.id))
      .map((s) => s.id);
    // Still cut off: not being started, and no message, Retry or queued delivery on its way.
    const stillCutOff = (id: string) => {
      const session = repo.find(id)?.session;
      return (
        !!session &&
        isCutOff(session.status) &&
        !sessions.launching.has(id) &&
        !sessions.isDelivering(id)
      );
    };
    let hosted = await this.hostedSessions(runner);
    if (hosted) {
      // Sessions that ended (completed, failed or stopped) before approvals expired on
      // session end can still hold a prompt nobody can answer (#29): clear those whatever
      // runner hosts them, so an upgrade restart needs no manual dismiss.
      const expired = repo.expireEndedSessionRequests();
      if (expired > 0)
        this.deps.log?.(`recovery: expired ${expired} open request(s) of ended sessions`);
      for (const id of candidates) {
        if (!stillCutOff(id)) continue;
        // Resuming the candidates before this one took a while, and the session may have come
        // back by another path meanwhile: ask the runner again what it hosts now.
        hosted ??= await this.hostedSessions(runner);
        if (!hosted) break;
        if (hosted.has(id) || !stillCutOff(id)) continue;
        // A runner that died without a word left its turns and approvals open: close them
        // first, so a dead approval can't keep the resumed session waiting.
        repo.closeOrphanedTurns(id);
        const session = repo.find(id)?.session;
        if (!session || !isCutOff(session.status)) continue;
        if (lastCompaction(repo, session)) {
          this.settleCompaction(session);
          continue;
        }
        await this.resume(session, runner.providers());
        hosted = undefined;
      }
    }

    sessions.releaseOutboxes(onThisRunner);
    for (const id of sessions.sessionsWithQueuedMessages().filter(onThisRunner)) {
      const session = repo.find(id)?.session;
      // The server says a turn runs but the runner has none (a lost turn end): close it, so
      // the queue goes instead of waiting for an end that never comes. A turn really running
      // is left alone; its end delivers the queue.
      if (hosted && session && (session.status === "running" || session.status === "waiting")) {
        const state = hosted.get(id);
        if (!state || state === "idle" || state === "suspended" || state === "closing") {
          this.deps.log?.(
            `recovery: session ${id} has queued messages but no running turn (${state ?? "not hosted"}); closing it`,
          );
          repo.closeOrphanedTurns(id);
          repo.update(id, (s) =>
            s.status === "running" || s.status === "waiting" ? { ...s, status: "idle" } : s,
          );
        }
      }
      await sessions.flushOutbox(id).catch(() => undefined);
    }

    // Sessions resumed above are mid-turn again (and hosted): the sweep leaves them alone.
    this.sweepAfterRecovery(runnerId ?? "", runner);
  }

  /**
   * Hide what a crash left in providers' own apps, without anyone waiting on it. One sweep per
   * runner at a time: a reconnect's sweep runs after the one in progress, with its own view of
   * which sessions to leave alone.
   */
  private sweepAfterRecovery(key: string, runner: RunnerPort): void {
    const sweepVendorHistory = this.deps.sweepVendorHistory;
    if (!sweepVendorHistory) return;
    const { sessions } = this.deps;
    const before = this.sweeping.get(key) ?? Promise.resolve();
    const sweep = before.then(async () => {
      const swept = await sweepVendorHistory(
        runner,
        (id) => sessions.launching.has(id) || sessions.isDelivering(id),
      ).catch(() => undefined);
      if (swept?.hidden.length || swept?.failed) {
        this.deps.log?.(
          `recovery: hid ${swept.hidden.length} conversations a restart left in a provider's app` +
            (swept.failed ? ` (${swept.failed} failed)` : ""),
        );
      }
    });
    this.sweeping.set(key, sweep);
    void sweep.finally(() => {
      if (this.sweeping.get(key) === sweep) this.sweeping.delete(key);
    });
  }

  /** The sessions the runner hosts right now and their states; undefined (and logged) when it can't say. */
  private async hostedSessions(
    runner: RunnerPort,
  ): Promise<Map<string, "idle" | "running" | "closing" | "suspended"> | undefined> {
    try {
      const status = await runner.request({ name: "runner.status" }, 10_000);
      return new Map(status.sessions.map((s) => [s.sessionId, s.state]));
    } catch (error) {
      this.deps.log?.(`recovery: runner status failed: ${errorMessage(error)}`);
      return undefined;
    }
  }

  /**
   * The turn cut off was a compaction ("Compact now", or the factory's before a scout round):
   * there is no task to continue, and "continue where you left off" would re-run the finished
   * one before it. The session goes idle, as after a failed compaction; compacting again is up
   * to the user, and messages queued behind it (a round's brief) are delivered next.
   */
  private settleCompaction(session: Session): void {
    this.deps.log?.(`recovery: session ${session.id} was cut off while compacting; left idle`);
    this.deps.repo.update(session.id, (s) => (isCutOff(s.status) ? { ...s, status: "idle" } : s));
  }

  private async resume(
    session: Session,
    providers: ProviderInfo[],
    message = RESTART_CONTINUE_MESSAGE,
  ): Promise<void> {
    const provider = providers.find((p) => p.id === session.provider);
    if (!session.resumeToken || !provider?.capabilities.resume) {
      this.deps.launcher.fail(
        session.id,
        "restart",
        new Error("The session was cut off by a restart and cannot be resumed"),
      );
      return;
    }
    try {
      this.deps.log?.(`recovery: resuming session ${session.id}`);
      await this.deps.sessions.continueAfterRestart(session.id, message);
    } catch (error) {
      // A turn is running: the session came back by another path, so there is nothing to resume.
      if (isTurnRunningError(error)) {
        this.deps.log?.(`recovery: session ${session.id} already has a turn running`);
        return;
      }
      this.deps.launcher.fail(session.id, "restart", error);
    }
  }
}

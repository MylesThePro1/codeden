import { lstat } from "node:fs/promises";
import {
  ACTIVE_SESSION_STATUSES,
  type ArchiveSessionResponse,
  type InboxItem,
  isFactorySession,
  type RawEventEnvelope,
  type RecoveryPoint,
  type RunnerCommandResult,
  type Session,
  type SessionStatus,
  type Settings,
  type WorktreeCleanupEntry,
  type WorktreeCleanupOutcome,
  type WorktreeRemovalBlocker,
} from "@codeden/contracts";
import { retryOnDatabaseBusy } from "../../db/busy";
import type { EventStore } from "../../events/store";
import type { SandboxService } from "../../execution/sandboxes";
import { badRequest, errorMessage } from "../errors";
import type { InboxService } from "../inbox-service";
import type { ProjectService } from "../projects/project-service";
import { isRemoteRunner, type RunnerDeps, runnerErrorCode, runnerForSession } from "../runner-port";
import { archivedRoleRefusal, isArchivedRoleSession } from "./archived-role";
import { withGoalState } from "./goal";
import { folderKey, type SessionRepo } from "./repo";
import { StorageService } from "./storage";
import { StorageMeter } from "./storage-meter";

export interface WorktreeCleanupDeps extends RunnerDeps {
  repo: SessionRepo;
  projects: ProjectService;
  store: EventStore;
  settings: () => Settings;
  home?: string;
  hasLease?: (id: string) => boolean;
  /**
   * Whether a session still has work waiting for it (a queued message, a launch or a pending
   * start). Such a session keeps its worktree: its next delivery needs the folder.
   */
  hasPendingWork?: (id: string) => boolean;
  restore?: (id: string) => Promise<void>;
  /**
   * Stops a session before it is archived: ends its provider process, drops its queued messages
   * and open approvals, and revokes its MCP tokens.
   */
  stopSession: (id: string) => Promise<unknown>;
  /** Sessions that still hold a live MCP token (`McpTokenStore.liveSessionIds`). */
  liveTokenSessions?: () => ReadonlySet<string>;
  /** Removes the container of a session that ran in one (`docs/remote-runners.md` §16). */
  sandboxes?: Pick<SandboxService, "release"> &
    Partial<Pick<SandboxService, "inventory" | "power" | "transfer" | "accounts" | "recordFor">>;
  meter?: StorageMeter;
  /** Where a removal that keeps failing is reported (`cleanup_failed`). */
  inbox?: Pick<InboxService, "find" | "put" | "close">;
  /**
   * Waits before trying a removal that failed on a file in use again, one per retry (default
   * `RETRY_DELAYS_MS`). Only once they are used up is the failure reported.
   */
  retryDelaysMs?: readonly number[];
  /**
   * Backoff between automatic (sweep) removal runs of a failing removal (default:
   * exponential from `SWEEP_RETRY_BASE_MS`, with jitter, capped). An explicit schedule here
   * replaces the exponential default (tests) and its last entry repeats. Transient failures
   * keep retrying; only after the long threshold is one reported in the inbox (#637).
   */
  sweepRetryDelaysMs?: readonly number[];
  /** First backoff of the exponential default (default `SWEEP_RETRY_BASE_MS`). */
  sweepRetryBaseMs?: number;
  /** How long a saturated runner defers an automatic run (default `SATURATION_DEFER_MS`). */
  saturationDeferMs?: number;
  /**
   * Whether the session's runner is busy with starts right now (#114's start slots): an
   * automatic removal is then deferred instead of adding git work to an overloaded machine.
   */
  saturated?: (sessionId: string) => boolean;
  /** Random source for the backoff jitter (tests); 0.5 means no jitter. */
  random?: () => number;
  /** Busy-database reruns for cleanup bookkeeping writes (default `CLEANUP_DB_BUSY_DELAYS_MS`). */
  dbBusyDelaysMs?: readonly number[];
  /** Waits between attempts (tests). */
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  /** How often the inactivity sweep runs (default five minutes). */
  intervalMs?: number;
  /** Delay before the first sweep after start (default one minute). */
  initialDelayMs?: number;
  log?: (message: string) => void;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * How long the server waits for one inspect or removal on the runner. It covers a read-only
 * git call that had to retry with its longer budget (#175: 60 s, then 180 s) plus the rest of
 * the work; the removal stays bounded and cancellable (#128).
 */
const REMOVE_TIMEOUT_MS = 5 * 60_000;
/**
 * Backoff between attempts at a removal that failed because something held a file: Windows
 * releases files a moment after the process holding them ends, and each attempt ends what
 * still runs in the worktree again.
 */
export const RETRY_DELAYS_MS: readonly number[] = [2_000, 6_000];
/**
 * How long transient removal failures (a busy or in-use worktree, a machine that timed out)
 * retry automatically before the inbox is told (#637): the wait doubles with a cap, so the
 * worktree is never parked for a person to notice until the failure has lasted a day.
 */
export const CLEANUP_NOTIFY_AFTER_MS = 24 * 60 * 60_000;
/** The longest wait between automatic runs of a removal that keeps failing. */
export const SWEEP_RETRY_CAP_MS = 6 * 60 * 60_000;
/** The longest wait between runs that ran out of time. */
const TIMEOUT_RETRY_CAP_MS = 60 * 60_000;
/** First wait before retrying a failed removal; it doubles per run (jittered, #175). */
export const SWEEP_RETRY_BASE_MS = 5 * 60_000;
/** Each wait is spread by ±this share, so sessions failing together don't retry together. */
export const SWEEP_RETRY_JITTER = 0.2;
/** How long a saturated runner defers an automatic removal run without spending one. */
export const SATURATION_DEFER_MS = 60_000;
/** Busy-database reruns for one bookkeeping write, on top of the event store's own (#16/#57). */
export const CLEANUP_DB_BUSY_DELAYS_MS: readonly number[] = [250, 750, 2_000, 5_000];
/**
 * Runner errors that a later attempt can get past (a file in use, a delete that failed).
 * `git_timeout` belongs here too (#175): the runner's git calls already retried read-only work
 * with a longer budget, and a removal that timed out midway is idempotent (the next run
 * finishes a half-deleted folder or finds it intact). A command `timeout` does not: the runner
 * may still be working on it, so one run waits at most that one deadline and the bounded sweep
 * (or the owner) decides what happens next, instead of three five-minute waits in a row.
 */
const TRANSIENT = new Set([
  "worktree_in_use",
  "remove_failed",
  "git_timeout",
  "runner_unavailable",
  "draining",
  // The checkout moved under the release (a late write, a branch update): the next run can
  // find it settled, unlike a refusal of what it found.
  "workspace_changed",
]);

/**
 * Keep a saved recovery point when a later inspection can't report it (a checkout that went
 * missing returns only the branch tip, or nothing when the branch is gone): its tree and index
 * objects are still pinned, and overwriting the point would make them unreachable from Storage.
 */
function mergeRecovery(previous?: RecoveryPoint, next?: RecoveryPoint): RecoveryPoint | undefined {
  if (!next) return previous;
  if (next.tree === undefined && previous?.tree !== undefined) {
    // Same tip: the saved tree is this checkout's. A different tip: keep the saved point
    // whole, since its objects are the only copy of that work (the branch keeps its tip).
    if (next.head === previous.head && next.branch === previous.branch)
      return { ...next, tree: previous.tree, index: previous.index };
    return previous;
  }
  return next;
}

/** The failure class of one removal error, for the one action the owner is offered. */
function blockerOf(error: unknown): WorktreeRemovalBlocker | undefined {
  const code = runnerErrorCode(error) ?? "";
  const extra = error as { blockerCode?: string; changes?: boolean } | null;
  switch (code) {
    case "worktree_dirty":
      return "uncommitted_changes";
    case "worktree_in_use":
      return "in_use";
    case "timeout":
    case "git_timeout":
      return "timeout";
    case "not_a_worktree":
      return "checkout";
    case "workspace_protected": {
      const found = extra?.blockerCode;
      if (found === "ignored_files") return "ignored_files";
      if (found === "branch_changed")
        return extra?.changes ? "uncommitted_changes" : "unpushed_commits";
      if (found === "missing") return "missing";
      if (found === "git_state" || found === "submodules" || found === "index_flags")
        return "git_state";
      return "checkout";
    }
    default:
      return undefined;
  }
}

/** What the owner can do about each blocker, in one action. */
const BLOCKER_ACTION: Record<WorktreeRemovalBlocker, string> = {
  ignored_files:
    "Release anyway deletes only ignored build output; the branch and tracked work stay.",
  uncommitted_changes:
    "Save & release keeps the changes in a recovery point and deletes only the worktree; Dismiss keeps it.",
  unpushed_commits: "Push & release pushes the branch first; Dismiss keeps the worktree.",
  in_use: "Close the terminal or browser, then Retry now; Release anyway closes them for you.",
  checkout: "Retry now repairs a stale record; Release anyway unlocks a live lock.",
  missing: "Retry now drops the record of the missing folder; the branch stays.",
  timeout: "Retry now tries at once; Cancel stops automatic retries.",
  git_state: "Inspect the Git state (an unfinished merge or sparse checkout) before retrying.",
};
/**
 * Runner refusals a retry can't clear by itself: a moved branch with unpushed commits or
 * tracked changes, hidden git state, a lock or a folder that is no longer a worktree. One run
 * records the real reason, automatic retries stop, and the inbox asks for a fix, a release or
 * a cancel. Unknown ignored files are not here: a save puts them in the recovery point.
 */
const PERMANENT = new Set([
  "workspace_protected",
  "not_a_worktree",
  "worktree_locked",
  "path_exists",
  "not_a_repo",
]);
/** Sessions that may be using their worktree right now; never cleaned up. */
const IN_USE: ReadonlySet<SessionStatus> = new Set(ACTIVE_SESSION_STATUSES);
const outcome = (
  status: WorktreeCleanupOutcome["status"],
  message: string | null = null,
): WorktreeCleanupOutcome => ({ status, message });

/**
 * Whether the sweep should remove a session's worktree now: an agent session that owns a
 * worktree it is not using. A PR protects its branch independently of the working directory.
 */
export function cleanupDue(session: Session, now: Date, settings: Settings["worktrees"]): boolean {
  if (session.role !== "agent" || !session.projectId) return false;
  if (!session.worktreePath || session.worktreeRemovedAt) return false;
  if (IN_USE.has(session.status) || session.workspace?.pinned) return false;
  // A failing removal is retried only at its scheduled times, and never after the user
  // cancelled it or the worktree was deliberately kept (#128); a manual retry
  // (archive/storage) resets this state. Transient failures keep retrying with backoff.
  const failing = session.workspace?.cleanup;
  if (failing?.cancelled || failing?.kept || failing?.permanent) return false;
  if (failing?.nextRetryAt && now.getTime() < Date.parse(failing.nextRetryAt)) return false;
  if (session.archivedAt) return true;
  // An open or draft PR keeps its worktree: the work isn't finished, and the branch still
  // needs the checkout for review fixes. Archiving the session is the explicit override.
  if (session.pr?.state === "open" || session.pr?.state === "draft") return false;
  if (!settings.cleanup || session.status === "failed" || session.status === "interrupted")
    return false;
  const wait =
    session.pr?.state === "merged" ? settings.mergedMinutes * 60000 : settings.afterDays * DAY_MS;
  return now.getTime() - Date.parse(session.updatedAt) >= wait;
}

/**
 * Sessions over the retained-workspace cap (`Settings.worktrees.maxRetained`), worst first:
 * what a sweep may release to get back under it. One session per local worktree folder,
 * counting every folder still on disk (a folder several sessions share counts once; a
 * sandbox's clone has its own backend cap). Archived and finished work goes before sessions
 * still open, then the least recently used. Never one in use, pinned or protected. Unsaved
 * work isn't judged here: the runner's inspection keeps a worktree with changes (or unknown
 * ignored files), and the sweep moves on to the next one.
 */
export function overRetainedCap(
  sessions: readonly Session[],
  cap: number,
  protectedBy: (s: Session) => string | null,
): Session[] {
  const byFolder = new Map<string, Session>();
  for (const s of sessions) {
    if (!s.worktreePath || s.worktreeRemovedAt) continue;
    if (s.workspace?.backend && s.workspace.backend !== "local") continue;
    if (s.workspace?.owner && s.workspace.owner !== s.id) continue;
    const key = folderKey(s.worktreePath);
    const other = byFolder.get(key);
    if (!other || retentionRank(s) < retentionRank(other)) byFolder.set(key, s);
  }
  const all = [...byFolder.values()].sort(
    (a, b) =>
      retentionRank(a) - retentionRank(b) ||
      a.updatedAt.localeCompare(b.updatedAt) ||
      a.createdAt.localeCompare(b.createdAt),
  );
  const excess = all.length - cap;
  if (excess <= 0) return [];
  return all
    .filter(
      (s) =>
        !IN_USE.has(s.status) && !s.workspace?.pinned && !s.workspace?.releasing && !protectedBy(s),
    )
    .slice(0, excess);
}

/** Archived first (0), then finished sessions (1), then ones still open (2). */
function retentionRank(s: Session): number {
  if (s.archivedAt) return 0;
  return ["completed", "stopped", "failed", "interrupted"].includes(s.status) ? 1 : 2;
}

/**
 * Reserve, inspect and journal a release before asking the runner to remove the checkout.
 */
export class WorktreeCleanup {
  private timer: NodeJS.Timeout | undefined;
  private unsubscribe: (() => void) | undefined;
  private sweeping = false;
  /** Archived sessions whose user chose to discard uncommitted changes, until removed. */
  private readonly forced = new Set<string>();
  /** Worktrees kept for unsaved work this process already inspected: not inspected again each sweep. */
  private readonly keptChanges = new Set<string>();
  /** In-flight removal runs by session: cancelling one stops its backoff retries (#128). */
  private readonly removalAbort = new Map<string, AbortController>();

  readonly storage: StorageService;
  constructor(readonly deps: WorktreeCleanupDeps) {
    this.storage = new StorageService(this, deps.meter ?? new StorageMeter(deps.home ?? "."));
  }

  /**
   * Stopped conversations may share the restore point. Live users veto release.
   */
  protectedBy(session: Session) {
    const users = session.worktreePath ? this.deps.repo.inFolder(session.worktreePath) : [session];
    for (const other of users) {
      if (other.workspace?.pinned) return "Pinned by a session";
      if (
        IN_USE.has(other.status) ||
        this.deps.hasLease?.(other.id) ||
        this.deps.hasPendingWork?.(other.id)
      )
        return "Active work, checks or messages";
      if (
        other.id !== session.id &&
        !other.archivedAt &&
        !other.worktreeRemovedAt &&
        (!["stopped", "completed", "failed"].includes(other.status) || other.worktreePath)
      )
        return "Another session is working in this worktree, so it was kept";
    }
    return null;
  }

  start(): void {
    this.unsubscribe = this.deps.store.subscribe((events) => {
      setImmediate(() => this.onEvents(events));
    });
    const interval = this.deps.intervalMs ?? 5 * 60_000;
    const first = setTimeout(() => {
      void this.sweep();
      this.timer = setInterval(() => void this.sweep(), interval);
      this.timer.unref?.();
    }, this.deps.initialDelayMs ?? 60_000);
    first.unref?.();
    this.timer = first;
  }

  stop(): void {
    this.unsubscribe?.();
    clearTimeout(this.timer);
    clearInterval(this.timer);
  }

  /** Finished factory work should immediately stop consuming compute. No implicit
   * wake or approval of dirty work, even when automatic clean backups are on. */
  async archiveFactory(id: string) {
    const { repo, settings } = this.deps;
    const before = repo.get(id);
    if (!isFactorySession(before) || repo.moving(id)) return;
    if (before.workspace?.backend !== "upstash-box") return this.archive(id);
    if (this.protectedBy(before)) return;
    const result = await this.archive(id);
    const s = repo.get(id);
    if (
      !s.archivedAt ||
      s.workspace?.backend !== "upstash-box" ||
      s.workspace.paused ||
      s.worktreeRemovedAt ||
      !s.runnerId ||
      this.protectedBy(s)
    )
      return result;
    const returning = this.deps.sandboxes?.recordFor?.(s)?.pool?.purpose === "factory";
    if ((returning || settings().worktrees.factoryBoxBackups) && settings().worktrees.cleanup) {
      const saved = await this.storage.act(
        { action: returning ? "return-box" : "backup-box", sessionId: id },
        true,
      );
      if (saved.ok) return saved;
      this.deps.log?.(`Factory Box retained. ${saved.message}`);
    }
    if (!repo.get(id).archivedAt || this.protectedBy(repo.get(id))) return result;
    return this.storage.act({ action: "pause", sessionId: id });
  }

  /**
   * Stop the session if needed, hide it from the sidebar and remove its worktree. Uncommitted
   * and ignored tool-state files are saved to a recovery point first; a runner that can't save
   * them keeps the worktree unless `force`. Calling it again on an archived session retries a
   * failed removal; a forced archive that failed is finished by the sweep.
   */
  async archive(id: string, opts: { force?: boolean } = {}): Promise<ArchiveSessionResponse> {
    const current = this.deps.repo.get(id);
    if (this.deps.repo.moving(id) || current.workspace?.releasing)
      throw badRequest("Workspace busy", "workspace_busy");
    if (current.role !== "agent") {
      throw badRequest("Only agent sessions can be archived", "not_archivable");
    }
    // Stop first, in every status that can host a runner process — including the finished
    // ones (failed, completed, interrupted), whose background commands can still be running
    // when their last turn ended (#86 review). `stop` itself skips the runner for sessions
    // that never started, and keeps a finished session's status. Removal is decoupled from
    // stopping the provider session (#128): a wedged start whose stop times out must not
    // block taking the worktree away. The removal below asks the runner itself (busy check,
    // session stops, in-use refusal) before deleting anything.
    if (
      IN_USE.has(current.status) ||
      current.status === "idle" ||
      current.status === "failed" ||
      current.status === "completed" ||
      current.status === "interrupted"
    ) {
      try {
        await this.deps.stopSession(id);
      } catch (error) {
        this.deps.log?.(
          `worktree cleanup: could not stop ${id} before archiving, removing anyway: ${errorMessage(error)}`,
        );
      }
    }
    this.deps.repo.update(id, (s) => {
      if (s.archivedAt) return s;
      // Archiving stops a live goal (#85): hidden work must not resume verifying (and
      // spending) when the session is shown again.
      const goal =
        s.goal &&
        (s.goal.state === "active" || s.goal.state === "paused" || s.goal.state === "verifying")
          ? withGoalState(s.goal, "stopped")
          : s.goal;
      return { ...s, archivedAt: this.now().toISOString(), ...(goal !== s.goal ? { goal } : {}) };
    });
    // An explicit archive is the manual retry: it resets the bounded automatic-retry state
    // (attempts, nextRetryAt, cancel) so this run starts a fresh, bounded sequence (#128).
    if (this.deps.repo.get(id).workspace?.cleanup) this.clearCleanupState(id);
    const force = opts.force === true;
    if (force) {
      this.forced.add(id);
      this.keptChanges.delete(id);
    }
    // A session in a container has a clone there instead of a worktree: the container goes,
    // unless the clone holds work that exists nowhere else.
    if (this.deps.repo.get(id).workspace?.pinned)
      return { session: this.deps.repo.get(id), worktree: outcome("failed", "Workspace pinned") };
    const archived = this.deps.repo.get(id);
    if (
      !force &&
      this.deps.settings().worktrees.cleanup &&
      archived.branch &&
      !archived.workspace?.paused &&
      this.deps.sandboxes?.recordFor?.(archived)?.pool?.purpose === "personal"
    ) {
      const saved = await this.storage.act({ action: "return-box", sessionId: id }, true);
      return {
        session: this.deps.repo.get(id),
        worktree: outcome(saved.ok ? "removed" : "failed", saved.message),
      };
    }
    const sandbox = await this.deps.sandboxes?.release(this.deps.repo.get(id), { force });
    if (sandbox?.status === "removed") {
      this.clearFailure(id);
      this.deps.repo.workspaceUpdate([id], (s) => ({ ...s, workspace: undefined }));
    }
    const worktree = sandbox ?? (await this.removeWorktree(id, { force, manual: true }));
    return { session: this.deps.repo.get(id), worktree };
  }

  /**
   * Show an archived session again. Its worktree comes back with the next message. An archived
   * PM or orchestrator conversation stays archived: a newer session holds the role (§8.1).
   */
  unarchive(id: string): Session {
    const current = this.deps.repo.get(id);
    if (isArchivedRoleSession(current)) throw archivedRoleRefusal(current);
    this.forced.delete(id);
    this.keptChanges.delete(id);
    const session = this.deps.repo.update(id, (s) =>
      s.archivedAt ? { ...s, archivedAt: null } : s,
    );
    // Bringing the session back ends any failing-removal sequence for its worktree (#128).
    if (session.workspace?.cleanup) this.clearCleanupState(id);
    return this.deps.repo.get(id);
  }

  /**
   * Cancel automatic retries of a failing worktree removal (#128): abort a run waiting in
   * backoff, persist the cancel so no sweep retries it, and say so on its inbox item. A
   * manual retry (archive again / Retry now) clears the cancel and tries at once.
   */
  cancelRemoval(id: string): Session {
    this.removalAbort.get(id)?.abort();
    const before = this.deps.repo.get(id);
    const attempts = before.workspace?.cleanup?.attempts ?? 0;
    const lastError = before.workspace?.cleanup?.lastError;
    const permanent = before.workspace?.cleanup?.permanent;
    const blocker = before.workspace?.cleanup?.blocker;
    const firstFailedAt = before.workspace?.cleanup?.firstFailedAt;
    this.writeQuietly(`cancel removal retries for ${id}`, () =>
      this.deps.repo.workspaceUpdate([id], (s) => ({
        ...s,
        workspace: {
          ...s.workspace,
          cleanup: {
            attempts,
            ...(firstFailedAt ? { firstFailedAt } : {}),
            ...(lastError ? { lastError } : {}),
            ...(permanent ? { permanent } : {}),
            ...(blocker ? { blocker } : {}),
            cancelled: true,
          },
        },
      })),
    );
    const existing = this.deps.inbox?.find(cleanupInboxId(id));
    if (existing?.status === "open") {
      this.putCleanupItem(this.deps.repo.get(id), {
        title: `Couldn't remove the worktree: ${before.title ?? before.purpose}`,
        body: [
          lastError ?? "The worktree could not be removed.",
          "",
          "Automatic removal retries cancelled: CodeDen will not try again on its own. Use Retry now to try again immediately.",
        ].join("\n"),
        notify: "failure",
        attempts: attempts > 0 ? attempts : undefined,
      });
    }
    return this.deps.repo.get(id);
  }

  /** Drop the retry state (manual retry, unarchive, or a removal that is gone). */
  private clearCleanupState(id: string): void {
    this.writeQuietly(`clear removal state for ${id}`, () =>
      this.deps.repo.workspaceUpdate([id], (s) => ({
        ...s,
        workspace: s.workspace?.cleanup ? { ...s.workspace, cleanup: undefined } : s.workspace,
      })),
    );
  }

  /**
   * Whether a session stops *this* removal (unlike `protectedBy`, which also governs storage
   * release): the session being removed may be pre-running (`created`/`queued`/`starting`) —
   * its start wedged or timed out — without blocking (#128). A turn actually running or
   * waiting on the user still blocks, as does any other live session in the folder; the
   * runner re-checks running sessions, terminals and processes before deleting (#114 queues
   * gate `session.start` only, never `workspace.remove`).
   */
  private removalBlocker(session: Session): string | null {
    const users = session.worktreePath ? this.deps.repo.inFolder(session.worktreePath) : [session];
    for (const other of users) {
      if (other.workspace?.pinned) return "Pinned by a session";
      const running =
        other.id === session.id
          ? other.status === "running" || other.status === "waiting"
          : IN_USE.has(other.status);
      if (running || this.deps.hasLease?.(other.id) || this.deps.hasPendingWork?.(other.id))
        return "Active work, checks or messages";
      if (
        other.id !== session.id &&
        !other.archivedAt &&
        !other.worktreeRemovedAt &&
        (!["stopped", "completed", "failed"].includes(other.status) || other.worktreePath)
      )
        return "Another session is working in this worktree, so it was kept";
    }
    return null;
  }

  /**
   * Remove a session's worktree through the runner. Refuses while the session (or another live
   * session in the same folder) is in use, and keeps a worktree with uncommitted changes unless
   * `force`. A removal that fails on a file in use is tried again after a short backoff
   * (`retryDelaysMs`), and only a failure that outlasts it is reported (`cleanup_failed`). The
   * runner also cleans up a folder an earlier removal left half-deleted.
   *
   * Transient failures (#128, #637) persist their attempt count, when the failure sequence
   * started and the next due time (`workspace.cleanup`), and the sweep honours both while
   * retrying with capped backoff for as long as it takes; the inbox is only told after the
   * long threshold (or at once for a permanent refusal or a cancelled/kept worktree). `manual`
   * (archive again, storage release) bypasses that state, resets it, and tries immediately.
   */
  async removeWorktree(
    id: string,
    opts: { force: boolean; manual?: boolean },
  ): Promise<WorktreeCleanupOutcome> {
    const session = this.deps.repo.get(id);
    if (!session.worktreePath || session.worktreeRemovedAt) return outcome("none");
    if (!opts.manual) {
      const failing = session.workspace?.cleanup;
      if (failing?.cancelled)
        return outcome("failed", failing.lastError ?? "Removal cancelled by the user");
      if (failing?.kept) return outcome("failed", failing.kept);
      if (failing?.permanent)
        return outcome("failed", failing.lastError ?? "Worktree removal failed");
      if (failing?.nextRetryAt && this.now().getTime() < Date.parse(failing.nextRetryAt))
        return outcome("failed", failing.lastError ?? "Worktree removal failed");
    }
    const users = this.deps.repo.inFolder(session.worktreePath).map((s) => s.id);
    if (users.some((s) => this.deps.repo.moving(s))) return outcome("failed", "Workspace is busy");
    return this.deps.repo.exclusive(users, async () => {
      const attempt = await this.removeReserved(id, opts);
      if (attempt.status === "removed") this.keptChanges.delete(id);
      else if (attempt.status === "kept_changes") {
        this.keptChanges.add(id);
        // An explicit keep, not a failure: say why and stop re-inspecting it every sweep.
        const reason = attempt.message ?? "The worktree was kept";
        this.recordKeep(id, reason, "uncommitted_changes");
        this.reportKeptChanges(id, reason);
      }
      // A removed workspace keeps the notes it was released with (a drifted branch's reason,
      // a failed cleanup) in the history, not just a bare "released".
      const result =
        attempt.status === "removed" ? (attempt.message ?? "Workspace released") : attempt.message;
      const history = this.deps.repo.get(id).workspace?.attempts ?? [];
      if (result && history[0]?.result !== result)
        this.writeQuietly(`record removal outcome for ${id}`, () =>
          this.deps.repo.workspaceUpdate([id], (s) => ({
            ...s,
            workspace: {
              ...s.workspace,
              attempts: [
                { result, at: this.now().toISOString() },
                ...(s.workspace?.attempts ?? []).slice(0, 9),
              ],
            },
          })),
        );
      return attempt;
    });
  }

  private async removeReserved(id: string, opts: { force: boolean; manual?: boolean }) {
    const delays = this.deps.retryDelaysMs ?? RETRY_DELAYS_MS;
    const controller = new AbortController();
    this.removalAbort.set(id, controller);
    try {
      const before = opts.manual ? undefined : this.deps.repo.get(id).workspace?.cleanup;
      for (let attempt = 0; ; attempt++) {
        const result = await this.tryRemove(id, opts, controller.signal);
        if (!result.failure) return result.outcome;
        if (controller.signal.aborted) return outcome("failed", "Removal cancelled");
        const { session, error } = result.failure;
        const delay = delays[attempt];
        if (delay !== undefined && TRANSIENT.has(runnerErrorCode(error) ?? "")) {
          if (await this.sleep(delay, controller.signal))
            return outcome("failed", "Removal cancelled");
          continue;
        }
        const message = errorMessage(error);
        this.deps.log?.(`worktree cleanup: could not remove ${session.worktreePath}: ${message}`);
        // A deterministic refusal (a moved branch with unpushed work, a lock, hidden git
        // state) spends one run: the same retry would fail the same way forever. Transient
        // failures (busy or in-use worktrees, timeouts) keep retrying with capped backoff.
        const permanent = PERMANENT.has(runnerErrorCode(error) ?? "");
        const blocker = blockerOf(error);
        const ranOut = blocker === "timeout";
        const attempts = (before?.attempts ?? 0) + (ranOut ? 0 : 1);
        const timeouts = (before?.timeouts ?? 0) + (ranOut ? 1 : 0);
        const now = this.now();
        const wait = ranOut
          ? this.retryDelay(timeouts, TIMEOUT_RETRY_CAP_MS)
          : this.retryDelay(attempts, SWEEP_RETRY_CAP_MS);
        const nextRetryAt = permanent ? undefined : new Date(now.getTime() + wait).toISOString();
        const firstFailedAt = before?.firstFailedAt ?? now.toISOString();
        this.writeQuietly(`record failed removal for ${id}`, () =>
          this.deps.repo.workspaceUpdate([id], (s) => ({
            ...s,
            workspace: {
              ...s.workspace,
              cleanup: {
                attempts,
                ...(timeouts > 0 ? { timeouts } : {}),
                firstFailedAt,
                ...(nextRetryAt ? { nextRetryAt } : {}),
                lastError: message,
                ...(permanent ? { permanent: true } : {}),
                ...(blocker ? { blocker } : {}),
              },
            },
          })),
        );
        // Quiet while a transient failure is still young: retrying with backoff is not
        // something a person has to see. A permanent refusal, a manual retry's result, or a
        // failure that has outlived the long threshold is worth an inbox item.
        const notify =
          permanent ||
          opts.manual === true ||
          now.getTime() - Date.parse(firstFailedAt) >= CLEANUP_NOTIFY_AFTER_MS;
        if (notify)
          this.reportFailure(session, message, {
            attempts,
            ...(ranOut ? { timeouts } : {}),
            nextRetryAt,
            permanent,
            manual: opts.manual,
            blocker,
          });
        return result.outcome;
      }
    } finally {
      if (this.removalAbort.get(id) === controller) this.removalAbort.delete(id);
    }
  }

  /** One attempt at `removeWorktree`; a runner error comes back as `failure`, unreported. */
  private async tryRemove(
    id: string,
    opts: { force: boolean },
    signal?: AbortSignal,
  ): Promise<{
    outcome: WorktreeCleanupOutcome;
    failure?: { session: Session; error: unknown };
  }> {
    const done = (o: WorktreeCleanupOutcome) => ({ outcome: o });
    const session = this.deps.repo.get(id);
    if (!session.worktreePath || session.worktreeRemovedAt) return done(outcome("none"));
    if (!session.projectId) {
      const message = "The session has no project, so its worktree was not removed";
      this.recordKeep(id, message);
      return done(outcome("failed", message));
    }
    // A turn running or waiting on the user still blocks; a pre-running session whose start
    // wedged (`created`/`queued`/`starting`) does not — removal stops it on the runner and
    // the runner refuses while anything actually runs in the folder (#128).
    if (session.status === "running" || session.status === "waiting") {
      const message = "The session is still working; stop it first";
      return {
        outcome: outcome("failed", message),
        failure: { session, error: new Error(message) },
      };
    }
    const blockedBy = this.removalBlocker(session);
    if (blockedBy) {
      // A pin or another session owns the folder: keep it and stop retrying until a manual
      // archive (or the owner's own removal) takes it.
      this.recordKeep(id, blockedBy);
      return done(outcome("failed", blockedBy));
    }
    let repoPath: string;
    try {
      repoPath = this.deps.projects.get(session.projectId).path;
    } catch {
      const message = "The project is gone, so its worktree was not removed";
      this.recordKeep(id, message);
      return done(outcome("failed", message));
    }
    // The worktree lives with the runner that made it: the session's own.
    const runner = runnerForSession(this.deps, id);
    if (!runner.isConnected()) {
      const name = runner.describe?.() ?? "The runner";
      const message = `${name} is not connected, so the worktree was not removed`;
      return {
        outcome: outcome("failed", message),
        failure: { session, error: new Error(message) },
      };
    }
    let discarded = false;
    let releaseReason: string | undefined;
    let teardown: RunnerCommandResult<"workspace.remove">["teardown"];
    const { repo } = this.deps;
    const occupants = repo
      .inFolder(session.worktreePath)
      .filter(
        (s) =>
          s.id === id ||
          (!s.worktreePath && s.role === "agent" && s.projectId === session.projectId),
      );
    const users = occupants.map((s) => s.id);
    try {
      const path = session.worktreePath;
      // Release anyway (force) goes on: the runner closes the worktree's terminals and ends
      // what runs in it before deleting. A plain removal waits for them to close instead.
      if (
        !opts.force &&
        (
          await runner.request({ name: "workspace.busy", path, sessionIds: users }, undefined, {
            signal,
          })
        ).busy
      ) {
        // Transient: the terminal or browser can close, and a later run finds it free.
        const message =
          "A terminal or browser is open in the worktree. Close it, or use Release anyway";
        return {
          outcome: outcome("failed", message),
          failure: {
            session,
            error: Object.assign(new Error(message), { code: "worktree_in_use" }),
          },
        };
      }
      // Every removal saves first: uncommitted changes and ignored tool-state files go into
      // a recovery point, so a dirty checkout is released automatically instead of kept for a
      // person (#637). Release anyway (force) also unlocks and closes what holds it; the
      // branch is never deleted, and even a detached head stays recoverable.
      const release = opts.force;
      const check = await runner.request(
        {
          name: "workspace.inspect",
          sessionId: id,
          repoPath,
          path,
          branch: session.branch,
          users,
          reserve: "save",
          ...(release ? { release: true } : {}),
        },
        REMOVE_TIMEOUT_MS,
        { signal },
      );
      if (check.blocker) {
        // The runner refused (a moved branch with unpushed work, hidden git state, a locked
        // or redirected checkout, a runner too old to save ignored tool state...): a visible
        // failure that stops automatic retries until the owner acts.
        return {
          outcome: outcome("failed", check.blocker),
          failure: {
            session,
            error: Object.assign(new Error(check.blocker), {
              code: "workspace_protected",
              ...(check.blockerCode ? { blockerCode: check.blockerCode } : {}),
              changes: check.trackedChanges ?? check.changes,
            }),
          },
        };
      }
      // Changes the runner could not save into a recovery point are the only ones kept.
      if (!opts.force && !check.recovery && check.changes)
        return done(
          outcome("kept_changes", "The worktree has uncommitted changes, so it was kept"),
        );
      if (
        this.removalBlocker(repo.get(id)) ||
        repo.inFolder(path).some((s) => !users.includes(s.id))
      ) {
        const message = "Workspace in use";
        return {
          outcome: outcome("failed", message),
          failure: { session, error: new Error(message) },
        };
      }
      repo.workspaceUpdate(users, (s) => ({
        ...s,
        workspace: {
          ...s.workspace,
          owner: id,
          releasing: true,
          recovery: mergeRecovery(s.workspace?.recovery, check.recovery),
        },
      }));
      for (const sessionId of users)
        await runner.request({ name: "session.stop", sessionId }, 15000).catch(() => undefined);
      if (this.removalBlocker(repo.get(id))) throw new Error("Session became active");
      const result = await runner.request(
        {
          name: "workspace.remove",
          repoPath,
          path,
          force: opts.force,
          expected: check.recovery,
          users,
          ...(release ? { release: true } : {}),
        },
        REMOVE_TIMEOUT_MS,
        { signal },
      );
      discarded = result.discardedChanges === true;
      releaseReason = check.releaseReason;
      teardown = result.teardown;
    } catch (error) {
      if (repo.get(id).workspace?.releasing) await this.reconcile(repo.get(id));
      const message = errorMessage(error);
      if (runnerErrorCode(error) === "worktree_dirty" || /modified or untracked/.test(message)) {
        return done(
          outcome("kept_changes", "The worktree has uncommitted changes, so it was kept"),
        );
      }
      return { outcome: outcome("failed", message), failure: { session, error } };
    }
    const removedAt = this.now().toISOString();
    repo.workspaceUpdate(users, (s) => ({
      ...s,
      worktreeRemovedAt: removedAt,
      workspace: {
        ...s.workspace,
        releasing: false,
        cleanup: undefined,
        // A message queued while the removal ran (the guard checked just before it):
        // record why the worktree is gone, so its delivery recreates it.
        ...(this.deps.hasPendingWork?.(s.id)
          ? {
              removedReason: {
                at: removedAt,
                reason: "Its worktree was removed while a message was queued for it.",
              },
            }
          : {}),
      },
    }));
    this.storage.meter.invalidate(session.worktreePath);
    this.storage.invalidateReport();
    this.forced.delete(id);
    this.clearFailure(id);
    this.deps.log?.(`worktree cleanup: removed ${session.worktreePath}`);
    const failed = (teardown ?? []).filter((step) => !step.ok);
    const notes = [
      discarded ? "Its uncommitted changes were discarded" : null,
      releaseReason ? `Released: ${releaseReason}` : null,
      failed.length > 0
        ? `Cleanup failed: ${failed
            .map(
              (step) =>
                `\`${step.command}\`${step.exitCode === null ? " was killed" : ` exited ${step.exitCode}`}`,
            )
            .join(", ")}`
        : null,
    ].filter((note): note is string => note !== null);
    return done(outcome("removed", notes.length > 0 ? notes.join(". ") : null));
  }

  /** The jittered wait before the next automatic run, after `attempts` failed runs (#175). */
  private retryDelay(attempts: number, capMs: number): number {
    const schedule = this.deps.sweepRetryDelaysMs;
    const base = Math.min(
      capMs,
      schedule?.[attempts - 1] ??
        schedule?.at(-1) ??
        (this.deps.sweepRetryBaseMs ?? SWEEP_RETRY_BASE_MS) * 2 ** Math.min(attempts - 1, 30),
    );
    const random = this.deps.random?.() ?? Math.random();
    return Math.max(0, Math.round(base * (1 + SWEEP_RETRY_JITTER * (2 * random - 1))));
  }

  /**
   * Push an automatic removal out while its runner is saturated with starts (#114): no
   * attempt is spent, the state keeps its count, and the next-retry time stays honest.
   */
  private deferSaturated(id: string): void {
    const now = this.now();
    const cleanup = this.deps.repo.get(id).workspace?.cleanup;
    if (cleanup?.cancelled || cleanup?.permanent) return;
    if (cleanup?.nextRetryAt && Date.parse(cleanup.nextRetryAt) > now.getTime()) return;
    const nextRetryAt = new Date(
      now.getTime() + (this.deps.saturationDeferMs ?? SATURATION_DEFER_MS),
    ).toISOString();
    this.deps.log?.(`worktree cleanup: runner busy, deferred ${id}`);
    this.writeQuietly(`defer the removal of ${id}`, () =>
      this.deps.repo.workspaceUpdate([id], (s) => ({
        ...s,
        workspace: {
          ...s.workspace,
          cleanup: { attempts: 0, ...s.workspace?.cleanup, nextRetryAt },
        },
      })),
    );
  }

  /** Wait before a retry; resolves `true` when cancelled during the wait (#128). */
  private sleep(ms: number, signal?: AbortSignal): Promise<boolean> {
    if (!signal) {
      if (this.deps.sleep) return this.deps.sleep(ms).then(() => false);
      return new Promise((resolve) => setTimeout(() => resolve(false), ms).unref?.());
    }
    if (signal.aborted) return Promise.resolve(true);
    const aborted = new Promise<boolean>((resolve) =>
      signal.addEventListener("abort", () => resolve(true), { once: true }),
    );
    const waited = (
      this.deps.sleep ? this.deps.sleep(ms) : new Promise<void>((r) => setTimeout(r, ms).unref?.())
    ).then(() => false as const);
    return Promise.race([waited, aborted]);
  }

  /**
   * A bookkeeping write (retry state, inbox item, outcome history): retry it while the
   * database is busy — the store already does this per append (#16/#57/#69), this covers
   * writes the outcome must not be masked by — and log instead of throwing past the last
   * retry, so a busy database never fails a removal the runner already settled.
   */
  private writeQuietly(label: string, write: () => void): void {
    try {
      retryOnDatabaseBusy(write, this.deps.dbBusyDelaysMs ?? CLEANUP_DB_BUSY_DELAYS_MS);
    } catch (error) {
      this.deps.log?.(`worktree cleanup: could not ${label}: ${errorMessage(error)}`);
    }
  }

  /**
   * Record an explicit keep reason: the worktree is left on purpose (uncommitted changes, a pin
   * or another session using it), so no sweep retries it. A manual archive or storage release
   * clears it and tries again.
   */
  private recordKeep(id: string, reason: string, blocker?: WorktreeRemovalBlocker): void {
    const current = this.deps.repo.get(id);
    if (
      current.workspace?.cleanup?.kept === reason &&
      current.workspace?.cleanup?.blocker === blocker
    )
      return;
    this.writeQuietly(`record the kept worktree for ${id}`, () =>
      this.deps.repo.workspaceUpdate([id], (s) => ({
        ...s,
        workspace: {
          ...s.workspace,
          cleanup: {
            attempts: s.workspace?.cleanup?.attempts ?? 0,
            kept: reason,
            lastError: reason,
            ...(blocker ? { blocker } : {}),
          },
        },
      })),
    );
  }

  /** A worktree kept for its changes: the item offers Save & release (or keep it as it is). */
  private reportKeptChanges(id: string, message: string): void {
    const session = this.deps.repo.get(id);
    this.putCleanupItem(session, {
      title: `Worktree kept: ${session.title ?? session.purpose}`,
      body: `${message}\n\n${BLOCKER_ACTION.uncommitted_changes}`,
      notify: "needs_you",
    });
  }

  /** Resolve a crash between recording the intent and acknowledging the rename. */
  private async reconcile(s: Session) {
    const { repo } = this.deps;
    if (!s.worktreePath || !s.workspace?.releasing) return;
    // Only the home runner shares this disk. A remote runner's checkout is on its own machine,
    // so a local lstat would call a live worktree "missing" and mark it removed without the
    // runner's confirmation; clearing the intent lets the next bounded removal ask it.
    const missing =
      !isRemoteRunner(runnerForSession(this.deps, s.id)) &&
      (await lstat(s.worktreePath).then(
        () => false,
        (e: NodeJS.ErrnoException) => {
          if (e.code === "ENOENT") return true;
          throw e;
        },
      ));
    const ids = repo
      .inFolder(s.worktreePath)
      .filter((o) => o.workspace?.owner === s.id && o.workspace.releasing)
      .map((o) => o.id);
    if (ids.length)
      repo.workspaceUpdate(ids, (o) => ({
        ...o,
        ...(missing ? { worktreeRemovedAt: this.now().toISOString() } : {}),
        workspace: { ...o.workspace, releasing: false },
      }));
  }
  /**
   * Stop archived sessions that still hold a live MCP token. Archiving stops a session, and
   * messaging one brings it back first, so such a session was archived without being stopped
   * (versions before the fix for #760 left failed ones running): its agent may still run.
   */
  private async stopArchivedLeftovers(): Promise<void> {
    for (const id of this.deps.liveTokenSessions?.() ?? []) {
      const s = this.deps.repo.find(id)?.session;
      if (!s?.archivedAt || IN_USE.has(s.status)) continue;
      try {
        await this.deps.stopSession(id);
      } catch (error) {
        this.deps.log?.(`Stopping archived session ${id}: ${errorMessage(error)}`);
      }
    }
  }

  async sweep(): Promise<string[]> {
    if (this.sweeping) return [];
    this.sweeping = true;
    const removed: string[] = [];
    try {
      const now = this.now();
      const settings = this.deps.settings().worktrees;
      for (const s of this.deps.repo.workspaceSessions()) {
        if ((s.workspace?.owner && s.workspace.owner !== s.id) || this.deps.repo.moving(s.id))
          continue;
        try {
          if (s.workspace?.releasing && s.workspace.backend === "upstash-box") {
            await this.deps.sandboxes?.transfer?.reconcile(this.deps.repo, s);
            continue;
          }
          if (s.workspace?.releasing) await this.reconcile(s);
          if (
            settings.retireBranches &&
            s.workspace?.generated &&
            !s.workspace.retired &&
            s.worktreeRemovedAt &&
            s.pr?.state === "merged" &&
            now.getTime() - Date.parse(s.worktreeRemovedAt) > settings.branchDays * DAY_MS
          )
            await this.storage.act({ sessionId: s.id, action: "retire" });
          if (
            s.workspace?.backend &&
            s.workspace.backend !== "local" &&
            !s.workspace.paused &&
            !s.workspace.dormant &&
            !s.worktreeRemovedAt &&
            !this.protectedBy(s) &&
            now.getTime() - Date.parse(s.updatedAt) >= settings.idleMinutes * 60000
          )
            await this.storage.act({ sessionId: s.id, action: "pause" });
        } catch (error) {
          this.deps.log?.(`Storage check: ${errorMessage(error)}`);
        }
      }
      if (!this.deps.runner.isConnected()) return removed;
      await this.stopArchivedLeftovers();
      for (const session of this.deps.repo.withWorktrees()) {
        if (!cleanupDue(session, now, settings)) continue;
        if (this.deps.saturated?.(session.id)) {
          this.deferSaturated(session.id);
          continue;
        }
        const force = Boolean(session.archivedAt) && this.forced.has(session.id);
        const result = await this.removeWorktree(session.id, { force });
        if (result.status === "removed") removed.push(session.id);
      }
      // The due policy has no count: a home that keeps working can keep any number of
      // checkouts. `maxRetained` bounds local workspaces like retained runners, releasing the
      // worst first. A worktree kept for unsaved work is skipped until someone retries it.
      if (settings.cleanup) {
        const over = overRetainedCap(this.deps.repo.withWorktrees(), settings.maxRetained, (s) =>
          this.keptChanges.has(s.id)
            ? "Unsaved changes"
            : (s.workspace?.cleanup?.kept ?? this.protectedBy(s)),
        );
        for (const session of over) {
          if (this.deps.saturated?.(session.id)) {
            this.deferSaturated(session.id);
            continue;
          }
          const result = await this.removeWorktree(session.id, { force: false });
          if (result.status === "removed") removed.push(session.id);
        }
      }
      if (this.deps.home) await this.storage.meter.refresh();
    } catch (error) {
      this.deps.log?.(`worktree cleanup failed: ${errorMessage(error)}`);
    } finally {
      this.sweeping = false;
    }
    return removed;
  }

  /**
   * Clean up the worktrees, and the containers, of an archived project's sessions that are not
   * in use. A container kept because its clone holds work that exists nowhere else, or that
   * couldn't be checked, is listed in `kept` and in the inbox, one item per session.
   */
  async cleanProject(
    projectId: string,
  ): Promise<{ removed: string[]; kept: Array<{ sessionId: string; message: string | null }> }> {
    const removed: string[] = [];
    const kept: Array<{ sessionId: string; message: string | null }> = [];
    for (const session of this.deps.repo.agentsOf(projectId)) {
      if (IN_USE.has(session.status) || session.workspace?.pinned) continue;
      const sandbox = await this.deps.sandboxes?.release(session, { force: false });
      if (sandbox?.status === "removed") {
        removed.push(session.id);
        this.deps.repo.workspaceUpdate([session.id], (s) => ({ ...s, workspace: undefined }));
        this.clearFailure(session.id);
      } else if (sandbox && sandbox.status !== "none") {
        kept.push({ sessionId: session.id, message: sandbox.message });
        this.reportKeptContainer(session, sandbox);
      }
      if (sandbox || !session.worktreePath || session.worktreeRemovedAt) continue;
      const result = await this.removeWorktree(session.id, { force: false });
      if (result.status === "removed") removed.push(session.id);
    }
    return { removed, kept };
  }

  /**
   * "Clean up all finished worktrees" (Settings -> Storage & runners): one pass over every
   * worktree whose session is finished -- archived, or completed, stopped, failed or
   * interrupted -- and not in use, pinned or protected by another live session. Each gets its
   * own result; nothing is forced, so unsaved work is kept and reported, never discarded.
   */
  async cleanAll(): Promise<WorktreeCleanupEntry[]> {
    const results: WorktreeCleanupEntry[] = [];
    for (const session of this.deps.repo.withWorktrees()) {
      const title = session.title ?? session.purpose;
      const entry = (status: WorktreeCleanupEntry["status"], message: string | null) =>
        results.push({ sessionId: session.id, title, status, message });
      if (session.workspace?.backend && session.workspace.backend !== "local") {
        entry("skipped", "Runs in a sandbox: release it from its own row");
        continue;
      }
      if (session.workspace?.pinned) {
        entry("skipped", "Pinned by a session");
        continue;
      }
      const protectedBy = this.protectedBy(session);
      if (protectedBy) {
        entry("skipped", protectedBy);
        continue;
      }
      const finished =
        Boolean(session.archivedAt) ||
        ["completed", "stopped", "failed", "interrupted"].includes(session.status);
      if (!finished || IN_USE.has(session.status)) {
        entry("skipped", "Still open");
        continue;
      }
      if (this.deps.repo.moving(session.id)) {
        entry("skipped", "Workspace is busy");
        continue;
      }
      // The click is a manual retry: a failure that was parked as permanent gets one fresh
      // attempt with the current rules (a missing folder closes, a pushed branch releases).
      const outcome = await this.removeWorktree(session.id, { force: false, manual: true });
      entry(outcome.status, outcome.message);
    }
    return results;
  }

  /** A project archive kept a session's container: say why in the inbox (`cleanup_failed`). */
  private reportKeptContainer(session: Session, result: WorktreeCleanupOutcome): void {
    const unpushed = result.status === "kept_changes";
    this.putCleanupItem(session, {
      title: `Kept the container of ${session.title ?? session.purpose}`,
      body: `${result.message ?? "Its container couldn't be removed."}\n\n${
        unpushed
          ? "Push the branch from the session, then try again to remove the container. To delete this work instead, try again and choose Delete anyway."
          : "Try again once the container can be reached."
      }`,
      notify: unpushed ? "needs_you" : "failure",
    });
  }

  private onEvents(events: RawEventEnvelope[]): void {
    for (const e of events) {
      if (e.type !== "project.archived") continue;
      const projectId = (e.payload as { projectId?: unknown }).projectId;
      if (typeof projectId === "string") {
        void this.cleanProject(projectId).catch((error: unknown) =>
          this.deps.log?.(`worktree cleanup for project ${projectId}: ${errorMessage(error)}`),
        );
      }
    }
  }

  /**
   * Put a failed removal in the inbox (`cleanup_failed`) with its real state (#128, #637):
   * the error, how many attempts failed, and when (or whether) CodeDen tries again. Transient
   * failures only reach here after the long threshold. One item per session: updated as
   * attempts progress, reopened after an earlier one was resolved, and left alone once
   * dismissed — unless the failure came from a manual retry the user just asked for, which
   * reopens it so the new result is visible.
   */
  private reportFailure(
    session: Session,
    message: string,
    state: {
      attempts: number;
      /** Set when this run ran out of time: how many have. */
      timeouts?: number;
      nextRetryAt?: string;
      permanent?: boolean;
      manual?: boolean;
      blocker?: WorktreeRemovalBlocker;
    },
  ): void {
    const action = state.blocker ? BLOCKER_ACTION[state.blocker] : undefined;
    const runs = state.timeouts ?? state.attempts;
    const failed = state.timeouts
      ? `The computer was too busy to finish in time (${runs} timed-out attempt${runs === 1 ? "" : "s"}).`
      : `${runs} removal attempt${runs === 1 ? "" : "s"} failed.`;
    const schedule = state.permanent
      ? `Retrying won't clear this. ${action ?? "Fix what the message names (or move the files out), then Retry now. Release anyway deletes the worktree as it is, and Cancel stops automatic retries."}`
      : state.nextRetryAt
        ? `CodeDen will try again at ${state.nextRetryAt} unless you cancel it below.${action ? ` ${action}` : ""}`
        : `No automatic retry is scheduled.${action ? ` ${action}` : ""}`;
    this.putCleanupItem(
      session,
      {
        title: `Couldn't remove the worktree: ${session.title ?? session.purpose}`,
        body: `${message}\n\n${
          state.permanent
            ? schedule
            : `${failed} ${schedule}${
                action
                  ? ""
                  : " Use Retry now to try again immediately, or Cancel to stop automatic retries."
              }`
        }`,
        notify: "failure",
        attempts: runs,
        permanent: state.permanent,
      },
      { reopenDismissed: state.manual === true },
    );
  }

  /** Put or update a session's `cleanup_failed` item; one the user dismissed stays dismissed. */
  private putCleanupItem(
    session: Session,
    item: {
      title: string;
      body: string;
      notify: "failure" | "needs_you";
      attempts?: number;
      permanent?: boolean;
    },
    opts: { reopenDismissed?: boolean } = {},
  ): void {
    const inbox = this.deps.inbox;
    if (!inbox) return;
    const id = cleanupInboxId(session.id);
    const existing = inbox.find(id);
    const { title, body, notify, attempts, permanent } = item;
    if (
      (existing?.status === "dismissed" && !opts.reopenDismissed) ||
      (existing?.status === "open" &&
        existing.body === body &&
        (existing.attempts ?? 1) === (attempts ?? 1))
    ) {
      return;
    }
    const now = this.now().toISOString();
    const next: InboxItem = {
      id,
      kind: "cleanup_failed",
      status: "open",
      priority: "normal",
      notify,
      title,
      body,
      projectId: session.projectId,
      sessionId: session.id,
      threadId: session.rootThreadId,
      itemId: null,
      requestId: null,
      issue: session.issue,
      pr: session.pr,
      automationRunId: session.automationRunId,
      ...(attempts !== undefined ? { attempts } : {}),
      ...(permanent ? { permanent: true } : {}),
      createdAt: existing?.status === "open" ? existing.createdAt : now,
      updatedAt: now,
      resolvedAt: null,
      resolution: null,
    };
    this.writeQuietly(`record the cleanup failure for ${session.id}`, () => inbox.put(next));
  }

  /** The worktree is gone: resolve its open `cleanup_failed` item. */
  private clearFailure(sessionId: string): void {
    const item = this.deps.inbox?.find(cleanupInboxId(sessionId));
    if (item?.status === "open")
      this.writeQuietly(`resolve the cleanup failure for ${sessionId}`, () =>
        this.deps.inbox?.close(item, "resolved", { removed: true }),
      );
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }
}

/** The inbox item reporting that a session's worktree could not be removed. */
export function cleanupInboxId(sessionId: string): string {
  return `inbox:${sessionId}:worktree-cleanup`;
}

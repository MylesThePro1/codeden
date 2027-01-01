import { z } from "zod";
import { Id, Timestamp } from "./common";
import { RunnerBackendId } from "./runners";

const Sha = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);

/**
 * Folder of cached installs under a workspaces root. Like `.trash` it is CodeDen's own
 * bookkeeping, never a project slug: worktree management skips it.
 */
export const INSTALL_CACHE_DIR_NAME = ".install-cache";

/**
 * Reuse of an installed `node_modules` between worktrees of one project. The runner keys an
 * entry by the lockfile, package manifests, pnpm version and platform, copies it into a new
 * worktree (ReFS block clone, then hardlinks, then a plain copy) and validates it with an
 * offline frozen install before setup continues. Entries live under each workspaces root and
 * are bounded and evicted least-recently-used.
 */
export const InstallCacheConfig = z.object({
  enabled: z.boolean().default(true),
  /** Cached installs kept per workspaces root. */
  maxEntries: z.int().min(1).max(100).default(8),
  /** Total size of those installs per workspaces root, in GiB. */
  maxGiB: z.number().min(1).max(100000).default(20),
});
export type InstallCacheConfig = z.infer<typeof InstallCacheConfig>;
/** Exact recovery objects. Preserve both the index and working tree for explicit saves. */
export const RecoveryPoint = z.object({
  head: Sha,
  branch: z.string().min(1),
  /**
   * The branch actually checked out when the point was taken (null: detached). Absent means
   * `branch`. A checkout whose branch moved or detached is only released after its drift was
   * judged safe, and this keeps that release's final check honest; restore still uses `branch`.
   */
  checkedOut: z.string().nullable().optional(),
  tree: Sha.optional(),
  index: Sha.optional(),
});
export type RecoveryPoint = z.infer<typeof RecoveryPoint>;
/** A complete Git bundle in the private server home, verified against a fresh checkout. */
export const BoxBackup = z.object({
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  refs: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: z.number().int().positive(),
});
export type BoxBackup = z.infer<typeof BoxBackup>;
/** A local operator controls only the indicated current lease or a vacant slot. */
export const BoxAccountRequest = z
  .object({
    recordId: Id,
    sessionId: Id.nullable(),
    action: z.enum(["login", "cancel", "check", "logout", "disconnect"]),
  })
  .strict();
export type BoxAccountRequest = z.infer<typeof BoxAccountRequest>;
/** Ephemeral response only. Never put a challenge in a session, event or query cache. */
export const BoxAccountResult = z.discriminatedUnion("state", [
  z.object({ state: z.enum(["connected", "signed-out", "cancelled", "disconnected"]) }).strict(),
  z
    .object({
      state: z.literal("pending"),
      userCode: z.string().regex(/^[A-Z0-9-]{6,20}$/i),
      verificationUrl: z.literal("https://auth.openai.com/codex/device"),
      expiresAt: z.iso.datetime(),
    })
    .strict(),
]);
export type BoxAccountResult = z.infer<typeof BoxAccountResult>;
/** Non-secret summary from the latest verified account check. */
export const BoxAccount = z.object({
  recordId: Id,
  sessionId: Id.nullable(),
  projectId: Id.nullable(),
  provider: Id,
  purpose: z.enum(["personal", "factory", "dedicated"]),
  identity: z.enum(["subscription", "delegated", "unconfigured"]),
  status: z.enum(["connected", "signed-out", "pending", "unknown"]),
  checkedAt: z.iso.datetime().optional(),
  state: z.enum(["ready", "held", "leased", "offline", "paused", "missing", "outdated"]),
  lastSeenAt: z.string().nullable(),
});
export type BoxAccount = z.infer<typeof BoxAccount>;
/** Public fallback instructions only. */
const BoxLogin = z.object({ name: z.string().min(1), command: z.string().min(1) });
/**
 * The step a session's start is on, in order: waiting for a start slot, making the workspace,
 * running its setup, opening the agent. Waiting for a free start slot has no deadline.
 */
export const WorkspaceStartStep = z.enum(["waiting", "workspace", "setup", "opening"]);
export type WorkspaceStartStep = z.infer<typeof WorkspaceStartStep>;
/** What a start is doing now, so a long one shows its real step instead of a generic spinner. */
export const WorkspaceStarting = z.object({
  step: WorkspaceStartStep,
  /** More about the step: what it waits behind, the setup command. */
  detail: z.string().optional(),
  /** When this step began. A start that keeps a real step this long is stalled. */
  since: z.iso.datetime(),
  /** No progress for 10 minutes on a real step: the session says so and offers Retry. */
  stalled: z.boolean().optional(),
});
export type WorkspaceStarting = z.infer<typeof WorkspaceStarting>;
/**
 * Why a worktree removal failed, so the owner gets one safe action for it:
 * - `ignored_files`: only known build output is in the way; Release anyway deletes it.
 * - `uncommitted_changes`: tracked changes; Save & release keeps them in a recovery point.
 * - `unpushed_commits`: local commits not on origin; Push & release pushes the branch first.
 * - `in_use`: a terminal, browser or process holds it; close them and retry.
 * - `checkout`: nested, locked or unverified; repair and retry (a live lock needs a release).
 * - `missing`: only Git's record is left; prune it and keep the branch.
 * - `timeout`: the runner didn't answer in time; retry now or cancel.
 * - `git_state`: hidden Git state or submodules need inspection before anything else.
 */
export const WorktreeRemovalBlocker = z.enum([
  "ignored_files",
  "uncommitted_changes",
  "unpushed_commits",
  "in_use",
  "checkout",
  "missing",
  "timeout",
  "git_state",
]);
export type WorktreeRemovalBlocker = z.infer<typeof WorktreeRemovalBlocker>;
/** Durable ownership, release intent and recovery data on the session event. */
export const WorkspaceState = z.object({
  /** Timeout is per sign-in attempt, independent of runner age. */
  loginSince: z.iso.datetime().optional(),
  /** Durable intent before returning a verified clone to a pool. */
  returning: z.boolean().optional(),
  owner: Id.optional(),
  pinned: z.boolean().optional(),
  backend: RunnerBackendId.optional(),
  recovery: RecoveryPoint.optional(),
  backup: BoxBackup.optional(),
  releasing: z.boolean().optional(),
  generated: z.boolean().optional(),
  retired: z.boolean().optional(),
  paused: z.boolean().optional(),
  /** A remote role with no provisioned runner yet. */
  dormant: z.boolean().optional(),
  /** Recent changes in release outcome, including recurring blockers only once. */
  attempts: z.array(z.object({ at: z.string(), result: z.string() })).optional(),
  /**
   * Why the session's checkout is gone when that was not a removal it recorded: a delivery
   * found the worktree missing (deleted outside CodeDen, or a removal that crashed before it
   * was recorded) and marked it with `worktreeRemovedAt`. Cleared once it is recreated.
   */
  removedReason: z.object({ at: Timestamp, reason: z.string() }).optional(),
  /**
   * Automatic worktree-removal retries (#128, #637): how many removal runs have failed since
   * the last manual retry, when the first failure was (the inbox item waits for a long
   * threshold while transient failures keep retrying with backoff), when the next automatic
   * one is due, the last error, and whether the user cancelled automatic retries. `kept` is
   * an explicit keep reason (another session using the folder, unsaved changes a runner could
   * not save): the worktree is deliberately left and is not retried automatically. Absent when
   * no removal is failing; cleared on success and on a manual retry.
   */
  cleanup: z
    .object({
      attempts: z.int().nonnegative(),
      /** Runs that ran out of time on a busy machine: backed off, and not in `attempts`. */
      timeouts: z.int().nonnegative().optional(),
      /** When the current failure sequence started; absent from older state. */
      firstFailedAt: z.iso.datetime().optional(),
      nextRetryAt: z.iso.datetime().optional(),
      lastError: z.string().optional(),
      cancelled: z.boolean().optional(),
      kept: z.string().optional(),
      /** A retry can't clear this (a branch with unpushed work, unknown ignored files): act. */
      permanent: z.boolean().optional(),
      /** The failure class, for the one action the owner is offered. */
      blocker: WorktreeRemovalBlocker.optional(),
    })
    .optional(),
  /** Admission refused before a provider received the request. */
  waiting: z
    .object({
      retryAt: z.string(),
      reason: z.string(),
      login: BoxLogin.optional(),
      /**
       * What it waits for: runner or workspace capacity (the default when absent), a provider
       * sign-in (also shown by `login`), or a shared turn slot (#3).
       */
      kind: z.enum(["runner", "login", "turn"]).optional(),
      /** When the wait began; the shared turn line is served oldest first. */
      since: z.iso.datetime().optional(),
    })
    .optional(),
  /** The step a start (or resume) is on, while it runs. */
  starting: WorkspaceStarting.optional(),
});
export type WorkspaceState = z.infer<typeof WorkspaceState>;
/**
 * Why an inspection refused a checkout. These are the refusals a retry cannot clear by itself:
 * the server stops automatic retries at once and asks for a fix or a release.
 */
export const WorkspaceBlockerCode = z.enum([
  /** Ignored files that are neither known build output nor declared disposable. */
  "ignored_files",
  /** The branch moved or detached, and its commits or tracked changes aren't safe to drop. */
  "branch_changed",
  /** A git operation is in progress, or hidden state needs attention. */
  "git_state",
  /** Submodules or unresolved files. */
  "submodules",
  /** Index flags may hide local changes. */
  "index_flags",
  /** The storage path is redirected, outside CodeDen storage, or not a verified checkout. */
  "path",
  /** The checkout belongs to another repository. */
  "checkout",
  /** The folder is gone: only Git's record is left (the removal closes it, never the branch). */
  "missing",
  /** The worktree is locked (`git worktree lock`); the removal unlocks it. */
  "locked",
  /** Another worktree or the repository lies inside this folder. */
  "nested",
]);
export type WorkspaceBlockerCode = z.infer<typeof WorkspaceBlockerCode>;

/** Assessment on the machine hosting the checkout. */
export const WorkspaceInspection = z.object({
  blocker: z.string().nullable(),
  /** The blocker's stable code; absent from older runners. */
  blockerCode: WorkspaceBlockerCode.optional(),
  /**
   * Why a checkout whose branch moved or detached was released anyway, for the removal
   * outcome: its head is on a remote or has no unmerged commits, and tracked files are clean.
   */
  releaseReason: z.string().optional(),
  changes: z.boolean(),
  /**
   * Tracked files have uncommitted changes (untracked files alone don't count). A drift
   * refusal then offers saving the changes, not pushing the branch. Absent from older runners.
   */
  trackedChanges: z.boolean().optional(),
  bytes: z.number().nonnegative(),
  head: Sha.nullable(),
  branch: z.string().nullable(),
  singleLinkBytes: z.number().nonnegative(),
  /**
   * The checkout's folder is already gone, so nothing in it can be lost: the release only drops
   * Git's record of it. `head` and `branch` are the branch tip, when the branch still exists.
   * Absent from older runners.
   */
  missing: z.boolean().optional(),
});
export type WorkspaceInspection = z.infer<typeof WorkspaceInspection>;
/** One retained or recoverable workspace in the storage dashboard. */
export const StorageRow = z.object({
  sessionId: Id,
  projectId: Id.nullable(),
  title: z.string(),
  backend: RunnerBackendId,
  branch: z.string().nullable(),
  path: z.string(),
  lastUsed: z.string(),
  pinned: z.boolean(),
  state: z.enum(["active", "retained", "saved", "blocked", "paused", "ready", "changes"]),
  reason: z.string(),
  login: BoxLogin.optional(),
  bytes: z.number().nonnegative(),
  singleLinkBytes: z.number().nonnegative(),
  /** Size is still being measured. */
  pending: z.boolean().optional(),
  recovery: RecoveryPoint.optional(),
  dueAt: z.string().nullable(),
  retired: z.boolean(),
  retirable: z.boolean(),
  attempts: WorkspaceState.shape.attempts,
});
export type StorageRow = z.infer<typeof StorageRow>;
/** Read-only inventory. Unattributed resources require human inspection. */
export const StorageReport = z.object({
  rows: z.array(StorageRow),
  accounts: z.array(BoxAccount).optional(),
  /** Most recent released workspaces with their current recovery status. */
  recentReleases: z
    .array(
      z.object({ sessionId: Id, at: z.iso.datetime(), title: z.string(), backedUp: z.boolean() }),
    )
    .optional(),
  freeBytes: z.number(),
  /** Server disk used by portable Box backups. */
  backupBytes: z.number().nonnegative().optional(),
  /** Lifetime counters for currently listed Boxes belonging to this installation. */
  boxes: z
    .object({
      count: z.number().int().nonnegative(),
      cpuSeconds: z.number().nonnegative().optional(),
      computeUsd: z.number().nonnegative().optional(),
    })
    .optional(),
  databaseBytes: z.number(),
  unknown: z.array(z.string()),
  branches: z.number(),
  checkpoints: z.number(),
  trashBytes: z.number(),
  artifactBytes: z.number(),
  /** Folder new workspaces are created in (#172); absent from older reports. */
  worktreesDir: z.string().optional(),
  /** Every managed workspaces root (#172); absent from older reports. */
  worktreeRoots: z.array(z.string()).optional(),
  /** Some sizes are still being measured in the background. */
  measuring: z.boolean().optional(),
  /**
   * A measurement is running in the background; rows are filled in as it goes and the page
   * polls until it ends.
   */
  scanning: z.boolean().optional(),
  /** When the sizes in this snapshot were last measured; absent before the first scan. */
  measuredAt: z.iso.datetime().optional(),
  usage: z.array(
    z.object({
      backend: RunnerBackendId,
      activeMinutes: z.number(),
      estimatedUsd: z.number(),
      /** Monotonic increases observed this UTC month, including released Boxes. */
      observedUsd: z.number().nonnegative().optional(),
      observedCpuSeconds: z.number().nonnegative().optional(),
      /** True if any task has no provider-reported compute charge. */
      incomplete: z.boolean().optional(),
    }),
  ),
});
export type StorageReport = z.infer<typeof StorageReport>;
/** Release always repeats safety checks, independent of any previous inventory. */
export const WorkspaceAction = z.object({
  sessionId: Id,
  action: z.enum([
    "pin",
    "unpin",
    "release",
    "finish",
    "save",
    "backup-box",
    "return-box",
    "restore",
    "retire",
    "pause",
    "wake",
    /** Push the session's branch, then release the worktree (safe: the branch stays). */
    "push",
    /** Close the worktree's terminals and browser and end its processes, then retry. */
    "close-tools",
  ]),
});
export type WorkspaceAction = z.infer<typeof WorkspaceAction>;
export const WorkspaceResult = z.object({ ok: z.boolean(), message: z.string() });
export type WorkspaceResult = z.infer<typeof WorkspaceResult>;
/** Whether a running storage measurement was stopped (the storage page does this when it closes). */
export const StorageCancelResult = z.object({ cancelled: z.boolean() });
export type StorageCancelResult = z.infer<typeof StorageCancelResult>;

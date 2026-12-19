import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import {
  type Session,
  type StorageReport,
  type StorageRow,
  type WorkspaceAction,
  type WorkspaceResult,
  worktreeLinkMessage,
  worktreePathInside,
} from "@codeden/contracts";
import { BackendError } from "../../execution/backend";
import { BOX_BACKUP_LIMIT } from "../../execution/box-backups";
import { linkedComponent, resolveWorktrees } from "../../paths";
import { runnerForSession } from "../runner-port";
import { free, inventory, type StorageMeter } from "./storage-meter";
import type { WorktreeCleanup } from "./worktree-cleanup";

/**
 * How long a finished storage report is reused. The storage page polls every 2 s while the
 * meter says it is still measuring, and every scan re-runs a git inspect per workspace on
 * the runner (seconds each on a loaded machine) — repeats inside this window answer from
 * the last finished scan instead. `act` clears the cache, so a refresh after a workspace
 * action always rescans.
 */
const REPORT_CACHE_MS = 10_000;
/**
 * How long the server waits for one workspace inspect on the runner (the row's, or a branch
 * retirement's). It covers a read-only git call that had to retry with its longer budget
 * (#175: 60 s, then 180 s) plus the rest of the inspection.
 */
const INSPECT_TIMEOUT_MS = 5 * 60_000;
/**
 * Budgets for the read-only git calls of the storage scan (#175): a loaded machine can starve
 * even `rev-parse` past a short timeout, and a skipped project only undercounts the meter.
 * One retry, three times the first budget.
 */
const READ_GIT_TIMEOUTS_MS = [8_000, 24_000] as const;
const git = promisify(execFile);

/** A read-only git call: retried once on timeout, never on another failure. */
async function readGit(cwd: string, args: string[]) {
  for (let attempt = 0; ; attempt++) {
    const timeout =
      READ_GIT_TIMEOUTS_MS[Math.min(attempt, READ_GIT_TIMEOUTS_MS.length - 1)] ?? 8_000;
    try {
      return await git("git", args, {
        cwd,
        windowsHide: true,
        timeout,
        maxBuffer: 16_000_000,
      });
    } catch (error) {
      const failed = error as { killed?: boolean; code?: string };
      const timedOut = failed.killed === true || failed.code === "ETIMEDOUT";
      if (!timedOut || attempt >= READ_GIT_TIMEOUTS_MS.length - 1) throw error;
    }
  }
}
const ok = (message: string): WorkspaceResult => ({ ok: true, message });
const fail = (message: string): WorkspaceResult => ({ ok: false, message });
const key = (dir: string) =>
  process.platform === "win32" ? resolve(dir).toLowerCase() : resolve(dir);
function inventoryPath(home: string, path: string, roots: readonly string[] = [join(home, "wt")]) {
  const file = key(path);
  return roots.some((root) => {
    const base = key(root);
    return (
      file.startsWith(base + (process.platform === "win32" ? "\\" : "/")) &&
      file.slice(base.length + 1).split(/[\\/]/).length === 2
    );
  });
}
/** The managed root `path` sits directly under (`<root>/<project>/<session>`), if any. */
function rootOf(path: string, roots: readonly string[]): string | undefined {
  return roots.find((root) => {
    if (!worktreePathInside(path, root)) return false;
    const rel = relative(resolve(root), resolve(path));
    if (!rel || isAbsolute(rel)) return false;
    const parts = rel.split(/[\\/]+/);
    return parts.length === 2 && parts[0] !== ".trash";
  });
}
export class StorageService {
  private pending?: Promise<StorageReport>;
  private cachedReport: { at: number; report: StorageReport } | undefined;
  /** Bumped by every `invalidateReport`; a scan caches its result only if unchanged since it started. */
  private reportGeneration = 0;
  constructor(
    private readonly cleanup: WorktreeCleanup,
    readonly meter: StorageMeter,
  ) {}
  private get deps() {
    return this.cleanup.deps;
  }
  /** Every managed workspaces root and the folder new ones go in (#172). */
  private resolvedWorktrees() {
    return resolveWorktrees(this.meter.home, this.deps.settings().worktrees.directory);
  }
  private roots(): string[] {
    return this.resolvedWorktrees().roots;
  }
  async row(s: Session, measure = true): Promise<StorageRow> {
    const { repo, projects } = this.deps;
    const policy = this.deps.settings().worktrees;
    const due =
      s.pr?.state === "merged" ? policy.mergedMinutes * 60000 : policy.afterDays * 86400000;
    const path = s.worktreePath ?? s.cwd;
    const row: StorageRow = {
      sessionId: s.id,
      title: s.title ?? s.purpose,
      projectId: s.projectId,
      path,
      backend: s.workspace?.backend ?? "local",
      branch: s.branch,
      lastUsed: s.updatedAt,
      pinned: !!s.workspace?.pinned,
      attempts: s.workspace?.attempts,
      retired: !!s.workspace?.retired,
      retirable: !!(
        s.workspace?.generated &&
        s.pr?.state === "merged" &&
        !s.workspace?.retired &&
        !s.workspace?.recovery?.tree
      ),
      state: "retained",
      reason: "Within retention window",
      login: s.status === "queued" ? s.workspace?.waiting?.login : undefined,
      bytes: 0,
      singleLinkBytes: 0,
      recovery: s.workspace?.recovery,
      dueAt: policy.cleanup ? new Date(Date.parse(s.updatedAt) + due).toISOString() : null,
    };
    const state = (state: StorageRow["state"], reason: string) => ({ ...row, state, reason });
    if (s.status === "queued" && s.workspace?.paused && s.workspace.waiting)
      return state("paused", s.workspace.waiting.reason);
    if (s.status === "queued" && s.workspace?.waiting && s.runnerId)
      return state("active", s.workspace.waiting.reason);
    if (s.workspace?.releasing) return state("blocked", "Verifying workspace release");
    if (s.worktreeRemovedAt)
      return state(
        "saved",
        s.workspace?.backup ? "Verified Git bundle on server" : "Saved revision available",
      );
    const held = this.cleanup.protectedBy(s);
    if (row.backend !== "local")
      return s.workspace?.paused
        ? state("paused", "Disk retained")
        : state(held ? "active" : "retained", held ?? "Runner connected");
    if (!s.projectId || !s.worktreePath) return state("blocked", "External checkout");
    try {
      if (!inventoryPath(this.meter.home, path, this.roots()))
        return state("blocked", "Outside CodeDen storage");
      if (measure) {
        Object.assign(row, await this.meter.size(path));
        row.pending = this.meter.unknownSize(path) || undefined;
      }
      if (held) return state("active", held);
      const users = repo.inFolder(path).map((a) => a.id);
      const runner = runnerForSession(this.deps, s.id);
      if (!runner.isConnected()) return state("blocked", "Runner offline");
      if ((await runner.request({ name: "workspace.busy", path, sessionIds: users })).busy)
        return state("active", "Open terminal or browser");
      const check = await runner.request(
        {
          name: "workspace.inspect",
          repoPath: projects.get(s.projectId).path,
          path,
          users,
          sessionId: s.id,
          branch: s.branch,
        },
        INSPECT_TIMEOUT_MS,
      );
      if (check.blocker) return state("blocked", check.blocker);
      if (check.missing) return state("ready", "Folder already gone");
      if (check.changes) return state("changes", "Local changes need review");
      return state("ready", s.pr?.state === "merged" ? "Merged and clean" : "Clean checkout");
    } catch {
      return state("blocked", "Could not inspect this checkout");
    }
  }
  /**
   * Drop the cached report: the workspace set changed outside `act` (an allocation or a
   * worktree removal invalidates the meter at the same moment), so the next report rescans.
   */
  invalidateReport(): void {
    this.reportGeneration++;
    this.cachedReport = undefined;
  }

  report() {
    if (this.pending) return this.pending;
    const cached = this.cachedReport;
    if (cached && Date.now() - cached.at < REPORT_CACHE_MS) return Promise.resolve(cached.report);
    // Captured before the scan: an act/invalidation landing mid-scan bumps the generation,
    // and this scan's (pre-change) result must not be cached for the next 10 s.
    const generation = this.reportGeneration;
    this.pending = this.scan()
      .then((report) => {
        if (this.reportGeneration === generation) this.cachedReport = { at: Date.now(), report };
        return report;
      })
      .finally(() => {
        this.pending = undefined;
      });
    return this.pending;
  }
  private async scan(): Promise<StorageReport> {
    const home = this.meter.home;
    const { repo, projects } = this.deps;
    const rows: StorageRow[] = [];
    const all = repo.workspaceSessions();
    const paths = new Set(
      all
        .filter((s) => s.worktreePath && !s.worktreeRemovedAt)
        .map((s) => key(s.worktreePath as string)),
    );
    const resolved = this.resolvedWorktrees();
    const unknown = inventory(home, resolved.roots).filter((dir) => !paths.has(key(dir)));
    let branches = 0,
      checkpoints = 0;
    const common = new Set<string>();
    for (const p of projects.list({ includeArchived: true })) {
      if (!p.isGitRepo) continue;
      try {
        const { stdout } = await readGit(p.path, [
          "rev-parse",
          "--path-format=absolute",
          "--git-common-dir",
        ]);
        if (common.has(stdout)) continue;
        common.add(stdout);
        const refs = await readGit(p.path, [
          "for-each-ref",
          "--format=%(refname)",
          "refs/heads/codeden/",
          "refs/codeden/checkpoints/",
        ]);
        for (const line of refs.stdout.split("\n")) {
          if (line.startsWith("refs/heads/")) branches++;
          if (line.startsWith("refs/codeden/")) checkpoints++;
        }
      } catch {
        /* An offline project is never a deletion candidate. */
      }
    }
    for (const s of all) {
      if (s.workspace?.dormant) continue;
      if (s.workspace?.owner && s.workspace.owner !== s.id) continue;
      if (!s.worktreePath && (!s.workspace?.backend || s.workspace.backend === "local")) continue;
      if (s.worktreeRemovedAt && !s.workspace?.recovery) continue;
      rows.push(await this.row(s));
    }
    const extra = await this.deps.sandboxes?.inventory?.().catch(() => null);
    unknown.push(...(extra?.unknown ?? []));
    const trashes = resolved.roots.map((root) => join(root, ".trash"));
    const artifacts = join(home, "artifacts");
    const backups = join(home, "box-backups");
    const [trashSizes, artifactSize, backupSize] = await Promise.all([
      Promise.all(trashes.map((trash) => this.meter.size(trash))),
      this.meter.size(artifacts),
      this.meter.size(backups),
    ]);
    const trashSize = trashSizes.reduce(
      (sum, s) => ({
        bytes: sum.bytes + s.bytes,
        singleLinkBytes: sum.singleLinkBytes + s.singleLinkBytes,
      }),
      { bytes: 0, singleLinkBytes: 0 },
    );
    const measuredPaths = [
      ...rows.filter((r) => r.backend === "local" && r.state !== "saved").map((r) => r.path),
      ...trashes,
      artifacts,
      backups,
    ];
    const measuring = measuredPaths.some((p) => this.meter.pendingSize(p));
    return {
      rows,
      recentReleases: all
        .flatMap((s) =>
          s.worktreeRemovedAt && !s.workspace?.owner
            ? [
                {
                  sessionId: s.id,
                  at: s.worktreeRemovedAt,
                  title: s.title ?? s.purpose,
                  backedUp: !!s.workspace?.backup,
                },
              ]
            : [],
        )
        .sort((a, b) => b.at.localeCompare(a.at))
        .slice(0, 10),
      branches,
      checkpoints,
      freeBytes: await free(home),
      unknown,
      databaseBytes: await stat(join(home, "codeden.db")).then(
        (s) => s.size,
        () => 0,
      ),
      trashBytes: trashSize.bytes,
      artifactBytes: artifactSize.bytes,
      worktreesDir: resolved.dir,
      worktreeRoots: resolved.roots,
      backupBytes: backupSize.bytes,
      measuring,
      boxes: extra?.boxes,
      accounts: this.deps.sandboxes?.accounts?.list(this.deps.repo, extra?.live),
      usage: extra?.usage ?? [],
    };
  }
  /**
   * Move every local workspace not already in the configured folder there
   * (#172). Refuses while anything affected is pinned, in use or busy; the
   * runner moves, repairs and verifies each folder before the source is
   * dropped, and stored paths change in one append only after every move
   * verifies. A failure midway puts the already-moved folders back.
   */
  async moveWorkspaces(): Promise<WorkspaceResult> {
    this.invalidateReport();
    const { repo, projects } = this.deps;
    const resolved = this.resolvedWorktrees();
    const target = resolved.dir;
    const linked = linkedComponent(target, this.meter.home);
    if (linked) return fail(worktreeLinkMessage(linked));
    const folders = new Map<string, { from: string; projectId: string; root: string }>();
    for (const s of repo.workspaceSessions()) {
      if (!s.worktreePath || s.worktreeRemovedAt || !s.projectId) continue;
      if (s.workspace?.owner && s.workspace.owner !== s.id) continue;
      if (worktreePathInside(s.worktreePath, target)) continue;
      const root = rootOf(s.worktreePath, resolved.roots);
      if (!root) continue;
      folders.set(key(s.worktreePath), { from: s.worktreePath, projectId: s.projectId, root });
    }
    if (folders.size === 0) return ok(`All workspaces are already in ${target}`);
    const moves = [...folders.values()].map((f) => ({
      ...f,
      to: join(target, relative(resolve(f.root), resolve(f.from))),
      users: repo.inFolder(f.from),
    }));
    const ids = moves.flatMap((m) => m.users.map((u) => u.id));
    if (ids.some((id) => repo.moving(id))) return fail("Workspace busy");
    for (const move of moves) {
      for (const user of move.users) {
        const held = this.cleanup.protectedBy(user);
        if (held) return fail(`Cannot move workspaces while ${move.from} is in use: ${held}`);
      }
    }
    // Nothing moves until every folder is known idle on its runner.
    for (const move of moves) {
      const owner = move.users[0];
      if (!owner) continue;
      const runner = runnerForSession(this.deps, owner.id);
      if (!runner.isConnected()) return fail("Runner offline");
      const busy = await runner
        .request({
          name: "workspace.busy",
          path: move.from,
          sessionIds: move.users.map((u) => u.id),
        })
        .catch(() => null);
      if (!busy) return fail("Could not check whether a workspace is busy");
      if (busy.busy) return fail(`Workspace ${move.from} is busy (terminal, browser or process)`);
    }
    const targets = new Map(moves.map((m) => [key(m.from), m]));
    const done: typeof moves = [];
    try {
      await repo.exclusive(ids, async () => {
        for (const move of moves) {
          const owner = move.users[0] as Session;
          await runnerForSession(this.deps, owner.id).request(
            {
              name: "workspace.move",
              repoPath: projects.get(move.projectId).path,
              from: move.from,
              to: move.to,
            },
            600_000,
          );
          done.push(move);
        }
      });
    } catch (error) {
      for (const move of [...done].reverse()) {
        const owner = move.users[0];
        if (!owner) continue;
        await runnerForSession(this.deps, owner.id)
          .request(
            {
              name: "workspace.move",
              repoPath: projects.get(move.projectId).path,
              from: move.to,
              to: move.from,
            },
            600_000,
          )
          .catch(() => undefined);
        this.meter.invalidate(move.from);
        this.meter.invalidate(move.to);
      }
      this.invalidateReport();
      return fail(
        `Could not move all workspaces to ${target}: ${error instanceof Error ? error.message : String(error)}. Moved workspaces were put back; stored paths are unchanged.`,
      );
    }
    const at = new Date().toISOString();
    repo.workspaceUpdate(ids, (s) => {
      const move = s.worktreePath ? targets.get(key(s.worktreePath)) : undefined;
      if (!move) return s;
      const cwdMove = s.cwd ? targets.get(key(s.cwd)) : undefined;
      return {
        ...s,
        cwd: cwdMove ? cwdMove.to : s.cwd,
        worktreePath: move.to,
        updatedAt: at,
      };
    });
    for (const move of moves) {
      this.meter.invalidate(move.from);
      this.meter.invalidate(move.to);
    }
    this.invalidateReport();
    return ok(`Moved ${moves.length} workspace${moves.length === 1 ? "" : "s"} to ${target}`);
  }
  async act(
    { sessionId: id, action }: WorkspaceAction,
    cleanOnly = false,
  ): Promise<WorkspaceResult> {
    // A workspace action changes what the cached report describes; the next report rescans.
    this.invalidateReport();
    const { repo, projects, restore, sandboxes } = this.deps;
    const s = repo.get(id);
    if (s.workspace?.owner && s.workspace.owner !== id) return fail("Use the original workspace");
    if (repo.moving(id) || s.workspace?.releasing) return fail("Workspace busy");
    if (action === "pin" || action === "unpin") {
      repo.workspaceUpdate([id], (s) => ({
        ...s,
        workspace: { ...s.workspace, pinned: action === "pin" },
      }));
      return ok(action === "pin" ? "Workspace pinned" : "Pin removed");
    }
    if (action === "backup-box" || action === "return-box") {
      const returning = action === "return-box";
      const transfer = sandboxes?.transfer;
      if (
        !transfer ||
        s.role !== "agent" ||
        !s.projectId ||
        s.workspace?.backend !== "upstash-box" ||
        this.cleanup.protectedBy(s)
      )
        return fail("Select an idle, unpinned Box task.");
      try {
        await repo.exclusive([id], async () => {
          const limit = await this.meter.blocked(this.deps.settings().worktrees, BOX_BACKUP_LIMIT);
          if (limit) throw new BackendError(`${limit}. Allow 64 MiB of space for a Box backup.`);
          await transfer.release(
            repo,
            s,
            () => !!this.cleanup.protectedBy(repo.get(id)),
            () => this.deps.stopSession(id),
            cleanOnly,
            returning,
          );
        });
        return ok(
          returning
            ? "Box returned. Verified Git backup kept on the server."
            : "Box removed. Verified Git backup kept on the server.",
        );
      } catch (error) {
        await transfer.reconcile(repo, repo.get(id)).catch(() => undefined);
        if (repo.get(id).worktreeRemovedAt)
          return ok("Workspace released. Verified backup kept. Check Box status before reuse.");
        return fail(
          error instanceof BackendError
            ? error.message
            : "Could not confirm Box release. Check server storage and runner status.",
        );
      } finally {
        this.meter.invalidate(join(this.meter.home, "box-backups"));
      }
    }
    if (action === "restore" && s.worktreeRemovedAt && s.workspace?.backup && restore) {
      try {
        await restore(id);
        return ok("Restored Git workspace on a new Box.");
      } catch (error) {
        return fail(
          error instanceof BackendError
            ? error.message
            : "Restore failed. Check runner limits and project placement. The backup is retained.",
        );
      }
    }
    if (action === "wake" || action === "pause") {
      if (s.worktreeRemovedAt) return fail("Restore the saved workspace first.");
      if (!sandboxes?.power || !s.workspace?.backend || s.workspace.backend === "local")
        return fail("No sandbox");
      if (action === "pause" && this.cleanup.protectedBy(s)) return fail("Workspace in use");
      return repo.exclusive([id], async () => {
        await sandboxes.power?.(s, action === "wake");
        repo.workspaceUpdate([id], (r) => ({
          ...r,
          workspace: {
            ...r.workspace,
            paused: action === "pause",
            ...(action === "wake" && r.workspace?.waiting?.login
              ? { waiting: undefined, loginSince: undefined }
              : {}),
          },
        }));
        return ok(action === "pause" ? "Runner paused" : "Runner ready");
      });
    }
    if (!s.worktreePath || !s.projectId) return fail("No owned worktree");
    if (action === "restore" && restore && s.worktreeRemovedAt) {
      await restore(id);
      this.meter.invalidate(s.worktreePath);
      return ok("Restored saved revision");
    }
    if (this.cleanup.protectedBy(s)) return fail("Pinned or in use");
    if (action === "retire") {
      const r = s.workspace?.recovery;
      const project = projects.get(s.projectId);
      if (
        !r ||
        !s.workspace?.generated ||
        s.workspace.retired ||
        !s.worktreeRemovedAt ||
        s.pr?.state !== "merged" ||
        s.branch === project.defaultBranch ||
        r.tree ||
        s.branch === s.baseBranch
      )
        return fail("Only managed, merged and released branches qualify");
      if (
        repo
          .agentsOf(project.id)
          .some(
            (o) =>
              o.id !== id &&
              o.branch === s.branch &&
              (!o.worktreeRemovedAt || o.pr?.state === "open" || o.pr?.state === "draft"),
          )
      )
        return fail("Another session still needs the branch");
      const path = s.worktreePath;
      return repo.exclusive([id], async () => {
        const check = await runnerForSession(this.deps, id).request(
          {
            name: "workspace.inspect",
            sessionId: id,
            path,
            branch: s.branch,
            repoPath: project.path,
            retire: r,
            users: [],
          },
          INSPECT_TIMEOUT_MS,
        );
        if (check.blocker) return fail(check.blocker);
        repo.workspaceUpdate([id], (s) => ({ ...s, workspace: { ...s.workspace, retired: true } }));
        return ok("Local branch retired. Recovery reference kept.");
      });
    }
    if (s.worktreeRemovedAt || action === "restore") return fail("Checkout state changed");
    if (action === "finish") await this.deps.stopSession(id);
    const result = await this.cleanup.removeWorktree(id, {
      force: false,
      save: action === "save",
      // A storage-dashboard release is a manual retry: it resets the bounded state (#128).
      manual: true,
    });
    return result.status === "removed"
      ? ok("Workspace released. Conversation kept.")
      : fail(result.message ?? "Could not release");
  }
}

import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import {
  INSTALL_CACHE_DIR_NAME,
  type Session,
  type StorageCancelResult,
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
import { errorMessage } from "../errors";
import { runnerForSession } from "../runner-port";
import { eachLimit, free, inventory, isAborted, type StorageMeter } from "./storage-meter";
import type { WorktreeCleanup, WorktreeCleanupDeps } from "./worktree-cleanup";

/**
 * How long a finished storage measurement is reused before a poll starts another one. The
 * page polls every 2 s while a scan runs, and every scan re-runs a git inspect per workspace
 * on the runner (seconds each on a loaded machine) - repeats inside this window answer from
 * the last finished scan instead. `act` clears it, so a refresh after a workspace action
 * always rescans. A request never waits for a scan: it answers from the last snapshot.
 */
const REPORT_CACHE_MS = 10_000;
/** Rows inspected on the runner at once: each inspect runs several git calls. */
const INSPECT_CONCURRENCY = 2;
/** Worktree walks at once; each walk is itself bounded by the meter's fs limiter. */
const SIZE_CONCURRENCY = 4;
/** At most one snapshot publish per this interval, so a long scan doesn't copy rows per file. */
const PUBLISH_MS = 200;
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
    return parts.length === 2 && parts[0] !== ".trash" && parts[0] !== INSTALL_CACHE_DIR_NAME;
  });
}
/** The report a background scan fills in; published after progress so pollers see rows land. */
interface LiveReport {
  rows: Map<string, StorageRow>;
  accounts?: StorageReport["accounts"];
  recentReleases: StorageReport["recentReleases"];
  freeBytes: number;
  backupBytes: number;
  boxes?: StorageReport["boxes"];
  databaseBytes: number;
  unknown: string[];
  branches: number;
  checkpoints: number;
  trashBytes: number;
  artifactBytes: number;
  worktreesDir?: string;
  worktreeRoots?: string[];
  usage: StorageReport["usage"];
  measuredAt?: string;
}
export class StorageService {
  /** The last snapshot: served at once while a scan fills in the next one. */
  private snapshot?: StorageReport;
  /** When the last full scan finished; 0 after an invalidation. */
  private completedAt = 0;
  private scan?: { controller: AbortController; promise: Promise<void>; generation: number };
  /** Bumped by every scan and invalidation; a superseded scan's late rows are dropped. */
  private generation = 0;
  private lastPublish = 0;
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
  /** The row filters the page and the scan share. */
  private listed(s: Session): boolean {
    if (s.workspace?.dormant) return false;
    if (s.workspace?.owner && s.workspace.owner !== s.id) return false;
    if (!s.worktreePath && (!s.workspace?.backend || s.workspace.backend === "local")) return false;
    if (s.worktreeRemovedAt && !s.workspace?.recovery) return false;
    return true;
  }
  /**
   * The row from stored facts alone, with no runner round-trip and no filesystem walk, so a
   * request can answer at once. `inspect` is true when the background scan should still ask
   * the runner about the checkout.
   */
  private baseRow(s: Session, roots = this.roots()): { row: StorageRow; inspect: boolean } {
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
    const state = (state: StorageRow["state"], reason: string) => ({
      row: { ...row, state, reason },
      inspect: false,
    });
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
    if (!inventoryPath(this.meter.home, path, roots))
      return state("blocked", "Outside CodeDen storage");
    if (held) return state("active", held);
    return { row: { ...row, reason: "Measuring workspace…" }, inspect: true };
  }
  /** Last known size for the row, without waiting for a walk. */
  private cachedSize(row: StorageRow): void {
    const size = this.meter.peek(row.path);
    if (size) {
      row.bytes = size.bytes;
      row.singleLinkBytes = size.singleLinkBytes;
    }
    row.pending = this.meter.pendingSize(row.path) || undefined;
  }
  /** The slow part of a row: what the runner says about the checkout. */
  private async inspectRow(s: Session, row: StorageRow, signal: AbortSignal): Promise<void> {
    const { repo, projects } = this.deps;
    if (signal.aborted || !s.projectId || !s.worktreePath) return;
    const path = s.worktreePath;
    try {
      const users = repo.inFolder(path).map((a) => a.id);
      const runner = runnerForSession(this.deps, s.id);
      if (!runner.isConnected()) {
        row.state = "blocked";
        row.reason = "Runner offline";
        return;
      }
      if ((await runner.request({ name: "workspace.busy", path, sessionIds: users })).busy) {
        row.state = "active";
        row.reason = "Open terminal or browser";
        return;
      }
      if (signal.aborted) return;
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
      if (signal.aborted) return;
      if (check.blocker) {
        row.state = "blocked";
        row.reason = check.blocker;
      } else if (check.missing) {
        row.state = "ready";
        row.reason = "Folder already gone";
      } else if (check.changes) {
        row.state = "changes";
        row.reason = "Local changes need review";
      } else {
        row.state = "ready";
        row.reason = s.pr?.state === "merged" ? "Merged and clean" : "Clean checkout";
      }
    } catch {
      if (!signal.aborted) {
        row.state = "blocked";
        row.reason = "Could not inspect this checkout";
      }
    }
  }
  /**
   * Drop the cached measurement: the workspace set changed outside `act` (an allocation or a
   * worktree removal invalidates the meter at the same moment). A scan running on the old
   * state is cancelled, and the next request starts a fresh one.
   */
  invalidateReport(): void {
    this.completedAt = 0;
    this.cancelMeasure();
  }

  /**
   * The storage page's snapshot. Answers at once from the last measurement (or a cheap
   * skeleton on the first ever call) and starts or joins one background scan; rows are
   * filled in as it goes, so the page polls instead of waiting for the whole workspace set.
   */
  async report(): Promise<StorageReport> {
    if (!this.snapshot || Date.now() - this.completedAt >= REPORT_CACHE_MS) void this.startScan();
    return this.quick();
  }
  /** "Measure now": start a scan even when the last one is fresh, or join the running one. */
  async measureNow(): Promise<StorageReport> {
    void this.startScan(true);
    return this.quick();
  }
  /** Stop a running scan (the page does this when it is left). */
  cancelMeasure(): StorageCancelResult {
    const running = this.scan;
    if (!running) return { cancelled: false };
    this.generation++;
    this.scan = undefined;
    running.controller.abort();
    if (this.snapshot) this.snapshot = { ...this.snapshot, scanning: false };
    return { cancelled: true };
  }
  /** One scan at a time: a request while one runs joins it instead of starting another. */
  private startScan(force = false): Promise<void> {
    if (this.scan) return this.scan.promise;
    if (!force && this.snapshot && Date.now() - this.completedAt < REPORT_CACHE_MS)
      return Promise.resolve();
    const controller = new AbortController();
    const generation = ++this.generation;
    const promise = this.scanReport(controller.signal, generation)
      .catch(() => undefined)
      .finally(() => {
        if (this.scan?.generation !== generation) return;
        this.scan = undefined;
        if (this.snapshot && generation === this.generation)
          this.snapshot = { ...this.snapshot, scanning: false };
      });
    this.scan = { controller, promise, generation };
    return promise;
  }
  /** The last snapshot, without any slow call: stored row facts plus cached sizes. */
  private async quick(): Promise<StorageReport> {
    const home = this.meter.home;
    const all = this.deps.repo.workspaceSessions();
    const resolved = this.resolvedWorktrees();
    const previous = new Map((this.snapshot?.rows ?? []).map((row) => [row.sessionId, row]));
    const rows = all
      .filter((s) => this.listed(s))
      .map((s) => {
        const { row, inspect } = this.baseRow(s, resolved.roots);
        this.cachedSize(row);
        const last = previous.get(s.id);
        // A revisit shows what the last scan knew until the new one says otherwise.
        if (inspect && last && last.path === row.path) {
          row.state = last.state;
          row.reason = last.reason;
        }
        return row;
      });
    const last = this.snapshot;
    const measuredAt = last?.measuredAt ?? this.meterTime();
    const known = new Set(
      all
        .filter((s) => s.worktreePath && !s.worktreeRemovedAt)
        .map((s) => key(s.worktreePath as string)),
    );
    const unknown = inventory(home, resolved.roots).filter((dir) => !known.has(key(dir)));
    // Sandbox resources aren't paths under a root; keep their last known lines.
    for (const path of last?.unknown ?? [])
      if (!resolved.roots.some((root) => worktreePathInside(path, root))) unknown.push(path);
    const trashes = resolved.roots.map((root) => join(root, ".trash"));
    const trashSizes = trashes.map((path) => this.meter.peek(path)?.bytes);
    const trashBytes = trashSizes.every((n) => n === undefined)
      ? (last?.trashBytes ?? 0)
      : trashSizes.reduce<number>((sum, n) => sum + (n ?? 0), 0);
    return {
      rows,
      accounts: last?.accounts,
      recentReleases: this.recentReleases(all),
      freeBytes: await free(home).catch(() => last?.freeBytes ?? 0),
      backupBytes: this.meter.peek(join(home, "box-backups"))?.bytes ?? last?.backupBytes ?? 0,
      boxes: last?.boxes,
      databaseBytes: await stat(join(home, "codeden.db")).then(
        (s) => s.size,
        () => last?.databaseBytes ?? 0,
      ),
      unknown,
      branches: last?.branches ?? 0,
      checkpoints: last?.checkpoints ?? 0,
      trashBytes,
      artifactBytes: this.meter.peek(join(home, "artifacts"))?.bytes ?? last?.artifactBytes ?? 0,
      worktreesDir: resolved.dir,
      worktreeRoots: resolved.roots,
      measuring:
        rows.some((row) => row.pending) ||
        this.extraPaths(resolved).some((path) => this.meter.pendingSize(path)),
      scanning: !!this.scan,
      measuredAt,
      usage: last?.usage ?? [],
    };
  }
  private meterTime(): string | undefined {
    const at = this.meter.lastMeasuredAt();
    return at ? new Date(at).toISOString() : undefined;
  }
  /** The folders outside the per-session workspaces that the page also counts. */
  private extraPaths(resolved = this.resolvedWorktrees()): string[] {
    return [
      ...resolved.roots.map((root) => join(root, ".trash")),
      join(this.meter.home, "artifacts"),
      join(this.meter.home, "box-backups"),
    ];
  }
  private recentReleases(all: Session[]): NonNullable<StorageReport["recentReleases"]> {
    return all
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
      .slice(0, 10);
  }
  private publish(live: LiveReport, generation: number, scanning: boolean, force = false): void {
    if (generation !== this.generation) return;
    const now = Date.now();
    if (!force && now - this.lastPublish < PUBLISH_MS) return;
    this.lastPublish = now;
    const rows = [...live.rows.values()];
    this.snapshot = {
      rows: rows.map((row) => ({ ...row })),
      accounts: live.accounts,
      recentReleases: live.recentReleases,
      freeBytes: live.freeBytes,
      backupBytes: live.backupBytes,
      boxes: live.boxes,
      databaseBytes: live.databaseBytes,
      unknown: [...live.unknown],
      branches: live.branches,
      checkpoints: live.checkpoints,
      trashBytes: live.trashBytes,
      artifactBytes: live.artifactBytes,
      worktreesDir: live.worktreesDir,
      worktreeRoots: live.worktreeRoots,
      measuring: scanning
        ? rows.some((row) => row.pending) ||
          this.extraPaths().some((path) => this.meter.pendingSize(path))
        : rows.some((row) => row.pending),
      scanning,
      measuredAt: live.measuredAt,
      usage: live.usage,
    };
  }
  /**
   * The background measurement: publish the rows at once, then fill sizes (incremental per
   * worktree through the meter's mtime cache) and runner inspections, a bounded few at a
   * time, publishing after each so the page sees rows land. Stops at the next boundary when
   * its signal aborts.
   */
  private async scanReport(signal: AbortSignal, generation: number): Promise<void> {
    const home = this.meter.home;
    const { repo, projects } = this.deps;
    const resolved = this.resolvedWorktrees();
    const all = repo.workspaceSessions();
    const last = this.snapshot;
    const live: LiveReport = {
      rows: new Map(),
      accounts: last?.accounts,
      recentReleases: this.recentReleases(all),
      freeBytes: last?.freeBytes ?? 0,
      backupBytes: last?.backupBytes ?? 0,
      boxes: last?.boxes,
      databaseBytes: last?.databaseBytes ?? 0,
      unknown: [],
      branches: last?.branches ?? 0,
      checkpoints: last?.checkpoints ?? 0,
      trashBytes: 0,
      artifactBytes: 0,
      worktreesDir: resolved.dir,
      worktreeRoots: resolved.roots,
      usage: last?.usage ?? [],
      measuredAt: last?.measuredAt,
    };
    if (signal.aborted || generation !== this.generation) return;
    const targets = all.filter((s) => this.listed(s));
    const inspect: Session[] = [];
    for (const s of targets) {
      const { row, inspect: needs } = this.baseRow(s, resolved.roots);
      this.cachedSize(row);
      live.rows.set(s.id, row);
      if (needs) inspect.push(s);
    }
    const known = new Set(
      all
        .filter((s) => s.worktreePath && !s.worktreeRemovedAt)
        .map((s) => key(s.worktreePath as string)),
    );
    live.unknown = inventory(home, resolved.roots).filter((dir) => !known.has(key(dir)));
    this.publish(live, generation, true, true);
    [live.freeBytes, live.databaseBytes] = await Promise.all([
      free(home).catch(() => live.freeBytes),
      stat(join(home, "codeden.db")).then(
        (s) => s.size,
        () => live.databaseBytes,
      ),
    ]);
    if (signal.aborted || generation !== this.generation) return;
    this.publish(live, generation, true);

    type SizeJob = { path: string; row?: StorageRow; apply?: (bytes: number) => void };
    const jobs: SizeJob[] = targets.flatMap((s) => {
      const row = live.rows.get(s.id);
      if (row?.backend !== "local" || row.state === "saved") return [];
      if (!inventoryPath(home, row.path, resolved.roots)) return [];
      return [{ path: row.path, row }];
    });
    for (const root of resolved.roots)
      jobs.push({
        path: join(root, ".trash"),
        apply: (bytes) => {
          live.trashBytes += bytes;
        },
      });
    jobs.push(
      { path: join(home, "artifacts"), apply: (bytes) => (live.artifactBytes = bytes) },
      { path: join(home, "box-backups"), apply: (bytes) => (live.backupBytes = bytes) },
    );
    await eachLimit(jobs, SIZE_CONCURRENCY, async (job) => {
      if (signal.aborted) return;
      try {
        const size = await this.meter.ensure(job.path, signal);
        if (signal.aborted || generation !== this.generation) return;
        if (job.row) {
          job.row.bytes = size.bytes;
          job.row.singleLinkBytes = size.singleLinkBytes;
          job.row.pending = undefined;
        } else job.apply?.(size.bytes);
        this.publish(live, generation, true);
      } catch (error) {
        if (isAborted(error) || signal.aborted) return;
        if (job.row) job.row.pending = undefined;
      }
    });

    await eachLimit(inspect, INSPECT_CONCURRENCY, async (s) => {
      if (signal.aborted) return;
      const row = live.rows.get(s.id);
      if (!row) return;
      await this.inspectRow(s, row, signal);
      if (!signal.aborted) this.publish(live, generation, true);
    });

    const refs = this.countRefs(projects, signal).then((counts) => {
      if (!counts || signal.aborted) return;
      live.branches = counts.branches;
      live.checkpoints = counts.checkpoints;
      this.publish(live, generation, true);
    });
    const sandbox = this.deps.sandboxes?.inventory?.().catch(() => null) ?? Promise.resolve(null);
    await refs;
    const extra = await sandbox;
    if (signal.aborted || generation !== this.generation) return;
    if (extra) {
      live.unknown.push(...extra.unknown);
      live.boxes = extra.boxes;
      live.accounts = this.deps.sandboxes?.accounts?.list(this.deps.repo, extra.live);
      live.usage = extra.usage ?? live.usage;
    }
    live.measuredAt = new Date().toISOString();
    this.completedAt = Date.now();
    this.publish(live, generation, false, true);
  }
  /** Local task branches and checkpoint refs, per git common dir (a clone counts once). */
  private async countRefs(
    projects: WorktreeCleanupDeps["projects"],
    signal: AbortSignal,
  ): Promise<{ branches: number; checkpoints: number } | null> {
    let branches = 0;
    let checkpoints = 0;
    const common = new Set<string>();
    for (const p of projects.list({ includeArchived: true })) {
      if (signal.aborted) return null;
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
    return { branches, checkpoints };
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
    if (action === "push") {
      // The branch may be detached at its tip: push HEAD to the recorded branch, then release.
      if (!s.branch) return fail("The session has no branch to push");
      const runner = runnerForSession(this.deps, id);
      if (!runner.isConnected()) return fail("Runner offline");
      try {
        await runner.request(
          { name: "git.push", cwd: s.worktreePath, branch: s.branch },
          5 * 60_000,
        );
      } catch (error) {
        return fail(`Could not push ${s.branch}: ${errorMessage(error)}`);
      }
      const result = await this.cleanup.removeWorktree(id, { force: false, manual: true });
      return result.status === "removed"
        ? ok(`Pushed ${s.branch}. Workspace released; the branch stays.`)
        : fail(result.message ?? `Pushed ${s.branch}, but the workspace was kept`);
    }
    if (action === "close-tools") {
      const runner = runnerForSession(this.deps, id);
      if (!runner.isConnected()) return fail("Runner offline");
      let closed: { terminals: number; browsers: number };
      try {
        closed = await runner.request({
          name: "workspace.tools",
          path: s.worktreePath,
          sessionIds: repo.inFolder(s.worktreePath).map((u) => u.id),
        });
      } catch (error) {
        return fail(`Could not close the worktree's tools: ${errorMessage(error)}`);
      }
      const result = await this.cleanup.removeWorktree(id, { force: false, manual: true });
      const what = [
        closed.terminals > 0
          ? `${closed.terminals} terminal${closed.terminals === 1 ? "" : "s"}`
          : "",
        closed.browsers > 0 ? "the browser" : "",
      ]
        .filter(Boolean)
        .join(" and ");
      if (result.status === "removed")
        return ok(`${what ? `Closed ${what}. ` : ""}Workspace released.`);
      return fail(result.message ?? "Tools closed, but the workspace could not be released");
    }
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
      // A storage-dashboard release (Save & release included) is a manual retry: it resets
      // the retry state (#128) and saves uncommitted work automatically.
      manual: true,
    });
    return result.status === "removed"
      ? ok("Workspace released. Conversation kept.")
      : fail(result.message ?? "Could not release");
  }
}

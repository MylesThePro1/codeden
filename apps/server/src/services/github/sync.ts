import {
  type GitHubRepo,
  GithubIssue,
  GithubPr,
  type GithubSyncStatus,
  type NewEvent,
  type Project,
} from "@codeden/contracts";
import type { Db } from "../../db/client";
import type { EventStore } from "../../events/store";
import { errorMessage } from "../errors";
import { type GithubClient, GithubNotConnectedError, GithubRateLimitError } from "./client";
import { diffIssue, diffPr, type RestIssue, toGithubIssue } from "./diff";
import { type ForgeSource, forgeFor } from "./forge";
import { type FetchedPr, toGithubPr } from "./graphql";
import { BODY_LIMIT, fillNewComments, unapplied } from "./issues";
import {
  ACTIVE_INTERVAL_MS,
  deterministicJitterMs,
  IDLE_INTERVAL_MS,
  MIN_RATE_LIMIT_BACKOFF_MS,
  type PrRefreshTier,
  paceMultiplier,
  RESET_STAGGER_WINDOW_MS,
  refreshDue,
  STAGGER_WINDOW_MS,
  SYNC_TICK_MS,
} from "./pacing";
import { openingSession, PrLookups } from "./pr-origin";
import { branchesOf, type SessionLink, sessionLinks, sessionOfPr } from "./session-links";
import type { GithubStore, SyncState } from "./store";

export interface GithubSyncDeps {
  client: GithubClient;
  /** The forge of each project's repository: GitHub, or Gitea behind the same shapes. */
  forge: ForgeSource;
  store: GithubStore;
  db: Db;
  events: EventStore;
  /** Projects to sync (only `github` projects that are not archived are used). */
  projects: () => Project[];
  /** Poll interval with no session PR open (default 60 s). */
  idleIntervalMs?: number;
  /** Poll interval while a session has an open PR (default 15 s). */
  activeIntervalMs?: number;
  /** How often the scheduler checks for due projects (default 5 s). */
  tickMs?: number;
  /**
   * Per-project reschedule jitter in `[0, windowMs)` (default: deterministic per project and
   * poll, from `pacing.ts`). Injectable so tests never depend on a random spread.
   */
  jitterMs?: (projectId: string, sequence: number, windowMs: number) => number;
  now?: () => number;
  log?: (message: string) => void;
}

interface Schedule {
  nextAt: number;
  intervalMs: number;
  failures: number;
  ticks: number;
}

/**
 * Whether sync is paused for a rate limit: a reset is persisted and no successful poll has
 * landed at or after it yet. The pause does NOT lapse when the reset time passes — in the
 * window between the reset and the first successful post-reset poll (the reset stagger, or
 * a restarted process) the projections are still the pre-limit ones, so surfaces keep
 * showing the pause and the stale marking until that poll succeeds and clears it.
 */
export function rateLimitPause(state: Pick<SyncState, "lastSyncAt" | "rateLimitedUntil">): {
  active: boolean;
  resetAtMs: number | null;
} {
  const resetAtMs = state.rateLimitedUntil ? Date.parse(state.rateLimitedUntil) : NaN;
  if (!Number.isFinite(resetAtMs)) return { active: false, resetAtMs: null };
  const lastMs = state.lastSyncAt ? Date.parse(state.lastSyncAt) : NaN;
  if (Number.isFinite(lastMs) && lastMs >= resetAtMs) return { active: false, resetAtMs: null };
  return { active: true, resetAtMs };
}

const ENDED = new Set(["completed", "failed", "stopped"]);
const MAX_BACKOFF_MS = 15 * 60_000;
const BASELINE_CLOSED_DAYS = 30;
const PAGE_SIZE = 100;
/** How far behind the cursor the incremental listing starts (late-listed issues). */
const SINCE_OVERLAP_MS = 2 * 60_000;

/**
 * Polls GitHub for each GitHub project (§9): the issues listing with `If-None-Match` (a 304
 * costs nothing), then batched GraphQL for the PRs that changed or still have pending checks.
 * Differences become domain events, appended (with their projections) in one transaction. The
 * interval adapts: fast while a session's PR is open, slow otherwise, backing off on errors.
 */
export class GithubSync {
  private timer: NodeJS.Timeout | undefined;
  private readonly schedules = new Map<string, Schedule>();
  private readonly running = new Map<string, Promise<void>>();
  private readonly lookups = new PrLookups(() => this.now());

  constructor(private readonly deps: GithubSyncDeps) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.deps.tickMs ?? SYNC_TICK_MS);
    this.timer.unref();
    setImmediate(() => this.tick());
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Sync one project now (joins a sync already in flight). */
  syncProject(projectId: string): Promise<void> {
    const inFlight = this.running.get(projectId);
    if (inFlight) return inFlight;
    const project = this.githubProjects().find((p) => p.id === projectId);
    if (project?.kind !== "github") return Promise.resolve();
    const run = this.runSync(project.id, project.github).finally(() =>
      this.running.delete(projectId),
    );
    this.running.set(projectId, run);
    return run;
  }

  /**
   * Poll this project at the next scheduler tick (after creating a PR, merging, ...). A project
   * that just became a GitHub project (or moved to another repository) is polled right away.
   */
  soon(projectId: string, opts: { now?: boolean } = {}): void {
    const schedule = this.schedule(projectId);
    // Automatic nudges (a PR was created, a session linked) never pull a poll into a
    // persisted rate-limit pause; the manual Sync button (`syncProject`) still overrides.
    const pause = rateLimitPause(this.deps.store.syncState(projectId));
    if (pause.active && pause.resetAtMs !== null) {
      schedule.nextAt = Math.max(schedule.nextAt, this.pausedNextAt(projectId, pause.resetAtMs));
      return;
    }
    schedule.nextAt = 0;
    if (opts.now && this.timer) setImmediate(() => this.tick());
  }

  status(projectId: string): GithubSyncStatus {
    const state = this.deps.store.syncState(projectId);
    const schedule = this.schedule(projectId);
    const pause = rateLimitPause(state);
    return {
      projectId,
      lastSyncAt: state.lastSyncAt,
      lastSuccessfulSyncAt: state.lastSyncAt,
      lastError: state.lastError,
      intervalMs: schedule.intervalMs,
      nextSyncAt: new Date(Math.max(schedule.nextAt, this.now())).toISOString(),
      rateLimited: pause.active,
      rateLimitResetAt: pause.active ? state.rateLimitedUntil : null,
    };
  }

  private tick(): void {
    if (!this.timer) return; // stopped (the database may be closed)
    const now = this.now();
    for (const project of this.githubProjects()) {
      const schedule = this.schedule(project.id);
      if (now >= schedule.nextAt && !this.running.has(project.id)) {
        void this.syncProject(project.id).catch(() => undefined);
      }
    }
  }

  private githubProjects(): Project[] {
    return this.deps.projects().filter((p) => p.kind === "github" && p.archivedAt === null);
  }

  private schedule(projectId: string): Schedule {
    let schedule = this.schedules.get(projectId);
    if (!schedule) {
      // A restart must honor a persisted pause: the in-memory post-reset time is gone, but
      // `github_sync_state` still says when the limit resets (and that no poll has succeeded
      // since), so the first schedule waits until the staggered reset instead of polling now.
      const pause = rateLimitPause(this.deps.store.syncState(projectId));
      schedule = {
        nextAt:
          pause.active && pause.resetAtMs !== null
            ? this.pausedNextAt(projectId, pause.resetAtMs)
            : 0,
        intervalMs: this.idleMs() * this.pace(),
        failures: 0,
        ticks: 0,
      };
      this.schedules.set(projectId, schedule);
    }
    return schedule;
  }

  /** First poll after a persisted reset, staggered per project like the in-memory backoff. */
  private pausedNextAt(projectId: string, resetAtMs: number): number {
    return (
      resetAtMs + this.jitter(projectId, Math.floor(resetAtMs / 1000), RESET_STAGGER_WINDOW_MS)
    );
  }

  private async runSync(projectId: string, repo: GitHubRepo): Promise<void> {
    const schedule = this.schedule(projectId);
    const state = this.deps.store.syncState(projectId);
    // A reset (another repository) while this poll is in flight deletes the state it started
    // from: it then appends nothing and saves nothing, so the next poll starts from scratch
    // with a baseline.
    const resetKey = this.resetKey(projectId);
    const stale = () => this.resetKey(projectId) !== resetKey;
    try {
      if (!state.baselineAt) await this.baseline(projectId, repo, state, stale);
      else await this.incremental(projectId, repo, state, schedule.ticks, stale);
      state.lastError = null;
      // A successful poll is no longer paused for a limit, even a manual one.
      state.rateLimitedUntil = null;
      state.lastSyncAt = new Date(this.now()).toISOString();
      schedule.failures = 0;
      schedule.ticks++;
      const baseMs = this.hasActiveSessionPr(projectId) ? this.activeMs() : this.idleMs();
      schedule.intervalMs = baseMs * this.pace();
      schedule.nextAt =
        this.now() +
        schedule.intervalMs +
        this.jitter(projectId, schedule.ticks, STAGGER_WINDOW_MS);
    } catch (error) {
      schedule.failures++;
      state.lastError = errorMessage(error);
      if (error instanceof GithubRateLimitError) {
        const resetAt = Math.max(error.resetAt, this.now() + MIN_RATE_LIMIT_BACKOFF_MS);
        state.rateLimitedUntil = new Date(resetAt).toISOString();
        // Jittered past the reset: projects must not stampede back together at reset time.
        schedule.nextAt =
          resetAt + this.jitter(projectId, schedule.failures, RESET_STAGGER_WINDOW_MS);
      } else if (error instanceof GithubNotConnectedError) {
        schedule.nextAt = this.now() + 5 * 60_000;
      } else {
        const backoff = Math.min(this.idleMs() * 2 ** (schedule.failures - 1), MAX_BACKOFF_MS);
        schedule.nextAt = this.now() + backoff;
        this.deps.log?.(`github sync ${repo.owner}/${repo.repo}: ${state.lastError}`);
      }
      throw error;
    } finally {
      // One save per attempt (success or failure), through the store's busy retry: a backoff
      // must never amplify writes while the database is contended.
      if (!stale()) this.deps.store.saveSyncState(projectId, state);
    }
  }

  /**
   * What a `project.updated` resets the project's synced issues, PRs and cursors on (its GitHub
   * repository). A poll that read the project under another key is stale: it must neither
   * append nor save its cursor.
   */
  private resetKey(projectId: string): string | null {
    const project = this.deps.projects().find((p) => p.id === projectId);
    if (!project) return null;
    // The forge and server are part of the key: switching a project to Gitea (or another
    // server) must restart the sync, not continue GitHub's cursors.
    return project.kind === "github"
      ? `${project.github.forge ?? "github"}:${project.github.serverUrl ?? "https://github.com"}:${project.github.owner}/${project.github.repo}`.toLowerCase()
      : "";
  }

  /** First import: open issues and PRs plus recently closed ones, as one silent event. */
  private async baseline(
    projectId: string,
    repo: GitHubRepo,
    state: SyncState,
    stale: () => boolean,
  ): Promise<void> {
    const forge = forgeFor(this.deps.forge, repo);
    const since = new Date(this.now() - BASELINE_CLOSED_DAYS * 86_400_000).toISOString();
    const listed = await forge.baselineIssues(repo, since);
    const issues = listed.filter((i) => !i.pull_request).map((i) => this.issueOf(projectId, i));
    const prNodes = await forge.pullRequests(
      repo,
      listed.filter((i) => i.pull_request).map((i) => i.number),
    );
    const links = sessionLinks(this.deps.db, projectId);
    const prs = prNodes.map((fetched) => this.prOf(projectId, fetched, undefined, links));
    // The import itself is silent, but a PR that already belongs to a session (one started
    // on its head branch before the import) gets a `pr.updated`, so the session's PR link
    // and its review inbox item follow as they would for a PR opened later.
    const linked: NewEvent[] = prs
      .filter((pr) => pr.sessionId !== null)
      .map((pr) => ({
        type: "pr.updated",
        sessionId: pr.sessionId,
        payload: { pr, changes: ["sessionId"] },
      }));
    if (stale()) return;
    this.deps.events.append([
      { type: "github.synced", sessionId: null, payload: { projectId, issues, prs } },
      ...linked,
    ]);
    this.lookups.take(prNodes);
    state.since = maxUpdated(listed, state.since);
    // On GitHub's clock when possible: items created after this are new, not imported.
    state.baselineAt = state.since ?? new Date(this.now()).toISOString();
    state.etags = {};
  }

  private async incremental(
    projectId: string,
    repo: GitHubRepo,
    state: SyncState,
    tick: number,
    stale: () => boolean,
  ): Promise<void> {
    const forge = forgeFor(this.deps.forge, repo);
    const key = `issues?since=${state.since ?? ""}`;
    const listed: RestIssue[] = [];
    let etag: string | null = null;
    let pages = 0;
    for (;;) {
      const res = await forge.changedIssues(
        repo,
        state.since ? overlap(state.since) : null,
        pages === 0 ? state.etags[key] : undefined,
        pages + 1,
      );
      if (res.status === 304) break;
      pages++;
      listed.push(...res.data);
      if (pages === 1) etag = res.etag;
      // A full page still inside the overlap window: page on until past the cursor, so it moves.
      const last = res.data.at(-1);
      if (res.data.length < PAGE_SIZE || !state.since || !last || last.updated_at > state.since)
        break;
    }
    const events: NewEvent[] = [];
    const changedPrs = new Set<number>();
    if (pages > 0) {
      for (const raw of listed) {
        if (raw.pull_request) {
          changedPrs.add(raw.number);
          continue;
        }
        const prev = this.deps.store.issue(projectId, raw.number);
        // The listing overlaps the cursor, so issues already seen come back: diffing them
        // reports nothing when unchanged. Their content decides, not `updated_at`, which GitHub
        // gives in whole seconds: a close in the same second as the stored row keeps its time.
        const next = this.issueOf(projectId, raw);
        events.push(...diffIssue(prev, next, { importedBefore: state.baselineAt }));
      }
      const since = cappedSince(maxUpdated(listed, state.since), state.since);
      // Only the current cursor's single-page ETag is useful; a moved cursor starts fresh.
      state.etags = since === state.since && pages === 1 && etag ? { [key]: etag } : {};
      state.since = since;
    }

    const open = this.deps.store.prs(projectId, "open");
    const refresh = new Set(changedPrs);
    const links = sessionLinks(this.deps.db, projectId);
    const sessionBranches = branchesOf(links);
    const sessions = new Map(links.map((s) => [s.id, s]));
    const pace = this.pace();
    for (const pr of open) {
      if (changedPrs.has(pr.number)) continue; // the listing changed it: always refresh
      const unsettled = pr.checks.state === "pending" || pr.mergeable === "unknown";
      // An unlinked PR whose head branch a session now works on is linked on this poll, and so is
      // one whose opening command is found.
      const linkable =
        pr.sessionId === null && (sessionBranches.has(pr.headBranch) || this.lookups.due(pr));
      const session = pr.sessionId ? sessions.get(pr.sessionId) : undefined;
      const tier: PrRefreshTier = linkable
        ? "linkable"
        : unsettled
          ? pr.sessionId !== null
            ? "unsettled-linked"
            : "unsettled-unlinked"
          : pr.sessionId !== null
            ? session !== undefined && !ENDED.has(session.status)
              ? "session-linked"
              : "idle-linked"
            : "unlinked";
      if (refreshDue(projectId, tier, tick, pace)) refresh.add(pr.number);
    }
    let fetched: FetchedPr[] = [];
    if (refresh.size > 0) {
      fetched = await forge.pullRequests(repo, [...refresh]);
      // Read again: sessions may have started while the pull requests were fetched.
      const links = sessionLinks(this.deps.db, projectId);
      for (const pr of fetched) {
        const prev = this.deps.store.pr(projectId, pr.node.number);
        const next = this.prOf(projectId, pr, prev, links);
        events.push(...diffPr(prev, next, { importedBefore: state.baselineAt, viewer: pr.viewer }));
      }
    }
    // Under quota pressure the comment bodies are shed first: as on a fill error, the event
    // degrades to an `issue.updated` carrying the new count.
    const fills = await fillNewComments(
      {
        store: this.deps.store,
        forge: (target) => forgeFor(this.deps.forge, target),
        log: this.deps.log,
      },
      repo,
      events,
      { skip: pace > 1 },
    );
    const fresh = unapplied(this.deps.store, events);
    // No await between the check and the append: a repository change can't slip in between.
    if (stale()) return;
    if (fresh.length > 0) this.deps.events.append(fresh);
    // Counted once stored, so a poll that fails halfway looks again.
    this.lookups.take(fetched);
    // A fill failure is counted and surfaced, never swallowed: the degraded events above
    // are already applied, but a rate limit found while filling must still arm the pause
    // (and keep this poll from counting as fully successful), and any other failure is
    // logged with its count instead of vanishing into the degraded events.
    if (fills.failed > 0) {
      this.deps.log?.(
        `github sync ${repo.owner}/${repo.repo}: ${fills.failed} comment fill(s) failed; events degraded to comment counts`,
      );
    }
    if (fills.rateLimitedUntil !== null) throw new GithubRateLimitError(fills.rateLimitedUntil);
  }

  private issueOf(projectId: string, raw: RestIssue): GithubIssue {
    const issue = toGithubIssue(projectId, raw);
    if (issue.body && issue.body.length > BODY_LIMIT) issue.body = issue.body.slice(0, BODY_LIMIT);
    return GithubIssue.parse(issue);
  }

  /**
   * Map a PR and link it to its session: kept from before, the session on its branch, or the one
   * whose command opened it (`openingSession`, looked up a few times at most).
   */
  private prOf(
    projectId: string,
    fetched: FetchedPr,
    prev: GithubPr | undefined,
    links: readonly SessionLink[],
  ): GithubPr {
    const { node } = fetched;
    let sessionId = prev?.sessionId || sessionOfPr(links, node.headRefName, node.number);
    if (!sessionId && this.lookups.due(node)) {
      sessionId = openingSession(this.deps.store, projectId, fetched);
    }
    return GithubPr.parse(toGithubPr(projectId, node, sessionId));
  }

  /**
   * True when an open, unlinked PR's head branch is `branch`: a session just started on it
   * and the next poll should link them.
   */
  hasUnlinkedPr(projectId: string, branch: string): boolean {
    return this.deps.store
      .prs(projectId, "open")
      .some((pr) => pr.sessionId === null && pr.headBranch === branch);
  }

  private hasActiveSessionPr(projectId: string): boolean {
    const sessions = new Map(sessionLinks(this.deps.db, projectId).map((s) => [s.id, s]));
    return this.deps.store.prs(projectId, "open").some((pr) => {
      const session = pr.sessionId ? sessions.get(pr.sessionId) : undefined;
      return session !== undefined && !ENDED.has(session.status);
    });
  }

  private idleMs(): number {
    return this.deps.idleIntervalMs ?? IDLE_INTERVAL_MS;
  }

  private activeMs(): number {
    return this.deps.activeIntervalMs ?? ACTIVE_INTERVAL_MS;
  }

  /**
   * Current quota pace from the client's per-bucket snapshots: the binding bucket (worst
   * remaining fraction among core/graphql) stretches, so a healthy bucket reported by the
   * most recent response can never mask an exhausted one (1 = unstretched).
   */
  private pace(): number {
    const client = this.deps.client as Partial<GithubClient>;
    const snapshots =
      typeof client.rateLimitStates === "function"
        ? client.rateLimitStates()
        : typeof client.rateLimitState === "function"
          ? client.rateLimitState()
          : null;
    return paceMultiplier(snapshots ?? null, this.now());
  }

  private jitter(projectId: string, sequence: number, windowMs: number): number {
    return this.deps.jitterMs
      ? this.deps.jitterMs(projectId, sequence, windowMs)
      : deterministicJitterMs(projectId, sequence, windowMs);
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }
}

/**
 * The `since` to query with: the cursor minus a safety margin. GitHub's listing can return an
 * issue later than issues updated after it, so a cursor taken as-is would skip it forever.
 */
function overlap(since: string): string {
  return new Date(Date.parse(since) - SINCE_OVERLAP_MS).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function maxUpdated(items: Array<{ updated_at: string }>, current: string | null): string | null {
  let max = current;
  for (const item of items) if (!max || item.updated_at > max) max = item.updated_at;
  return max;
}

/**
 * The cursor to keep: never more than the overlap ahead of the last one. A late-listed issue is
 * only re-read while it stays inside the overlap of the cursor, so a cursor that jumped further
 * (a long poll under quota pressure) would skip it for good. Capping re-reads at most one
 * overlap per poll until the backlog is caught up; while polls are short it never binds, so it
 * adds no requests. One second short of the overlap: GitHub's `since` is exclusive.
 */
function cappedSince(next: string | null, prev: string | null): string | null {
  if (!prev || !next) return next ?? prev;
  const cap = Date.parse(prev) + SINCE_OVERLAP_MS - 1000;
  return Date.parse(next) > cap ? new Date(cap).toISOString().replace(/\.\d{3}Z$/, "Z") : next;
}

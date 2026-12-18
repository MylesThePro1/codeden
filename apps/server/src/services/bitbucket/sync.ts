import type {
  BitbucketRepo,
  GithubIssue,
  GithubPr,
  GithubSyncStatus,
  NewEvent,
  Project,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import { errorMessage } from "../errors";
import { diffIssue, diffPr } from "../github/diff";
import { BODY_LIMIT } from "../github/issues";
import {
  ACTIVE_INTERVAL_MS,
  deterministicJitterMs,
  IDLE_INTERVAL_MS,
  MIN_RATE_LIMIT_BACKOFF_MS,
  RESET_STAGGER_WINDOW_MS,
  STAGGER_WINDOW_MS,
  SYNC_TICK_MS,
} from "../github/pacing";
import type { GithubStore, SyncState } from "../github/store";
import { rateLimitPause } from "../github/sync";
import {
  type BitbucketClient,
  BitbucketNotConnectedError,
  BitbucketRateLimitError,
} from "./client";
import {
  type BbCommitStatus,
  type BbIssue,
  type BbPullRequest,
  iso,
  summarizeStatuses,
  toForgeIssue,
  toForgePr,
} from "./map";

export interface BitbucketSyncDeps {
  client: BitbucketClient;
  store: GithubStore;
  events: EventStore;
  /** Projects to sync (only `bitbucket` projects that are not archived are used). */
  projects: () => Project[];
  /** Poll interval with no session PR open (default 60 s). */
  idleIntervalMs?: number;
  /** Poll interval while a session has an open PR (default 15 s). */
  activeIntervalMs?: number;
  /** How often the scheduler checks for due projects (default 5 s). */
  tickMs?: number;
  /** Per-project reschedule jitter (default: deterministic per project and poll). */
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

/** Listings are bounded: recent activity is what the projections show, not whole history. */
const MAX_ISSUE_PAGES = 3;
const MAX_PR_FETCHES = 30;
const MAX_BACKOFF_MS = 15 * 60_000;

/**
 * Polls Bitbucket Cloud for each `bitbucket` project (§9): issues, pull requests and the head
 * commit's statuses (the checks summary), diffed into the same domain events and projections
 * GitHub sync writes. There is no GraphQL rollup on Bitbucket, so checks come from commit
 * statuses only (see `map.ts` for the named gaps). Read-only: no writes are made.
 */
export class BitbucketSync {
  private timer: NodeJS.Timeout | undefined;
  private readonly schedules = new Map<string, Schedule>();
  private readonly running = new Map<string, Promise<void>>();

  constructor(private readonly deps: BitbucketSyncDeps) {}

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
    const project = this.projects().find((p) => p.id === projectId);
    if (project?.kind !== "bitbucket") return Promise.resolve();
    const run = this.runSync(project.id, project.bitbucket).finally(() =>
      this.running.delete(projectId),
    );
    this.running.set(projectId, run);
    return run;
  }

  /** Poll this project at the next scheduler tick (after a manual action). */
  soon(projectId: string): void {
    const schedule = this.schedule(projectId);
    const pause = rateLimitPause(this.deps.store.syncState(projectId));
    if (pause.active && pause.resetAtMs !== null) {
      schedule.nextAt = Math.max(
        schedule.nextAt,
        pause.resetAtMs + this.jitter(projectId, 0, RESET_STAGGER_WINDOW_MS),
      );
      return;
    }
    schedule.nextAt = 0;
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
    if (!this.timer) return;
    const now = this.now();
    for (const project of this.projects()) {
      const schedule = this.schedule(project.id);
      if (now >= schedule.nextAt && !this.running.has(project.id)) {
        void this.syncProject(project.id).catch(() => undefined);
      }
    }
  }

  private projects(): Project[] {
    return this.deps.projects().filter((p) => p.kind === "bitbucket" && p.archivedAt === null);
  }

  private schedule(projectId: string): Schedule {
    let schedule = this.schedules.get(projectId);
    if (!schedule) {
      const pause = rateLimitPause(this.deps.store.syncState(projectId));
      schedule = {
        nextAt:
          pause.active && pause.resetAtMs !== null
            ? pause.resetAtMs + this.jitter(projectId, 0, RESET_STAGGER_WINDOW_MS)
            : 0,
        intervalMs: this.idleMs(),
        failures: 0,
        ticks: 0,
      };
      this.schedules.set(projectId, schedule);
    }
    return schedule;
  }

  private async runSync(projectId: string, repo: BitbucketRepo): Promise<void> {
    const schedule = this.schedule(projectId);
    const state = this.deps.store.syncState(projectId);
    try {
      if (!state.baselineAt) await this.baseline(projectId, repo, state);
      else await this.incremental(projectId, repo, state);
      state.lastError = null;
      state.rateLimitedUntil = null;
      state.lastSyncAt = new Date(this.now()).toISOString();
      schedule.failures = 0;
      schedule.ticks++;
      const baseMs = this.hasActiveSessionPr(projectId) ? this.activeMs() : this.idleMs();
      schedule.intervalMs = baseMs;
      schedule.nextAt =
        this.now() +
        schedule.intervalMs +
        this.jitter(projectId, schedule.ticks, STAGGER_WINDOW_MS);
    } catch (error) {
      schedule.failures++;
      state.lastError = errorMessage(error);
      if (error instanceof BitbucketRateLimitError) {
        const resetAt = Math.max(error.resetAt, this.now() + MIN_RATE_LIMIT_BACKOFF_MS);
        state.rateLimitedUntil = new Date(resetAt).toISOString();
        schedule.nextAt =
          resetAt + this.jitter(projectId, schedule.failures, RESET_STAGGER_WINDOW_MS);
      } else if (error instanceof BitbucketNotConnectedError) {
        schedule.nextAt = this.now() + 5 * 60_000;
      } else {
        schedule.nextAt =
          this.now() + Math.min(this.idleMs() * 2 ** (schedule.failures - 1), MAX_BACKOFF_MS);
        this.deps.log?.(`bitbucket sync ${repo.workspace}/${repo.repo}: ${state.lastError}`);
      }
      throw error;
    } finally {
      this.deps.store.saveSyncState(projectId, state);
    }
  }

  /** First import: recent issues and PRs, as one silent event. */
  private async baseline(projectId: string, repo: BitbucketRepo, state: SyncState): Promise<void> {
    const [rawIssues, prs] = await Promise.all([
      this.listIssues(repo, null),
      this.listPrs(projectId, repo, null),
    ]);
    const issues = rawIssues.map((raw) => this.issueOf(projectId, raw, this.webBase(repo)));
    const linked: NewEvent[] = prs
      .filter((pr) => pr.sessionId !== null)
      .map((pr) => ({
        type: "pr.updated",
        sessionId: pr.sessionId,
        payload: { pr, changes: ["sessionId"] },
      }));
    this.deps.events.append([
      { type: "github.synced", sessionId: null, payload: { projectId, issues, prs } },
      ...linked,
    ]);
    state.since = maxUpdated([...issues, ...prs], state.since);
    // On Bitbucket's clock: items created after this are new, not imported.
    state.baselineAt = state.since ?? new Date(this.now()).toISOString();
  }

  /** Later polls: list recent items, diff against the projections, append the changes. */
  private async incremental(
    projectId: string,
    repo: BitbucketRepo,
    state: SyncState,
  ): Promise<void> {
    const events: NewEvent[] = [];
    const issues: GithubIssue[] = [];
    for (const raw of await this.listIssues(repo, state.since)) {
      const next = this.issueOf(projectId, raw, this.webBase(repo));
      issues.push(next);
      const prev = this.deps.store.issue(projectId, raw.id);
      events.push(...diffIssue(prev, next, { importedBefore: state.baselineAt }));
    }
    const prs = await this.listPrs(projectId, repo, state.since);
    for (const next of prs) {
      const prev = this.deps.store.pr(projectId, next.number);
      events.push(...diffPr(prev, next, { importedBefore: state.baselineAt }));
    }
    state.since = maxUpdated([...issues, ...prs], state.since);
    if (events.length > 0) this.deps.events.append(events);
  }

  private repoPath(repo: BitbucketRepo): string {
    const part = (v: string) => encodeURIComponent(v);
    return `/repositories/${part(repo.workspace)}/${part(repo.repo)}`;
  }

  /**
   * Issues from Bitbucket, newest-updated first: all open-ish states come mixed in the
   * unfiltered listing. Bounded to the first `MAX_ISSUE_PAGES` pages; with `since`, closed
   * issues older than the cursor are dropped.
   */
  private async listIssues(repo: BitbucketRepo, since: string | null): Promise<BbIssue[]> {
    const list = await this.deps.client.paginate<BbIssue>(
      `${this.repoPath(repo)}/issues`,
      { sort: "-updated_on", pagelen: 50 },
      MAX_ISSUE_PAGES,
    );
    return list.filter((i) => {
      if (!since) return true;
      const state = i.state ?? "open";
      const open = state === "new" || state === "open" || state === "on hold";
      return open || (iso(i.updated_on) ?? "") >= since;
    });
  }

  /**
   * Pull requests: every open one (checks refreshed for at most `MAX_PR_FETCHES`), plus merged
   * and declined ones updated since the cursor. A PR whose `updated_on` did not move and whose
   * checks settled is skipped without a detail call.
   */
  private async listPrs(
    projectId: string,
    repo: BitbucketRepo,
    since: string | null,
  ): Promise<GithubPr[]> {
    const path = `${this.repoPath(repo)}/pullrequests`;
    const open = await this.deps.client.paginate<BbPullRequest>(
      path,
      { state: "OPEN", sort: "-updated_on", pagelen: 50 },
      2,
    );
    const ended: BbPullRequest[] = [];
    for (const state of ["MERGED", "DECLINED", "SUPERSEDED"] as const) {
      const page = await this.deps.client.get<{ values: BbPullRequest[] }>(path, {
        state,
        sort: "-updated_on",
        pagelen: 20,
      });
      ended.push(
        ...(page.values ?? []).filter((p) => !since || (iso(p.updated_on) ?? "") >= since),
      );
    }
    const byId = new Map<number, BbPullRequest>();
    for (const pr of [...open, ...ended]) byId.set(pr.id, pr);
    const sessionBranches = this.sessionBranches(projectId);
    const out: GithubPr[] = [];
    let fetched = 0;
    for (const raw of byId.values()) {
      const prev = this.deps.store.pr(projectId, raw.id);
      // Pending checks refresh even when `updated_on` did not move: statuses live on the
      // commit, not the PR. Settled ones wait for a change Bitbucket reports.
      const unchanged =
        prev && iso(raw.updated_on) === prev.updatedAt && prev.checks.state !== "pending";
      if (unchanged) continue;
      if (fetched >= MAX_PR_FETCHES) break;
      fetched++;
      const openish = raw.state === "OPEN";
      const detail = openish ? await this.deps.client.get<BbPullRequest>(`${path}/${raw.id}`) : raw;
      const checks =
        openish && detail.source?.commit?.hash
          ? summarizeStatuses(await this.statuses(repo, detail.source.commit.hash))
          : summarizeStatuses([]);
      out.push(this.prOf(projectId, detail, prev, checks, sessionBranches, this.webBase(repo)));
    }
    return out;
  }

  private async statuses(repo: BitbucketRepo, sha: string): Promise<BbCommitStatus[]> {
    // Pipelines reports its result as a commit status too, so this covers build outcomes.
    return this.deps.client.paginate<BbCommitStatus>(
      `${this.repoPath(repo)}/commit/${encodeURIComponent(sha)}/statuses`,
      { pagelen: 50 },
      2,
    );
  }

  /** The repository's browser URL, for payloads that omit links. */
  private webBase(repo: BitbucketRepo): string {
    return `https://bitbucket.org/${repo.workspace}/${repo.repo}`;
  }

  private issueOf(projectId: string, raw: BbIssue, webBase: string): GithubIssue {
    const issue = toForgeIssue(projectId, raw, webBase);
    if (issue.body && issue.body.length > BODY_LIMIT) issue.body = issue.body.slice(0, BODY_LIMIT);
    return issue;
  }

  /** Map a PR and link it to its session: kept from before, or the session on its branch. */
  private prOf(
    projectId: string,
    raw: BbPullRequest,
    prev: GithubPr | undefined,
    checks: GithubPr["checks"],
    sessionBranches: Set<string>,
    webBase: string,
  ): GithubPr {
    let sessionId = prev?.sessionId ?? null;
    if (!sessionId && raw.source?.branch?.name && sessionBranches.has(raw.source.branch.name)) {
      const session = this.deps.store
        .projectSessions(projectId)
        .filter((s) => s.branch === raw.source?.branch?.name || s.pr?.number === raw.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      sessionId = session?.id ?? null;
    }
    return toForgePr(projectId, raw, sessionId, checks, webBase);
  }

  private sessionBranches(projectId: string): Set<string> {
    const branches = new Set<string>();
    for (const s of this.deps.store.projectSessions(projectId))
      if (s.branch) branches.add(s.branch);
    return branches;
  }

  private hasActiveSessionPr(projectId: string): boolean {
    const ended = new Set(["completed", "failed", "stopped"]);
    const sessions = new Map(this.deps.store.projectSessions(projectId).map((s) => [s.id, s]));
    return this.deps.store.prs(projectId, "open").some((pr) => {
      const session = pr.sessionId ? sessions.get(pr.sessionId) : undefined;
      return session !== undefined && !ended.has(session.status);
    });
  }

  private idleMs(): number {
    return this.deps.idleIntervalMs ?? IDLE_INTERVAL_MS;
  }

  private activeMs(): number {
    return this.deps.activeIntervalMs ?? ACTIVE_INTERVAL_MS;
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

function maxUpdated(
  items: Array<{ updatedAt?: string; updated_at?: string }>,
  current: string | null,
): string | null {
  let max = current;
  for (const item of items) {
    const value = item.updatedAt ?? item.updated_at;
    if (value && (!max || value > max)) max = value;
  }
  return max;
}

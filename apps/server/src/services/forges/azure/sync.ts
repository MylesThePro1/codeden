import type {
  AzureDevOpsRepo,
  GithubIssue,
  GithubPr,
  GithubSyncStatus,
  NewEvent,
  Project,
} from "@codeden/contracts";
import type { Db } from "../../../db/client";
import type { EventStore } from "../../../events/store";
import { errorMessage } from "../../errors";
import { diffIssue, diffPr } from "../../github/diff";
import { BODY_LIMIT } from "../../github/issues";
import {
  ACTIVE_INTERVAL_MS,
  deterministicJitterMs,
  IDLE_INTERVAL_MS,
  MIN_RATE_LIMIT_BACKOFF_MS,
  RESET_STAGGER_WINDOW_MS,
  STAGGER_WINDOW_MS,
  SYNC_TICK_MS,
} from "../../github/pacing";
import { branchesOf, sessionLinks, sessionOfPr } from "../../github/session-links";
import type { GithubStore, SyncState } from "../../github/store";
import { rateLimitPause } from "../../github/sync";
import type { AzureDevOpsService } from "./service";

export interface AzureSyncDeps {
  service: AzureDevOpsService;
  store: GithubStore;
  db: Db;
  events: EventStore;
  projects: () => Project[];
  idleIntervalMs?: number;
  activeIntervalMs?: number;
  tickMs?: number;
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

const MAX_BACKOFF_MS = 15 * 60_000;

export class AzureSync {
  private timer: NodeJS.Timeout | undefined;
  private readonly schedules = new Map<string, Schedule>();
  private readonly running = new Map<string, Promise<void>>();

  constructor(private readonly deps: AzureSyncDeps) {}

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

  syncProject(projectId: string): Promise<void> {
    const inFlight = this.running.get(projectId);
    if (inFlight) return inFlight;
    const project = this.deps.projects().find((p) => p.id === projectId);
    if (!project) return Promise.resolve();
    const run = this.runSync(project).finally(() => this.running.delete(projectId));
    this.running.set(projectId, run);
    return run;
  }

  soon(projectId: string): void {
    const schedule = this.schedule(projectId);
    const state = this.deps.store.syncState(projectId);
    const pause = rateLimitPause(state);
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
    void this.tickAsync();
  }

  private async tickAsync(): Promise<void> {
    const now = this.now();
    const connection = await this.deps.service.connection().catch(() => null);
    if (!connection?.configured) return;
    for (const project of this.deps.projects()) {
      const repo = await this.deps.service.repoForProject(project).catch(() => null);
      if (!repo) continue;
      const schedule = this.schedule(project.id);
      if (now >= schedule.nextAt && !this.running.has(project.id)) {
        void this.syncProject(project.id).catch(() => undefined);
      }
    }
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

  private async runSync(project: Project): Promise<void> {
    const projectId = project.id;
    const schedule = this.schedule(projectId);
    const state = this.deps.store.syncState(projectId);
    try {
      const connection = await this.deps.service.connection();
      if (!connection.configured) return;
      const repo = await this.deps.service.repoForProject(project);
      if (!repo) return;
      if (!state.baselineAt) await this.baseline(projectId, project, repo, state);
      else await this.incremental(projectId, project, repo, state);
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
      schedule.nextAt =
        this.now() + Math.min(this.idleMs() * 2 ** (schedule.failures - 1), MAX_BACKOFF_MS);
      this.deps.log?.(`azure sync ${project.name}: ${state.lastError}`);
      throw error;
    } finally {
      this.deps.store.saveSyncState(projectId, state);
    }
  }

  private async baseline(
    projectId: string,
    project: Project,
    repo: AzureDevOpsRepo,
    state: SyncState,
  ): Promise<void> {
    const prResult = await this.deps.service.pullRequests(project, { state: "all", limit: 50 });
    const issueResult = await this.deps.service.workItems(project, { limit: 50 });
    const issues = issueResult.issues.map((i) => {
      if (i.body && i.body.length > BODY_LIMIT) i.body = i.body.slice(0, BODY_LIMIT);
      return i;
    });
    const prs = prResult.prs;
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
    state.baselineAt = state.since ?? new Date(this.now()).toISOString();
  }

  private async incremental(
    projectId: string,
    project: Project,
    repo: AzureDevOpsRepo,
    state: SyncState,
  ): Promise<void> {
    const events: NewEvent[] = [];
    const issues: GithubIssue[] = [];
    const issueResult = await this.deps.service.workItems(project, { limit: 50 });
    for (const raw of issueResult.issues) {
      const next = raw;
      if (next.body && next.body.length > BODY_LIMIT) next.body = next.body.slice(0, BODY_LIMIT);
      issues.push(next);
      const prev = this.deps.store.issue(projectId, raw.number);
      events.push(...diffIssue(prev, next, { importedBefore: state.baselineAt }));
    }
    const prResult = await this.deps.service.pullRequests(project, { state: "all", limit: 50 });
    for (const next of prResult.prs) {
      const prev = this.deps.store.pr(projectId, next.number);
      events.push(...diffPr(prev, next, { importedBefore: state.baselineAt }));
    }
    state.since = maxUpdated([...issues, ...prResult.prs], state.since);
    if (events.length > 0) this.deps.events.append(events);
  }

  private hasActiveSessionPr(projectId: string): boolean {
    const ended = new Set(["completed", "failed", "stopped"]);
    const sessions = new Map(sessionLinks(this.deps.db, projectId).map((s) => [s.id, s]));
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

function maxUpdated(items: Array<{ updatedAt?: string }>, current: string | null): string | null {
  let max = current;
  for (const item of items) {
    const value = item.updatedAt;
    if (value && (!max || value > max)) max = value;
  }
  return max;
}

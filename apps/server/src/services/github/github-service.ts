import {
  type CreateGithubIssueRequest,
  forgeOf,
  type GitHubRepo,
  type GithubConnection,
  type GithubIssue,
  type GithubIssueDetails,
  type GithubIssuesResponse,
  type GithubLabelRequest,
  type GithubPr,
  type GithubPrDetails,
  type GithubPrDiff,
  type GithubPrsResponse,
  type GithubSyncStatus,
  type IssueTracker,
  isFactoryMode,
  isLocalWorkUrl,
  type MergeFixReport,
  type MergeFixRun,
  type MergePrRequest,
  type MergePrResponse,
  type Notice,
  PrMergeState,
  type Project,
  parseGithubPrId,
  type RawEventEnvelope,
  type SendWorkQueueItemToPmRequest,
  type SendWorkQueueItemToPmResponse,
  type Session,
  type SessionGithubResponse,
  type SetIssueStateRequest,
  type StartWorkQueueFactoryItemRequest,
  type StartWorkQueueFactoryItemResponse,
  type TriageIssueRequest,
  type TriageIssueResult,
  WORK_QUEUE_STALE_AFTER_MS,
  type WorkQueueChecks,
  type WorkQueueEntry,
  type WorkQueueProject,
  type WorkQueueQuery,
  type WorkQueueResponse,
} from "@codeden/contracts";
import type { Db } from "../../db/client";
import type { EventStore } from "../../events/store";
import type { SettingsStore } from "../../settings-store";
import type { ArtifactService } from "../artifacts";
import { badRequest, conflict, errorMessage, notFound, ServiceError } from "../errors";
import type { Exec } from "../exec";
import { attachAzureEvidence } from "../forges/azure/evidence";
import type { AzureDevOpsService } from "../forges/azure/service";
import type { GitBroker } from "../git-broker";
import type { InboxService } from "../inbox-service";
import type { CommentBy } from "../local-work/items";
import type { LocalWork } from "../local-work/service";
import type { NoticeDraft } from "../orchestration/notices";
import type { ProjectService } from "../projects/project-service";
import type { RunnerDeps } from "../runner-port";
import { runnerForSession, toServiceError } from "../runner-port";
import type { SecretStore } from "../secrets";
import type { SessionRepo } from "../sessions/repo";
import { sessionWorkdir } from "../sessions/workdir";
import { fromTrackerIssue, fromTrackerIssueDetails } from "../tracker/issue-shape";
import { TrackerRegistry } from "../tracker/tracker-registry";
import { remoteWorkspaceFs } from "../workspace-fs/workspace-fs";
import { type AttachEvidenceInput, type AttachEvidenceResult, attachEvidence } from "./attach";
import { GithubAuth } from "./auth";
import { GithubClient } from "./client";
import { PrFollowUp } from "./follow-up";
import { type ForgeSource, forgeFor, githubForge } from "./forge";
import { fetchPullRequests } from "./graphql";
import * as issues from "./issues";
import { MergeFixService, type MergeFixSessionPort } from "./merge-fix-service";
import { mergeConflicted } from "./merge-refusal";
import { PrFilesCache, readPrInfo, withoutPatch } from "./pr-files";
import {
  type CreatePullRequestInput,
  type CreatePullRequestResult,
  createPullRequest,
  pullRequestBody,
  pushBranch,
  recordFetchedPr,
  refreshPr,
} from "./pull-requests";
import { PrReviewInbox } from "./review-inbox";
import { EMPTY_CHECKS, rowToIssue, rowToPr } from "./rows";
import { GithubStore, type IssueStateFilter, type WorkQueueCursor } from "./store";
import { GithubSync, rateLimitPause } from "./sync";
import {
  decidedIssues,
  resolveClosedDecisions,
  resolveClosedTriage,
  syncedIssues,
  triagedIssues,
} from "./triage-inbox";

/**
 * The PM notice rail the work queue's send-to-PM action uses: the orchestration service's
 * notice store + wake scheduler, structurally. Lazy because orchestration is created after
 * GitHub in the container (the same pattern automations use).
 */
export interface WorkQueuePmRail {
  notify(draft: NoticeDraft, wake: boolean): Notice | undefined;
  hasUndeliveredNotice(projectId: string, idPrefix: string): boolean;
  noticesWithIdPrefix(projectId: string, idPrefix: string): Notice[];
}

/**
 * The Bitbucket read surface the forge-shaped routes delegate to for `bitbucket` projects
 * (`BitbucketService` satisfies it structurally). Writes stay GitHub-only in this slice.
 */
export interface BitbucketReads {
  connection(): Promise<GithubConnection>;
  syncStatus(projectId: string): GithubSyncStatus;
  syncNow(projectId: string): Promise<void>;
}

/** The factory rail the work queue's start action uses: item lookup, admit and tick. */
export interface WorkQueueFactoryRail {
  itemForWork(
    projectId: string,
    kind: "issue" | "pr",
    number: number,
  ): { id: string; stage: string } | null;
  admit(projectId: string, itemId: string): Promise<unknown>;
  tick(projectId: string): Promise<unknown>;
  /**
   * Take the entry in now (the real factory): admits an ignored item, reports one already
   * there, or takes an issue the loop never picked up on its own. Older rails may lack it;
   * the action then falls back to item lookup, admit and tick.
   */
  takeIn?(
    projectId: string,
    kind: "issue" | "pr",
    number: number,
  ): Promise<StartWorkQueueFactoryItemResponse>;
}

export interface GithubServiceDeps extends RunnerDeps {
  db: Db;
  store: EventStore;
  projects: ProjectService;
  repo: SessionRepo;
  artifacts: ArtifactService;
  inbox: InboxService;
  exec: Exec;
  secrets: SecretStore;
  /** Gitea forges for projects on a Gitea server (§9 Forges); absent when not wired. */
  gitea?: ForgeSource["gitea"];
  /** Answers for projects whose work is kept on this computer (§9, Local projects). */
  local: LocalWork;
  /** CodeDen's data directory: its credential files are never attached as evidence (§15). */
  home?: string;
  /** Brokers push credentials for runners that don't share this disk (§9.2). */
  git?: GitBroker;
  /** `fetch` for Octokit and the API base URL (tests point them at a fake GitHub). */
  fetch?: typeof fetch;
  baseUrl?: string;
  /** Session starter for merge-fix runs (#130); container wires the real session service. */
  mergeFixSessions?: MergeFixSessionPort;
  /** Reads the automatic merge-fix switch (`sessions.autoMergeFix`); absent means on. */
  settings?: Pick<SettingsStore, "get">;
  /** Poll intervals (ms): idle (default 60 s) and while a session PR is open (default 15 s). */
  idleIntervalMs?: number;
  activeIntervalMs?: number;
  /** Reschedule jitter override for tests (default: deterministic per project, see pacing.ts). */
  syncJitterMs?: (projectId: string, sequence: number, windowMs: number) => number;
  /** The PM notice rail for the work queue's send-to-PM action (created after GitHub). */
  pmRail?: () => WorkQueuePmRail;
  /** The factory rail for the work queue's start-factory-item action. */
  factoryRail?: () => WorkQueueFactoryRail;
  /** Bitbucket reads for `bitbucket` projects (container wires the real service). */
  bitbucket?: BitbucketReads;
  /** Azure DevOps reads and the work-item tracker adapter (#265); absent when not wired. */
  azure?: AzureDevOpsService;
  log?: (message: string) => void;
}

/**
 * Issues and pull requests for CodeDen (§9): connection state, GitHub sync, and the operations
 * agents, PMs and the UI share. A project whose work is kept on this computer gets the same
 * answers from `LocalWork`. Every method that needs one or the other takes a project id and fails
 * with `409 not_a_github_project` for a folder that isn't a git repository, and with
 * `409 github_not_connected` for a GitHub project without a token; list reads never fail for those
 * reasons (they return the projection and the state).
 */
export class GithubService {
  readonly auth: GithubAuth;
  readonly client: GithubClient;
  readonly data: GithubStore;
  readonly sync: GithubSync;
  /**
   * Issue trackers by project (#180): GitHub, and Azure DevOps for projects whose origin is
   * an Azure remote (#265).
   */
  readonly trackers: TrackerRegistry;
  /** Autogo merge-conflict fixing (#130): the owner's conflicting Merge click and its runs. */
  readonly mergeFix: MergeFixService;
  private readonly followUp: PrFollowUp;
  private readonly reviewInbox: PrReviewInbox;
  private readonly prFiles: PrFilesCache;
  private readonly forgeSource: ForgeSource;
  private unsubscribe: (() => void) | undefined;

  constructor(private readonly deps: GithubServiceDeps) {
    this.auth = new GithubAuth({ exec: deps.exec, secrets: deps.secrets });
    this.client = new GithubClient({ auth: this.auth, fetch: deps.fetch, baseUrl: deps.baseUrl });
    this.forgeSource = { client: this.client, ...(deps.gitea ? { gitea: deps.gitea } : {}) };
    this.data = new GithubStore(deps.db);
    this.sync = new GithubSync({
      client: this.client,
      forge: this.forgeSource,
      store: this.data,
      db: deps.db,
      events: deps.store,
      projects: () => deps.projects.list(),
      idleIntervalMs: deps.idleIntervalMs,
      activeIntervalMs: deps.activeIntervalMs,
      jitterMs: deps.syncJitterMs,
      log: deps.log,
    });
    this.trackers = new TrackerRegistry({
      projects: () => deps.projects.list(),
      github: this,
      ...(deps.azure ? { azure: deps.azure } : {}),
    });
    this.followUp = new PrFollowUp({
      client: this.client,
      data: this.data,
      repo: deps.repo,
      runner: deps.runner,
      runners: deps.runners,
      inbox: deps.inbox,
      repoOf: (projectId) => this.repoOrNull(projectId),
      log: deps.log,
    });
    this.reviewInbox = new PrReviewInbox({ inbox: deps.inbox, repo: deps.repo });
    this.prFiles = new PrFilesCache(this.client);
    this.mergeFix = new MergeFixService({
      db: deps.db,
      store: deps.store,
      repo: deps.repo,
      projects: deps.projects,
      runner: deps.runner,
      runners: deps.runners,
      github: {
        getPrStatus: (projectId, number) => this.getPrStatus(projectId, number),
        mergePr: (id, req) => this.mergePr(id, req),
        commentOnIssue: (projectId, number, body) => this.commentOnIssue(projectId, number, body),
      },
      ...(deps.mergeFixSessions ? { sessions: deps.mergeFixSessions } : {}),
      log: deps.log,
    });
  }

  /**
   * Follow PR and issue events (merge follow-up, the `pr_review` inbox item, triage decisions of
   * closed issues) and, unless `sync: false`, poll GitHub projects. Triage decisions whose issue
   * was already closed when it starts resolve now.
   */
  start(opts: { sync?: boolean } = {}): void {
    this.mergeFix.start();
    this.unsubscribe ??= this.deps.store.subscribe((events) => {
      this.followUp.onEvents(events);
      this.linkSoon(events);
      const prs = events.some((e) => e.type.startsWith("pr."));
      const closed = syncedIssues(events).filter((i) => i.state === "closed");
      if (!prs && closed.length === 0) return;
      // After commit, never inside the store's notification.
      setImmediate(() => {
        if (prs) this.inboxSafely("review inbox", () => this.reviewInbox.onEvents(events));
        this.inboxSafely("triage inbox", () => resolveClosedTriage(this.deps.inbox, closed));
        this.inboxSafely("decision inbox", () => resolveClosedDecisions(this.deps.inbox, closed));
      });
    });
    this.inboxSafely("triage inbox", () =>
      resolveClosedTriage(this.deps.inbox, triagedIssues(this.deps.inbox, this.data)),
    );
    this.inboxSafely("decision inbox", () =>
      resolveClosedDecisions(this.deps.inbox, decidedIssues(this.deps.inbox, this.data)),
    );
    if (opts.sync !== false) this.sync.start();
  }

  private inboxSafely(what: string, fn: () => void): void {
    try {
      fn();
    } catch (error) {
      this.deps.log?.(`github: ${what}: ${errorMessage(error)}`);
    }
  }

  /**
   * A session that starts on (or moves to) the head branch of an open PR nobody owns yet gets
   * that PR at the next scheduler tick instead of waiting for the next poll.
   */
  private linkSoon(events: RawEventEnvelope[]): void {
    for (const e of events) {
      if (e.type !== "session.created" && e.type !== "session.updated") continue;
      const { session } = e.payload as { session?: Session };
      if (!session?.projectId || !session.branch || session.pr) continue;
      if (this.sync.hasUnlinkedPr(session.projectId, session.branch)) {
        this.sync.soon(session.projectId);
      }
    }
  }

  stop(): void {
    this.mergeFix.stop();
    this.sync.stop();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  /** Whether GitHub is reachable with the user's `gh` login or keychain token. */
  connection(): Promise<GithubConnection> {
    return githubForge(this.forgeSource).connection();
  }

  /** The connection of a project's own forge: GitHub, or the Gitea server it is on. */
  private async connectionFor(project: Project): Promise<GithubConnection> {
    if (project.kind !== "github") return localConnection();
    try {
      return await forgeFor(this.forgeSource, project.github).connection();
    } catch (error) {
      return {
        connected: false,
        source: null,
        login: null,
        message: error instanceof ServiceError ? error.message : errorMessage(error),
      };
    }
  }

  // ------------------------------------------------------------ issues (PM tools, UI)

  /** Issues from the projection (synced in the background); `labels` must all match. */
  async listIssues(
    projectId: string,
    opts: { state?: IssueStateFilter; labels?: string[]; limit?: number } = {},
  ): Promise<GithubIssue[]> {
    this.assertTracked(projectId);
    const all = this.data.issues(
      projectId,
      opts.state ?? "open",
      opts.labels?.length ? 500 : (opts.limit ?? 100),
    );
    const wanted = opts.labels ?? [];
    return all.filter((i) => wanted.every((l) => i.labels.includes(l))).slice(0, opts.limit ?? 100);
  }

  /** One issue, fresh from GitHub, with its latest comments. */
  async getIssue(projectId: string, number: number): Promise<GithubIssueDetails> {
    if (this.azureProject(projectId)) {
      const tracker = await this.azureTracker(projectId);
      return githubIssueDetails(fromTrackerIssueDetails(await tracker.getIssue(number)));
    }
    if (this.local(projectId)) return this.deps.local.items.details(projectId, number);
    return issues.getIssueDetails(this.issueDeps(), projectId, this.githubRepo(projectId), number);
  }

  async triageIssue(
    projectId: string,
    number: number,
    req: TriageIssueRequest,
  ): Promise<TriageIssueResult> {
    if (this.azureProject(projectId)) {
      throw conflict(
        "Triage decisions are not supported for Azure DevOps work items yet",
        "triage_unsupported",
      );
    }
    if (this.local(projectId)) return this.deps.local.items.triage(projectId, number, req);
    return issues.triageIssue(this.issueDeps(), projectId, this.githubRepo(projectId), number, req);
  }

  async createIssue(projectId: string, req: CreateGithubIssueRequest): Promise<GithubIssue> {
    if (this.azureProject(projectId)) {
      const tracker = await this.azureTracker(projectId);
      const ref = await tracker.createIssue({
        title: req.title,
        body: req.body,
        labels: req.labels,
      });
      if (ref.number === null) {
        throw new ServiceError(502, "azure_error", "Azure DevOps created a work item with no id");
      }
      return githubIssue(fromTrackerIssue(await tracker.getIssue(ref.number)));
    }
    if (this.local(projectId)) return this.deps.local.items.create(projectId, req);
    return issues.createIssue(this.issueDeps(), projectId, this.githubRepo(projectId), req);
  }

  async commentOnIssue(
    projectId: string,
    number: number,
    body: string,
    by: CommentBy = "codeden",
  ): Promise<{ id: number; url: string }> {
    if (this.azureProject(projectId)) {
      const tracker = await this.azureTracker(projectId);
      if (!tracker.capabilities().comments) {
        throw conflict("This issue tracker cannot comment on issues", "tracker_unsupported");
      }
      const posted = await tracker.comment(number, body);
      const id = Number(posted.id);
      return { id: Number.isInteger(id) ? id : 0, url: posted.url };
    }
    if (this.local(projectId)) return this.deps.local.items.comment(projectId, number, body, by);
    return issues.commentOnIssue(this.issueDeps(), this.githubRepo(projectId), number, body);
  }

  async labelIssue(
    projectId: string,
    number: number,
    req: GithubLabelRequest,
  ): Promise<GithubIssue> {
    if (this.azureProject(projectId)) {
      const tracker = await this.azureTracker(projectId);
      if (!tracker.capabilities().labels) {
        throw conflict("This issue tracker cannot label issues", "tracker_unsupported");
      }
      await tracker.setLabels(number, { add: req.add, remove: req.remove });
      return githubIssue(fromTrackerIssue(await tracker.getIssue(number)));
    }
    if (this.local(projectId)) return this.deps.local.items.label(projectId, number, req);
    return issues.labelIssue(this.issueDeps(), projectId, this.githubRepo(projectId), number, req);
  }

  /** Close or reopen a work item kept here (or on Azure DevOps); on GitHub that is done on GitHub. */
  async setIssueState(
    projectId: string,
    number: number,
    req: SetIssueStateRequest,
  ): Promise<GithubIssue> {
    if (this.azureProject(projectId)) {
      const tracker = await this.azureTracker(projectId);
      if (req.state === "open") {
        await tracker.setStatus(number, "started");
      } else {
        const canceled = req.reason === "not_planned";
        if (canceled && !tracker.capabilities().stateReasons) {
          await tracker.setStatus(number, "completed");
        } else {
          await tracker.setStatus(number, canceled ? "canceled" : "completed");
        }
      }
      return githubIssue(fromTrackerIssue(await tracker.getIssue(number)));
    }
    if (this.local(projectId)) return this.deps.local.items.setState(projectId, number, req);
    throw conflict("Close or reopen this issue on GitHub", "on_github");
  }

  // ------------------------------------------------------------ pull requests

  listPrs(projectId: string, state: IssueStateFilter = "open", limit = 100): GithubPr[] {
    this.assertTracked(projectId);
    return this.data.prs(projectId, state, limit);
  }

  /** A PR's state, checks, reviews and mergeability; re-read from GitHub unless `cached`. */
  async getPrStatus(
    projectId: string,
    number: number,
    opts: { cached?: boolean } = {},
  ): Promise<GithubPr> {
    const azure = this.azureProject(projectId);
    if (azure) {
      const cached = this.data.pr(projectId, number);
      if (opts.cached && cached) return cached;
      const { service } = this.azureTarget(projectId);
      return (await service.pullRequest(azure, number)).pr;
    }
    const local = this.local(projectId);
    if (local) {
      const { changes } = this.deps.local;
      return (await changes.look(local, changes.get(projectId, number), { check: true })).pr;
    }
    const repo = this.githubRepo(projectId);
    const cached = this.data.pr(projectId, number);
    if (opts.cached && cached) return cached;
    return refreshPr(this.prDeps(), projectId, repo, number);
  }

  /** `/api/prs/:id`: status plus body, size and every changed file (without patches). */
  async getPrDetails(prId: string, opts: { factory?: boolean } = {}): Promise<GithubPrDetails> {
    const { projectId, number } = this.parsePrId(prId);
    const azure = this.azureProject(projectId);
    if (azure) {
      const { service } = this.azureTarget(projectId);
      const { details } = await service.pullRequestDetails(azure, number);
      return { ...details, mergeFix: this.mergeFix.latestForPr(projectId, number) };
    }
    const local = this.local(projectId);
    if (local) return this.deps.local.changes.details(local, number);
    if (opts.factory) {
      // One fresh snapshot for the final decision, including the head,
      // checks and merge state. No second lookup against a different head.
      const read = (await this.factoryPrReads(projectId, [number])).get(number);
      if (read) return read();
    }
    const repo = this.githubRepo(projectId);
    const pr = await refreshPr(this.prDeps(), projectId, repo, number);
    const [info, files] = await Promise.all([
      readPrInfo(this.client, repo, number),
      this.prFiles.get(repo, number, pr),
    ]);
    return {
      ...pr,
      body: info.body,
      additions: info.additions,
      deletions: info.deletions,
      changedFiles: info.changedFiles,
      mergeState: PrMergeState.parse(info.mergeableState),
      mergeFix: this.mergeFix.latestForPr(projectId, number),
      files: files.map(withoutPatch),
    };
  }

  /** One GraphQL snapshot per 20 factory PRs. Record it on arrival so a slow
   * file read never overwrites a later push. Fetch file lists on demand. */
  async factoryPrReads(projectId: string, numbers: number[]) {
    const repo = this.githubRepo(projectId);
    const rows = await fetchPullRequests(this.client, repo.owner, repo.repo, numbers, true);
    const reads = new Map<number, () => Promise<GithubPrDetails>>();
    for (const row of rows) {
      const { number, body, additions, deletions, changedFiles, mergeStateStatus } = row.node;
      if (additions == null || deletions == null || changedFiles == null || !mergeStateStatus)
        continue;
      const pr = recordFetchedPr(this.prDeps(), projectId, row);
      reads.set(number, async () => ({
        ...pr,
        body,
        additions,
        deletions,
        changedFiles,
        mergeState: PrMergeState.parse(mergeStateStatus.toLowerCase()),
        files: await this.prFiles.metadata(repo, number, pr),
      }));
    }
    return reads;
  }

  /** `/api/prs/:id/diff`: every changed file with its patch, at the PR's current head. */
  async getPrDiff(prId: string): Promise<GithubPrDiff> {
    const { projectId, number } = this.parsePrId(prId);
    const azure = this.azureProject(projectId);
    if (azure) {
      const { service } = this.azureTarget(projectId);
      return (await service.pullRequestDiff(azure, number)).diff;
    }
    const local = this.local(projectId);
    if (local) return this.deps.local.changes.diff(local, number);
    const repo = this.githubRepo(projectId);
    const info = await readPrInfo(this.client, repo, number);
    const files = await this.prFiles.get(repo, number, info);
    return { headSha: info.headSha, changedFiles: info.changedFiles, files };
  }

  /**
   * The owner's Merge click (`POST /api/prs/:id/merge`, #130): a conflicting PR starts (or
   * rejoins) its one merge-fix run instead of a doomed merge attempt; anything else merges
   * through the normal rail. When GitHub refuses that merge for conflicts (the base moved
   * between the read and the call), the PR is read again and the fixer starts for it too.
   * With `sessions.autoMergeFix` off no fixer starts and the merge is attempted as before.
   * Factory/internal merges keep using {@link mergePr} directly.
   */
  async requestMerge(prId: string, req: MergePrRequest): Promise<MergePrResponse> {
    const { projectId, number } = this.parsePrId(prId);
    // The merge fixer works on GitHub's pull requests; a change kept here reports its own conflict.
    if (this.azureProject(projectId)) return this.mergePr(prId, req);
    if (this.local(projectId)) return this.mergePr(prId, req);
    const pr = await this.getPrStatus(projectId, number);
    if (pr.state === "open" && pr.mergeable === "conflicting" && this.autoMergeFix()) {
      const mergeFix = await this.mergeFix.requestFix(pr, req);
      return { merged: false, sha: null, mergeFix };
    }
    try {
      return await this.mergePr(prId, req);
    } catch (error) {
      // GitHub may refuse the merge over conflicts the status read did not show yet: only a
      // fresh read that still says conflicting starts the fixer (a head that moved and is
      // now mergeable just surfaces GitHub's error).
      if (!this.autoMergeFix() || !mergeConflicted(error)) throw error;
      const fresh = await this.getPrStatus(projectId, number).catch(() => null);
      if (!fresh) throw error;
      if (fresh.state !== "open" || fresh.mergeable !== "conflicting") throw error;
      const mergeFix = await this.mergeFix.requestFix(fresh, req);
      return { merged: false, sha: null, mergeFix };
    }
  }

  /** Whether the Merge click fixes conflicts by itself (`sessions.autoMergeFix`, default on). */
  private autoMergeFix(): boolean {
    return this.deps.settings?.get().sessions.autoMergeFix ?? true;
  }

  /** A fixer session's progress report (`report_merge_fix`, #130). */
  reportMergeFix(sessionId: string, report: MergeFixReport): Promise<MergeFixRun | null> {
    return this.mergeFix.report(sessionId, report);
  }

  /** Merge a PR (squash by default); the merge follow-up runs from the `pr.merged` event. */
  async mergePr(prId: string, req: MergePrRequest): Promise<MergePrResponse> {
    const { projectId, number } = this.parsePrId(prId);
    const azure = this.azureProject(projectId);
    if (azure) {
      const { service } = this.azureTarget(projectId);
      const { pr } = await service.mergePullRequest(azure, number, {
        ...((req.commitMessage ?? req.commitTitle)
          ? { commitMessage: req.commitMessage ?? req.commitTitle }
          : {}),
      });
      return { merged: pr.state === "merged", sha: null };
    }
    const local = this.local(projectId);
    if (local) {
      const { sha = null, commitTitle: title } = req;
      const merged = await this.deps.local.merges.merge(local, number, { sha, title, by: "user" });
      return { merged: true, sha: merged.sha };
    }
    const repo = this.githubRepo(projectId);
    const res = await this.client.run((octokit) =>
      octokit.rest.pulls.merge({
        owner: repo.owner,
        repo: repo.repo,
        pull_number: number,
        merge_method: req.method,
        ...(req.sha ? { sha: req.sha } : {}),
        ...(req.commitTitle ? { commit_title: req.commitTitle } : {}),
        ...(req.commitMessage ? { commit_message: req.commitMessage } : {}),
      }),
    );
    await refreshPr(this.prDeps(), projectId, repo, number).catch((error: unknown) =>
      this.deps.log?.(`github: refresh after merge: ${errorMessage(error)}`),
    );
    return { merged: res.data.merged, sha: res.data.sha ?? null };
  }

  /** Close a pull request of a project whose work is kept here, without merging it. */
  closePr(prId: string): GithubPr {
    const { projectId, number } = this.parsePrId(prId);
    if (this.azureProject(projectId)) {
      throw conflict("Close this pull request in Azure DevOps", "azure_ui");
    }
    const local = this.local(projectId);
    if (!local) throw conflict("Close this pull request on GitHub", "on_github");
    return this.deps.local.changes.close(local, number);
  }

  /** Undo a merged change of a project whose work is kept here, with a commit of its own. */
  async undoPr(prId: string): Promise<{ sha: string }> {
    const { projectId, number } = this.parsePrId(prId);
    if (this.azureProject(projectId)) {
      throw conflict("Revert this pull request in Azure DevOps", "azure_ui");
    }
    const local = this.local(projectId);
    if (!local) throw conflict("Revert this pull request on GitHub", "on_github");
    return this.deps.local.merges.undo(local, number);
  }

  // ------------------------------------------------------------ agent tools

  /** `create_pull_request`: push the session's branch and open or update its PR. */
  async createPullRequest(
    sessionId: string,
    input: CreatePullRequestInput,
  ): Promise<CreatePullRequestResult> {
    const session = this.deps.repo.get(sessionId);
    if (session.role === "agent" && session.autonomy === "read_only") {
      throw conflict(
        "This session has read-only permissions: it cannot commit, push or open a pull request",
        "read_only",
      );
    }
    const azure = this.azureProject(session.projectId);
    if (azure) return this.createAzurePullRequest(session, azure, input);
    const local = this.local(session.projectId);
    if (local) return this.deps.local.changes.submit(local, session, input);
    // A fixer never pushes past its stops (#130): a reported or worktree-detected protected
    // conflict, unresolved paths, or a PR that closed/merged under it refuses the push here,
    // before the runner is asked to push anything.
    const refusal = await this.mergeFix.pushRefusal(session.id);
    if (refusal) throw conflict(refusal.message, refusal.code);
    const repo = this.githubRepo(session.projectId);
    const result = await createPullRequest(this.prDeps(), session, repo, input);
    if (result.forcePushed) await this.mergeFix.noteForcePushed(session.id);
    else this.mergeFix.notePushed(session.id);
    if (session.projectId) this.sync.soon(session.projectId);
    return result;
  }

  /**
   * `create_pull_request` for an Azure-backed project: push the session branch through its
   * runner, then create or update the Azure pull request and link it to the session.
   */
  private async createAzurePullRequest(
    session: Session,
    project: Project,
    input: CreatePullRequestInput,
  ): Promise<CreatePullRequestResult> {
    const { service } = this.azureTarget(project.id);
    const branch = session.branch;
    if (!branch) {
      throw conflict("This session has no branch to open a pull request from", "no_branch");
    }
    const base = input.base ?? session.baseBranch ?? project.defaultBranch;
    if (!base) {
      throw conflict(
        "This project has no default branch to open a pull request into",
        "no_base_branch",
      );
    }
    if (branch === base) {
      throw conflict(
        `The session works on ${base} itself; a pull request needs its own branch`,
        "same_branch",
      );
    }
    const cwd = sessionWorkdir(session);
    const runner = runnerForSession(this.deps, session.id);
    let commit: string | null = null;
    let forcePushed = false;
    try {
      const status = await runner.request({ name: "git.status", cwd }, 30_000);
      if (status.files.length > 0) {
        if (!input.commitMessage) {
          throw badRequest(
            `There are ${status.files.length} uncommitted change(s). Commit them first or pass commitMessage.`,
            "uncommitted_changes",
          );
        }
        commit = (
          await runner.request(
            { name: "git.commit", cwd, message: input.commitMessage },
            5 * 60_000,
          )
        ).commit;
      }
      // No brokered credential here: the Azure PAT stays in REST Authorization headers only.
      forcePushed = await pushBranch(runner, session, cwd, branch, undefined);
    } catch (error) {
      throw toServiceError(error);
    }
    const issue = input.issue ?? session.issue?.number ?? null;
    const tracker = await this.trackers.forProjectId(project.id).catch(() => null);
    const issueText =
      issue !== null && tracker
        ? tracker.closingKeywordFor(issue)
        : issue !== null
          ? `Fixes AB#${issue}`
          : null;
    const text = input.body ?? "";
    const withIssue =
      issueText &&
      !new RegExp(`\\b${issueText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text)
        ? [text.trim(), issueText].filter(Boolean).join("\n\n")
        : text;
    const description = pullRequestBody(withIssue, null, session);
    const open = await service.pullRequests(project, { state: "open", limit: 100 });
    const existing = open.prs.find((pr) => pr.headBranch === branch && pr.baseBranch === base);
    let number: number;
    let url: string;
    let state: GithubPr["state"];
    if (existing) {
      const updated = await service.updatePullRequest(project, existing.number, {
        title: input.title,
        description,
        ...(input.draft !== undefined ? { isDraft: input.draft } : {}),
      });
      number = updated.pr.number;
      url = updated.pr.url;
      state = updated.pr.state;
    } else {
      const created = await service.createPullRequest(project, {
        title: input.title,
        description,
        sourceBranch: branch,
        targetBranch: base,
        ...(input.draft !== undefined ? { draft: input.draft } : {}),
      });
      number = created.pr.number;
      url = created.pr.url;
      state = created.pr.state;
    }
    const issueRow = issue !== null ? this.data.issue(project.id, issue) : undefined;
    this.deps.repo.update(session.id, (s) => ({
      ...s,
      pr: { number, url, state, title: input.title },
      issue: s.issue ?? (issueRow ? { number: issueRow.number, url: issueRow.url } : s.issue),
    }));
    return {
      number,
      url,
      state,
      created: !existing,
      branch,
      base,
      commit,
      forcePushed,
    };
  }

  /** `attach_evidence`: files to the evidence branch plus a comment on the PR or issue. */
  async attachEvidence(
    sessionId: string,
    input: AttachEvidenceInput,
  ): Promise<AttachEvidenceResult> {
    const session = this.deps.repo.get(sessionId);
    const azure = this.azureProject(session.projectId);
    if (azure) {
      const { service } = this.azureTarget(session.projectId);
      const tracker = await this.trackers.forProjectId(azure.id).catch(() => null);
      return attachAzureEvidence({
        azure: service,
        tracker,
        project: azure,
        session,
        artifacts: this.deps.artifacts,
        input,
        home: this.deps.home,
        remote: remoteWorkspaceFs(this.deps, session),
      });
    }
    const local = this.local(session.projectId);
    if (local) return this.deps.local.attachEvidence(local, session, input);
    return attachEvidence(
      this.client,
      this.deps.artifacts,
      session,
      this.githubRepo(session.projectId),
      input,
      this.deps.home,
      remoteWorkspaceFs(this.deps, session),
    );
  }

  /** `/api/sessions/:id/github`: the session's issue and PR (projection, no network). */
  async sessionGithub(sessionId: string): Promise<SessionGithubResponse> {
    const session = this.deps.repo.get(sessionId);
    const pr =
      session.projectId && session.pr
        ? (this.data.pr(session.projectId, session.pr.number) ?? null)
        : null;
    let project: Project | null = null;
    if (session.projectId) {
      try {
        project = this.deps.projects.get(session.projectId);
      } catch {
        project = null;
      }
    }
    const connection: GithubConnection = !project
      ? {
          connected: false,
          source: null,
          login: null,
          message: "Local-only project: forge features are off",
        }
      : project.kind === "bitbucket"
        ? await this.bitbucketConnection()
        : project.kind === "github"
          ? await this.connectionFor(project)
          : project.kind === "local" && project.azureDevOps
            ? await this.azureConnection()
            : {
                connected: false,
                source: null,
                login: null,
                message: "Local-only project: forge features are off",
              };
    return { connection, issue: session.issue, pr };
  }

  // ------------------------------------------------------------ list responses for routes

  async issuesResponse(
    projectId: string,
    state: IssueStateFilter,
    limit: number,
  ): Promise<GithubIssuesResponse> {
    const project = this.deps.projects.get(projectId);
    if (project.kind === "bitbucket") {
      return {
        connection: await this.bitbucketConnection(),
        sync: this.deps.bitbucket?.syncStatus(projectId) ?? null,
        issues: this.data.issues(projectId, state, limit),
      };
    }
    if (project.kind !== "github") {
      if (project.kind === "local" && project.azureDevOps) {
        return {
          connection: await this.azureConnection(),
          sync: this.azureSyncStatus(projectId),
          issues: this.data.issues(projectId, state, limit),
        };
      }
      const kept = this.data.issues(projectId, state, limit).filter((i) => isLocalWorkUrl(i.url));
      return { connection: localConnection(), sync: null, issues: kept };
    }
    return {
      connection: await this.connectionFor(project),
      sync: this.sync.status(projectId),
      issues: this.data.issues(projectId, state, limit),
    };
  }

  async prsResponse(
    projectId: string,
    state: IssueStateFilter,
    limit: number,
  ): Promise<GithubPrsResponse> {
    const project = this.deps.projects.get(projectId);
    if (project.kind === "bitbucket") {
      return {
        connection: await this.bitbucketConnection(),
        sync: this.deps.bitbucket?.syncStatus(projectId) ?? null,
        prs: this.data.prs(projectId, state, limit),
      };
    }
    if (project.kind !== "github") {
      if (project.kind === "local" && project.azureDevOps) {
        return {
          connection: await this.azureConnection(),
          sync: this.azureSyncStatus(projectId),
          prs: this.data.prs(projectId, state, limit),
        };
      }
      const kept = this.data.prs(projectId, state, limit).filter((p) => isLocalWorkUrl(p.url));
      return { connection: localConnection(), sync: null, prs: kept };
    }
    return {
      connection: await this.connectionFor(project),
      sync: this.sync.status(projectId),
      prs: this.data.prs(projectId, state, limit),
    };
  }

  /**
   * The all-projects work queue: open issues and PRs (red CI included, filterable) from every
   * project in one list, newest updated first (the recorded ranking decision — see the
   * contracts), a page at a time. Reads only the projections — each table is asked for at most
   * `limit + 1` rows after the cursor and the two streams merge in memory, so the cost of a
   * page is a page, however many projects there are. Local-only projects contribute no
   * entries but are always listed in `projects`, labelled, never silently absent.
   */
  async workQueue(
    query: WorkQueueQuery,
    opts: { now?: () => number } = {},
  ): Promise<WorkQueueResponse> {
    const now = opts.now ?? Date.now;
    const scoped = this.deps.projects
      .list()
      .filter((p) => !query.projectId || p.id === query.projectId);
    const byId = new Map(scoped.map((p) => [p.id, p] as const));
    // Forge projects contribute entries; local-only ones are listed but empty.
    const forgeIds = scoped
      .filter((p) => p.kind === "github" || p.kind === "bitbucket" || isAzureProject(p))
      .map((p) => p.id);
    const after = query.cursor ? parseQueueCursor(query.cursor) : null;
    const wantIssues = query.kind === "all" || query.kind === "issue";
    // A label filter matches issues only: PRs carry no labels in the projection.
    const wantPrs = query.kind !== "issue" && !query.label;
    const olderThanIso =
      query.olderThanDays === undefined
        ? undefined
        : new Date(now() - query.olderThanDays * 86_400_000).toISOString();

    const issueRows = wantIssues
      ? this.data.queueIssues(forgeIds, after, query.limit + 1, {
          label: query.label,
          olderThanIso,
        })
      : [];
    const prRows = wantPrs
      ? this.data.queuePrs(
          forgeIds,
          after,
          query.limit + 1,
          query.kind === "failing_checks",
          olderThanIso,
        )
      : [];

    // Sessions linked to this page's entries only (by issue/PR number per project).
    const sessionRows = this.data.sessionsForQueue(
      issueRows.map((r) => ({ projectId: r.projectId, number: r.number })),
      prRows.map((r) => ({ projectId: r.projectId, number: r.number })),
    );
    const issueSessions = new Map<string, string[]>();
    const prSessions = new Map<string, string[]>();
    for (const s of sessionRows) {
      if (!s.projectId) continue;
      if (s.issue) {
        const key = `${s.projectId}:${s.issue.number}`;
        issueSessions.set(key, [...(issueSessions.get(key) ?? []), s.id]);
      }
      if (s.pr) {
        const key = `${s.projectId}:${s.pr.number}`;
        prSessions.set(key, [...(prSessions.get(key) ?? []), s.id]);
      }
    }

    const entries: WorkQueueEntry[] = [];
    for (const row of issueRows) {
      const project = byId.get(row.projectId);
      const forge = project ? forgeLabel(project) : null;
      if (!project || !forge) continue;
      const sessionIds = issueSessions.get(`${row.projectId}:${row.number}`) ?? [];
      const issue = rowToIssue(row, sessionIds);
      entries.push({
        kind: "issue",
        projectId: issue.projectId,
        projectName: project.name,
        repo: forge,
        number: issue.number,
        title: issue.title,
        url: issue.url,
        author: issue.author,
        updatedAt: issue.updatedAt,
        waitingSince: issue.updatedAt,
        linkedSessionIds: sessionIds,
        labels: issue.labels,
        comments: issue.comments,
        createdAt: issue.createdAt,
        sessionIds: issue.sessionIds,
      });
    }
    for (const row of prRows) {
      const project = byId.get(row.projectId);
      const forge = project ? forgeLabel(project) : null;
      if (!project || !forge) continue;
      const pr = rowToPr(row);
      const linked = [
        ...(prSessions.get(`${row.projectId}:${row.number}`) ?? []),
        ...(pr.sessionId &&
        !(prSessions.get(`${row.projectId}:${row.number}`) ?? []).includes(pr.sessionId)
          ? [pr.sessionId]
          : []),
      ];
      entries.push({
        kind: "pr",
        projectId: pr.projectId,
        projectName: project.name,
        repo: forge,
        number: pr.number,
        title: pr.title,
        url: pr.url,
        author: pr.author,
        updatedAt: pr.updatedAt,
        waitingSince: pr.updatedAt,
        linkedSessionIds: linked,
        id: pr.id,
        state: pr.state === "draft" ? "draft" : "open",
        headBranch: pr.headBranch,
        baseBranch: pr.baseBranch,
        checks: slimChecks(pr.checks),
        reviewDecision: pr.reviewDecision,
        sessionId: pr.sessionId,
      });
    }
    // Binary (code-unit) order, matching SQLite's text collation in the page queries.
    const cmpText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    entries.sort(
      (a, b) =>
        cmpText(b.updatedAt, a.updatedAt) ||
        cmpText(b.projectId, a.projectId) ||
        b.number - a.number,
    );
    const page = entries.slice(0, query.limit);
    const last = page.at(-1);
    return {
      connection: await this.forgeConnection(),
      entries: page,
      nextCursor: entries.length > query.limit && last ? queueCursorOf(last) : null,
      counts: { ...this.data.queueCounts(forgeIds), projects: scoped.length },
      // The full directory (not just the filter scope) so the page's project filter never
      // collapses to the one selected project; local-only projects are labelled, not absent.
      projects: this.deps.projects.list().map((p) => this.workQueueProject(p, now())),
    };
  }

  /** One project's queue facet: kind, repo, sync freshness and factory eligibility. */
  private workQueueProject(project: Project, nowMs: number): WorkQueueProject {
    const factory = factoryEligibility(project);
    if (project.kind === "bitbucket") {
      const sync = this.data.syncState(project.id);
      const paused = rateLimitPause(sync).active;
      const syncState = paused
        ? "stale"
        : sync.lastSyncAt === null
          ? "never_synced"
          : nowMs - Date.parse(sync.lastSyncAt) > WORK_QUEUE_STALE_AFTER_MS
            ? "stale"
            : "synced";
      return {
        id: project.id,
        name: project.name,
        kind: "bitbucket",
        repo: `${project.bitbucket.workspace}/${project.bitbucket.repo}`,
        lastSyncAt: sync.lastSyncAt,
        sync: syncState,
        lastError: sync.lastError,
        factoryEnabled: factory.enabled,
        factoryBlockedBy: factory.blockedBy,
      };
    }
    if (project.kind !== "github") {
      if (!isAzureProject(project)) {
        return {
          id: project.id,
          name: project.name,
          kind: "local",
          repo: null,
          lastSyncAt: null,
          sync: "local_only",
          lastError: null,
          factoryEnabled: false,
          factoryBlockedBy: factory.blockedBy,
        };
      }
      const azureSync = this.data.syncState(project.id);
      const paused = rateLimitPause(azureSync).active;
      const syncState = paused
        ? "stale"
        : azureSync.lastSyncAt === null
          ? "never_synced"
          : nowMs - Date.parse(azureSync.lastSyncAt) > WORK_QUEUE_STALE_AFTER_MS
            ? "stale"
            : "synced";
      return {
        id: project.id,
        name: project.name,
        kind: "azure",
        repo: forgeLabel(project),
        lastSyncAt: azureSync.lastSyncAt,
        sync: syncState,
        lastError: azureSync.lastError,
        factoryEnabled: factory.enabled,
        factoryBlockedBy: factory.blockedBy,
      };
    }
    const sync = this.data.syncState(project.id);
    // A rate-limit pause (held until the first successful post-reset poll) reads `stale`
    // even when no poll has ever succeeded — `never_synced` is only for a project sync has
    // not reached yet, and labelling a paused first attempt that way hid the pause.
    const paused = rateLimitPause(sync).active;
    const syncState = paused
      ? "stale"
      : sync.lastSyncAt === null
        ? "never_synced"
        : nowMs - Date.parse(sync.lastSyncAt) > WORK_QUEUE_STALE_AFTER_MS
          ? "stale"
          : "synced";
    return {
      id: project.id,
      name: project.name,
      kind: "github",
      repo: `${project.github.owner}/${project.github.repo}`,
      lastSyncAt: sync.lastSyncAt,
      sync: syncState,
      lastError: sync.lastError,
      factoryEnabled: factory.enabled,
      factoryBlockedBy: factory.blockedBy,
    };
  }

  /**
   * Hand one queue entry to its project's PM through the notice rail (one pending notice per
   * entry; see the contract for the dedupe semantics). The message is the rail's free-text
   * to-PM notice (`orchestrator.message`, `fromSessionId: null` for a user's queue action).
   */
  async sendWorkQueueItemToPm(
    req: SendWorkQueueItemToPmRequest,
  ): Promise<SendWorkQueueItemToPmResponse> {
    const rail = this.deps.pmRail?.();
    if (!rail) throw conflict("PM messaging is unavailable here", "pm_unavailable");
    const entry = this.workQueueEntryOrThrow(req.projectId, req.kind, req.number);
    const project = this.deps.projects.get(req.projectId);
    if (project.archivedAt) {
      throw conflict(
        `${project.name} is archived: its PM isn't woken, so the message can't be delivered`,
        "project_archived",
      );
    }
    const prefix = `work-queue.send-to-pm:${req.projectId}:${req.kind}:${req.number}`;
    // The family is exact: `...:issue:5` must not match `...:issue:50`'s notices.
    const family = rail
      .noticesWithIdPrefix(req.projectId, prefix)
      .filter((n) => n.id === prefix || n.id.startsWith(`${prefix}:`));
    const pending = family.find((n) => n.deliveredAt === null);
    if (pending) {
      return {
        status: "already_pending",
        noticeId: pending.id,
        reason:
          "Already sent to this project's PM and not yet delivered — it arrives with the PM's next turn.",
      };
    }
    const sent = family.length;
    const text = [
      `From the Work queue: please look at ${req.kind === "issue" ? "issue" : "pull request"} #${req.number} in ${entry.projectName} — ${entry.title}`,
      entry.url,
      ...(entry.kind === "pr" && entry.checks.failingChecks.length > 0
        ? [`Failing checks: ${entry.checks.failingChecks.join(", ")}`]
        : []),
    ].join("\n");
    const created = rail.notify(
      {
        id: sent === 0 ? prefix : `${prefix}:${sent + 1}`,
        type: "orchestrator.message",
        projectId: req.projectId,
        target: "pm",
        sessionId: entry.kind === "pr" ? entry.sessionId : null,
        title: `Work queue: ${req.kind === "issue" ? "issue" : "PR"} #${req.number} in ${entry.projectName} — please look`,
        data: { fromSessionId: null, text },
      },
      true,
    );
    if (!created) {
      return {
        status: "already_pending",
        noticeId: prefix,
        reason:
          "Already sent to this project's PM and not yet delivered — it arrives with the PM's next turn.",
      };
    }
    return { status: "sent", noticeId: created.id, reason: null };
  }

  /** Start factory work on one queue entry, where the project's factory runs. */
  async startWorkQueueFactoryItem(
    req: StartWorkQueueFactoryItemRequest,
  ): Promise<StartWorkQueueFactoryItemResponse> {
    const rail = this.deps.factoryRail?.();
    if (!rail) throw conflict("The factory is unavailable here", "factory_unavailable");
    const project = this.deps.projects.get(req.projectId);
    const eligibility = factoryEligibility(project);
    if (!eligibility.enabled) {
      throw conflict(eligibility.blockedBy ?? "The factory is unavailable", "factory_disabled");
    }
    this.workQueueEntryOrThrow(req.projectId, req.kind, req.number);
    if (rail.takeIn) return rail.takeIn(req.projectId, req.kind, req.number);
    const item = rail.itemForWork(req.projectId, req.kind, req.number);
    if (item) {
      if (item.stage === "ignored") {
        await rail.admit(req.projectId, item.id);
        return {
          status: "admitted",
          itemId: item.id,
          reason: "Factory item let in; it runs through the pipeline and a person merges it.",
        };
      }
      return {
        status: "already_in_factory",
        itemId: item.id,
        reason: `Already a factory item at stage ${item.stage}.`,
      };
    }
    await rail.tick(req.projectId);
    return {
      status: "tick_requested",
      itemId: null,
      reason: "No factory item yet — the loop was asked to tick and picks up eligible work itself.",
    };
  }

  /** A queue entry by project/kind/number from the projections, or a 404. */
  private workQueueEntryOrThrow(
    projectId: string,
    kind: "issue" | "pr",
    number: number,
  ): WorkQueueEntry {
    const project = this.deps.projects.get(projectId);
    const repo = forgeLabel(project);
    if (!repo) {
      throw notFound(
        `${project.name} is a local-only project; it has no forge work queue entries`,
        "work_queue_entry_not_found",
      );
    }
    if (kind === "issue") {
      const raw = this.data.issue(projectId, number);
      if (!raw)
        throw notFound(`No open issue #${number} in ${project.name}`, "work_queue_entry_not_found");
      return {
        kind: "issue",
        projectId,
        projectName: project.name,
        repo,
        number: raw.number,
        title: raw.title,
        url: raw.url,
        author: raw.author,
        updatedAt: raw.updatedAt,
        waitingSince: raw.updatedAt,
        linkedSessionIds: raw.sessionIds,
        labels: raw.labels,
        comments: raw.comments,
        createdAt: raw.createdAt,
        sessionIds: raw.sessionIds,
      };
    }
    const row = this.data.pr(projectId, number);
    if (!row)
      throw notFound(`No open PR #${number} in ${project.name}`, "work_queue_entry_not_found");
    return {
      kind: "pr",
      projectId,
      projectName: project.name,
      repo,
      number: row.number,
      title: row.title,
      url: row.url,
      author: row.author,
      updatedAt: row.updatedAt,
      waitingSince: row.updatedAt,
      linkedSessionIds: row.sessionId ? [row.sessionId] : [],
      id: row.id,
      state: row.state === "draft" ? "draft" : "open",
      headBranch: row.headBranch,
      baseBranch: row.baseBranch,
      checks: slimChecks(row.checks),
      reviewDecision: row.reviewDecision,
      sessionId: row.sessionId,
    };
  }

  /** The sync status of a project, from the forge that serves it. */
  syncStatus(projectId: string): GithubSyncStatus {
    const project = this.deps.projects.get(projectId);
    if (project.kind === "bitbucket" && this.deps.bitbucket) {
      return this.deps.bitbucket.syncStatus(projectId);
    }
    if (project.kind === "local" && project.azureDevOps && this.deps.azure?.sync) {
      return this.deps.azure.syncStatus(projectId);
    }
    return this.sync.status(projectId);
  }

  /** Sync a project now; errors surface (not connected, rate limited). */
  async syncNow(projectId: string): Promise<void> {
    const project = this.deps.projects.get(projectId);
    if (project.kind === "bitbucket") {
      if (!this.deps.bitbucket) {
        throw conflict("Bitbucket sync is unavailable here", "bitbucket_unavailable");
      }
      await this.deps.bitbucket.syncNow(projectId);
      return;
    }
    if (project.kind === "local" && project.azureDevOps) {
      if (!this.deps.azure?.sync) {
        throw conflict("Azure DevOps sync is unavailable here", "azure_unavailable");
      }
      await this.deps.azure.syncNow(projectId);
      return;
    }
    this.forgeRepo(projectId);
    await this.sync.syncProject(projectId);
  }

  // ------------------------------------------------------------ helpers

  /** The Azure-backed project, when the project's origin is an Azure DevOps remote. */
  private azureProject(projectId: string | null): Project | null {
    if (!projectId) return null;
    const project = this.deps.projects.get(projectId);
    return isAzureProject(project) ? project : null;
  }

  /** The Azure project and its service, or a 409 when Azure isn't wired on this server. */
  private azureTarget(projectId: string | null): { project: Project; service: AzureDevOpsService } {
    const project = this.azureProject(projectId);
    if (!project)
      throw conflict("This project is not an Azure DevOps project", "not_an_azure_project");
    if (!this.deps.azure) {
      throw conflict("Azure DevOps is unavailable here", "azure_unavailable");
    }
    return { project, service: this.deps.azure };
  }

  /** The project's issue tracker, or a 409 when no adapter can be resolved. */
  private async azureTracker(projectId: string): Promise<IssueTracker> {
    const tracker = await this.trackers.forProjectId(projectId);
    if (!tracker) {
      throw conflict("Azure DevOps is unavailable here", "azure_unavailable");
    }
    return tracker;
  }

  /** The project, when its work is kept on this computer; null for one on GitHub. */
  private local(projectId: string | null): Project | null {
    return this.deps.local.projectOf(projectId);
  }

  /** 409 for a project with neither a GitHub repository nor git. */
  private assertTracked(projectId: string): void {
    if (!this.local(projectId)) this.githubRepo(projectId);
  }

  /** The forge coordinates of a project (GitHub or Gitea), or a 409 for other projects. */
  forgeRepo(projectId: string | null): GitHubRepo {
    if (!projectId) throw conflict("This session has no project", "no_project");
    const project: Project = this.deps.projects.get(projectId);
    if (project.kind !== "github") {
      throw conflict(
        project.kind === "bitbucket"
          ? `${project.name} is a Bitbucket project; this GitHub feature is off`
          : `${project.name} is a local-only project; forge features are off`,
        "not_a_github_project",
      );
    }
    return project.github;
  }

  /**
   * The coordinates of a project on GitHub itself, or a 409: live reads and writes (PR details,
   * merge, evidence, factory) are GitHub-only in this build; Gitea is read-only (sync).
   */
  githubRepo(projectId: string | null): GitHubRepo {
    const repo = this.forgeRepo(projectId);
    if (forgeOf(repo) !== "github") {
      throw conflict(
        "This Gitea project is read-only in this build: the action needs GitHub",
        "forge_read_only",
      );
    }
    return repo;
  }

  /**
   * The connection the all-projects work queue reports: GitHub's when it is connected, else
   * Bitbucket's while any Bitbucket project exists, so a Bitbucket-only user is told which
   * token to add instead of seeing a GitHub banner over Bitbucket entries.
   */
  private async forgeConnection(): Promise<GithubConnection> {
    const github = await this.connection();
    if (github.connected || !this.deps.bitbucket) return github;
    const hasBitbucket = this.deps.projects.list().some((p) => p.kind === "bitbucket");
    return hasBitbucket ? this.deps.bitbucket.connection() : github;
  }

  /** The Bitbucket connection the forge-shaped read routes report, or a not-connected state. */
  private async bitbucketConnection(): Promise<GithubConnection> {
    if (this.deps.bitbucket) return this.deps.bitbucket.connection();
    return {
      connected: false,
      source: null,
      login: null,
      message: "Bitbucket is unavailable here",
    };
  }

  private async azureConnection(): Promise<GithubConnection> {
    if (!this.deps.azure) {
      return {
        connected: false,
        source: null,
        login: null,
        message: "Azure DevOps is unavailable here",
      };
    }
    const status = await this.deps.azure.connection();
    return { connected: status.configured, source: null, login: null, message: status.message };
  }

  private azureSyncStatus(projectId: string): GithubSyncStatus | null {
    if (!this.deps.azure?.sync) return null;
    return this.deps.azure.syncStatus(projectId);
  }

  private repoOrNull(projectId: string): GitHubRepo | null {
    try {
      return this.forgeRepo(projectId);
    } catch {
      return null;
    }
  }

  private parsePrId(prId: string): { projectId: string; number: number } {
    const parsed = parseGithubPrId(prId);
    if (!parsed) throw badRequest("PR ids look like <projectId>:<number>", "invalid_pr_id");
    if (!this.data.pr(parsed.projectId, parsed.number)) {
      // Not synced yet: still allowed, the project must exist.
      this.deps.projects.get(parsed.projectId);
    }
    return parsed;
  }

  private issueDeps() {
    return {
      client: this.client,
      forge: (repo: GitHubRepo) => forgeFor(this.forgeSource, repo),
      store: this.data,
      events: this.deps.store,
    };
  }

  private prDeps() {
    const { runner, runners, repo, git } = this.deps;
    return { ...this.issueDeps(), runner, runners, repo, git };
  }
}

/** Names of a PR's failing checks (the same derivation as the PM's checks-failed notice). */
function failedCheckNames(checks: GithubPr["checks"]): string[] {
  return (checks ?? EMPTY_CHECKS).checks
    .filter((c) => c.conclusion && !["success", "neutral", "skipped"].includes(c.conclusion))
    .map((c) => c.name);
}

/** A PR's checks roll-up without the per-check list, for a queue entry. */
function slimChecks(checks: GithubPr["checks"]): WorkQueueChecks {
  const { state, total, passed, failed, pending } = checks ?? EMPTY_CHECKS;
  return { state, total, passed, failed, pending, failingChecks: failedCheckNames(checks) };
}

/** `owner/repo` (GitHub) or `workspace/repo` (Bitbucket) of a forge project; null when local. */
function forgeLabel(project: Project): string | null {
  if (project.kind === "github") return `${project.github.owner}/${project.github.repo}`;
  if (project.kind === "bitbucket")
    return `${project.bitbucket.workspace}/${project.bitbucket.repo}`;
  if (project.kind === "local" && project.azureDevOps) {
    return `${project.azureDevOps.project}/${project.azureDevOps.repo}`;
  }
  return null;
}

/** Whether a project's forge is Azure DevOps (kept `kind: "local"` with an Azure remote). */
function isAzureProject(project: Project): boolean {
  return project.kind === "local" && project.azureDevOps !== undefined;
}

function githubIssue(issue: GithubIssue | null): GithubIssue {
  if (!issue) {
    throw new ServiceError(502, "azure_error", "Azure DevOps returned a work item with no id");
  }
  return issue;
}

function githubIssueDetails(details: GithubIssueDetails | null): GithubIssueDetails {
  if (!details) {
    throw new ServiceError(502, "azure_error", "Azure DevOps returned a work item with no id");
  }
  return details;
}

/** Whether a project's factory runs, and why not when it doesn't (plain words). */
function factoryEligibility(project: Project): { enabled: boolean; blockedBy: string | null } {
  if (project.kind === "bitbucket") {
    return {
      enabled: false,
      blockedBy: "Bitbucket project: the factory needs a GitHub project",
    };
  }
  if (project.kind !== "github") {
    return {
      enabled: false,
      blockedBy: isAzureProject(project)
        ? "Azure DevOps project: the factory needs a GitHub project"
        : "Local-only project: the factory needs a GitHub project",
    };
  }
  if (forgeOf(project.github) !== "github") {
    return {
      enabled: false,
      blockedBy: "Gitea support in the factory is not available yet (read-only sync)",
    };
  }
  if (project.archivedAt) return { enabled: false, blockedBy: "Project is archived" };
  if (!isFactoryMode(project.autonomyMode)) {
    return { enabled: false, blockedBy: "Factory is off for this project" };
  }
  if (project.killSwitch) return { enabled: false, blockedBy: "Factory kill switch is on" };
  return { enabled: true, blockedBy: null };
}

/** The cursor after `entry`: its place in the queue order (ids break updated-at ties). */
function queueCursorOf(entry: WorkQueueEntry): string {
  return `${entry.updatedAt}|${entry.number}|${entry.projectId}`;
}

/** ISO-8601 timestamps only: a cursor date must round-trip through `Date.parse` exactly. */
const QUEUE_CURSOR_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function parseQueueCursor(cursor: string): WorkQueueCursor {
  const first = cursor.indexOf("|");
  const second = first >= 0 ? cursor.indexOf("|", first + 1) : -1;
  const at = cursor.slice(0, first);
  const number = Number(cursor.slice(first + 1, second));
  const projectId = second >= 0 ? cursor.slice(second + 1) : "";
  if (
    first < 1 ||
    second < 0 ||
    !projectId ||
    !Number.isInteger(number) ||
    number <= 0 ||
    !QUEUE_CURSOR_AT.test(at) ||
    Number.isNaN(Date.parse(at))
  ) {
    throw badRequest("Invalid cursor", "invalid_cursor");
  }
  return { at, projectId, number };
}

function localConnection(): GithubConnection {
  return {
    connected: false,
    source: null,
    login: null,
    message: "Local-only project: GitHub features are off",
  };
}

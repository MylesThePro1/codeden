import {
  type AzureConnection,
  type AzureCreatePullRequestRequest,
  type AzureDevOpsRepo,
  type AzureMergePullRequestRequest,
  type AzurePullRequestComment,
  type AzureRepository,
  type GithubChecksSummary,
  type GithubIssue,
  type GithubPr,
  type GithubPrDetails,
  type GithubPrDiff,
  type GithubPrDiffFile,
  type Project,
  parseAzureDevOpsRemote,
} from "@codeden/contracts";
import type { Db } from "../../../db/client";
import type { EventStore } from "../../../events/store";
import { badRequest, ServiceError } from "../../errors";
import type { Exec } from "../../exec";
import { evidenceFileNames, safeFileName } from "../../github/evidence";
import { GithubStore } from "../../github/store";
import type { ProjectService } from "../../projects/project-service";
import type { SecretStore } from "../../secrets";
import { AzureDevOpsAuth } from "./auth";
import { AzureDevOpsClient } from "./client";
import {
  type AzureBuildRaw,
  type AzurePrCommitRaw,
  type AzurePullRequestIterationChangeRaw,
  type AzurePullRequestIterationRaw,
  type AzurePullRequestRaw,
  type AzurePullRequestThreadRaw,
  type AzureRefRaw,
  type AzureRepositoryRaw,
  type AzureWorkItemRaw,
  azurePath,
  buildToCheck,
  changeStatusOf,
  mergeStateOf,
  pullRequestWebUrl,
  summarizeAzureChecks,
  toIssue,
  toPullRequest,
  toPullRequestComment,
} from "./rows";
import { AzureSync } from "./sync";

export interface AzureDevOpsServiceDeps {
  secrets: SecretStore;
  exec: Exec;
  /** `fetch` for the Azure REST calls (tests pass a fake Azure DevOps). */
  fetch?: typeof fetch;
  apiVersion?: string;
  /** Optional, for the background sync + projection (mirrors Bitbucket). */
  db?: Db;
  store?: EventStore;
  projects?: ProjectService | (() => Project[]);
  idleIntervalMs?: number;
  activeIntervalMs?: number;
  syncJitterMs?: (projectId: string, sequence: number, windowMs: number) => number;
  log?: (message: string) => void;
}

/**
 * Azure DevOps: the project folder's remote is detected with git, and repositories, pull
 * requests (with builds as checks) and work items are fetched through the REST API and
 * returned in the shapes the GitHub projection already uses. Work-item writes live in the
 * `IssueTracker` adapter (`services/tracker/azure-issue-tracker.ts`); pull-request writes
 * (create, comment, complete) live here. Both share this service's remote detection and
 * PAT-bearing client, and background sync projects the reads into the GitHub tables.
 *
 * Not here yet (named in `docs/competitive-gaps.md`): PR files/diffs and review threads,
 * evidence attach, and the project-kind seam that would make an Azure project first-class
 * (upstream #720, fork #180).
 */
export class AzureDevOpsService {
  readonly auth: AzureDevOpsAuth;
  readonly client: AzureDevOpsClient;
  readonly data: GithubStore | null;
  readonly sync: AzureSync | null;
  private readonly projectsFn: (() => Project[]) | null;

  constructor(private readonly deps: AzureDevOpsServiceDeps) {
    this.auth = new AzureDevOpsAuth(deps.secrets);
    this.client = new AzureDevOpsClient({
      auth: this.auth,
      fetch: deps.fetch,
      apiVersion: deps.apiVersion,
    });
    if (deps.db && deps.store) {
      this.data = new GithubStore(deps.db);
      const projects =
        typeof deps.projects === "function" && "list" in deps.projects
          ? () => (deps.projects as ProjectService).list()
          : ((deps.projects as (() => Project[]) | undefined) ?? (() => []));
      this.projectsFn = projects;
      this.sync = new AzureSync({
        service: this,
        store: this.data,
        db: deps.db,
        events: deps.store,
        projects,
        idleIntervalMs: deps.idleIntervalMs,
        activeIntervalMs: deps.activeIntervalMs,
        jitterMs: deps.syncJitterMs,
        log: deps.log,
      });
    } else {
      this.data = null;
      this.projectsFn = null;
      this.sync = null;
    }
  }

  start(opts: { sync?: boolean } = {}): void {
    if (opts.sync !== false && this.sync) this.sync.start();
  }

  stop(): void {
    this.sync?.stop();
  }

  syncStatus(projectId: string): import("@codeden/contracts").GithubSyncStatus {
    if (!this.sync) throw new Error("azure sync is not configured");
    return this.sync.status(projectId);
  }

  async syncNow(projectId: string): Promise<void> {
    if (!this.sync) throw new Error("azure sync is not configured");
    await this.sync.syncProject(projectId);
  }

  /** Whether a PAT is saved. The value itself is never returned. */
  async connection(): Promise<AzureConnection> {
    const configured = (await this.auth.token()) !== null;
    return {
      configured,
      backend: this.deps.secrets.backend,
      message: configured
        ? null
        : "No Azure DevOps personal access token is saved. Add one with Code, Build and Work Items (read and write) scopes in Settings.",
    };
  }

  /** The Azure DevOps repository `origin` names for a project, or null for another remote. */
  async repoForProject(project: Project): Promise<AzureDevOpsRepo | null> {
    const result = await this.deps.exec(
      "git",
      ["-C", project.path, "remote", "get-url", "origin"],
      {
        timeoutMs: 10_000,
      },
    );
    if (result.code !== 0) return null;
    const origin = result.stdout.trim();
    return origin ? parseAzureDevOpsRemote(origin) : null;
  }

  /** Like {@link repoForProject}, but a readable 400 when the folder has no Azure remote. */
  private async requireRepo(project: Project): Promise<AzureDevOpsRepo> {
    const repo = await this.repoForProject(project);
    if (!repo) {
      throw badRequest(
        `${project.name} has no Azure DevOps remote on origin`,
        "not_an_azure_project",
      );
    }
    return repo;
  }

  async repositories(
    project: Project,
  ): Promise<{ repo: AzureDevOpsRepo; repositories: AzureRepository[] }> {
    const repo = await this.requireRepo(project);
    const body = await this.client.get<{ value?: AzureRepositoryRaw[] }>(repo, "git/repositories");
    return {
      repo,
      repositories: (body.value ?? []).flatMap((raw) =>
        raw.id && raw.name
          ? [
              {
                id: raw.id,
                name: raw.name,
                defaultBranch: raw.defaultBranch ?? null,
                webUrl: raw.webUrl ?? null,
              },
            ]
          : [],
      ),
    };
  }

  /**
   * Open (or closed) pull requests, newest first as Azure lists them, with builds from the same
   * source branch rolled up as checks. `limit` caps what is kept.
   */
  async pullRequests(
    project: Project,
    opts: { state?: "open" | "closed" | "all"; limit?: number } = {},
  ): Promise<{ repo: AzureDevOpsRepo; prs: GithubPr[] }> {
    const repo = await this.requireRepo(project);
    const state = opts.state ?? "open";
    const limit = opts.limit ?? 50;
    const body = await this.client.get<{ value?: AzurePullRequestRaw[] }>(
      repo,
      `git/repositories/${encodeURIComponent(repo.repo)}/pullrequests`,
      {
        "searchCriteria.status": state === "open" ? "active" : "all",
        // Closed lists filter after the fact, so ask for more than a page.
        $top: String(state === "open" ? limit : Math.min(limit * 4, 200)),
      },
    );
    const builds = await this.builds(repo);
    const rows = (body.value ?? []).filter((pr) =>
      state === "closed"
        ? pr.status === "completed" || pr.status === "abandoned"
        : state === "open"
          ? pr.status === "active" || pr.status === undefined
          : true,
    );
    const sliced = rows.slice(0, limit);
    // Azure lists commits on a separate endpoint; fetch them so PRs carry their messages.
    await Promise.all(
      sliced.map(async (raw) => {
        if (raw.commits) return;
        const number = raw.pullRequestId;
        if (!number) return;
        try {
          const commits = await this.client.get<{
            value?: Array<{ commitId?: string; comment?: string }>;
          }>(
            repo,
            `git/repositories/${encodeURIComponent(repo.repo)}/pullrequests/${number}/commits`,
          );
          raw.commits = commits.value ?? [];
        } catch {
          raw.commits = [];
        }
      }),
    );
    return {
      repo,
      prs: sliced.map((raw) => toPullRequest(raw, { projectId: project.id, repo, builds })),
    };
  }

  private pullRequestPath(repo: AzureDevOpsRepo, number?: number): string {
    const base = `git/repositories/${encodeURIComponent(repo.repo)}/pullrequests`;
    return number === undefined ? base : `${base}/${number}`;
  }

  private requirePullRequestNumber(number: number): number {
    if (!Number.isInteger(number) || number < 1) {
      throw badRequest("Invalid pull request number", "invalid_pull_request");
    }
    return number;
  }

  /** One pull request with its commits and builds, plus the raw payload (description, merge status). */
  async pullRequest(
    project: Project,
    number: number,
  ): Promise<{ repo: AzureDevOpsRepo; pr: GithubPr; raw: AzurePullRequestRaw }> {
    const repo = await this.requireRepo(project);
    const path = this.pullRequestPath(repo, this.requirePullRequestNumber(number));
    const raw = await this.client.get<AzurePullRequestRaw>(repo, path);
    if (raw.commits === undefined) {
      try {
        const commits = await this.client.get<{ value?: AzurePrCommitRaw[] }>(
          repo,
          `${path}/commits`,
        );
        raw.commits = commits.value ?? [];
      } catch {
        raw.commits = [];
      }
    }
    const builds = await this.builds(repo).catch(() => []);
    return {
      repo,
      raw,
      pr: toPullRequest(raw, { projectId: project.id, repo, builds }),
    };
  }

  /**
   * Changed files of a pull request (its latest iteration). Azure's change list carries no
   * per-file line counts or patch text, so those stay honest zeros and nulls.
   */
  async pullRequestFiles(repo: AzureDevOpsRepo, number: number): Promise<GithubPrDiffFile[]> {
    const base = `${this.pullRequestPath(repo, number)}/iterations`;
    const iterations = await this.client.get<{ value?: AzurePullRequestIterationRaw[] }>(
      repo,
      base,
    );
    const latest = [...(iterations.value ?? [])]
      .filter((i) => typeof i.id === "number")
      .sort((a, b) => (a.id ?? 0) - (b.id ?? 0))
      .at(-1);
    if (!latest?.id) return [];
    const changes = await this.client.get<AzurePullRequestIterationChangeRaw>(
      repo,
      `${base}/${latest.id}/changes`,
    );
    return (changes.changeEntries ?? []).flatMap((entry) => {
      const path = entry.item?.path;
      if (!path || entry.item?.isFolder) return [];
      const previousPath = entry.originalPath ?? entry.sourceServerItem;
      return [
        {
          path: azurePath(path),
          ...(previousPath && previousPath !== path
            ? { previousPath: azurePath(previousPath) }
            : {}),
          status: changeStatusOf(entry.changeType),
          additions: 0,
          deletions: 0,
          patch: null,
        },
      ];
    });
  }

  /** `/api/prs/:id` for an Azure pull request: description, files and the detailed merge state. */
  async pullRequestDetails(
    project: Project,
    number: number,
  ): Promise<{ repo: AzureDevOpsRepo; details: GithubPrDetails }> {
    const { repo, pr, raw } = await this.pullRequest(project, number);
    const files = await this.pullRequestFiles(repo, number);
    return {
      repo,
      details: {
        ...pr,
        body: raw.description ?? "",
        additions: 0,
        deletions: 0,
        changedFiles: files.length,
        mergeState: mergeStateOf(raw),
        files: files.map(({ patch: _patch, ...file }) => file),
      },
    };
  }

  /** `/api/prs/:id/diff` for an Azure pull request: changed files, patches unavailable (null). */
  async pullRequestDiff(
    project: Project,
    number: number,
  ): Promise<{ repo: AzureDevOpsRepo; diff: GithubPrDiff }> {
    const { repo, pr } = await this.pullRequest(project, number);
    const files = await this.pullRequestFiles(repo, number);
    return {
      repo,
      diff: { headSha: pr.headSha, changedFiles: files.length, files },
    };
  }

  /** Update an open Azure pull request's title, description or draft state. */
  async updatePullRequest(
    project: Project,
    number: number,
    input: { title?: string; description?: string; isDraft?: boolean },
  ): Promise<{ repo: AzureDevOpsRepo; pr: GithubPr }> {
    const repo = await this.requireRepo(project);
    const raw = await this.client.patch<AzurePullRequestRaw>(
      repo,
      this.pullRequestPath(repo, this.requirePullRequestNumber(number)),
      {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.isDraft !== undefined ? { isDraft: input.isDraft } : {}),
      },
      {},
      "project",
      { contentType: "application/json" },
    );
    return { repo, pr: toPullRequest(raw, { projectId: project.id, repo, builds: [] }) };
  }

  /** Create an Azure pull request from `sourceBranch` into `targetBranch`. */
  async createPullRequest(
    project: Project,
    input: AzureCreatePullRequestRequest,
  ): Promise<{ repo: AzureDevOpsRepo; pr: GithubPr }> {
    const repo = await this.requireRepo(project);
    const title = input.title.trim();
    if (!title) throw badRequest("A pull request title is required", "invalid_pull_request");
    const raw = await this.client.post<AzurePullRequestRaw>(repo, this.pullRequestPath(repo), {
      sourceRefName: headRef(input.sourceBranch, "source"),
      targetRefName: headRef(input.targetBranch, "target"),
      title,
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.draft !== undefined ? { isDraft: input.draft } : {}),
    });
    if (!raw.pullRequestId) {
      throw new ServiceError(502, "azure_error", "Azure DevOps created a pull request with no id");
    }
    return { repo, pr: toPullRequest(raw, { projectId: project.id, repo, builds: [] }) };
  }

  /** Every user comment in a pull request's discussion threads, oldest thread first. */
  async pullRequestComments(
    project: Project,
    number: number,
  ): Promise<{ repo: AzureDevOpsRepo; comments: AzurePullRequestComment[] }> {
    const repo = await this.requireRepo(project);
    const body = await this.client.get<{ value?: AzurePullRequestThreadRaw[] }>(
      repo,
      `${this.pullRequestPath(repo, this.requirePullRequestNumber(number))}/threads`,
    );
    const base = pullRequestWebUrl(repo, number);
    const threads = [...(body.value ?? [])].sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
    const comments = threads
      .flatMap((thread) =>
        (thread.comments ?? [])
          .filter(
            (comment) =>
              comment.isDeleted !== true &&
              (comment.commentType === undefined ||
                comment.commentType === 1 ||
                comment.commentType === "text"),
          )
          .map((comment, index) =>
            toPullRequestComment(comment, {
              url: `${base}?discussionId=${thread.id ?? 0}`,
              index,
            }),
          ),
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return { repo, comments };
  }

  /** Post one comment on an Azure pull request and return it. */
  async commentOnPullRequest(
    project: Project,
    number: number,
    body: string,
  ): Promise<{ repo: AzureDevOpsRepo; comment: AzurePullRequestComment }> {
    const repo = await this.requireRepo(project);
    const text = body.trim();
    if (!text) throw badRequest("A comment body is required", "invalid_comment");
    const raw = await this.client.post<AzurePullRequestThreadRaw>(
      repo,
      `${this.pullRequestPath(repo, this.requirePullRequestNumber(number))}/threads`,
      { comments: [{ parentCommentId: 0, content: text, commentType: 1 }], status: "active" },
    );
    const commentRaw = raw.comments?.[0];
    if (!commentRaw || commentRaw.id === undefined) {
      throw new ServiceError(
        502,
        "azure_error",
        "Azure DevOps created a pull request comment with no id",
      );
    }
    return {
      repo,
      comment: toPullRequestComment(commentRaw, {
        url: pullRequestWebUrl(repo, number),
      }),
    };
  }

  /**
   * Complete (merge) an Azure pull request. Azure requires the source commit it read back,
   * so the PR is GET first; the PATCH is plain JSON, not a JSON Patch.
   */
  async mergePullRequest(
    project: Project,
    number: number,
    opts: Partial<AzureMergePullRequestRequest>,
  ): Promise<{ repo: AzureDevOpsRepo; pr: GithubPr }> {
    const repo = await this.requireRepo(project);
    const path = this.pullRequestPath(repo, this.requirePullRequestNumber(number));
    const current = await this.client.get<AzurePullRequestRaw>(repo, path);
    const commitId = current.lastMergeSourceCommit?.commitId;
    if (!commitId) {
      throw new ServiceError(
        502,
        "azure_error",
        "Azure DevOps did not report the pull request's source commit",
      );
    }
    const commitMessage = opts.commitMessage?.trim();
    const raw = await this.client.patch<AzurePullRequestRaw>(
      repo,
      path,
      {
        status: "completed",
        lastMergeSourceCommit: { commitId },
        completionOptions: {
          ...(commitMessage ? { mergeCommitMessage: commitMessage } : {}),
          deleteSourceBranch: opts.deleteSourceBranch ?? false,
          transitionWorkItems: opts.transitionWorkItems ?? false,
          bypassPolicy: opts.bypassPolicy ?? false,
        },
      },
      {},
      "project",
      { contentType: "application/json" },
    );
    return {
      repo,
      pr: toPullRequest(
        { ...raw, status: raw.status ?? "completed" },
        { projectId: project.id, repo, builds: [] },
      ),
    };
  }

  /**
   * Publish evidence files to the `codeden/evidence` branch through Azure's Git push API,
   * encoding contents in the request body (never in a URL) and creating the branch when it
   * does not exist yet. Returns the new commit and each file's web URL.
   */
  async publishEvidenceFiles(
    project: Project,
    folder: string,
    files: Array<{ name: string; bytes: Buffer; caption?: string }>,
    message: string,
  ): Promise<{
    repo: AzureDevOpsRepo;
    commitSha: string | null;
    files: Array<{ name: string; path: string; url: string; caption?: string }>;
  }> {
    if (files.length === 0)
      return { repo: await this.requireRepo(project), commitSha: null, files: [] };
    const repo = await this.requireRepo(project);
    const branch = "codeden/evidence";
    const branchRef = `refs/heads/${branch}`;
    const refs = await this.client.get<{ value?: AzureRefRaw[] }>(
      repo,
      `git/repositories/${encodeURIComponent(repo.repo)}/refs`,
      { filter: `heads/${branch}` },
    );
    const parent = (refs.value ?? []).find((ref) => ref.name === branchRef);
    const existing = parent
      ? await this.existingEvidencePaths(repo, folder, branch)
      : new Set<string>();
    const names = evidenceFileNames(files.map((f) => f.name));
    const entries = files.map((file, i) => {
      const name = names[i] ?? safeFileName(file.name);
      return { ...file, name, path: `/${folder}/${name}` };
    });
    const zero = "0".repeat(40);
    const response = await this.client.post<{
      commits?: Array<{ commitId?: string }>;
      refUpdates?: Array<{ newObjectId?: string }>;
    }>(repo, `git/repositories/${encodeURIComponent(repo.repo)}/pushes`, {
      refUpdates: [{ name: branchRef, oldObjectId: parent?.objectId ?? zero }],
      commits: [
        {
          comment: message,
          changes: entries.map((entry) => ({
            changeType: existing.has(entry.path) ? "edit" : "add",
            item: { path: entry.path },
            newContent: {
              content: entry.bytes.toString("base64"),
              contentType: "base64encoded",
            },
          })),
        },
      ],
    });
    const commitSha =
      response.commits?.[0]?.commitId ??
      response.refUpdates?.[0]?.newObjectId ??
      parent?.objectId ??
      null;
    return {
      repo,
      commitSha,
      files: entries.map((entry) => ({
        name: entry.name,
        path: entry.path,
        url: evidenceItemUrl(repo, branch, commitSha, entry.path),
        caption: entry.caption,
      })),
    };
  }

  private async existingEvidencePaths(
    repo: AzureDevOpsRepo,
    folder: string,
    branch: string,
  ): Promise<Set<string>> {
    try {
      const items = await this.client.get<{ value?: Array<{ path?: string }> }>(
        repo,
        `git/repositories/${encodeURIComponent(repo.repo)}/items`,
        {
          scopePath: `/${folder}`,
          recursionLevel: "oneLevel",
          "versionDescriptor.version": branch,
          "versionDescriptor.versionType": "branch",
        },
      );
      return new Set((items.value ?? []).flatMap((item) => (item.path ? [item.path] : [])));
    } catch {
      return new Set();
    }
  }

  /** Work items of the project's team project, newest changed first, in the issue shape. */
  async workItems(
    project: Project,
    opts: { limit?: number } = {},
  ): Promise<{ repo: AzureDevOpsRepo; issues: GithubIssue[] }> {
    const repo = await this.requireRepo(project);
    const limit = Math.min(opts.limit ?? 50, 200);
    const query = [
      "SELECT [System.Id] FROM WorkItems",
      `WHERE [System.TeamProject] = '${repo.project.replace(/'/g, "''")}'`,
      "ORDER BY [System.ChangedDate] DESC",
    ].join(" ");
    const found = await this.client.post<{ workItems?: Array<{ id?: number }> }>(
      repo,
      "wit/wiql",
      { query },
      {},
      "collection",
    );
    const ids = (found.workItems ?? []).flatMap((w) => (w.id ? [w.id] : [])).slice(0, limit);
    if (ids.length === 0) return { repo, issues: [] };
    const items = await this.client.get<{ value?: AzureWorkItemRaw[] }>(
      repo,
      "wit/workitems",
      { ids: ids.join(","), $expand: "all" },
      "collection",
    );
    const rawItems = items.value ?? [];
    // Comment counts cost one request per item; fetch them so the issue list is honest.
    await Promise.all(
      rawItems.map(async (raw) => {
        if (!raw.id) return;
        try {
          const body = await this.client.get<{ comments?: unknown[]; count?: number }>(
            repo,
            `wit/workItems/${raw.id}/comments`,
            {},
            "collection",
            { apiVersion: "7.1-preview.4" },
          );
          raw.comments = typeof body.count === "number" ? body.count : (body.comments?.length ?? 0);
        } catch {
          raw.comments = 0;
        }
      }),
    );
    return {
      repo,
      issues: rawItems
        .map((raw) => toIssue(raw, project.id, repo))
        .filter((issue): issue is GithubIssue => issue !== null),
    };
  }

  /** The project's recent builds as a checks summary. */
  async buildsSummary(
    project: Project,
  ): Promise<{ repo: AzureDevOpsRepo; checks: GithubChecksSummary }> {
    const repo = await this.requireRepo(project);
    return { repo, checks: summarizeAzureChecks((await this.builds(repo)).map(buildToCheck)) };
  }

  private async builds(repo: AzureDevOpsRepo): Promise<AzureBuildRaw[]> {
    const body = await this.client.get<{ value?: AzureBuildRaw[] }>(repo, "build/builds", {
      $top: "100",
    });
    return body.value ?? [];
  }
}

/** `feature/x` or `refs/heads/feature/x` → `refs/heads/feature/x`; empty or tag refs fail. */
function headRef(branch: string, field: string): string {
  const trimmed = branch.trim();
  if (!trimmed) throw badRequest(`A ${field} branch is required`, "invalid_branch");
  if (trimmed.startsWith("refs/") && !trimmed.startsWith("refs/heads/")) {
    throw badRequest(`${field} must be a branch name`, "invalid_branch");
  }
  const name = trimmed.startsWith("refs/heads/")
    ? trimmed.slice("refs/heads/".length)
    : trimmed.replace(/^heads\//, "");
  if (!name) throw badRequest(`A ${field} branch is required`, "invalid_branch");
  return `refs/heads/${name}`;
}

/** The Azure web URL of one evidence file pinned to the commit that added it. */
function evidenceItemUrl(
  repo: AzureDevOpsRepo,
  branch: string,
  commitSha: string | null,
  path: string,
): string {
  const base = repo.baseUrl.replace(/\/+$/, "");
  const version = commitSha ? `GC${commitSha}` : `GB${branch}`;
  const url = new URL(
    `${base}/${encodeURIComponent(repo.project)}/_git/${encodeURIComponent(repo.repo)}`,
  );
  url.searchParams.set("path", path);
  url.searchParams.set("version", version);
  return url.toString();
}

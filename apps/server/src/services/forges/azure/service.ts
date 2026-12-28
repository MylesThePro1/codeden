import {
  type AzureConnection,
  type AzureDevOpsRepo,
  type AzureRepository,
  type GithubChecksSummary,
  type GithubIssue,
  type GithubPr,
  type Project,
  parseAzureDevOpsRemote,
} from "@codeden/contracts";
import type { Db } from "../../../db/client";
import type { EventStore } from "../../../events/store";
import { badRequest } from "../../errors";
import type { Exec } from "../../exec";
import { GithubStore } from "../../github/store";
import type { ProjectService } from "../../projects/project-service";
import type { SecretStore } from "../../secrets";
import { AzureDevOpsAuth } from "./auth";
import { AzureDevOpsClient } from "./client";
import {
  type AzureBuildRaw,
  type AzurePullRequestRaw,
  type AzureRepositoryRaw,
  type AzureWorkItemRaw,
  buildToCheck,
  summarizeAzureChecks,
  toIssue,
  toPullRequest,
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
 * `IssueTracker` adapter (`services/tracker/azure-issue-tracker.ts`), which shares this
 * service's remote detection and PAT-bearing client.
 *
 * Not here yet (named in `docs/competitive-gaps.md`): a background sync and database
 * projection, the web views, pull-request write paths, and the project-kind seam that would
 * make an Azure project first-class (upstream #720, fork #180).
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

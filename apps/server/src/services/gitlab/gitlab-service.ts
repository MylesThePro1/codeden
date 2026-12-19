import type {
  GithubCheck,
  GithubChecksSummary,
  GithubIssue,
  GitLabConnection,
  GitLabMergeRequest,
  GitLabProjectResponse,
  GitLabRepo,
  GitLabSyncStatus,
  Mergeable,
  Project,
} from "@codeden/contracts";
import { badRequest, errorMessage, notFound } from "../errors";
import type { Exec } from "../exec";
import { detectProject } from "../projects/detect";
import { gitlabHostsFromEnv } from "./detect";
import { GitLabNotConnectedError, type Glab, GlabNotInstalledError } from "./glab";

/**
 * What this slice does not read from GitLab, named so no surface claims GitHub parity. Kept in
 * one place: the API response carries it, and `docs/gitlab.md` explains each line.
 */
export const GITLAB_CAPABILITY_GAPS = [
  "Reviews and approvals: GitLab's approvals API has no GitHub-style review states, so reviewDecision is not mapped.",
  "Requested reviewers, linked issues, the commit list and the CodeDen session link are not mapped.",
  "Pipeline checks are one check per head pipeline; per-job detail costs another call per pipeline.",
  "Issues and merge requests cover the first 100 open items; pagination is Phase 2.",
  "Write paths (create or merge MRs, comments, labels) are Phase 2.",
  "The factories, trusted authors, evidence attaching and PR feedback are GitHub-only in this slice.",
  'A GitLab project stays `kind: "local"`: a forge-neutral project kind is a shared seam with the BitBucket and Gitea work.',
] as const;

/** One project's last read, kept in memory: this slice does not write GitLab events to the log. */
interface Snapshot {
  repo: GitLabRepo;
  sync: GitLabSyncStatus;
  issues: GithubIssue[];
  mergeRequests: GitLabMergeRequest[];
}

export interface GitLabServiceDeps {
  glab: Glab;
  /** The projects to find one by id; only its id and folder path are read. */
  projects: () => Array<Pick<Project, "id" | "path">>;
  exec: Exec;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  log?: (message: string) => void;
}

/**
 * GitLab through `glab` (§9's GitHub flow, for GitLab): detects the project's GitLab remote,
 * reads the connection from glab's own login, and syncs issues, merge requests and head
 * pipeline checks on demand. Read-only in this slice; the projections live in memory, not the
 * event log, and the gaps are named in `GITLAB_CAPABILITY_GAPS`.
 */
export class GitLabService {
  private readonly snapshots = new Map<string, Snapshot>();
  private readonly statuses = new Map<string, GitLabSyncStatus>();

  constructor(private readonly deps: GitLabServiceDeps) {}

  private now(): string {
    return new Date(this.deps.now?.() ?? Date.now()).toISOString();
  }

  private project(projectId: string): Pick<Project, "id" | "path"> {
    const project = this.deps.projects().find((p) => p.id === projectId);
    if (!project) throw notFound(`No project ${projectId}`, "project_not_found");
    return project;
  }

  /** The glab login, without failing when glab is not installed (the setup check covers that). */
  async connection(): Promise<GitLabConnection> {
    try {
      return await this.deps.glab.auth();
    } catch (error) {
      if (error instanceof GlabNotInstalledError) {
        return { connected: false, hosts: [], message: error.message };
      }
      throw error;
    }
  }

  /** The last read of one project, empty before the first one: it never calls GitLab's API,
   * only glab's auth status and the local remote. */
  async get(projectId: string): Promise<GitLabProjectResponse> {
    const project = this.project(projectId);
    const connection = await this.connection();
    const repo = await this.detectRepo(project, connection).catch(() => null);
    const snapshot = this.snapshots.get(projectId);
    return {
      connection,
      repo: snapshot?.repo ?? repo,
      sync: this.statuses.get(projectId) ?? null,
      issues: snapshot?.issues ?? [],
      mergeRequests: snapshot?.mergeRequests ?? [],
      capabilityGaps: [...GITLAB_CAPABILITY_GAPS],
    };
  }

  /**
   * Read the project's GitLab data now: project lookup, open issues, open merge requests and
   * their head pipeline checks, through `glab api` (glab signs every call itself).
   */
  async sync(projectId: string): Promise<GitLabProjectResponse> {
    const project = this.project(projectId);
    const connection = await this.deps.glab.auth();
    if (!connection.connected) throw new GitLabNotConnectedError(connection.message ?? undefined);
    const detectedRepo = await this.detectRepo(project, connection);
    const previous = this.statuses.get(projectId);
    this.statuses.set(projectId, {
      projectId,
      host: detectedRepo.host,
      path: detectedRepo.path,
      lastSyncAt: previous?.lastSyncAt ?? null,
      lastError: null,
    });
    let repo = detectedRepo;
    try {
      const gl = await this.deps.glab.api<GlProject>(
        repo.host,
        `projects/${encodeURIComponent(repo.path)}`,
      );
      // GitLab answers with the canonical path and branch, which follow a rename or redirect.
      repo = {
        ...repo,
        path: gl.path_with_namespace ?? repo.path,
        defaultBranch: gl.default_branch ?? repo.defaultBranch,
      };
      const [issuesRaw, mrsRaw] = await Promise.all([
        this.deps.glab.api<GlIssue[]>(
          repo.host,
          `projects/${gl.id}/issues?state=opened&per_page=100&order_by=updated_at`,
        ),
        this.deps.glab.api<GlMr[]>(
          repo.host,
          `projects/${gl.id}/merge_requests?state=opened&per_page=100&order_by=updated_at`,
        ),
      ]);
      const at = this.now();
      const issues = issuesRaw.map((raw) => toIssue(projectId, raw, at));
      const mergeRequests = mrsRaw.map((raw) => toMergeRequest(projectId, raw, at));
      const sync: GitLabSyncStatus = {
        projectId,
        host: repo.host,
        path: repo.path,
        lastSyncAt: at,
        lastError: null,
      };
      this.snapshots.set(projectId, { repo, sync, issues, mergeRequests });
      this.statuses.set(projectId, sync);
      this.deps.log?.(`gitlab sync ${repo.host}/${repo.path}: ${mergeRequests.length} MRs`);
      return {
        connection,
        repo,
        sync,
        issues,
        mergeRequests,
        capabilityGaps: [...GITLAB_CAPABILITY_GAPS],
      };
    } catch (error) {
      const message = errorMessage(error);
      this.statuses.set(projectId, {
        projectId,
        host: repo.host,
        path: repo.path,
        lastSyncAt: this.statuses.get(projectId)?.lastSyncAt ?? null,
        lastError: message,
      });
      throw error;
    }
  }

  /** The project's GitLab remote, from its own folder and glab's signed-in hosts. */
  private async detectRepo(
    project: Pick<Project, "path">,
    connection: GitLabConnection,
  ): Promise<GitLabRepo> {
    const knownHosts = [
      ...gitlabHostsFromEnv(this.deps.env),
      ...connection.hosts.map((h) => h.host),
    ];
    const detected = await detectProject(this.deps.exec, project.path, {
      gitlabHosts: knownHosts,
    });
    if (!detected.gitlab) {
      throw badRequest(
        detected.remoteUrl
          ? `${detected.remoteUrl} is not a GitLab remote CodeDen can place. Set CODEDEN_GITLAB_HOSTS for a self-hosted instance.`
          : "This project has no git remote on origin, so there is no GitLab repository to read.",
        "not_gitlab",
      );
    }
    return detected.gitlab;
  }
}

// ---------------------------------------------------------------- GitLab API shapes

interface GlUser {
  username?: string | null;
}

interface GlProject {
  id: number;
  path_with_namespace?: string;
  web_url?: string;
  default_branch?: string | null;
}

interface GlIssue {
  iid: number;
  title: string;
  state?: string;
  web_url: string;
  labels?: string[];
  author?: GlUser | null;
  description?: string | null;
  user_notes_count?: number;
  created_at?: string | null;
  updated_at?: string | null;
  closed_at?: string | null;
}

interface GlPipeline {
  id: number;
  status?: string;
  ref?: string | null;
  sha?: string | null;
  web_url?: string | null;
  created_at?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
  updated_at?: string | null;
}

interface GlMr {
  iid: number;
  id?: number;
  title: string;
  state?: string;
  web_url: string;
  author?: GlUser | null;
  source_branch: string;
  target_branch: string;
  sha?: string | null;
  draft?: boolean;
  work_in_progress?: boolean;
  merge_status?: string | null;
  detailed_merge_status?: string | null;
  has_conflicts?: boolean;
  head_pipeline?: GlPipeline | null;
  created_at?: string | null;
  updated_at?: string | null;
  merged_at?: string | null;
  closed_at?: string | null;
}

// ---------------------------------------------------------------- mapping

/** ISO 8601 as CodeDen's `Timestamp` wants it, or null when GitLab sent nothing usable. */
function iso(value: string | null | undefined): string | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

function authorOf(user: GlUser | null | undefined): string | null {
  return user?.username ?? null;
}

/** A GitLab issue in the shape `GithubIssue` already has (every field maps). */
export function toIssue(projectId: string, raw: GlIssue, now: string): GithubIssue {
  return {
    projectId,
    number: raw.iid,
    title: raw.title,
    state: raw.state === "closed" ? "closed" : "open",
    url: raw.web_url,
    labels: raw.labels ?? [],
    author: authorOf(raw.author),
    body: raw.description ?? null,
    comments: raw.user_notes_count ?? 0,
    createdAt: iso(raw.created_at),
    updatedAt: iso(raw.updated_at) ?? now,
    closedAt: iso(raw.closed_at),
    sessionIds: [],
  };
}

/** GitLab's pipeline status as the check-run status/conclusion pair PR checks use. */
export function checkOfPipeline(pipeline: GlPipeline): GithubCheck {
  const status = (pipeline.status ?? "unknown").toLowerCase();
  const conclusion =
    status === "success"
      ? "success"
      : status === "failed"
        ? "failure"
        : status === "canceled"
          ? "cancelled"
          : status === "skipped"
            ? "skipped"
            : null;
  const running = status === "running";
  const queued = [
    "created",
    "waiting_for_resource",
    "preparing",
    "pending",
    "scheduled",
    "manual",
  ].includes(status);
  return {
    name: `pipeline #${pipeline.id}`,
    status: conclusion ? "completed" : running ? "in_progress" : queued ? "queued" : "completed",
    conclusion,
    url: pipeline.web_url ?? null,
    startedAt: iso(pipeline.started_at) ?? iso(pipeline.created_at),
    completedAt: conclusion ? (iso(pipeline.finished_at) ?? iso(pipeline.updated_at)) : null,
  };
}

/** The head pipeline summarized like a PR's checks; no pipeline means `none`. */
export function checksOfPipeline(pipeline: GlPipeline | null | undefined): GithubChecksSummary {
  if (!pipeline) {
    return { state: "none", total: 0, passed: 0, failed: 0, pending: 0, checks: [] };
  }
  const check = checkOfPipeline(pipeline);
  const failed = check.conclusion === "failure" || check.conclusion === "cancelled";
  const passed = check.conclusion === "success";
  return {
    state: failed ? "failure" : passed ? "success" : "pending",
    total: 1,
    passed: passed ? 1 : 0,
    failed: failed ? 1 : 0,
    pending: passed || failed ? 0 : 1,
    checks: [check],
  };
}

/** GitLab's merge status (or conflict flag) in CodeDen's PR terms; unknown when not exact. */
export function mergeableOf(
  mergeStatus: string | null | undefined,
  hasConflicts?: boolean,
): Mergeable {
  if (hasConflicts === true) return "conflicting";
  switch ((mergeStatus ?? "").toLowerCase()) {
    case "mergeable":
    case "can_be_merged":
      return "mergeable";
    case "conflict":
    case "cannot_be_merged":
      return "conflicting";
    default:
      return "unknown";
  }
}

/** A merge request mapped onto the PR fields GitLab has; the rest are named gaps. */
export function toMergeRequest(projectId: string, raw: GlMr, now: string): GitLabMergeRequest {
  const draft = raw.draft ?? raw.work_in_progress ?? /^(draft|wip)\b[: ]/i.test(raw.title);
  const state = (raw.state ?? "opened").toLowerCase();
  const mergeStatus = raw.detailed_merge_status ?? raw.merge_status ?? null;
  return {
    id: `${projectId}:${raw.iid}`,
    projectId,
    number: raw.iid,
    globalId: typeof raw.id === "number" ? raw.id : null,
    title: raw.title,
    state,
    prState:
      state === "merged" ? "merged" : state === "closed" ? "closed" : draft ? "draft" : "open",
    url: raw.web_url,
    author: authorOf(raw.author),
    sourceBranch: raw.source_branch,
    targetBranch: raw.target_branch,
    headSha: raw.sha ?? null,
    draft,
    mergeStatus,
    mergeable: mergeableOf(mergeStatus, raw.has_conflicts),
    checks: checksOfPipeline(raw.head_pipeline),
    createdAt: iso(raw.created_at),
    updatedAt: iso(raw.updated_at) ?? now,
    mergedAt: iso(raw.merged_at),
    closedAt: iso(raw.closed_at),
  };
}

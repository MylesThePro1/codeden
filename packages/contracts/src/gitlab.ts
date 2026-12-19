import { z } from "zod";
import { Id, Timestamp } from "./common";
import { GithubChecksSummary, GithubIssue, Mergeable } from "./github";

/**
 * GitLab support through the GitLab CLI (§9's GitHub flow, for GitLab): the repository
 * coordinates detection reads from a remote, the connection `glab` owns, and the read-only
 * projections of a first slice. CodeDen never reads or stores a GitLab token: every request
 * shells out to `glab`, which keeps its own credentials in its config or keyring.
 */

/** GitLab repository coordinates for a project whose `origin` is on GitLab. */
export const GitLabRepo = z.object({
  /** Host name without scheme or port: `gitlab.com`, `gitlab.example.com`. */
  host: z.string().min(1),
  /** Full namespace path, nested subgroups included: `group/subgroup/repo`. */
  path: z.string().min(1),
  remoteUrl: z.string().min(1),
  defaultBranch: z.string().min(1),
});
export type GitLabRepo = z.infer<typeof GitLabRepo>;

/** One host `glab` is signed in to. The token itself never leaves glab. */
export const GitLabAuthHost = z.object({
  host: z.string().min(1),
  /** The signed-in account, when `glab auth status` names it. */
  login: z.string().nullable(),
});
export type GitLabAuthHost = z.infer<typeof GitLabAuthHost>;

/**
 * Whether CodeDen can reach GitLab through the user's `glab` login. There is no token field:
 * CodeDen asks `glab auth status`, never `glab auth token` or `--show-token`.
 */
export const GitLabConnection = z.object({
  connected: z.boolean(),
  /** Hosts `glab` reports a login for, from its own config or keyring. */
  hosts: z.array(GitLabAuthHost),
  /** Why it is not connected, e.g. "Run `glab auth login`". */
  message: z.string().nullable(),
});
export type GitLabConnection = z.infer<typeof GitLabConnection>;

/**
 * A merge request, mapped onto the PR fields CodeDen already uses where GitLab has them.
 * `checks` is the same shape PR checks use (`GithubChecksSummary`), filled from the MR's head
 * pipeline. What GitLab does not give this slice: reviews and approvals (`reviewDecision`),
 * requested reviewers, linked issues, the commit list and the CodeDen session link. Those
 * fields are absent rather than filled with guesses; see `docs/gitlab.md`.
 */
export const GitLabMergeRequest = z.object({
  /** `<projectId>:<iid>`, the shape a PR id already has. */
  id: z.string().min(1),
  projectId: Id,
  /** GitLab's project-scoped number (`iid`). */
  number: z.int().positive(),
  /** GitLab's instance-wide id; null when an older server omits it. */
  globalId: z.int().positive().nullable(),
  title: z.string(),
  /** GitLab's own state, verbatim: `opened`, `closed`, `merged` or `locked`. */
  state: z.string(),
  /** The same state in CodeDen's PR terms. */
  prState: z.enum(["draft", "open", "closed", "merged"]),
  url: z.url(),
  author: z.string().nullable(),
  sourceBranch: z.string(),
  targetBranch: z.string(),
  headSha: z.string().nullable(),
  draft: z.boolean(),
  /** GitLab's `detailed_merge_status` (older servers: `merge_status`). */
  mergeStatus: z.string().nullable(),
  /** That answer in CodeDen's PR terms; `unknown` when GitLab's value has no exact match. */
  mergeable: Mergeable,
  /** Checks on the MR's head pipeline, in the shape PR checks already use. */
  checks: GithubChecksSummary,
  createdAt: Timestamp.nullable(),
  updatedAt: Timestamp,
  mergedAt: Timestamp.nullable(),
  closedAt: Timestamp.nullable(),
});
export type GitLabMergeRequest = z.infer<typeof GitLabMergeRequest>;

/** Sync state of one GitLab read. */
export const GitLabSyncStatus = z.object({
  projectId: Id,
  host: z.string().nullable(),
  path: z.string().nullable(),
  lastSyncAt: Timestamp.nullable(),
  lastError: z.string().nullable(),
});
export type GitLabSyncStatus = z.infer<typeof GitLabSyncStatus>;

/**
 * `GET /api/projects/:id/gitlab`: the connection, the detected repository, the last read and
 * its projections. Issues reuse `GithubIssue` unchanged: GitLab's fields all map (iid → number,
 * web_url → url, user_notes_count → comments). The gaps field is always present so no surface
 * can claim parity with GitHub.
 */
export const GitLabProjectResponse = z.object({
  connection: GitLabConnection,
  repo: GitLabRepo.nullable(),
  sync: GitLabSyncStatus.nullable(),
  issues: z.array(GithubIssue),
  mergeRequests: z.array(GitLabMergeRequest),
  /** What this slice does not read from GitLab, spelled out. */
  capabilityGaps: z.array(z.string()),
});
export type GitLabProjectResponse = z.infer<typeof GitLabProjectResponse>;

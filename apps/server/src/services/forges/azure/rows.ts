import {
  type AzureDevOpsRepo,
  type GithubCheck,
  type GithubChecksSummary,
  type GithubIssue,
  type GithubIssueStateReason,
  type GithubPr,
  type GithubReview,
  githubPrId,
  type Mergeable,
  type ReviewDecision,
} from "@codeden/contracts";

/**
 * Azure DevOps REST payloads (only the fields read) and their mapping onto the shapes
 * CodeDen's GitHub projection already speaks: `GithubPr`, `GithubIssue` and a checks summary.
 * The shapes are reused deliberately (the issue-tracker seam, #720/#180, will rename them);
 * the fields Azure cannot supply are named in `docs/competitive-gaps.md`.
 */

export interface AzurePullRequestRaw {
  pullRequestId?: number;
  title?: string;
  status?: string;
  isDraft?: boolean;
  createdBy?: { displayName?: string; uniqueName?: string };
  creationDate?: string;
  closedDate?: string;
  sourceRefName?: string;
  targetRefName?: string;
  mergeStatus?: string;
  lastMergeSourceCommit?: { commitId?: string };
  reviewers?: Array<{ displayName?: string; uniqueName?: string; vote?: number }>;
  _links?: { web?: { href?: string } };
}

export interface AzureBuildRaw {
  id?: number;
  buildNumber?: string;
  status?: string;
  result?: string;
  definition?: { name?: string };
  startTime?: string;
  finishTime?: string;
  sourceBranch?: string;
  _links?: { web?: { href?: string } };
}

export interface AzureWorkItemRaw {
  id?: number;
  fields?: Record<string, unknown>;
  _links?: { html?: { href?: string } };
}

/** One comment from the work-item comments API (a preview API version). */
export interface AzureWorkItemCommentRaw {
  id?: number;
  text?: string;
  createdBy?: { displayName?: string; uniqueName?: string };
  createdDate?: string;
  url?: string;
  _links?: { self?: { href?: string } };
}

/** A work item type's state, as the states API lists it (`category` groups processes). */
export interface AzureWorkItemStateRaw {
  name?: string;
  category?: string;
}

export interface AzureRepositoryRaw {
  id?: string;
  name?: string;
  defaultBranch?: string;
  webUrl?: string;
  remoteUrl?: string;
}

const FAILED = new Set([
  "failure",
  "failed",
  "cancelled",
  "canceled",
  "timed_out",
  "action_required",
]);

/** Azure build results in GitHub conclusion words. */
const CONCLUSIONS: Record<string, string> = {
  succeeded: "success",
  partiallySucceeded: "neutral",
  failed: "failure",
  canceled: "cancelled",
};

/** `refs/heads/main` → `main`; other refs keep their kind (`refs/tags/v1` → `tags/v1`). */
export function shortRef(ref: string | undefined): string {
  return (ref ?? "").replace(/^refs\//, "").replace(/^heads\//, "");
}

/** One Azure build as a check on a PR, the way a GitHub check run reads. */
export function buildToCheck(build: AzureBuildRaw): GithubCheck {
  const done = build.status === "completed";
  const result = done ? (build.result ?? "") : "";
  return {
    name: build.definition?.name ?? build.buildNumber ?? `build ${build.id ?? "?"}`,
    status: done ? "completed" : (build.status ?? "in_progress").toLowerCase(),
    conclusion: done ? (CONCLUSIONS[result] ?? (result.toLowerCase() || null)) : null,
    url: build._links?.web?.href ?? null,
    startedAt: build.startTime ?? null,
    completedAt: build.finishTime ?? null,
  };
}

/** A PR-style roll-up of Azure build checks. */
export function summarizeAzureChecks(checks: GithubCheck[]): GithubChecksSummary {
  let passed = 0;
  let failed = 0;
  let pending = 0;
  for (const check of checks) {
    if (check.conclusion === null) pending++;
    else if (FAILED.has(check.conclusion)) failed++;
    else passed++;
  }
  const state =
    checks.length === 0 ? "none" : failed > 0 ? "failure" : pending > 0 ? "pending" : "success";
  return { state, total: checks.length, passed, failed, pending, checks };
}

const VOTE_APPROVED = new Set([10, 5]);

function reviewOf(raw: AzurePullRequestRaw, index: number): GithubReview | null {
  const reviewer = raw.reviewers?.[index];
  if (!reviewer) return null;
  const vote = reviewer.vote ?? 0;
  const state: GithubReview["state"] =
    vote === -10
      ? "changes_requested"
      : VOTE_APPROVED.has(vote)
        ? "approved"
        : vote === -5
          ? "commented"
          : "pending";
  return {
    id: `${raw.pullRequestId ?? 0}:${reviewer.uniqueName ?? reviewer.displayName ?? index}`,
    author: reviewer.displayName ?? reviewer.uniqueName ?? null,
    state,
    body: "",
    submittedAt: null,
    url: null,
  };
}

function reviewDecision(reviews: GithubReview[]): ReviewDecision {
  if (reviews.some((r) => r.state === "changes_requested")) return "changes_requested";
  if (reviews.some((r) => r.state === "approved")) return "approved";
  return reviews.length > 0 ? "review_required" : "none";
}

function mergeableOf(raw: AzurePullRequestRaw): Mergeable {
  const status = (raw.mergeStatus ?? "").toLowerCase();
  if (status === "conflicts" || status === "failure") return "conflicting";
  if (status === "succeeded") return "mergeable";
  return "unknown";
}

function prState(raw: AzurePullRequestRaw): GithubPr["state"] {
  if (raw.status === "completed") return "merged";
  if (raw.status === "abandoned") return "closed";
  return raw.isDraft ? "draft" : "open";
}

function fallbackPrUrl(repo: AzureDevOpsRepo, number: number): string {
  return `${repo.baseUrl}/${encodeURIComponent(repo.project)}/_git/${encodeURIComponent(repo.repo)}/pullrequest/${number}`;
}

/** One Azure pull request in the GitHub PR shape, its builds as checks on the source branch. */
export function toPullRequest(
  raw: AzurePullRequestRaw,
  ctx: { projectId: string; repo: AzureDevOpsRepo; builds: AzureBuildRaw[] },
): GithubPr {
  const number = raw.pullRequestId ?? 0;
  const headBranch = shortRef(raw.sourceRefName);
  const branchRef = raw.sourceRefName ?? (headBranch ? `refs/heads/${headBranch}` : "");
  const checks = ctx.builds
    .filter((b) => !branchRef || b.sourceBranch === branchRef)
    .map(buildToCheck);
  const reviews = (raw.reviewers ?? [])
    .map((_, i) => reviewOf(raw, i))
    .filter((r): r is GithubReview => r !== null);
  const created = raw.creationDate ?? null;
  return {
    id: githubPrId(ctx.projectId, number),
    projectId: ctx.projectId,
    number,
    title: raw.title ?? `Pull request ${number}`,
    state: prState(raw),
    url: raw._links?.web?.href ?? fallbackPrUrl(ctx.repo, number),
    author: raw.createdBy?.displayName ?? raw.createdBy?.uniqueName ?? null,
    headBranch,
    baseBranch: shortRef(raw.targetRefName),
    headSha: raw.lastMergeSourceCommit?.commitId ?? null,
    checks: summarizeAzureChecks(checks),
    reviewDecision: reviewDecision(reviews),
    reviews: reviews.slice(0, 20),
    mergeable: mergeableOf(raw),
    // The list API carries neither closing links nor commit messages; both stay empty.
    linkedIssues: [],
    commits: [],
    sessionId: null,
    createdAt: created,
    updatedAt: raw.closedDate ?? created ?? new Date(0).toISOString(),
    mergedAt: raw.status === "completed" ? (raw.closedDate ?? null) : null,
    closedAt:
      raw.status === "abandoned" || raw.status === "completed" ? (raw.closedDate ?? null) : null,
  };
}

const CLOSED_STATES = new Set(["closed", "done", "removed", "resolved"]);

function field(item: AzureWorkItemRaw, name: string): unknown {
  return item.fields?.[name];
}

function text(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (value && typeof value === "object") {
    const named = value as { displayName?: unknown; uniqueName?: unknown; name?: unknown };
    const out = named.displayName ?? named.uniqueName ?? named.name;
    if (typeof out === "string" && out.trim()) return out.trim();
  }
  return null;
}

/** The work item's state, lowercased (`active`, `closed`, ...). */
export function workItemState(item: AzureWorkItemRaw): string {
  return (text(field(item, "System.State")) ?? "New").toLowerCase();
}

/** The work item's type (`Task`, `Bug`, ...), the name the states API takes. */
export function workItemType(item: AzureWorkItemRaw): string {
  return text(field(item, "System.WorkItemType")) ?? "Task";
}

/** Tags as the list they are stored as (Azure keeps them in one `;`-separated field). */
export function workItemTags(item: AzureWorkItemRaw): string[] {
  const tags = text(field(item, "System.Tags"));
  return tags
    ? tags
        .split(";")
        .map((t) => t.trim())
        .filter(Boolean)
    : [];
}

/** Why a closed work item closed, in the tracker-neutral vocabulary. */
export function workItemStateReason(item: AzureWorkItemRaw): GithubIssueStateReason | null {
  const state = workItemState(item);
  if (!CLOSED_STATES.has(state)) return null;
  const reason = (text(field(item, "System.Reason")) ?? "").toLowerCase();
  if (reason.includes("duplicate")) return "duplicate";
  if (
    reason.includes("removed") ||
    reason.includes("won't fix") ||
    reason.includes("by design") ||
    reason.includes("not a bug")
  ) {
    return "not_planned";
  }
  if (reason) return "completed";
  if (state === "removed") return "not_planned";
  if (state === "done") return "completed";
  return null;
}

/** One Azure work item in the GitHub issue shape (labels are its Tags). */
export function toIssue(
  raw: AzureWorkItemRaw,
  projectId: string,
  repo: AzureDevOpsRepo,
): GithubIssue | null {
  const number = raw.id;
  if (!number) return null;
  const state = workItemState(raw);
  const closed = CLOSED_STATES.has(state);
  const created = text(field(raw, "System.CreatedDate"));
  const changed = text(field(raw, "System.ChangedDate"));
  return {
    projectId,
    number,
    title: text(field(raw, "System.Title")) ?? `Work item ${number}`,
    state: closed ? "closed" : "open",
    url:
      raw._links?.html?.href ??
      `${repo.baseUrl}/${encodeURIComponent(repo.project)}/_workitems/edit/${number}`,
    labels: workItemTags(raw),
    author: text(field(raw, "System.CreatedBy")),
    body: text(field(raw, "System.Description")),
    // The revision is not a comment count, and counting comments costs one request per item.
    comments: 0,
    createdAt: created,
    updatedAt: changed ?? created ?? new Date(0).toISOString(),
    closedAt: closed ? (changed ?? created) : null,
    stateReason: workItemStateReason(raw),
    sessionIds: [],
  };
}

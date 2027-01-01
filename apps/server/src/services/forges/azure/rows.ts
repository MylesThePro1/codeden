import {
  type AzureDevOpsRepo,
  type AzurePullRequestComment,
  type GithubCheck,
  type GithubChecksSummary,
  type GithubIssue,
  type GithubIssueStateReason,
  type GithubPr,
  type GithubReview,
  githubPrId,
  type Mergeable,
  type PrMergeState,
  type ReviewDecision,
} from "@codeden/contracts";

/**
 * Azure DevOps REST payloads (only the fields read) and their mapping onto the shapes
 * CodeDen's GitHub projection already speaks: `GithubPr`, `GithubIssue` and a checks summary.
 * The shapes are reused deliberately (the issue-tracker seam, #720/#180, will rename them);
 * the fields Azure cannot supply are named in `docs/competitive-gaps.md`.
 */

export interface AzurePrCommitRaw {
  commitId?: string;
  comment?: string;
  sha?: string;
  message?: string;
}

export interface AzurePullRequestRaw {
  pullRequestId?: number;
  title?: string;
  description?: string | null;
  workItemRefs?: Array<{ id?: number | string; url?: string }> | null;
  commits?: AzurePrCommitRaw[] | null;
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

/** One comment inside an Azure pull request discussion thread. */
export interface AzurePullRequestCommentRaw {
  id?: number;
  parentCommentId?: number;
  content?: string;
  /** Azure sends numeric `1` for user text and `"system"` for votes/status changes. */
  commentType?: number | string;
  isDeleted?: boolean;
  author?: { displayName?: string; uniqueName?: string };
  publishedDate?: string;
  lastUpdatedDate?: string;
  _links?: { self?: { href?: string } };
}

/** One Azure pull request discussion thread. */
export interface AzurePullRequestThreadRaw {
  id?: number;
  status?: string;
  comments?: AzurePullRequestCommentRaw[];
  _links?: { self?: { href?: string } };
}

/** One iteration (a push's snapshot) of an Azure pull request. */
export interface AzurePullRequestIterationRaw {
  id?: number;
}

/** One changed file inside a pull request iteration's change list. */
export interface AzurePullRequestChangeEntryRaw {
  changeTrackingId?: number;
  changeType?: string;
  originalPath?: string;
  item?: { path?: string; isFolder?: boolean };
  sourceServerItem?: string;
}

/** The response of a pull request iteration's changes endpoint. */
export interface AzurePullRequestIterationChangeRaw {
  changeEntries?: AzurePullRequestChangeEntryRaw[];
}

/** One ref from the Azure Git refs endpoint. */
export interface AzureRefRaw {
  name?: string;
  objectId?: string;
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
  /** Comment count supplied by the caller (Azure does not carry it on the work item). */
  comments?: number;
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

/** Azure's merge status in the detailed merge-state vocabulary. */
export function mergeStateOf(raw: AzurePullRequestRaw): PrMergeState {
  if (raw.isDraft && raw.status !== "completed" && raw.status !== "abandoned") return "draft";
  const status = (raw.mergeStatus ?? "").toLowerCase();
  if (status === "succeeded") return "clean";
  if (status === "conflicts") return "dirty";
  if (status === "failure") return "unstable";
  if (status === "queued" || status === "notset") return "unknown";
  return "unknown";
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

/** A pull request's web URL without asking Azure for its links. */
export function pullRequestWebUrl(repo: AzureDevOpsRepo, number: number): string {
  return fallbackPrUrl(repo, number);
}

/** One Azure pull request comment in the shape the forge routes return. */
export function toPullRequestComment(
  raw: AzurePullRequestCommentRaw,
  opts: { url?: string | null; index?: number } = {},
): AzurePullRequestComment {
  return {
    id: raw.id ?? opts.index ?? 0,
    author: raw.author?.displayName ?? raw.author?.uniqueName ?? null,
    body: raw.content ?? "",
    createdAt: raw.publishedDate ?? raw.lastUpdatedDate ?? new Date(0).toISOString(),
    url: opts.url ?? raw._links?.self?.href ?? null,
  };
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
    linkedIssues: linkedIssuesOf(raw),
    commits: (raw.commits ?? []).map((c) => ({
      sha: c.commitId ?? c.sha ?? "",
      message: c.comment ?? c.message ?? "",
    })),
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

/** Strip Azure's HTML work-item descriptions down to readable text. */
export function stripHtml(value: string | null): string | null {
  if (!value) return null;
  const withoutTags = value
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]*>/g, "");
  const decoded = withoutTags
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  const trimmed = decoded.trim();
  return trimmed || null;
}

/** Closing work-item numbers from an Azure pull request (work item refs plus closing keywords). */
function linkedIssuesOf(raw: AzurePullRequestRaw): number[] {
  const out = new Set<number>();
  for (const ref of raw.workItemRefs ?? []) {
    const id = Number(ref?.id);
    if (Number.isInteger(id) && id > 0) out.add(id);
  }
  const body = raw.description ?? "";
  for (const m of body.matchAll(
    /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s*(?:AB)?#(\d+)\b/gi,
  )) {
    out.add(Number(m[1]));
  }
  for (const m of body.matchAll(/\bAB#(\d+)\b/gi)) {
    out.add(Number(m[1]));
  }
  return [...out].sort((a, b) => a - b);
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
    body: stripHtml(text(field(raw, "System.Description"))),
    comments: typeof raw.comments === "number" ? raw.comments : 0,
    createdAt: created,
    updatedAt: changed ?? created ?? new Date(0).toISOString(),
    closedAt: closed ? (changed ?? created) : null,
    stateReason: workItemStateReason(raw),
    sessionIds: [],
  };
}

/** Normalize an Azure item path: `/src/a.ts` → `src/a.ts`. */
export function azurePath(path: string): string {
  return path.replace(/^\/+/, "");
}

const CHANGE_STATUS: Record<string, string> = {
  add: "added",
  delete: "removed",
  edit: "modified",
  rename: "renamed",
  sourceRename: "renamed",
  targetRename: "renamed",
};

/** An Azure change type (`add`, `edit`, `edit, rename`, ...) in GitHub's file-status words. */
export function changeStatusOf(changeType: string | undefined): string {
  const parts = (changeType ?? "").split(",").map((part) => part.trim());
  for (const part of parts) {
    const mapped = CHANGE_STATUS[part];
    if (mapped) return mapped;
  }
  return (changeType ?? "changed").trim().toLowerCase() || "changed";
}

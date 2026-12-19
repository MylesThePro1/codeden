import {
  type ChecksState,
  type GithubCheck,
  type GithubChecksSummary,
  type GithubIssue,
  type GithubPr,
  type GithubReview,
  githubPrId,
  type Mergeable,
  type ReviewDecision,
} from "@codeden/contracts";
import { closingIssueNumbers } from "../github/graphql";
import { EMPTY_CHECKS } from "../github/rows";

/**
 * Bitbucket Cloud payloads to the existing forge-neutral projections. Pure, so the mapping
 * (and its named gaps) is unit-tested without a network.
 *
 * Gaps against GitHub, named rather than silently empty:
 * - checks come from commit statuses, not check runs: no timing, annotations or step details;
 * - reviews come from PR participants: no review bodies or per-comment threads;
 * - mergeability is not exposed, so `mergeable` stays `unknown`;
 * - author association (trust) is not read: reviews carry no association, so they are untrusted;
 * - committed PR commits are not listed.
 */

/** Normalise a Bitbucket timestamp (`2026-01-02T03:04:05+00:00`) to ISO; null when absent. */
export function iso(value: string | null | undefined): string | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function requiredIso(value: string | null | undefined, fallback: string): string {
  return iso(value) ?? fallback;
}

export interface BbUser {
  display_name?: string | null;
  nickname?: string | null;
  username?: string | null;
}

function userName(user: BbUser | null | undefined): string | null {
  return user?.nickname ?? user?.username ?? user?.display_name ?? null;
}

// ---------------------------------------------------------------- issues

export interface BbIssue {
  id: number;
  title?: string;
  state?: string;
  kind?: string | null;
  priority?: string | null;
  content?: { raw?: string | null } | null;
  reporter?: BbUser | null;
  created_on?: string;
  updated_on?: string;
  comment_count?: number;
  links?: { html?: { href?: string } } | null;
}

/** Bitbucket states that still count as open (the rest are closed). */
const OPEN_ISSUE_STATES = new Set(["new", "open", "on hold"]);

/**
 * Why a closed Bitbucket issue was closed, in GitHub's vocabulary: `resolved` means completed,
 * `duplicate` is a duplicate, and invalid/wontfix map to not planned. Other states are unknown.
 */
function issueStateReason(state: string): "completed" | "not_planned" | "duplicate" | null {
  if (state === "resolved") return "completed";
  if (state === "duplicate") return "duplicate";
  if (state === "invalid" || state === "wontfix") return "not_planned";
  return null;
}

/**
 * Map a Bitbucket issue to the `github_issues` projection row. `webBase` is the repository's
 * browser URL (`https://bitbucket.org/ws/repo`), used when the payload carries no link.
 */
export function toForgeIssue(
  projectId: string,
  raw: BbIssue,
  webBase: string | null = null,
): GithubIssue {
  const state = raw.state ?? "open";
  const open = OPEN_ISSUE_STATES.has(state);
  const updatedAt = requiredIso(raw.updated_on, new Date(0).toISOString());
  const labels = [raw.kind, raw.priority].filter(
    (l): l is string => typeof l === "string" && l.length > 0,
  );
  return {
    projectId,
    number: raw.id,
    title: raw.title ?? `#${raw.id}`,
    state: open ? "open" : "closed",
    url: raw.links?.html?.href ?? (webBase ? `${webBase}/issues/${raw.id}` : ""),
    labels,
    author: userName(raw.reporter),
    body: raw.content?.raw ?? null,
    comments: raw.comment_count ?? 0,
    createdAt: iso(raw.created_on),
    updatedAt,
    // Bitbucket issues carry no close time: the projection's closedAt stays unknown.
    closedAt: null,
    stateReason: open ? null : issueStateReason(state),
    sessionIds: [],
  };
}

// ---------------------------------------------------------------- pull requests

export interface BbParticipant {
  role?: string;
  state?: "approved" | "changes_requested" | null;
  approved?: boolean;
  participated_on?: string;
  user?: BbUser | null;
}

export interface BbPullRequest {
  id: number;
  title?: string;
  state?: "OPEN" | "MERGED" | "DECLINED" | "SUPERSEDED";
  draft?: boolean;
  description?: string | null;
  author?: BbUser | null;
  source?: { branch?: { name?: string } | null; commit?: { hash?: string } | null } | null;
  destination?: { branch?: { name?: string } | null } | null;
  links?: { html?: { href?: string } } | null;
  created_on?: string;
  updated_on?: string;
  merged_on?: string | null;
  closed_on?: string | null;
  participants?: BbParticipant[];
  reviewers?: BbUser[];
}

function reviewDecision(participants: BbParticipant[], reviewers: BbUser[]): ReviewDecision {
  const states = new Set(participants.map((p) => p.state ?? (p.approved ? "approved" : null)));
  if (states.has("changes_requested")) return "changes_requested";
  if (states.has("approved")) return "approved";
  return reviewers.length > 0 ? "review_required" : "none";
}

function reviews(pr: BbPullRequest, url: string): GithubReview[] {
  return (pr.participants ?? [])
    .filter((p) => p.state === "approved" || p.state === "changes_requested")
    .map((p) => {
      const author = userName(p.user);
      const state = p.state === "approved" ? "approved" : "changes_requested";
      return {
        // Stable per author and state: Bitbucket participants have no review id.
        id: `${author ?? "unknown"}:${state}`,
        author,
        // No author association is read: absent counts as untrusted.
        state,
        body: "",
        submittedAt: iso(p.participated_on) ?? iso(pr.updated_on),
        url,
      };
    });
}

function requestedReviewers(pr: BbPullRequest): string[] {
  const out = new Set<string>();
  for (const r of pr.reviewers ?? []) {
    const name = userName(r);
    if (name) out.add(name);
  }
  return [...out].sort();
}

/**
 * Map a Bitbucket PR to the `github_prs` projection row; checks are summarised separately.
 * `webBase` is the repository's browser URL, used when the payload carries no link.
 */
export function toForgePr(
  projectId: string,
  raw: BbPullRequest,
  sessionId: string | null,
  checks: GithubChecksSummary = EMPTY_CHECKS,
  webBase: string | null = null,
): GithubPr {
  const url = raw.links?.html?.href ?? (webBase ? `${webBase}/pull-requests/${raw.id}` : "");
  const state: GithubPr["state"] =
    raw.state === "MERGED"
      ? "merged"
      : raw.state === "DECLINED" || raw.state === "SUPERSEDED"
        ? "closed"
        : raw.draft
          ? "draft"
          : "open";
  const mergeable: Mergeable = "unknown";
  return {
    id: githubPrId(projectId, raw.id),
    projectId,
    number: raw.id,
    title: raw.title ?? `#${raw.id}`,
    state,
    url,
    author: userName(raw.author),
    headBranch: raw.source?.branch?.name ?? "",
    baseBranch: raw.destination?.branch?.name ?? "",
    headSha: raw.source?.commit?.hash ?? null,
    checks,
    reviewDecision: reviewDecision(raw.participants ?? [], raw.reviewers ?? []),
    reviews: reviews(raw, url),
    mergeable,
    linkedIssues: closingIssueNumbers(raw.description ?? ""),
    requestedReviewers: requestedReviewers(raw),
    // Bitbucket lists commits on a separate endpoint: not read in this slice.
    commits: [],
    sessionId,
    createdAt: iso(raw.created_on),
    updatedAt: requiredIso(raw.updated_on, new Date(0).toISOString()),
    mergedAt: iso(raw.merged_on),
    closedAt: iso(raw.closed_on),
  };
}

// ---------------------------------------------------------------- checks

/** One entry of `/commit/{hash}/statuses` (Pipelines reports its result here too). */
export interface BbCommitStatus {
  key?: string;
  name?: string;
  state?: string;
  url?: string;
  description?: string;
  created_on?: string;
  updated_on?: string;
}

const STATUS_CONCLUSION: Record<string, string> = {
  SUCCESSFUL: "success",
  FAILED: "failure",
  STOPPED: "cancelled",
};

/**
 * Summarise a head commit's Bitbucket statuses as the checks rollup the PR projection stores.
 * There is no GraphQL rollup on Bitbucket: the state is derived here (failure over pending over
 * success), and statuses carry no started/completed times.
 */
export function summarizeStatuses(statuses: BbCommitStatus[]): GithubChecksSummary {
  const checks: GithubCheck[] = [];
  let passed = 0;
  let failed = 0;
  let pending = 0;
  for (const s of statuses) {
    const raw = (s.state ?? "").toUpperCase();
    const running = raw === "INPROGRESS";
    const conclusion = running ? null : (STATUS_CONCLUSION[raw] ?? raw.toLowerCase());
    if (running) pending++;
    else if (conclusion === "success") passed++;
    else failed++;
    checks.push({
      name: s.name ?? s.key ?? "status",
      status: running ? "in_progress" : "completed",
      conclusion,
      url: s.url ?? null,
    });
  }
  const state: ChecksState =
    failed > 0 ? "failure" : pending > 0 ? "pending" : checks.length > 0 ? "success" : "none";
  return { state, total: checks.length, passed, failed, pending, checks };
}

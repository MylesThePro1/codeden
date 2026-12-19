import type { GithubAuthorAssociation } from "@codeden/contracts";
import type { RestIssue } from "../github/diff";
import type { RestComment } from "../github/forge";
import type { GqlPullRequest } from "../github/graphql";

/**
 * Gitea's REST answers in the shapes the GitHub code reads (§9 Forges): issues as GitHub REST
 * issues, pull requests as the GraphQL nodes `toGithubPr` maps, commit statuses as status
 * contexts. Pure, so the mapping is unit-tested without a server.
 */

export interface GiteaUser {
  login?: string | null;
  username?: string | null;
}

export interface GiteaIssue {
  number: number;
  title: string;
  body?: string | null;
  state: string;
  html_url: string;
  labels?: Array<{ name?: string | null }> | null;
  user?: GiteaUser | null;
  comments?: number | null;
  created_at: string;
  updated_at: string;
  closed_at?: string | null;
  /** Gitea keeps no close reason. */
  state_reason?: string | null;
  /** Set (non-null) on the issue side of a pull request. */
  pull_request?: unknown;
}

export interface GiteaComment {
  id: number;
  body?: string | null;
  user?: GiteaUser | null;
  created_at: string;
  html_url: string;
}

export interface GiteaPull {
  number: number;
  title: string;
  body?: string | null;
  state: string;
  draft?: boolean | null;
  merged?: boolean | null;
  merged_at?: string | null;
  closed_at?: string | null;
  created_at: string;
  updated_at: string;
  html_url: string;
  user?: GiteaUser | null;
  mergeable?: boolean | null;
  additions?: number | null;
  deletions?: number | null;
  changed_files?: number | null;
  merge_commit_sha?: string | null;
  head: { ref: string; sha?: string | null; repo?: { full_name?: string | null } | null };
  base: { ref: string };
  requested_reviewers?: GiteaUser[] | null;
  requested_reviewers_teams?: Array<{ name?: string | null }> | null;
}

export interface GiteaReview {
  id: number;
  user?: GiteaUser | null;
  team?: { name?: string | null } | null;
  /** `APPROVED`, `PENDING`, `COMMENT`, `REQUEST_CHANGES`, `REQUEST_REVIEW`. */
  state: string;
  body?: string | null;
  submitted_at?: string | null;
  html_url?: string | null;
  dismissed?: boolean | null;
  stale?: boolean | null;
}

export interface GiteaStatus {
  context?: string | null;
  /** `pending`, `success`, `error`, `failure`, `warning` (newer servers: `skipped`). */
  status?: string | null;
  /** Some servers and versions send the state here. */
  state?: string | null;
  target_url?: string | null;
}

export interface GiteaCombinedStatus {
  state?: string | null;
  statuses?: GiteaStatus[] | null;
}

export interface GiteaPrCommit {
  sha: string;
  commit?: { message?: string | null } | null;
}

export const loginOf = (u: GiteaUser | null | undefined): string | null =>
  u?.login || u?.username || null;

/**
 * A Gitea date in UTC, as the contracts' `Timestamp` takes: Gitea answers with the server's
 * offset (`2026-12-18T12:00:00+01:00`) and Go's zero time for unset dates, which become null,
 * as do unreadable ones.
 */
function utcOrNull(at: string | null | undefined): string | null {
  const ms = at ? Date.parse(at) : Number.NaN;
  // Go's zero time is year 1 in UTC, whatever offset the server adds.
  if (Number.isNaN(ms) || new Date(ms).getUTCFullYear() <= 1) return null;
  // Whole seconds, as GitHub sends and stored rows hold: the stamps compare as text.
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** A required Gitea date in UTC; an unreadable one passes through for validation to reject. */
const utc = (at: string): string => utcOrNull(at) ?? at;

export function toRestIssue(raw: GiteaIssue): RestIssue {
  const login = loginOf(raw.user);
  return {
    number: raw.number,
    title: raw.title,
    state: raw.state === "closed" ? "closed" : "open",
    html_url: raw.html_url,
    labels: (raw.labels ?? []).map((l) => ({ name: l.name ?? "" })),
    user: login ? { login } : null,
    body: raw.body ?? null,
    comments: raw.comments ?? 0,
    created_at: utc(raw.created_at),
    updated_at: utc(raw.updated_at),
    closed_at: utcOrNull(raw.closed_at),
    state_reason: raw.state_reason ?? null,
    ...(raw.pull_request ? { pull_request: raw.pull_request } : {}),
  };
}

export function toRestComment(raw: GiteaComment): RestComment {
  const login = loginOf(raw.user);
  return {
    id: raw.id,
    user: login ? { login } : null,
    body: raw.body ?? "",
    created_at: utc(raw.created_at),
    html_url: raw.html_url,
  };
}

/** A commit status as GitHub's GraphQL `StatusContext.state` (upper case). */
export function statusState(raw: GiteaStatus): string {
  const s = (raw.status ?? raw.state ?? "pending").toLowerCase();
  if (s === "success" || s === "skipped") return "SUCCESS";
  if (s === "pending") return "PENDING";
  if (s === "error") return "ERROR";
  // `failure`, `warning` and anything this build doesn't know count as failed.
  return "FAILURE";
}

/** The head commit's statuses as a GraphQL `statusCheckRollup`; null when there are none. */
export function toRollup(combined: GiteaCombinedStatus | null): GqlPullRequest["head"]["nodes"][0] {
  const statuses = combined?.statuses ?? [];
  if (statuses.length === 0) return { commit: { statusCheckRollup: null } };
  const states = statuses.map(statusState);
  const state = states.includes("FAILURE")
    ? "FAILURE"
    : states.includes("ERROR")
      ? "ERROR"
      : states.includes("PENDING")
        ? "PENDING"
        : "SUCCESS";
  return {
    commit: {
      statusCheckRollup: {
        state,
        contexts: {
          nodes: statuses.map((s, i) => ({
            __typename: "StatusContext" as const,
            context: s.context || "status",
            state: states[i],
            targetUrl: s.target_url || null,
          })),
        },
      },
    },
  };
}

const REVIEW_STATES: Record<string, string> = {
  APPROVED: "APPROVED",
  REQUEST_CHANGES: "CHANGES_REQUESTED",
  COMMENT: "COMMENTED",
  PENDING: "PENDING",
};

/** Reviews CodeDen shows: submitted ones (a review request is not a review). */
function submitted(reviews: GiteaReview[]): GiteaReview[] {
  return reviews.filter((r) => r.state !== "REQUEST_REVIEW" && r.state !== "PENDING");
}

/**
 * GitHub's review decision from the reviews: each reviewer's latest standing review counts
 * (dismissed and stale ones don't); any "request changes" wins over approvals.
 */
export function reviewDecision(reviews: GiteaReview[]): GqlPullRequest["reviewDecision"] {
  const latest = new Map<string, string>();
  for (const r of submitted(reviews)) {
    const who = loginOf(r.user);
    if (!who || r.dismissed || r.stale || r.state === "COMMENT") continue;
    latest.set(who, r.state);
  }
  const states = [...latest.values()];
  if (states.includes("REQUEST_CHANGES")) return "CHANGES_REQUESTED";
  if (states.includes("APPROVED")) return "APPROVED";
  return null;
}

/** Gitea marks drafts with `draft` (newer) or a `WIP:` title prefix. */
export function isDraft(pull: Pick<GiteaPull, "draft" | "title">): boolean {
  return pull.draft === true || /^\s*(\[wip\]|wip:)/i.test(pull.title);
}

/** Inputs of one pull request node; `association` says who has write access. */
export interface GiteaPrParts {
  pull: GiteaPull;
  reviews: GiteaReview[];
  commits: GiteaPrCommit[];
  status: GiteaCombinedStatus | null;
  association: (login: string | null) => GithubAuthorAssociation;
}

/** A Gitea pull request as the GraphQL node `toGithubPr` maps. */
export function toGqlPullRequest(parts: GiteaPrParts): GqlPullRequest {
  const { pull } = parts;
  const merged = pull.merged === true;
  const open = pull.state !== "closed" && !merged;
  const shown = submitted(parts.reviews).slice(-20);
  const author = loginOf(pull.user);
  return {
    number: pull.number,
    title: pull.title,
    url: pull.html_url,
    state: merged ? "MERGED" : pull.state === "closed" ? "CLOSED" : "OPEN",
    isDraft: isDraft(pull),
    merged,
    mergedAt: utcOrNull(pull.merged_at),
    closedAt: utcOrNull(pull.closed_at),
    createdAt: utc(pull.created_at),
    updatedAt: utc(pull.updated_at),
    body: pull.body ?? "",
    headRefName: pull.head.ref,
    baseRefName: pull.base.ref,
    headRefOid: pull.head.sha ?? null,
    // Gitea says `false` both for conflicts and while it is still checking; only open PRs count.
    mergeable: !open ? "UNKNOWN" : pull.mergeable === true ? "MERGEABLE" : "CONFLICTING",
    additions: pull.additions ?? undefined,
    deletions: pull.deletions ?? undefined,
    changedFiles: pull.changed_files ?? undefined,
    mergeStateStatus: mergeableState(pull).toUpperCase(),
    reviewDecision: reviewDecision(parts.reviews),
    author: author ? { login: author } : null,
    closingIssuesReferences: null,
    commits: {
      nodes: parts.commits.slice(-50).map((c) => ({
        commit: { oid: c.sha, messageHeadline: (c.commit?.message ?? "").split("\n")[0] ?? "" },
      })),
    },
    head: { nodes: [toRollup(parts.status)] },
    reviewRequests: {
      nodes: [
        ...(pull.requested_reviewers ?? []).map((u) => ({
          requestedReviewer: { __typename: "User", login: loginOf(u) ?? undefined },
        })),
        ...(pull.requested_reviewers_teams ?? []).map((t) => ({
          requestedReviewer: { __typename: "Team", combinedSlug: t.name ?? undefined },
        })),
      ],
    },
    reviews: {
      nodes: shown.map((r) => ({
        id: String(r.id),
        author: loginOf(r.user) ? { login: loginOf(r.user) as string } : null,
        authorAssociation: parts.association(loginOf(r.user)).toUpperCase(),
        state: r.dismissed ? "DISMISSED" : (REVIEW_STATES[r.state] ?? "COMMENTED"),
        body: r.body ?? "",
        submittedAt: utcOrNull(r.submitted_at),
        url: r.html_url ?? null,
      })),
    },
  };
}

/** GitHub's `mergeable_state` for the PR view, from what Gitea says. */
export function mergeableState(pull: GiteaPull): string {
  if (pull.state === "closed" || pull.merged) return "unknown";
  if (isDraft(pull)) return "draft";
  return pull.mergeable === true ? "clean" : pull.mergeable === false ? "dirty" : "unknown";
}

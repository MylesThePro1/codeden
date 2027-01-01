import { z } from "zod";
import { GitHubIssueRef, GitHubPrRef, Id, Timestamp } from "./common";
import { MergeFixRun } from "./merge-fix";

/**
 * GitHub issue and pull request flow (§9): projections synced from GitHub, the events the
 * sync emits, and the HTTP shapes of `/api/projects/:id/github/*`, `/api/prs/:id` (and its
 * `/diff`) and `/api/sessions/:id/github`. Local-only projects never have any of this.
 */

// ---------------------------------------------------------------- connection

/**
 * Where a forge token came from: `gh auth token` at runtime, the OS keychain, or the Gitea
 * CLI's login (`tea`).
 */
export const GithubTokenSource = z.enum(["gh", "keychain", "tea"]);
export type GithubTokenSource = z.infer<typeof GithubTokenSource>;

/** Whether CodeDen can reach GitHub. The token itself never leaves the server. */
export const GithubConnection = z.object({
  connected: z.boolean(),
  source: GithubTokenSource.nullable(),
  /** The authenticated user, once known. */
  login: z.string().nullable(),
  /** Why it is not connected, e.g. "Run `gh auth login`". */
  message: z.string().nullable(),
});
export type GithubConnection = z.infer<typeof GithubConnection>;

/** Sync state of one GitHub project. */
export const GithubSyncStatus = z.object({
  projectId: Id,
  /**
   * When the last poll fully succeeded; null when none has. A failed or rate-limited attempt
   * does not move it, so it is the timestamp stale PR state in the UI is measured from.
   */
  lastSyncAt: Timestamp.nullable(),
  /**
   * Last successful sync, spelled out for surfaces that show how stale the data is.
   * Defaults to null on statuses built before it was tracked.
   */
  lastSuccessfulSyncAt: Timestamp.nullable().default(null),
  lastError: z.string().nullable(),
  /** Milliseconds between polls right now (faster while sessions have open PRs, stretched as the GitHub quota runs low). */
  intervalMs: z.int().nonnegative(),
  nextSyncAt: Timestamp.nullable(),
  /**
   * True while sync is paused because GitHub's rate limit was hit. Held from the hit until
   * the first successful sync at or after `rateLimitResetAt` — passing the reset on the
   * clock does not clear it, because the projections are still pre-limit until that poll.
   */
  rateLimited: z.boolean().default(false),
  /** When GitHub's rate-limit window resets while paused; null otherwise. */
  rateLimitResetAt: Timestamp.nullable().default(null),
});
export type GithubSyncStatus = z.infer<typeof GithubSyncStatus>;

// ---------------------------------------------------------------- entities

/**
 * Why a closed issue was closed, as GitHub says (`state_reason`): done, not planned, or a
 * duplicate of another issue.
 */
export const GithubIssueStateReason = z.enum(["completed", "not_planned", "duplicate"]);
export type GithubIssueStateReason = z.infer<typeof GithubIssueStateReason>;

/** One issue (pull requests excluded), as projected into `github_issues`. */
export const GithubIssue = z.object({
  projectId: Id,
  number: z.int().positive(),
  title: z.string(),
  state: z.enum(["open", "closed"]),
  url: z.url(),
  labels: z.array(z.string()),
  author: z.string().nullable(),
  body: z.string().nullable(),
  comments: z.int().nonnegative(),
  createdAt: Timestamp.nullable(),
  updatedAt: Timestamp,
  closedAt: Timestamp.nullable(),
  /**
   * Why it was closed; null while open, when GitHub doesn't say, and on issues synced before
   * this was tracked.
   */
  stateReason: GithubIssueStateReason.nullable().optional(),
  /** CodeDen sessions working on this issue (from each session's `issue`). */
  sessionIds: z.array(Id).default([]),
});
export type GithubIssue = z.infer<typeof GithubIssue>;

/** Combined state of a PR's head commit checks and commit statuses. `none`: no checks. */
export const ChecksState = z.enum(["none", "pending", "success", "failure"]);
export type ChecksState = z.infer<typeof ChecksState>;

/** One check run or commit status on a PR's head commit. */
export const GithubCheck = z.object({
  name: z.string(),
  /** `queued`, `in_progress`, `completed` (check runs) or `pending`/`completed` (statuses). */
  status: z.string(),
  /** `success`, `failure`, `neutral`, `skipped`, `cancelled`, `timed_out`, ... once completed. */
  conclusion: z.string().nullable(),
  url: z.string().nullable(),
  /**
   * When the check run started executing; null until it leaves the queue, and absent on
   * commit statuses and on checks synced before timing was tracked.
   */
  startedAt: Timestamp.nullable().optional(),
  /** When the check run finished; null while queued or running, likewise absent before tracking. */
  completedAt: Timestamp.nullable().optional(),
});
export type GithubCheck = z.infer<typeof GithubCheck>;

export const GithubChecksSummary = z.object({
  state: ChecksState,
  total: z.int().nonnegative(),
  passed: z.int().nonnegative(),
  failed: z.int().nonnegative(),
  pending: z.int().nonnegative(),
  checks: z.array(GithubCheck),
});
export type GithubChecksSummary = z.infer<typeof GithubChecksSummary>;

/** The PR's review decision (`none` when the repo needs no reviews and none was given). */
export const ReviewDecision = z.enum(["none", "review_required", "approved", "changes_requested"]);
export type ReviewDecision = z.infer<typeof ReviewDecision>;

/**
 * How the author of a review or comment relates to the repository: GitHub's
 * `CommentAuthorAssociation`, lower-cased. `owner`, `member` (of the owning organization) and
 * `collaborator` have write access; anyone else can still review a public repository's PRs.
 */
export const GithubAuthorAssociation = z.enum([
  "owner",
  "member",
  "collaborator",
  "contributor",
  "first_time_contributor",
  "first_timer",
  "mannequin",
  "none",
]);
export type GithubAuthorAssociation = z.infer<typeof GithubAuthorAssociation>;

/**
 * One label application on an issue, from GitHub's issue events: who put the label on (or took
 * it off) and how they relate to the repository. Labels are input a stranger can supply on a
 * public repository (their own issue, or one they can label), so the factory only routes or
 * plans from a label whose latest applier is trusted (see the factory's label trust).
 */
export const GithubLabelApplication = z.object({
  /** The label's name, as applied. */
  label: z.string().min(1),
  /** True: the label was applied. False: it was removed. */
  applied: z.boolean(),
  /** The applier's login; null for a deleted account (GitHub shows no actor). */
  login: z.string().nullable(),
  /** How the applier relates to the repository when they acted. */
  association: GithubAuthorAssociation,
});
export type GithubLabelApplication = z.infer<typeof GithubLabelApplication>;

export const GithubReview = z.object({
  id: z.string(),
  author: z.string().nullable(),
  /**
   * The author's relation to the repository. Absent on reviews synced before it was tracked,
   * which count as from someone without write access.
   */
  authorAssociation: GithubAuthorAssociation.optional(),
  state: z.enum(["approved", "changes_requested", "commented", "dismissed", "pending"]),
  body: z.string(),
  submittedAt: Timestamp.nullable(),
  url: z.string().nullable(),
});
export type GithubReview = z.infer<typeof GithubReview>;

export const Mergeable = z.enum(["mergeable", "conflicting", "unknown"]);
export type Mergeable = z.infer<typeof Mergeable>;

/** One pull request, as projected into `github_prs`. */
export const GithubPr = z.object({
  /** `<projectId>:<number>`, the id used by `/api/prs/:id`. */
  id: z.string().min(1),
  projectId: Id,
  number: z.int().positive(),
  title: z.string(),
  state: GitHubPrRef.shape.state,
  url: z.url(),
  author: z.string().nullable(),
  headBranch: z.string(),
  baseBranch: z.string(),
  headSha: z.string().nullable(),
  checks: GithubChecksSummary,
  reviewDecision: ReviewDecision,
  /** Latest reviews, oldest first (up to 20). */
  reviews: z.array(GithubReview),
  mergeable: Mergeable,
  /** Issues the PR closes (`Fixes #N` and linked issues). */
  linkedIssues: z.array(z.int().positive()),
  /**
   * Pending review requests: user logins and team slugs (`org/team`), sorted. Absent on rows
   * synced before it was tracked, which tells the sync not to treat every request as new.
   */
  requestedReviewers: z.array(z.string()).optional(),
  /** Latest commits on the PR (up to 50), oldest first. */
  commits: z.array(z.object({ sha: z.string(), message: z.string() })),
  /** The CodeDen session that owns the PR (created it, or works on its head branch). */
  sessionId: Id.nullable(),
  createdAt: Timestamp.nullable(),
  updatedAt: Timestamp,
  mergedAt: Timestamp.nullable(),
  closedAt: Timestamp.nullable(),
});
export type GithubPr = z.infer<typeof GithubPr>;

/** One changed file of a PR, as GitHub lists it. */
export const GithubPrFile = z.object({
  path: z.string(),
  /** The path before a rename or copy. */
  previousPath: z.string().optional(),
  /** `added`, `removed`, `modified`, `renamed`, `copied`, `changed` or `unchanged`. */
  status: z.string(),
  additions: z.int().nonnegative(),
  deletions: z.int().nonnegative(),
});
export type GithubPrFile = z.infer<typeof GithubPrFile>;

/**
 * GitHub's detailed merge state of a PR (REST `mergeable_state`, GraphQL `MergeStateStatus`):
 * - `clean`: mergeable, with its commit status passing; `has_hooks`: the same, with pre-receive
 *   hooks;
 * - `behind`: the base branch requires branches to be up to date and this one isn't;
 * - `blocked`: a required check or review is missing; `unstable`: mergeable, with checks that
 *   aren't passing; `dirty`: the merge commit can't be made (conflicts); `draft`;
 * - `unknown`: GitHub hasn't worked it out yet. A value this build doesn't know reads as this.
 */
export const PrMergeState = z
  .enum(["clean", "has_hooks", "behind", "blocked", "unstable", "dirty", "draft", "unknown"])
  .catch("unknown");
export type PrMergeState = z.infer<typeof PrMergeState>;

/** `/api/prs/:id`: the projection plus live details. */
export const GithubPrDetails = GithubPr.extend({
  body: z.string(),
  additions: z.int().nonnegative(),
  deletions: z.int().nonnegative(),
  /** How many files GitHub counts as changed: more than `files.length` past GitHub's 3000-file list. */
  changedFiles: z.int().nonnegative(),
  /** GitHub's merge state when it was read (see `PrMergeState`); absent from older servers. */
  mergeState: PrMergeState.optional(),
  /**
   * The latest merge-fix run for this PR (#130), when the owner's Merge click started (or
   * queued) one; null when none ever ran. Absent from older servers.
   */
  mergeFix: MergeFixRun.nullable().optional(),
  /** Every changed file GitHub lists (up to 3000), without patches (see `/api/prs/:id/diff`). */
  files: z.array(GithubPrFile),
  /** Only for a pull request kept on this computer (`local-work.ts`). */
  local: z
    .object({
      /** The commit that undid its merge; null unless a person undid it. */
      undoneSha: z.string().nullable(),
      /** The end of what its failed checks printed, by command. */
      failures: z.array(z.object({ command: z.string(), output: z.string() })),
    })
    .optional(),
});
export type GithubPrDetails = z.infer<typeof GithubPrDetails>;

/** One file of `/api/prs/:id/diff`: the changed file and its patch. */
export const GithubPrDiffFile = GithubPrFile.extend({
  /**
   * Unified patch with `diff --git`, `---` and `+++` headers, ready for the diff renderer.
   * Null when GitHub sends none: binary files, very large diffs, and renames or new files
   * without content changes.
   */
  patch: z.string().nullable(),
});
export type GithubPrDiffFile = z.infer<typeof GithubPrDiffFile>;

/** `/api/prs/:id/diff`: every changed file of a PR (up to GitHub's 3000) with its patch. */
export const GithubPrDiff = z.object({
  /** The head commit the diff was read at. */
  headSha: z.string().nullable(),
  /** How many files GitHub counts as changed (can exceed `files.length`, see above). */
  changedFiles: z.int().nonnegative(),
  files: z.array(GithubPrDiffFile),
});
export type GithubPrDiff = z.infer<typeof GithubPrDiff>;

/** Build the `/api/prs/:id` id of a PR. */
export function githubPrId(projectId: string, number: number): string {
  return `${projectId}:${number}`;
}

/** Parse a `/api/prs/:id` id; null when malformed. */
export function parseGithubPrId(id: string): { projectId: string; number: number } | null {
  const at = id.lastIndexOf(":");
  if (at <= 0) return null;
  const number = Number(id.slice(at + 1));
  if (!Number.isInteger(number) || number <= 0) return null;
  return { projectId: id.slice(0, at), number };
}

// ---------------------------------------------------------------- events

const issuePayload = { issue: GithubIssue };

/** A new comment on an issue, as carried by `issue.commented`. */
export const GithubNewComment = z.object({
  id: z.int(),
  author: z.string().nullable(),
  body: z.string(),
  createdAt: Timestamp,
  url: z.url(),
  /** Posted by CodeDen itself (carries its hidden marker); never triggers automations. */
  fromCodeden: z.boolean(),
});
export type GithubNewComment = z.infer<typeof GithubNewComment>;
const prPayload = { pr: GithubPr };

/**
 * Domain events from GitHub sync (§9, §10 triggers). Each carries the full projection row, so
 * `github_issues` / `github_prs` can be rebuilt from the log. `github.synced` is the silent
 * first import of a project (no notices or automations fire for it).
 */
export const GITHUB_EVENT_PAYLOADS = {
  "github.synced": z.object({
    projectId: Id,
    issues: z.array(GithubIssue),
    prs: z.array(GithubPr),
  }),
  "issue.opened": z.object(issuePayload),
  "issue.labeled": z.object({ ...issuePayload, added: z.array(z.string()) }),
  /** Title, body, state or label removal changed. `changes` names the fields. */
  "issue.updated": z.object({ ...issuePayload, changes: z.array(z.string()) }),
  /**
   * The issue's comment count went up. `comments` are the new comments, oldest first (up to 10;
   * empty when they could not be read).
   */
  "issue.commented": z.object({ ...issuePayload, comments: z.array(GithubNewComment) }),
  "pr.opened": z.object(prPayload),
  "pr.updated": z.object({ ...prPayload, changes: z.array(z.string()) }),
  /** Reviews were requested from `reviewers` (logins or `org/team`) that were not before. */
  "pr.review_requested": z.object({ ...prPayload, reviewers: z.array(z.string()) }),
  "pr.checks_passed": z.object(prPayload),
  "pr.checks_failed": z.object(prPayload),
  "pr.merged": z.object(prPayload),
  "pr.closed": z.object(prPayload),
  /**
   * A new review. `viewer` is the login of the GitHub account CodeDen read it with (GraphQL
   * `viewer`, answered in the same request), so trusting "the account CodeDen uses" follows the
   * credential actually used. Null when GitHub didn't say; absent on events from before it was
   * tracked. Either way no account counts as CodeDen's own.
   */
  "review.submitted": z.object({
    ...prPayload,
    review: GithubReview,
    viewer: z.string().nullable().optional(),
  }),
  /**
   * A merge-fix run changed state (#130): the payload is the whole run, so the latest event
   * for a PR is its merge-fix projection (rebuilt from the log like every other projection).
   */
  "merge_fix.updated": z.object({ mergeFix: MergeFixRun }),
} as const;
export type GithubEventType = keyof typeof GITHUB_EVENT_PAYLOADS;
export const GITHUB_EVENT_TYPES = Object.keys(GITHUB_EVENT_PAYLOADS) as GithubEventType[];

// ---------------------------------------------------------------- HTTP shapes

export const GithubListQuery = z.object({
  state: z.enum(["open", "closed", "all"]).default("open"),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export type GithubListQuery = z.infer<typeof GithubListQuery>;

export const GithubIssuesResponse = z.object({
  connection: GithubConnection,
  sync: GithubSyncStatus.nullable(),
  issues: z.array(GithubIssue),
});
export type GithubIssuesResponse = z.infer<typeof GithubIssuesResponse>;

export const GithubPrsResponse = z.object({
  connection: GithubConnection,
  sync: GithubSyncStatus.nullable(),
  prs: z.array(GithubPr),
});
export type GithubPrsResponse = z.infer<typeof GithubPrsResponse>;

export const CreateGithubIssueRequest = z.object({
  title: z.string().min(1).max(256),
  body: z.string().max(65_000).default(""),
  labels: z.array(z.string().min(1)).max(20).default([]),
});
export type CreateGithubIssueRequest = z.infer<typeof CreateGithubIssueRequest>;

export const GithubCommentRequest = z.object({ body: z.string().min(1).max(65_000) });
export type GithubCommentRequest = z.infer<typeof GithubCommentRequest>;

export const GithubCommentResponse = z.object({ id: z.int(), url: z.url() });
export type GithubCommentResponse = z.infer<typeof GithubCommentResponse>;

export const GithubLabelRequest = z.object({
  add: z.array(z.string().min(1)).max(20).default([]),
  remove: z.array(z.string().min(1)).max(20).default([]),
});
export type GithubLabelRequest = z.infer<typeof GithubLabelRequest>;

export const MergePrRequest = z.object({
  method: z.enum(["squash", "merge", "rebase"]).default("squash"),
  /** Only merge when the head is still this commit. */
  sha: z.string().optional(),
  commitTitle: z.string().max(256).optional(),
  commitMessage: z.string().max(65_000).optional(),
});
export type MergePrRequest = z.infer<typeof MergePrRequest>;

export const MergePrResponse = z.object({
  merged: z.boolean(),
  sha: z.string().nullable(),
  /**
   * Present when the PR was conflicting and the merge click started (or rejoined) a merge-fix
   * run instead of merging (#130): `merged` is then false and this run is the live state.
   * Absent on a plain merge.
   */
  mergeFix: MergeFixRun.optional(),
});
export type MergePrResponse = z.infer<typeof MergePrResponse>;

/** A comment on an issue or PR conversation. */
export const GithubIssueComment = z.object({
  id: z.int(),
  author: z.string().nullable(),
  body: z.string(),
  createdAt: Timestamp,
  url: z.url(),
});
export type GithubIssueComment = z.infer<typeof GithubIssueComment>;

/** An issue with its latest comments (up to 20, oldest first), for triage and briefs. */
export const GithubIssueDetails = GithubIssue.extend({
  recentComments: z.array(GithubIssueComment),
});
export type GithubIssueDetails = z.infer<typeof GithubIssueDetails>;

/** Issue triage classes (§10): `ready` accepts the issue, the rest decline or defer it. */
export const TriageDecision = z.enum([
  "ready",
  "needs_info",
  "unsafe",
  "out_of_scope",
  "duplicate",
]);
export type TriageDecision = z.infer<typeof TriageDecision>;

/** Apply a triage decision: labels, an optional comment, optionally close the issue. */
export const TriageIssueRequest = z.object({
  decision: TriageDecision,
  labels: z.array(z.string().min(1)).max(20).default([]),
  removeLabels: z.array(z.string().min(1)).max(20).default([]),
  comment: z.string().min(1).max(65_000).optional(),
  /** Close the issue (as "not planned" unless the decision is `ready`). */
  close: z.boolean().default(false),
});
export type TriageIssueRequest = z.infer<typeof TriageIssueRequest>;

export const TriageIssueResult = z.object({
  issue: GithubIssue,
  decision: TriageDecision,
  commentUrl: z.url().nullable(),
  closed: z.boolean(),
});
export type TriageIssueResult = z.infer<typeof TriageIssueResult>;

/** `/api/sessions/:id/github`: the session's issue and PR with live status. */
export const SessionGithubResponse = z.object({
  connection: GithubConnection,
  issue: GitHubIssueRef.nullable(),
  pr: GithubPr.nullable(),
});
export type SessionGithubResponse = z.infer<typeof SessionGithubResponse>;

// ---------------------------------------------------------------- work queue

/**
 * The all-projects work queue (`GET /api/github/work-queue`): open issues, open PRs and PRs
 * whose checks are failing (red CI), from every project in the one list. A read model over the
 * `github_issues` / `github_prs` projections (no GitHub calls), bounded: at most `limit`
 * entries a page, continued with `nextCursor`. Entries are slim on purpose — no issue bodies,
 * PR reviews or commits — so a page stays a page.
 *
 * **Ranking (recorded decision).** Entries are newest-updated first (`updatedAt` descending,
 * `projectId` then `number` descending breaking ties). This supersedes a blocked/red-first
 * ranking: a fresh issue outranks an older red-CI PR, and the Red CI tab is how failing PRs
 * are found. The merge order is binary (code-unit) to match SQLite's text ordering.
 */

/** Entries per work-queue page when `limit` is omitted. */
export const WORK_QUEUE_DEFAULT_LIMIT = 50;
/** Most entries one work-queue page returns; page with `cursor` for more. */
export const WORK_QUEUE_MAX_LIMIT = 100;

/**
 * A GitHub project's data is stale when its last sync is older than this. Derived from the
 * sync cadence (§9 Sync): polls run every 15 s while a session PR is open and every 60 s idle,
 * backing off to at most 15 minutes between attempts — so past 15 minutes several polls have
 * been missed and the rows must be labelled stale, never presented as live.
 */
export const WORK_QUEUE_STALE_AFTER_MS = 15 * 60_000;

/**
 * Which queue entries a query returns. `failing_checks` is the red-CI view: open PRs whose
 * head-commit checks failed (`checks.state` is `failure`).
 */
export const WorkQueueKind = z.enum(["all", "issue", "pr", "failing_checks"]);
export type WorkQueueKind = z.infer<typeof WorkQueueKind>;

/** `GET /api/github/work-queue` query. */
export const WorkQueueQuery = z.object({
  /** Which entries to return; `all` mixes issues and PRs in one list. */
  kind: WorkQueueKind.default("all"),
  /** Only this project (by default every project, local-only included). */
  projectId: Id.optional(),
  /**
   * Only issues carrying this label, exactly. PRs carry no labels in the projection, so they
   * are excluded while this is set.
   */
  label: z.string().trim().min(1).max(100).optional(),
  /** Only entries last updated more than this many days ago (`updatedAt` before the cutoff). */
  olderThanDays: z.coerce.number().int().min(0).max(3650).optional(),
  /**
   * Continue after the previous page: its `nextCursor`. Opaque to clients.
   */
  cursor: z.string().min(1).max(200).optional(),
  /** Most entries to return. */
  limit: z.coerce.number().int().min(1).max(WORK_QUEUE_MAX_LIMIT).default(WORK_QUEUE_DEFAULT_LIMIT),
});
export type WorkQueueQuery = z.infer<typeof WorkQueueQuery>;
export type WorkQueueQueryInit = z.input<typeof WorkQueueQuery>;

/** A PR's checks roll-up without the per-check list (the PR page has those). */
export const WorkQueueChecks = z.object({
  state: ChecksState,
  total: z.int().nonnegative(),
  passed: z.int().nonnegative(),
  failed: z.int().nonnegative(),
  pending: z.int().nonnegative(),
  /** Names of the failing checks (conclusion neither success, neutral nor skipped). */
  failingChecks: z.array(z.string()),
});
export type WorkQueueChecks = z.infer<typeof WorkQueueChecks>;

const WorkQueueEntryBase = {
  projectId: Id,
  /** The project's name, so an entry reads without resolving `projectId` client-side. */
  projectName: z.string(),
  /** `owner/repo` of the project. */
  repo: z.string().min(1),
  number: z.int().positive(),
  title: z.string(),
  url: z.url(),
  author: z.string().nullable(),
  updatedAt: Timestamp,
  /**
   * How long this entry has been waiting unchanged: its `updatedAt`. The projections do not
   * record when the entry entered its current state (open, checks failing, …), so this is
   * honestly the last change, not a state-entry time.
   */
  waitingSince: Timestamp,
  /** CodeDen sessions linked to this entry (working on the issue / owning the PR). */
  linkedSessionIds: z.array(Id),
};

/** One open issue in the queue. */
export const WorkQueueIssueEntry = z.object({
  ...WorkQueueEntryBase,
  kind: z.literal("issue"),
  labels: z.array(z.string()),
  comments: z.int().nonnegative(),
  createdAt: Timestamp.nullable(),
  /** CodeDen sessions working on this issue (the same ids as `linkedSessionIds`). */
  sessionIds: z.array(Id),
});
export type WorkQueueIssueEntry = z.infer<typeof WorkQueueIssueEntry>;

/** One open (or draft) PR in the queue; red CI is `checks.state: "failure"`. */
export const WorkQueuePrEntry = z.object({
  ...WorkQueueEntryBase,
  kind: z.literal("pr"),
  /** `<projectId>:<number>`, the id used by `/api/prs/:id`. */
  id: z.string().min(1),
  state: z.enum(["draft", "open"]),
  headBranch: z.string(),
  baseBranch: z.string(),
  checks: WorkQueueChecks,
  reviewDecision: ReviewDecision,
  /** The CodeDen session that owns the PR, if any (also in `linkedSessionIds`). */
  sessionId: Id.nullable(),
});
export type WorkQueuePrEntry = z.infer<typeof WorkQueuePrEntry>;

/** One entry of the all-projects work queue. */
export const WorkQueueEntry = z.discriminatedUnion("kind", [WorkQueueIssueEntry, WorkQueuePrEntry]);
export type WorkQueueEntry = z.infer<typeof WorkQueueEntry>;

/**
 * How fresh a project's rows are: `synced` (last sync within `WORK_QUEUE_STALE_AFTER_MS`),
 * `stale` (paused for a rate limit — including a first attempt that was limited before any
 * sync ever succeeded — or synced once and overdue), `never_synced` (a GitHub project sync
 * has not reached yet: no successful sync and not paused), or `local_only` (no GitHub
 * remote; it contributes no entries but is never absent).
 */
export const WorkQueueSyncState = z.enum(["synced", "stale", "never_synced", "local_only"]);
export type WorkQueueSyncState = z.infer<typeof WorkQueueSyncState>;

/** One project in the queue's scope: its sync freshness and whether its factory runs. */
export const WorkQueueProject = z.object({
  id: Id,
  name: z.string(),
  kind: z.enum(["github", "bitbucket", "azure", "local"]),
  /** `owner/repo` (or `workspace/repo`) for a forge project; null for a local-only one. */
  repo: z.string().min(1).nullable(),
  /** When its issue/PR projections were last synced; null local-only or never synced. */
  lastSyncAt: Timestamp.nullable(),
  sync: WorkQueueSyncState,
  /** The last sync error, when there is one. */
  lastError: z.string().nullable(),
  /** Whether the project's factory loop runs (mode, kill switch and archive checked server-side). */
  factoryEnabled: z.boolean(),
  /** Why starting factory work is unavailable here, in plain words; null when it is enabled. */
  factoryBlockedBy: z.string().nullable(),
});
export type WorkQueueProject = z.infer<typeof WorkQueueProject>;

/**
 * Open-work counts in the query's scope (every project, local-only included, or the one
 * `projectId`): the tab counts of the queue page. `failingChecks` is a subset of `prs`;
 * `projects` counts every project in scope, local-only ones included.
 */
export const WorkQueueCounts = z.object({
  issues: z.int().nonnegative(),
  prs: z.int().nonnegative(),
  failingChecks: z.int().nonnegative(),
  /** Projects in scope, local-only included. */
  projects: z.int().nonnegative(),
});
export type WorkQueueCounts = z.infer<typeof WorkQueueCounts>;

/** `GET /api/github/work-queue` response: newest updated first. */
export const WorkQueueResponse = z.object({
  connection: GithubConnection,
  entries: z.array(WorkQueueEntry),
  /** Pass as `cursor` for the next page; null when this was the last one. */
  nextCursor: z.string().nullable(),
  counts: WorkQueueCounts,
  /**
   * Every project (the filter list), local-only ones labelled, never absent — the full
   * directory regardless of the `projectId` filter, while `counts` stays scoped.
   */
  projects: z.array(WorkQueueProject),
});
export type WorkQueueResponse = z.infer<typeof WorkQueueResponse>;

/** Which queue entry an action applies to. */
export const WorkQueueEntryRef = z.object({
  projectId: Id,
  kind: z.enum(["issue", "pr"]),
  number: z.int().positive(),
});
export type WorkQueueEntryRef = z.infer<typeof WorkQueueEntryRef>;

/**
 * `POST /api/github/work-queue/send-to-pm` request: hand one queue entry to its project's PM
 * through the notice rail. Exactly one notice per (projectId, kind, number) is pending at a
 * time: while one is undelivered a repeat is a no-op (`already_pending`); delivering it to
 * the PM's wake clears the key, so the entry can be sent again (a failed delivery returns
 * the notice to pending, so the key stays held until a wake actually carries it).
 */
export const SendWorkQueueItemToPmRequest = WorkQueueEntryRef;
export type SendWorkQueueItemToPmRequest = z.infer<typeof SendWorkQueueItemToPmRequest>;

/** `POST /api/github/work-queue/send-to-pm` response. */
export const SendWorkQueueItemToPmResponse = z.object({
  status: z.enum(["sent", "already_pending"]),
  noticeId: z.string().min(1),
  /** Why nothing new was sent, in plain words; null when a notice was created. */
  reason: z.string().nullable(),
});
export type SendWorkQueueItemToPmResponse = z.infer<typeof SendWorkQueueItemToPmResponse>;

/**
 * `POST /api/github/work-queue/start-factory-item` request: start factory work on one queue
 * entry in a project whose factory runs (`WorkQueueProject.factoryEnabled`).
 */
export const StartWorkQueueFactoryItemRequest = WorkQueueEntryRef;
export type StartWorkQueueFactoryItemRequest = z.infer<typeof StartWorkQueueFactoryItemRequest>;

/** `POST /api/github/work-queue/start-factory-item` response. */
export const StartWorkQueueFactoryItemResponse = z.object({
  /**
   * `admitted`: an ignored factory item was let in. `already_in_factory`: the entry already
   * has a factory item at `stage`. `tick_requested`: the entry was taken in and the loop was
   * asked to classify and queue it; `itemId` is that item when it exists, null when none was
   * made (the loop picks eligible work up itself).
   */
  status: z.enum(["admitted", "already_in_factory", "tick_requested"]),
  itemId: Id.nullable(),
  /** What happened, in plain words. */
  reason: z.string(),
});
export type StartWorkQueueFactoryItemResponse = z.infer<typeof StartWorkQueueFactoryItemResponse>;

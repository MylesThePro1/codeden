import { z } from "zod";
import { Id, Timestamp } from "./common";
import { ChecksState, ReviewDecision } from "./github";

/**
 * Per-project tech debt: the project's existing GitHub signals (open issues, stale issues,
 * open/stale/failing PRs) read from the same projections as the work queue, plus findings
 * imported from a source and kept in one ledger. Importing is idempotent: a finding is
 * identified by its source identity and an external id stable within it, never by its
 * position in a list.
 */

/** Days an open issue may sit unchanged before the view counts it as stale debt. */
export const TECH_DEBT_STALE_ISSUE_DAYS = 30;
/** Days an open PR may sit unchanged before it is stale: a week untouched is stuck. */
export const TECH_DEBT_STALE_PR_DAYS = 7;
/** Most issues and PRs one project view lists; the counts stay over everything. */
export const TECH_DEBT_LIST_LIMIT = 100;

/**
 * Where a finding came from: `github_issue` for an imported checklist, or the name of a tool
 * report (`knip`, `jscpd`) once the knip/jscpd ratchet (#136) publishes machine-readable
 * findings. Deliberately open: the issue-tracker seam (#180) and tool reports add sources
 * without a contract change. The view consumes reports; it never runs the tools itself.
 */
export const TechDebtSource = z.string().trim().min(1).max(100);
export type TechDebtSource = z.infer<typeof TechDebtSource>;

/** `owner/repo#123`, the identity of a GitHub issue findings are imported from. */
export const TechDebtIssueRef = z
  .string()
  .trim()
  .regex(/^[a-z\d][a-z\d-]*\/[a-z\d_.-]+#[1-9]\d{0,14}$/i);
export type TechDebtIssueRef = z.infer<typeof TechDebtIssueRef>;

export const TechDebtFindingStatus = z.enum(["open", "fixed", "dismissed"]);
export type TechDebtFindingStatus = z.infer<typeof TechDebtFindingStatus>;

/**
 * One entry of the tech-debt ledger. The dedupe key is
 * `(projectId, source, sourceRef, externalId)`: importing the same source again never
 * duplicates an entry, and an entry's local status is never overwritten by a re-import.
 */
export const TechDebtFinding = z.object({
  projectId: Id,
  /** `github_issue` today; a tool name when a ratchet report supplies findings. */
  source: TechDebtSource,
  /** Identity inside the source: `owner/repo#123` for a GitHub issue. */
  sourceRef: z.string().trim().min(1).max(300),
  /** Stable id inside the source: a checklist line's marker or content hash. */
  externalId: z.string().trim().min(1).max(200),
  /** `path/file.ts:12`, where the finding is. */
  location: z.string().trim().min(1).max(500),
  text: z.string().trim().min(1).max(4000),
  /** Evidence the finding points at (a command, log or artifact), when the source has one. */
  receipt: z.string().trim().min(1).max(1000).nullable(),
  /** The PR that introduced or discusses it, when known. */
  pr: z.string().trim().min(1).max(500).nullable(),
  /** When the finding was observed, as the source dates it; null when it has no date. */
  date: Timestamp.nullable(),
  status: TechDebtFindingStatus,
  /** Why it was dismissed; null otherwise. */
  reason: z.string().trim().min(1).max(1000).nullable(),
  importedAt: Timestamp,
  updatedAt: Timestamp,
});
export type TechDebtFinding = z.infer<typeof TechDebtFinding>;

/** The ledger key of one finding, as actions address it (no list position involved). */
export const TechDebtFindingRef = TechDebtFinding.pick({
  source: true,
  sourceRef: true,
  externalId: true,
});
export type TechDebtFindingRef = z.infer<typeof TechDebtFindingRef>;

/** `POST /api/projects/:id/tech-debt/import`: which issue's checklist to import. */
export const TechDebtImportRequest = z.object({
  /** `owner/repo#123`, or `#123` / `123` for the project's own repository. */
  issue: z.string().trim().min(1).max(300),
});
export type TechDebtImportRequest = z.infer<typeof TechDebtImportRequest>;

/** What one import did: checklist lines added, already in the ledger, or not findings. */
export const TechDebtImportResult = z.object({
  added: z.int().nonnegative(),
  alreadyKnown: z.int().nonnegative(),
  /** Checkbox lines that were not LOW findings (or did not parse). */
  ignored: z.int().nonnegative(),
});
export type TechDebtImportResult = z.infer<typeof TechDebtImportResult>;

/** One open issue, with how long it has waited. */
export const TechDebtIssueSignal = z.object({
  number: z.int().positive(),
  title: z.string(),
  url: z.url(),
  author: z.string().nullable(),
  labels: z.array(z.string()),
  createdAt: Timestamp.nullable(),
  updatedAt: Timestamp,
  /** Whole days since `updatedAt` (the projection records no state-entry time). */
  ageDays: z.int().nonnegative(),
  /** Older than `TECH_DEBT_STALE_ISSUE_DAYS` without an update. */
  stale: z.boolean(),
  comments: z.int().nonnegative(),
  sessionIds: z.array(Id),
});
export type TechDebtIssueSignal = z.infer<typeof TechDebtIssueSignal>;

/** One open or draft PR, with its checks and how long it has waited. */
export const TechDebtPrSignal = z.object({
  number: z.int().positive(),
  title: z.string(),
  url: z.url(),
  state: z.enum(["draft", "open"]),
  checks: ChecksState,
  /** Names of the failing checks (empty unless `checks` is `failure`). */
  failingChecks: z.array(z.string()),
  reviewDecision: ReviewDecision,
  updatedAt: Timestamp,
  ageDays: z.int().nonnegative(),
  /** Older than `TECH_DEBT_STALE_PR_DAYS` without an update. */
  stale: z.boolean(),
  sessionId: Id.nullable(),
});
export type TechDebtPrSignal = z.infer<typeof TechDebtPrSignal>;

/** A label and how many open issues carry it, most first. */
export const TechDebtLabelCount = z.object({
  label: z.string().min(1),
  count: z.int().positive(),
});
export type TechDebtLabelCount = z.infer<typeof TechDebtLabelCount>;

/** Freshness of the GitHub projections the signals come from. */
export const TechDebtSync = z.object({
  /** Last successful poll; null when none has succeeded (or the project is local-only). */
  lastSyncAt: Timestamp.nullable(),
  lastError: z.string().nullable(),
});
export type TechDebtSync = z.infer<typeof TechDebtSync>;

/** Real counts over everything, not just the listed page. */
export const TechDebtCounts = z.object({
  openIssues: z.int().nonnegative(),
  staleIssues: z.int().nonnegative(),
  openPrs: z.int().nonnegative(),
  stalePrs: z.int().nonnegative(),
  failingPrs: z.int().nonnegative(),
  findingsOpen: z.int().nonnegative(),
  findingsFixed: z.int().nonnegative(),
  findingsDismissed: z.int().nonnegative(),
});
export type TechDebtCounts = z.infer<typeof TechDebtCounts>;

/** `GET /api/projects/:id/tech-debt`: signals and ledger for one project. */
export const TechDebtView = z.object({
  projectId: Id,
  /** `owner/repo`; null for a local-only project. */
  repo: z.string().nullable(),
  sync: TechDebtSync,
  counts: TechDebtCounts,
  labelCounts: z.array(TechDebtLabelCount),
  issues: z.array(TechDebtIssueSignal),
  prs: z.array(TechDebtPrSignal),
  findings: z.array(TechDebtFinding),
  generatedAt: Timestamp,
});
export type TechDebtView = z.infer<typeof TechDebtView>;

/** `POST /api/projects/:id/tech-debt/import` result: what the import did and the new view. */
export const TechDebtImportResponse = z.object({
  result: TechDebtImportResult,
  view: TechDebtView,
});
export type TechDebtImportResponse = z.infer<typeof TechDebtImportResponse>;

/** `POST /api/projects/:id/tech-debt/action`: a local status change on one ledger entry. */
export const TechDebtAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("fixed"), finding: TechDebtFindingRef }),
  z.object({
    action: z.literal("dismiss"),
    finding: TechDebtFindingRef,
    reason: z.string().trim().min(1).max(1000),
  }),
  z.object({ action: z.literal("reopen"), finding: TechDebtFindingRef }),
]);
export type TechDebtAction = z.infer<typeof TechDebtAction>;

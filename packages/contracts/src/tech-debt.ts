import { z } from "zod";
import { Id, Timestamp } from "./common";
import { ChecksState } from "./github";

/**
 * Per-project tech debt (#201): a read view over the GitHub issue and pull request
 * projections the work queue already serves, plus a ledger of findings imported from
 * issue checklists.
 *
 * A finding is identified by `(source, externalId)`, so importing the same checklist line
 * again never duplicates it. `source` is a plain string on purpose: `github` is the only
 * producer today, and the knip/jscpd ratchets (#136) or another issue tracker (#180) can
 * publish into the same ledger later without a second store.
 */

/** A finding's producer; `github` (an issue checklist) today. */
export const TechDebtSource = z.string().min(1).max(60);
export type TechDebtSource = z.infer<typeof TechDebtSource>;

/** The source GitHub issue checklists import from. */
export const TECH_DEBT_SOURCE_GITHUB = "github";

/** Severity a checklist line names before its subject (`LOW: file.ts:12 ...`). */
export const TechDebtSeverity = z.enum(["low", "medium", "high"]);
export type TechDebtSeverity = z.infer<typeof TechDebtSeverity>;

/** Where a finding stands locally: the owner marks it fixed or dismisses it, or reopens it. */
export const TechDebtFindingState = z.enum(["open", "fixed", "dismissed"]);
export type TechDebtFindingState = z.infer<typeof TechDebtFindingState>;

/** One entry of the finding ledger, projected from `tech_debt.*` events. */
export const TechDebtFinding = z.object({
  projectId: Id,
  /** The producer: the first half of the dedupe key. */
  source: TechDebtSource,
  /** Stable within its source (GitHub: derived from the line), so a re-import matches. */
  externalId: z.string().min(1).max(200),
  severity: TechDebtSeverity,
  /** What is wrong, in one line. */
  title: z.string().min(1),
  /** The whole checklist line without its checkbox, for context. */
  detail: z.string(),
  /** The file the finding is about, when the line names one. */
  path: z.string().nullable(),
  /** 1-based line in `path`, when the line names one. */
  line: z.int().positive().nullable(),
  /** The issue it was imported from; null for tool findings. */
  issueNumber: z.int().positive().nullable(),
  /** Where to read the original (the issue), when there is one. */
  url: z.url().nullable(),
  state: TechDebtFindingState,
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type TechDebtFinding = z.infer<typeof TechDebtFinding>;

/** The `(source, externalId)` key of a finding. */
export const TechDebtFindingRef = TechDebtFinding.pick({ source: true, externalId: true });
export type TechDebtFindingRef = z.infer<typeof TechDebtFindingRef>;

/** `POST /api/projects/:id/tech-debt/import`: parse one synced issue's checklist. */
export const ImportTechDebtRequest = z.object({ issueNumber: z.int().positive() });
export type ImportTechDebtRequest = z.infer<typeof ImportTechDebtRequest>;

/**
 * `POST .../tech-debt/import` response. Importing again is a no-op for lines already in the
 * ledger (`existing`), so `created` is the only count that changes the log.
 */
export const ImportTechDebtResponse = z.object({
  issueNumber: z.int().positive(),
  /** Findings this import added. */
  created: z.int().nonnegative(),
  /** Lines already in the ledger, whatever issue they came from. */
  existing: z.int().nonnegative(),
  /** Checklist lines that are not findings (no severity, no content). */
  ignored: z.int().nonnegative(),
  /** Every finding the issue's checklist now maps to, existing ones included. */
  findings: z.array(TechDebtFinding),
});
export type ImportTechDebtResponse = z.infer<typeof ImportTechDebtResponse>;

/** `PATCH /api/projects/:id/tech-debt/findings`: mark one finding fixed, dismissed or open. */
export const UpdateTechDebtFindingRequest = TechDebtFindingRef.extend({
  state: TechDebtFindingState,
});
export type UpdateTechDebtFindingRequest = z.infer<typeof UpdateTechDebtFindingRequest>;

/** Age buckets of open issues, by `createdAt` (falling back to `updatedAt`). */
export const TechDebtAgeBucket = z.enum(["week", "month", "quarter", "older"]);
export type TechDebtAgeBucket = z.infer<typeof TechDebtAgeBucket>;

/** One open PR worth attention: stale, red, or both (the view's list, at most 20). */
export const TechDebtPrSignal = z.object({
  number: z.int().positive(),
  title: z.string(),
  url: z.url(),
  updatedAt: Timestamp,
  checks: ChecksState,
  /** No update for `staleAfterDays`. */
  stale: z.boolean(),
  /** Its head-commit checks failed (red CI). */
  failingChecks: z.boolean(),
});
export type TechDebtPrSignal = z.infer<typeof TechDebtPrSignal>;

/** A PR with no update for this many days counts as stale (the queue's projection). */
export const TECH_DEBT_STALE_PR_DAYS = 7;

/**
 * The signals the view aggregates from `github_issues` / `github_prs` (the #151 work-queue
 * read model): open issues by label and age, stale PRs and red CI. Counts are real counts;
 * an issue with several labels counts under each, so `byLabel` can sum past `open`.
 */
export const TechDebtSignals = z.object({
  issues: z.object({
    open: z.int().nonnegative(),
    unlabeled: z.int().nonnegative(),
    /** Open issues per label, most first. */
    byLabel: z.array(z.object({ label: z.string(), count: z.int().nonnegative() })),
    /** Open issues per age bucket, newest bucket first; every bucket is present. */
    aging: z.array(z.object({ bucket: TechDebtAgeBucket, count: z.int().nonnegative() })),
    /** The last update of the least recently updated open issue; null with none open. */
    oldestUpdatedAt: Timestamp.nullable(),
  }),
  prs: z.object({
    open: z.int().nonnegative(),
    /** Open PRs with no update for `staleAfterDays`. */
    stale: z.int().nonnegative(),
    /** Open PRs whose head-commit checks failed (red CI). */
    failingChecks: z.int().nonnegative(),
    /** The last update of the least recently updated open PR; null with none open. */
    oldestUpdatedAt: Timestamp.nullable(),
    /** The stale and red ones, newest update first (at most 20), for the panel's list. */
    attention: z.array(TechDebtPrSignal).default([]),
  }),
  /** How many days without an update make a PR stale. */
  staleAfterDays: z.int().positive(),
});
export type TechDebtSignals = z.infer<typeof TechDebtSignals>;

/** `GET /api/projects/:id/tech-debt`: the aggregated signals plus the finding ledger. */
export const TechDebtView = z.object({
  projectId: Id,
  /** `owner/repo` for a forge project; null for a local-only one (which has no signals). */
  repo: z.string().min(1).nullable(),
  signals: TechDebtSignals,
  /** The ledger, open findings first, then severity, then newest import. */
  findings: z.array(TechDebtFinding),
  counts: z.object({
    open: z.int().nonnegative(),
    fixed: z.int().nonnegative(),
    dismissed: z.int().nonnegative(),
  }),
});
export type TechDebtView = z.infer<typeof TechDebtView>;

/** The events the ledger is rebuilt from. */
export const TECH_DEBT_EVENT_PAYLOADS = {
  /** One import added findings from an issue's checklist. */
  "tech_debt.imported": z.object({
    projectId: Id,
    issueNumber: z.int().positive(),
    findings: z.array(TechDebtFinding),
  }),
  /** A finding's local state changed (fixed, dismissed or reopened). */
  "tech_debt.finding_updated": z.object({ finding: TechDebtFinding }),
} as const;
export type TechDebtEventType = keyof typeof TECH_DEBT_EVENT_PAYLOADS;

import type { GithubCheck, GithubChecksSummary } from "@codeden/contracts";
import { duration } from "./format";

/**
 * What one GitHub check (a check run or a commit status) looks like to the user. Every raw
 * `status`/`conclusion` pair from GitHub maps to exactly one of these, so the UI never shows
 * strings like `in_progress` or `timed_out`.
 */
export type CheckState =
  | "running"
  | "queued"
  | "passed"
  | "failed"
  | "skipped"
  | "neutral"
  | "cancelled"
  | "timed_out"
  | "action_required"
  | "stale";

/** Colour family of a state, matching the `text-status-*` tokens. */
export type CheckTone = "running" | "waiting" | "done" | "failed" | "muted";

export interface CheckStateInfo {
  label: string;
  tone: CheckTone;
  /** Still going: not finished yet. */
  active: boolean;
}

export const CHECK_STATES: Record<CheckState, CheckStateInfo> = {
  running: { label: "Running", tone: "running", active: true },
  queued: { label: "Queued", tone: "waiting", active: true },
  passed: { label: "Passed", tone: "done", active: false },
  failed: { label: "Failed", tone: "failed", active: false },
  skipped: { label: "Skipped", tone: "muted", active: false },
  neutral: { label: "Neutral", tone: "muted", active: false },
  cancelled: { label: "Cancelled", tone: "muted", active: false },
  timed_out: { label: "Timed out", tone: "failed", active: false },
  action_required: { label: "Action required", tone: "waiting", active: false },
  stale: { label: "Stale", tone: "muted", active: false },
};

/** Check-run statuses that mean "waiting to start". */
const QUEUED_STATUSES = new Set(["queued", "waiting", "requested", "expected"]);

/** Completed conclusions (check runs and commit statuses) and the state each one shows. */
const CONCLUSIONS: Record<string, CheckState> = {
  success: "passed",
  failure: "failed",
  error: "failed",
  startup_failure: "failed",
  skipped: "skipped",
  neutral: "neutral",
  cancelled: "cancelled",
  timed_out: "timed_out",
  action_required: "action_required",
  stale: "stale",
};

/**
 * The state of one check. Check-run statuses are `queued`, `waiting`, `requested`, `pending`,
 * `in_progress` and `completed`; commit statuses arrive as `pending` or `completed`. A commit
 * status can't tell "waiting" from "working", and GitHub shows `pending` as in progress, so it
 * reads as running. An unknown conclusion counts as failed, the same way the server counts it
 * against the PR.
 */
export function checkState(status: string, conclusion: string | null): CheckState {
  const s = status.toLowerCase();
  if (s !== "completed") return QUEUED_STATUSES.has(s) ? "queued" : "running";
  return CONCLUSIONS[(conclusion ?? "").toLowerCase()] ?? "failed";
}

export function checkLabel(status: string, conclusion: string | null): string {
  return CHECK_STATES[checkState(status, conclusion)].label;
}

/** Counts of a PR's checks by what they show, for the progress bar. */
export interface ChecksBreakdown {
  passed: number;
  failed: number;
  running: number;
  queued: number;
  /** Skipped, neutral, cancelled and stale. */
  other: number;
}

export function checksBreakdown(checks: GithubCheck[]): ChecksBreakdown {
  const out: ChecksBreakdown = { passed: 0, failed: 0, running: 0, queued: 0, other: 0 };
  for (const c of checks) {
    const state = checkState(c.status, c.conclusion);
    const tone = CHECK_STATES[state].tone;
    if (state === "running") out.running++;
    else if (state === "queued") out.queued++;
    else if (state === "passed") out.passed++;
    else if (tone === "failed" || state === "action_required") out.failed++;
    else out.other++;
  }
  return out;
}

/**
 * The one state that sums up a PR's checks, for the header badge: running while any check is
 * running, queued while the rest are only waiting, else the rolled-up result. `null` with no
 * checks.
 */
export function summaryState(summary: GithubChecksSummary): CheckState | null {
  if (summary.state === "none" || summary.total === 0) return null;
  if (summary.state === "success") return "passed";
  if (summary.state === "failure") return "failed";
  const b = checksBreakdown(summary.checks);
  // Without the per-check list a pending summary is shown as running.
  return b.running > 0 || b.queued === 0 ? "running" : "queued";
}

/**
 * How long one check has run, in milliseconds: from its start to its finish, or to `now`
 * while it is still going. Null when GitHub gave no start (a queued check run, a commit
 * status, or a check synced before timing was tracked), when a finished check has no
 * finish time, or when the times don't parse or run backwards.
 */
export function checkElapsedMs(check: GithubCheck, now = Date.now()): number | null {
  if (!check.startedAt) return null;
  const start = Date.parse(check.startedAt);
  if (Number.isNaN(start)) return null;
  let end: number;
  if (check.completedAt) {
    end = Date.parse(check.completedAt);
    if (Number.isNaN(end)) return null;
  } else if (CHECK_STATES[checkState(check.status, check.conclusion)].active) {
    end = now;
  } else {
    return null;
  }
  return end >= start ? end - start : null;
}

/** The check that has taken longest, among those still going if any are, else among all. */
export interface SlowestCheck {
  check: GithubCheck;
  elapsedMs: number;
  /** Whether it is still queued or running (a queued check has no start, so never timed). */
  active: boolean;
}

/**
 * The longest-running check while any check is still going — the one holding the PR up —
 * and the slowest check overall once everything has finished. Null when no check carries
 * timing (commit statuses and checks synced before timing was tracked never do).
 */
export function slowestCheck(checks: GithubCheck[], now = Date.now()): SlowestCheck | null {
  const timed: SlowestCheck[] = [];
  for (const check of checks) {
    const elapsedMs = checkElapsedMs(check, now);
    if (elapsedMs === null) continue;
    timed.push({
      check,
      elapsedMs,
      active: CHECK_STATES[checkState(check.status, check.conclusion)].active,
    });
  }
  const pool = timed.some((t) => t.active) ? timed.filter((t) => t.active) : timed;
  let slowest: SlowestCheck | null = null;
  for (const t of pool) {
    if (!slowest || t.elapsedMs > slowest.elapsedMs) slowest = t;
  }
  return slowest;
}

/** One-line description of a PR's checks for tooltips and screen readers. */
export function summaryLabel(summary: GithubChecksSummary, now = Date.now()): string {
  if (summary.state === "none" || summary.total === 0) return "No checks";
  const b = checksBreakdown(summary.checks);
  const parts = [`${summary.passed}/${summary.total} checks passed`];
  if (summary.failed) parts.push(`${summary.failed} failed`);
  if (b.running) parts.push(`${b.running} running`);
  if (b.queued) parts.push(`${b.queued} queued`);
  const slowest = slowestCheck(summary.checks, now);
  if (slowest) {
    const howLong = duration(slowest.elapsedMs);
    parts.push(
      slowest.active
        ? `longest running ${slowest.check.name} (${howLong})`
        : `slowest ${slowest.check.name} (${howLong})`,
    );
  }
  return parts.join(", ");
}

import { z } from "zod";
import { GitHubIssueRef, GitHubPrRef, Id, Timestamp } from "./common";
import { FactoryItemStage, MergeCheck, MergeCheckName, ReviewVerdict } from "./factory-api";

/**
 * Proof on the Control page (#18, #30): finished factory work with its evidence — the merge
 * checks as recorded, screenshots captured for it, what was not checked, and whether it is
 * actually live. "Merged" and "live" are separate states: a pull request merges first, and
 * only once CI on the default branch passes after the merge is the work live. This module is
 * the pure derivation over a work item's recorded state; it captures no new evidence.
 */

/**
 * Whether finished work is live, derived from its stage and the loop's last note:
 * - `live`: merged, and CI on the default branch passed while the merge was watched (the
 *   watching step clears the note only on that outcome);
 * - `merged_waiting_main_ci`: merged automatically, CI on the default branch still running or
 *   unread (`watching`) — merged, but not live;
 * - `merged_live_unchecked`: merged with no evidence that CI on the default branch passed (a
 *   person merged it on GitHub, no CI ran, CI never finished, or CI could not be read) — the
 *   note says which;
 * - `merged_main_red`: a revert merged but CI on the default branch still fails after it;
 * - `reverted`: merged, then CI on the default branch failed and a revert was opened;
 * - `not_merged`: never merged (failed, rejected or handed to a person with its PR open).
 */
export const ProofDelivery = z.enum([
  "live",
  "merged_waiting_main_ci",
  "merged_live_unchecked",
  "merged_main_red",
  "reverted",
  "not_merged",
]);
export type ProofDelivery = z.infer<typeof ProofDelivery>;

/** The fields of a work item the delivery derivation reads. */
export interface ProofDeliveryInput {
  stage: string;
  /** The loop's last note: how watching the default branch ended, when it ended unexplained. */
  note?: string | null;
  mergedAt?: string | null;
}

/** A revert that merged while the default branch stayed red (`revert-watch.ts`). */
const MAIN_STILL_RED = "CI still fails after the revert";

/**
 * Whether finished work is live, from its recorded stage and note. Only a merge the loop
 * watched to a green run on the default branch reads as live: the watching step ends a green
 * merge with no note, and every unverified ending keeps the note that says why, so a merged
 * item carrying a note is never called live.
 */
export function proofDelivery(item: ProofDeliveryInput): ProofDelivery {
  if (item.stage === "watching") return "merged_waiting_main_ci";
  if (item.stage === "reverted") return "reverted";
  if (item.stage !== "merged" || !item.mergedAt) return "not_merged";
  if (item.note?.startsWith(MAIN_STILL_RED)) return "merged_main_red";
  return item.note == null || item.note === "" ? "live" : "merged_live_unchecked";
}

/** One merge check the proof does not count as passed: skipped, still pending, or never recorded. */
export const ProofNotChecked = z.object({
  name: MergeCheckName,
  state: z.enum(["skipped", "pending", "missing"]),
  detail: z.string().nullable(),
});
export type ProofNotChecked = z.infer<typeof ProofNotChecked>;

/** The merge checks of one item, split for display: passed, failed and not checked. */
export interface ProofCheckGroups {
  passed: z.infer<typeof MergeCheck>[];
  failed: z.infer<typeof MergeCheck>[];
  notChecked: ProofNotChecked[];
}

/**
 * The merge checks of one item as passed, failed and not checked — never blank-as-passed: a
 * skipped or pending check stays in `notChecked` with the reason recorded for it, and a check
 * with no recorded result at all is listed as missing. (The merge itself may pass on skipped
 * checks; the proof still names them.)
 */
export function proofCheckGroups(item: {
  checks: readonly z.infer<typeof MergeCheck>[];
}): ProofCheckGroups {
  const passed: ProofCheckGroups["passed"] = [];
  const failed: ProofCheckGroups["failed"] = [];
  const notChecked: ProofNotChecked[] = [];
  const seen = new Set<string>();
  for (const c of item.checks) {
    seen.add(c.name);
    if (c.state === "pass") passed.push(c);
    else if (c.state === "fail") failed.push(c);
    else notChecked.push({ name: c.name, state: c.state, detail: c.detail });
  }
  for (const name of MergeCheckName.options) {
    if (!seen.has(name)) notChecked.push({ name, state: "missing", detail: null });
  }
  return { passed, failed, notChecked };
}

/** One finished (or handed-over, or just-merged) item with its evidence, for the Control page. */
export const FactoryProofEntry = z.object({
  projectId: Id,
  /** The project's name, so an entry reads on its own across projects. */
  projectName: z.string(),
  itemId: Id,
  title: z.string(),
  stage: FactoryItemStage,
  /** Merged vs live, derived by `proofDelivery`. */
  delivery: ProofDelivery,
  /** The loop's last note (why it is not live, or why it stopped); kept with the entry. */
  note: z.string().nullable(),
  /** Why it failed, was rejected or escalated; null otherwise. */
  reason: z.string().nullable(),
  issue: GitHubIssueRef.nullable(),
  pr: GitHubPrRef.nullable(),
  /** The merge checks as recorded on the item (empty when none ran). */
  checks: z.array(MergeCheck),
  /** The independent reviewer's verdict, once there is one. */
  verdict: ReviewVerdict.shape.verdict.nullable(),
  /** Every session that worked on it, to match captured screenshots to it. */
  sessionIds: z.array(Id),
  mergedAt: Timestamp.nullable(),
  finishedAt: Timestamp.nullable(),
  updatedAt: Timestamp,
});
export type FactoryProofEntry = z.infer<typeof FactoryProofEntry>;

/** `GET /api/factory/proof`: finished work across projects, newest first. */
export const FactoryProofResponse = z.object({
  entries: z.array(FactoryProofEntry),
});
export type FactoryProofResponse = z.infer<typeof FactoryProofResponse>;

/** The screenshot fields the matching reads (a project's `FactoryScreenshots` row). */
export interface ProofScreenshotInput {
  artifactId: string;
  sessionId: string;
  issueNumber: number | null;
}

/**
 * The captured screenshots that belong to one proof entry: taken in one of its sessions, or of
 * its issue. Session matches come first (newest as given), then issue-only matches, each once.
 */
export function proofScreenshotsFor<T extends ProofScreenshotInput>(
  entry: { sessionIds: readonly string[]; issue: { number: number } | null },
  shots: readonly T[],
): T[] {
  const sessions = new Set(entry.sessionIds);
  const bySession = shots.filter((s) => sessions.has(s.sessionId));
  const byIssue = entry.issue
    ? shots.filter((s) => s.issueNumber === entry.issue?.number && !sessions.has(s.sessionId))
    : [];
  return [...bySession, ...byIssue];
}

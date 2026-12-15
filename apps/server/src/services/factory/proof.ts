import {
  type FactoryItem,
  type FactoryItemStage,
  type FactoryProofEntry,
  type FactoryProofResponse,
  isFactoryMode,
  type Project,
  proofDelivery,
} from "@codeden/contracts";
import { DONE_STAGES, type FactoryStore } from "./store";

/**
 * Proof across projects (#18, #30): finished factory work with the evidence on record — its
 * merge checks, its pull request and whether it is live — for the Control page. Reads the
 * recorded items only; it captures nothing new. Just-merged work still being watched joins
 * the finished stages, so a merge whose CI on the default branch has not passed is listed as
 * merged-but-not-live instead of looking done.
 */

/** Stages the proof lists: done work, plus merges still being watched on the default branch. */
const PROOF_STAGES: FactoryItemStage[] = ["watching", ...DONE_STAGES];

/** Newest proof entries per project (the item store returns them last-updated first). */
const PER_PROJECT = 10;
/** Newest entries across projects on the Control page. */
const TOTAL = 30;

function entry(project: Project, item: FactoryItem): FactoryProofEntry {
  return {
    projectId: project.id,
    projectName: project.name,
    itemId: item.id,
    title: item.title,
    stage: item.stage,
    delivery: proofDelivery(item),
    note: item.note,
    reason: item.reason,
    issue: item.issue,
    pr: item.pr,
    checks: item.checks,
    verdict: item.review?.verdict ?? null,
    sessionIds: item.sessionIds,
    mergedAt: item.mergedAt,
    finishedAt: item.finishedAt,
    updatedAt: item.updatedAt,
  };
}

/** When an entry finished (or merged, or was last touched), newest first across projects. */
function proofTime(e: FactoryProofEntry): string {
  return e.finishedAt ?? e.mergedAt ?? e.updatedAt;
}

/**
 * The proof of every factory project (and of projects the factory loop still holds items for,
 * as `tickAll` reads them), newest first.
 */
export function buildProof(
  store: FactoryStore,
  projects: readonly Project[],
): FactoryProofResponse {
  const entries: FactoryProofEntry[] = [];
  for (const project of projects) {
    if (project.archivedAt) continue;
    if (!isFactoryMode(project.autonomyMode) && !store.loop(project.id)) continue;
    for (const item of store.items(project.id, PROOF_STAGES).slice(0, PER_PROJECT)) {
      entries.push(entry(project, item));
    }
  }
  entries.sort((a, b) => proofTime(b).localeCompare(proofTime(a)));
  return { entries: entries.slice(0, TOTAL) };
}

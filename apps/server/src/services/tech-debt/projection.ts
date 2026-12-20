import type { EventOf, TechDebtEventType, TechDebtFinding } from "@codeden/contracts";
import { eq } from "drizzle-orm";
import { techDebtFindings } from "../../db/schema";
import type { Tx } from "../../events/projection-db";

/** A persisted tech-debt ledger event. */
export type TechDebtEvent = EventOf<TechDebtEventType>;

function findingToRow(finding: TechDebtFinding) {
  return {
    projectId: finding.projectId,
    source: finding.source,
    externalId: finding.externalId,
    severity: finding.severity,
    title: finding.title,
    detail: finding.detail,
    path: finding.path,
    line: finding.line,
    issueNumber: finding.issueNumber,
    url: finding.url,
    state: finding.state,
    createdAt: finding.createdAt,
    updatedAt: finding.updatedAt,
  };
}

function upsert(tx: Tx, finding: TechDebtFinding): void {
  const row = findingToRow(finding);
  tx.insert(techDebtFindings)
    .values(row)
    .onConflictDoUpdate({
      target: [techDebtFindings.projectId, techDebtFindings.source, techDebtFindings.externalId],
      set: row,
    })
    .run();
}

/**
 * Drop a project's ledger when it moves to another repository: findings imported from its
 * old issues no longer describe it. Called inside the `project.updated` append, so a replay
 * of the log does the same.
 */
export function resetTechDebtProjection(tx: Tx, projectId: string): void {
  tx.delete(techDebtFindings).where(eq(techDebtFindings.projectId, projectId)).run();
}

/** Project a ledger event into `tech_debt_findings`, inside the append transaction. */
export function applyTechDebtProjection(tx: Tx, e: TechDebtEvent): void {
  switch (e.type) {
    case "tech_debt.imported":
      for (const finding of e.payload.findings) upsert(tx, finding);
      return;
    case "tech_debt.finding_updated":
      upsert(tx, e.payload.finding);
      return;
  }
}

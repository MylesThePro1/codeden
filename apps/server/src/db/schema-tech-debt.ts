import type { TechDebtFinding } from "@codeden/contracts";
import { primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * The tech-debt ledger (#201): imported findings, one row per
 * `(project, source, sourceRef, externalId)`. The primary key is the dedupe key, so a repeated
 * import can never duplicate an entry; `finding` is the contract shape, rebuilt from events.
 */
export const techDebtFindings = sqliteTable(
  "tech_debt_findings",
  {
    projectId: text("project_id").notNull(),
    source: text("source").notNull(),
    sourceRef: text("source_ref").notNull(),
    externalId: text("external_id").notNull(),
    finding: text("finding", { mode: "json" }).$type<TechDebtFinding>().notNull(),
    importedAt: text("imported_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.source, t.sourceRef, t.externalId] })],
);

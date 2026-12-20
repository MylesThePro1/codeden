import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * The tech-debt finding ledger (#201), written in the same transaction as the
 * `tech_debt.*` events so it rebuilds from the log. A finding is keyed by
 * `(projectId, source, externalId)`: the dedupe key that makes an import idempotent.
 * The signals the view shows (open issues, stale PRs, red CI) are read from the
 * `github_issues` / `github_prs` projections, never copied here.
 */
export const techDebtFindings = sqliteTable(
  "tech_debt_findings",
  {
    projectId: text("project_id").notNull(),
    /** The producer: `github` today, a tool ratchet or another tracker later. */
    source: text("source").notNull(),
    /** Stable within its source (GitHub: derived from the checklist line). */
    externalId: text("external_id").notNull(),
    severity: text("severity").notNull(),
    title: text("title").notNull(),
    detail: text("detail").notNull(),
    path: text("path"),
    line: integer("line"),
    /** The issue it was imported from; null for tool findings. */
    issueNumber: integer("issue_number"),
    url: text("url"),
    state: text("state").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.source, t.externalId] })],
);

import {
  type ImportTechDebtResponse,
  TECH_DEBT_SOURCE_GITHUB,
  TECH_DEBT_STALE_PR_DAYS,
  TechDebtFinding,
  TechDebtFindingState,
  type TechDebtSeverity,
  type TechDebtView,
  type UpdateTechDebtFindingRequest,
} from "@codeden/contracts";
import { and, eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import { techDebtFindings } from "../../db/schema";
import type { EventStore } from "../../events/store";
import { conflict, notFound } from "../errors";
import type { GithubStore } from "../github/store";
import type { ProjectService } from "../projects/project-service";
import { parseTechDebtChecklist } from "./parse";

const DAY_MS = 86_400_000;

/** Reads and writes of the tech-debt view and its finding ledger (#201). */
export interface TechDebtServiceDeps {
  db: Db;
  store: EventStore;
  projects: Pick<ProjectService, "get">;
  /** The GitHub issue/PR projections, the work queue's read model (never the network). */
  github: GithubStore;
  now?: () => number;
}

/**
 * The per-project tech debt view (#201): signals aggregated from the existing GitHub
 * projections, and a ledger of findings imported from issue checklists keyed by
 * `(source, externalId)`, so importing the same issue again adds nothing.
 */
export class TechDebtService {
  constructor(private readonly deps: TechDebtServiceDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  view(projectId: string): TechDebtView {
    const project = this.deps.projects.get(projectId);
    const now = this.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    const signals = this.deps.github.techDebtSignals(projectId, {
      staleBefore: iso(now - TECH_DEBT_STALE_PR_DAYS * DAY_MS),
      week: iso(now - 7 * DAY_MS),
      month: iso(now - 30 * DAY_MS),
      quarter: iso(now - 90 * DAY_MS),
    });
    const findings = this.findings(projectId);
    const counts = { open: 0, fixed: 0, dismissed: 0 };
    for (const f of findings) counts[f.state]++;
    return {
      projectId,
      repo:
        project.kind === "github"
          ? `${project.github.owner}/${project.github.repo}`
          : project.kind === "bitbucket"
            ? `${project.bitbucket.workspace}/${project.bitbucket.repo}`
            : null,
      signals: { ...signals, staleAfterDays: TECH_DEBT_STALE_PR_DAYS },
      findings,
      counts,
    };
  }

  /**
   * Import the checklist of one issue into the ledger. The issue body comes from the
   * existing sync projection, so this makes no GitHub call; each line's id is derived from
   * its content, so a second import matches the findings the first one made.
   */
  importFromIssue(projectId: string, issueNumber: number): ImportTechDebtResponse {
    const project = this.deps.projects.get(projectId);
    if (project.kind !== "github") {
      throw conflict(
        "Tech debt imports read GitHub issue checklists; this project is not on GitHub.",
        "not_a_github_project",
      );
    }
    const issue = this.deps.github.issue(projectId, issueNumber);
    if (!issue) {
      throw notFound(
        `Issue #${issueNumber} is not in this project's synced GitHub issues yet. Sync the project and try again.`,
        "issue_not_synced",
      );
    }
    const parsed = parseTechDebtChecklist(issue.body ?? "");
    const existing = new Map(
      this.findings(projectId).map((f) => [`${f.source}:${f.externalId}`, f] as const),
    );
    const at = new Date(this.now()).toISOString();
    const created: TechDebtFinding[] = [];
    const findings: TechDebtFinding[] = [];
    for (const line of parsed.findings) {
      const known = existing.get(`${TECH_DEBT_SOURCE_GITHUB}:${line.externalId}`);
      if (known) {
        findings.push(known);
        continue;
      }
      const finding: TechDebtFinding = {
        projectId,
        source: TECH_DEBT_SOURCE_GITHUB,
        externalId: line.externalId,
        severity: line.severity,
        title: line.title,
        detail: line.detail,
        path: line.path,
        line: line.line,
        issueNumber,
        url: issue.url,
        // A ticked box is already done; an unticked one is open. A local state, once set,
        // is never overwritten by a later import.
        state: line.checked ? "fixed" : "open",
        createdAt: at,
        updatedAt: at,
      };
      created.push(finding);
      findings.push(finding);
    }
    if (created.length > 0) {
      this.deps.store.append([
        {
          type: "tech_debt.imported",
          sessionId: null,
          payload: { projectId, issueNumber, findings: created },
        },
      ]);
    }
    return {
      issueNumber,
      created: created.length,
      existing: findings.length - created.length,
      ignored: parsed.ignored,
      findings,
    };
  }

  /** Mark a finding fixed, dismissed or open again; the ledger records it locally. */
  setFindingState(projectId: string, req: UpdateTechDebtFindingRequest): TechDebtFinding {
    const row = this.deps.db
      .select()
      .from(techDebtFindings)
      .where(
        and(
          eq(techDebtFindings.projectId, projectId),
          eq(techDebtFindings.source, req.source),
          eq(techDebtFindings.externalId, req.externalId),
        ),
      )
      .get();
    if (!row) {
      throw notFound(
        `No finding ${req.source}:${req.externalId} in this project.`,
        "finding_not_found",
      );
    }
    const finding = rowToFinding(row);
    if (finding.state === req.state) return finding;
    const updated: TechDebtFinding = {
      ...finding,
      state: req.state,
      updatedAt: new Date(this.now()).toISOString(),
    };
    this.deps.store.append([
      { type: "tech_debt.finding_updated", sessionId: null, payload: { finding: updated } },
    ]);
    return updated;
  }

  /** One project's ledger, open findings first, then severity, then most recently touched. */
  private findings(projectId: string): TechDebtFinding[] {
    const stateRank = { open: 0, fixed: 1, dismissed: 2 } as const;
    const severityRank = { high: 0, medium: 1, low: 2 } as const;
    return this.deps.db
      .select()
      .from(techDebtFindings)
      .where(eq(techDebtFindings.projectId, projectId))
      .all()
      .map(rowToFinding)
      .sort(
        (a, b) =>
          stateRank[a.state] - stateRank[b.state] ||
          severityRank[a.severity] - severityRank[b.severity] ||
          b.updatedAt.localeCompare(a.updatedAt) ||
          a.title.localeCompare(b.title),
      );
  }
}

function rowToFinding(row: typeof techDebtFindings.$inferSelect): TechDebtFinding {
  return TechDebtFinding.parse({
    projectId: row.projectId,
    source: row.source,
    externalId: row.externalId,
    severity: row.severity as TechDebtSeverity,
    title: row.title,
    detail: row.detail,
    path: row.path,
    line: row.line,
    issueNumber: row.issueNumber,
    url: row.url,
    state: TechDebtFindingState.catch("open").parse(row.state),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}

import {
  type Project,
  TECH_DEBT_LIST_LIMIT,
  TECH_DEBT_STALE_ISSUE_DAYS,
  TECH_DEBT_STALE_PR_DAYS,
  TechDebtAction,
  type TechDebtCounts,
  TechDebtFinding,
  TechDebtFindingRef,
  TechDebtImportRequest,
  type TechDebtImportResponse,
  TechDebtIssueRef,
  TechDebtView,
} from "@codeden/contracts";
import { eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import { techDebtFindings } from "../../db/schema";
import type { EventStore } from "../../events/store";
import type { GithubService } from "../github/github-service";
import type { ProjectService } from "../projects/project-service";
import { badRequest, notFound } from "../errors";
import { parseIssueChecklist } from "./issue-lines";

const DAY_MS = 86_400_000;
const GITHUB_ISSUE = "github_issue";

export interface TechDebtServiceDeps {
  db: Db;
  store: EventStore;
  projects: Pick<ProjectService, "get" | "list">;
  github: Pick<GithubService, "techDebtSignals" | "listIssues">;
  /** Clock for ages, staleness and timestamps (tests pin it). */
  now?: () => number;
}

/**
 * Per-project tech debt (#201): a read model over the GitHub projections the work queue
 * already maintains (open issues, stale issues, open/stale/failing PRs) plus one ledger of
 * imported findings. Importing an issue's LOW checklist is idempotent: the ledger key is
 * `(project, source, sourceRef, externalId)`, so the same line never lands twice, and a
 * re-import never overwrites a local status.
 *
 * This service never runs a scanner. Tool findings (knip/jscpd) enter the same ledger from the
 * ratchet's reports (#136) once those exist; the issue-tracker seam (#180) changes only where
 * `sourceRef` points.
 */
export class TechDebtService {
  private readonly pending = new Map<string, Promise<unknown>>();
  private readonly now: () => number;

  constructor(private readonly deps: TechDebtServiceDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** The project's GitHub signals and imported findings, with real counts. */
  view(project: Project): TechDebtView {
    const nowMs = this.now();
    const repo =
      project.kind === "github" ? `${project.github.owner}/${project.github.repo}` : null;
    const signals =
      project.kind === "github"
        ? this.deps.github.techDebtSignals(project.id, {
            issueStaleBefore: new Date(nowMs - TECH_DEBT_STALE_ISSUE_DAYS * DAY_MS).toISOString(),
            prStaleBefore: new Date(nowMs - TECH_DEBT_STALE_PR_DAYS * DAY_MS).toISOString(),
            limit: TECH_DEBT_LIST_LIMIT,
          })
        : {
            issues: [],
            prs: [],
            counts: { openIssues: 0, staleIssues: 0, openPrs: 0, stalePrs: 0, failingPrs: 0 },
            labels: [],
            sync: { lastSyncAt: null, lastError: null },
          };
    const findings = this.findings(project.id);
    const counts: TechDebtCounts = {
      ...signals.counts,
      findingsOpen: findings.filter((f) => f.status === "open").length,
      findingsFixed: findings.filter((f) => f.status === "fixed").length,
      findingsDismissed: findings.filter((f) => f.status === "dismissed").length,
    };
    const ageDays = (iso: string) =>
      Math.max(0, Math.floor((nowMs - Date.parse(iso)) / DAY_MS));
    const issueStaleBefore = nowMs - TECH_DEBT_STALE_ISSUE_DAYS * DAY_MS;
    const prStaleBefore = nowMs - TECH_DEBT_STALE_PR_DAYS * DAY_MS;
    return TechDebtView.parse({
      projectId: project.id,
      repo,
      sync: signals.sync,
      counts,
      labelCounts: signals.labels,
      issues: signals.issues.map((issue) => ({
        number: issue.number,
        title: issue.title,
        url: issue.url,
        author: issue.author,
        labels: issue.labels,
        createdAt: issue.createdAt,
        updatedAt: issue.updatedAt,
        ageDays: ageDays(issue.updatedAt),
        stale: Date.parse(issue.updatedAt) < issueStaleBefore,
        comments: issue.comments,
        sessionIds: issue.sessionIds,
      })),
      prs: signals.prs.map((pr) => ({
        number: pr.number,
        title: pr.title,
        url: pr.url,
        state: pr.state === "draft" ? "draft" : "open",
        checks: pr.checks.state,
        failingChecks: pr.checks.checks
          .filter((check) => !["success", "neutral", "skipped"].includes(check.conclusion ?? ""))
          .map((check) => check.name),
        reviewDecision: pr.reviewDecision,
        updatedAt: pr.updatedAt,
        ageDays: ageDays(pr.updatedAt),
        stale: Date.parse(pr.updatedAt) < prStaleBefore,
        sessionId: pr.sessionId,
      })),
      findings,
      generatedAt: new Date(nowMs).toISOString(),
    });
  }

  /**
   * Import the LOW findings of one issue's checklist into the project's ledger. The issue is
   * read from the synced projection (no GitHub call); the import is idempotent, and existing
   * findings keep their local status.
   */
  import(project: Project, input: TechDebtImportRequest): Promise<TechDebtImportResponse> {
    return this.serial(`project:${project.id}`, async () => {
      if (project.archivedAt) throw badRequest("Project is archived");
      const request = TechDebtImportRequest.parse(input);
      const { ref, issue } = await this.resolveIssue(project, request.issue);
      const parsed = parseIssueChecklist(issue.body ?? "", ref);
      const known = new Set(this.findings(project.id).map(keyOf));
      const importedAt = new Date(this.now()).toISOString();
      const fresh: TechDebtFinding[] = [];
      let alreadyKnown = 0;
      for (const line of parsed.findings) {
        const finding: TechDebtFinding = {
          projectId: project.id,
          source: GITHUB_ISSUE,
          sourceRef: ref,
          externalId: line.externalId,
          location: line.location,
          text: line.text,
          receipt: line.receipt,
          pr: line.pr,
          date: line.date,
          status: line.done ? "fixed" : "open",
          reason: null,
          importedAt,
          updatedAt: importedAt,
        };
        const parsedFinding = TechDebtFinding.parse(finding);
        if (known.has(keyOf(parsedFinding))) {
          alreadyKnown++;
          continue;
        }
        known.add(keyOf(parsedFinding));
        fresh.push(parsedFinding);
      }
      if (fresh.length > 0) {
        this.deps.store.append(
          fresh.map((finding) => ({
            type: "tech_debt.finding_updated" as const,
            sessionId: null,
            payload: { finding },
          })),
        );
      }
      return {
        result: { added: fresh.length, alreadyKnown, ignored: parsed.ignored },
        view: this.view(project),
      };
    });
  }

  /** Change one finding's local status (the source is not written back in this slice). */
  act(project: Project, input: TechDebtAction): Promise<TechDebtView> {
    return this.serial(`project:${project.id}`, async () => {
      if (project.archivedAt) throw badRequest("Project is archived");
      const action = TechDebtAction.parse(input);
      const ref = TechDebtFindingRef.parse(action.finding);
      const finding = this.findings(project.id).find((row) => sameKey(row, ref));
      if (!finding) throw notFound("Tech debt finding not found");
      const status =
        action.action === "fixed" ? "fixed" : action.action === "dismiss" ? "dismissed" : "open";
      const reason = action.action === "dismiss" ? action.reason : null;
      if (finding.status !== status || finding.reason !== reason) {
        const next: TechDebtFinding = {
          ...finding,
          status,
          reason,
          updatedAt: new Date(this.now()).toISOString(),
        };
        this.deps.store.append([
          { type: "tech_debt.finding_updated", sessionId: null, payload: { finding: next } },
        ]);
      }
      return this.view(project);
    });
  }

  private findings(projectId: string): TechDebtFinding[] {
    const order = { open: 0, fixed: 1, dismissed: 2 } as const;
    const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    return this.deps.db
      .select()
      .from(techDebtFindings)
      .where(eq(techDebtFindings.projectId, projectId))
      .all()
      .map((row) => TechDebtFinding.parse(row.finding))
      .sort(
        (a, b) =>
          order[a.status] - order[b.status] ||
          byText(a.sourceRef, b.sourceRef) ||
          byText(a.externalId, b.externalId),
      );
  }

  /**
   * The issue to import from: `owner/repo#123` of any project whose issues sync, or
   * `#123`/`123` for this project's own repository. Reads the projection, never GitHub.
   */
  private async resolveIssue(project: Project, input: string) {
    const match = /^(?:([a-z\d][a-z\d-]*\/[a-z\d_.-]+))?#?(\d+)$/i.exec(input.trim());
    if (!match?.[2]) throw badRequest("Issue references look like owner/repo#123 or #123");
    const [, slug, digits] = match;
    let wanted = slug;
    if (!wanted) {
      if (project.kind !== "github") {
        throw badRequest("A local-only project has no issue list: give owner/repo#123");
      }
      wanted = `${project.github.owner}/${project.github.repo}`;
    }
    wanted = wanted.toLowerCase();
    const source = this.deps.projects
      .list({ includeArchived: true })
      .find(
        (row) =>
          row.kind === "github" &&
          `${row.github.owner}/${row.github.repo}`.toLowerCase() === wanted,
      );
    if (!source || source.kind !== "github") {
      throw notFound(`No project tracks ${wanted}: add it as a project so its issues sync`);
    }
    const number = Number(digits);
    const ref = TechDebtIssueRef.parse(`${source.github.owner}/${source.github.repo}#${number}`);
    const issue = (await this.deps.github.listIssues(source.id, { state: "all", limit: 500 })).find(
      (row) => row.number === number,
    );
    if (!issue) throw notFound(`Issue ${ref} is not synced yet`);
    return { ref, issue };
  }

  /** One operation at a time per key, so an import and a status change never interleave. */
  private async serial<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const task = (this.pending.get(key) ?? Promise.resolve()).then(operation, operation);
    this.pending.set(key, task);
    try {
      return await task;
    } finally {
      if (this.pending.get(key) === task) this.pending.delete(key);
    }
  }
}

function keyOf(finding: TechDebtFindingRef): string {
  return `${finding.source}\n${finding.sourceRef}\n${finding.externalId}`;
}

function sameKey(finding: TechDebtFinding, ref: TechDebtFindingRef): boolean {
  return (
    finding.source === ref.source &&
    finding.sourceRef === ref.sourceRef &&
    finding.externalId === ref.externalId
  );
}

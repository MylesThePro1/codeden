import {
  type GithubIssue,
  type GithubPr,
  TECH_DEBT_STALE_ISSUE_DAYS,
  TECH_DEBT_STALE_PR_DAYS,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { githubIssues, githubPrs, techDebtFindings } from "../src/db/schema";
import { issueToRow, prToRow } from "../src/services/github/rows";
import { parseIssueChecklist } from "../src/services/tech-debt/issue-lines";
import { TechDebtService } from "../src/services/tech-debt/tech-debt-service";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

/** Fixed clock: 2026-11-07 15:00 UTC (the projections' timestamps are in November). */
const NOW = Date.parse("2026-11-07T15:00:00.000Z");
const SYNCED = "2026-11-07T14:00:00.000Z";
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(NOW - days * DAY).toISOString();

let env: GithubEnv;
let service: TechDebtService;

beforeEach(() => {
  env = createGithubEnv();
  service = new TechDebtService({
    db: env.db.db,
    store: env.store,
    projects: env.projects,
    github: env.service,
    now: () => NOW,
  });
});
afterEach(() => env.close());

function issueRow(
  number: number,
  updatedAt: string,
  opts: Partial<GithubIssue> = {},
): GithubIssue {
  return {
    projectId: env.githubProject.id,
    number,
    title: `Issue ${number}`,
    state: "open",
    url: `https://github.com/acme/widgets/issues/${number}`,
    labels: [],
    author: "octo",
    body: null,
    comments: 0,
    createdAt: updatedAt,
    updatedAt,
    closedAt: null,
    sessionIds: [],
    ...opts,
  };
}

function prRow(
  number: number,
  updatedAt: string,
  checks: "failure" | "success" | "pending",
  opts: Partial<GithubPr> = {},
): GithubPr {
  return {
    id: `${env.githubProject.id}:${number}`,
    projectId: env.githubProject.id,
    number,
    title: `PR ${number}`,
    state: "open",
    url: `https://github.com/acme/widgets/pull/${number}`,
    author: "octo",
    headBranch: "codeden/task",
    baseBranch: "main",
    headSha: "abc123",
    checks: {
      state: checks,
      total: 2,
      passed: checks === "success" ? 2 : 1,
      failed: checks === "failure" ? 1 : 0,
      pending: checks === "pending" ? 1 : 0,
      checks: [
        { name: "ci / unit", status: "completed", conclusion: checks === "failure" ? "failure" : "success", url: null },
        { name: "ci / e2e", status: checks === "pending" ? "in_progress" : "completed", conclusion: checks === "pending" ? null : "success", url: null },
      ],
    },
    reviewDecision: "none",
    reviews: [],
    mergeable: "unknown",
    linkedIssues: [],
    commits: [],
    sessionId: null,
    createdAt: updatedAt,
    updatedAt,
    mergedAt: null,
    closedAt: null,
    ...opts,
  };
}

function seedIssue(issue: GithubIssue): void {
  env.db.db.insert(githubIssues).values(issueToRow(issue, SYNCED)).run();
}

function seedPr(pr: GithubPr): void {
  env.db.db.insert(githubPrs).values(prToRow(pr, SYNCED)).run();
}

const rows = () => env.db.db.select().from(techDebtFindings).all();

describe("tech debt view", () => {
  it("aggregates existing GitHub signals with real counts", () => {
    seedIssue(issueRow(1, daysAgo(TECH_DEBT_STALE_ISSUE_DAYS + 5), { labels: ["bug"] }));
    seedIssue(issueRow(2, daysAgo(2), { labels: ["bug", "ui"] }));
    seedIssue(issueRow(3, daysAgo(1)));
    seedIssue(issueRow(4, daysAgo(90), { state: "closed", closedAt: daysAgo(80) }));
    seedPr(prRow(10, daysAgo(TECH_DEBT_STALE_PR_DAYS + 3), "failure"));
    seedPr(prRow(11, daysAgo(1), "success"));
    seedPr(prRow(12, daysAgo(2), "pending", { state: "draft" }));
    seedPr(prRow(13, daysAgo(60), "success", { state: "merged", mergedAt: daysAgo(59) }));

    const view = service.view(env.githubProject);

    expect(view.repo).toBe("acme/widgets");
    expect(view.counts).toMatchObject({
      openIssues: 3,
      staleIssues: 1,
      openPrs: 3,
      stalePrs: 1,
      failingPrs: 1,
    });
    // Oldest first: the ones waiting longest are the debt.
    expect(view.issues.map((i) => i.number)).toEqual([1, 2, 3]);
    expect(view.issues[0]).toMatchObject({ stale: true, ageDays: TECH_DEBT_STALE_ISSUE_DAYS + 5 });
    expect(view.issues[1]).toMatchObject({ stale: false, ageDays: 2 });
    expect(view.prs.map((p) => p.number)).toEqual([10, 12, 11]);
    expect(view.prs[0]).toMatchObject({
      stale: true,
      checks: "failure",
      failingChecks: ["ci / unit"],
    });
    expect(view.prs[1]?.state).toBe("draft");
    expect(view.labelCounts).toEqual([
      { label: "bug", count: 2 },
      { label: "ui", count: 1 },
    ]);
  });

  it("imports a checklist idempotently and never overwrites a local status", async () => {
    const body = [
      "## LOW findings",
      "- [ ] LOW: apps/web/src/a.tsx:12 Missing focus ring | receipt: pnpm test | date: 2026-11-01 | pr: #9",
      "- [x] LOW `apps/server/src/b.ts:40` Already fixed",
      "- [ ] not a finding",
    ].join("\n");
    seedIssue(issueRow(7, daysAgo(3), { body }));

    const first = await service.import(env.githubProject, { issue: "#7" });
    expect(first.result).toEqual({ added: 2, alreadyKnown: 0, ignored: 1 });
    expect(first.view.findings.map((f) => [f.location, f.status])).toEqual([
      ["apps/web/src/a.tsx:12", "open"],
      ["apps/server/src/b.ts:40", "fixed"],
    ]);
    const imported = first.view.findings.find((f) => f.status === "open");
    expect(imported).toMatchObject({
      source: "github_issue",
      sourceRef: "acme/widgets#7",
      receipt: "pnpm test",
      pr: "#9",
      date: "2026-11-01T00:00:00.000Z",
    });

    const again = await service.import(env.githubProject, { issue: "#7" });
    expect(again.result).toEqual({ added: 0, alreadyKnown: 2, ignored: 1 });
    expect(rows()).toHaveLength(2);

    // A local decision survives a re-import.
    await service.act(env.githubProject, {
      action: "dismiss",
      finding: imported!,
      reason: "won't fix",
    });
    await service.import(env.githubProject, { issue: "#7" });
    expect(rows()).toHaveLength(2);
    expect(service.view(env.githubProject).findings.find((f) => f.externalId === imported?.externalId))
      .toMatchObject({ status: "dismissed", reason: "won't fix" });

    // A new line is the only thing added; reordered lines keep their ids.
    const extended = `${body}\n- [ ] LOW: apps/web/src/c.tsx:3 New finding`;
    env.db.db.update(githubIssues).set({ body: extended }).run();
    const third = await service.import(env.githubProject, { issue: "#7" });
    expect(third.result).toEqual({ added: 1, alreadyKnown: 2, ignored: 1 });
  });

  it("keeps findings scoped to their project", async () => {
    seedIssue(issueRow(7, daysAgo(3), { body: "- [ ] LOW: a.ts:1 First" }));
    await service.import(env.githubProject, { issue: "#7" });

    const other = service.view(env.localProject);
    expect(other.findings).toEqual([]);
    expect(other.counts.findingsOpen).toBe(0);
    expect(other.repo).toBeNull();
    expect(other.issues).toEqual([]);
  });

  it("changes status idempotently and appends one event per real change", async () => {
    seedIssue(issueRow(7, daysAgo(3), { body: "- [ ] LOW: a.ts:1 First" }));
    const { view } = await service.import(env.githubProject, { issue: "#7" });
    const ref = view.findings[0]!;
    const events = () =>
      env.events.filter((e) => e.type === "tech_debt.finding_updated").length;
    const afterImport = events();

    const fixed = await service.act(env.githubProject, { action: "fixed", finding: ref });
    expect(fixed.findings[0]?.status).toBe("fixed");
    expect(events()).toBe(afterImport + 1);
    await service.act(env.githubProject, { action: "fixed", finding: ref });
    expect(events()).toBe(afterImport + 1);

    const reopened = await service.act(env.githubProject, { action: "reopen", finding: ref });
    expect(reopened.findings[0]?.status).toBe("open");
    expect(events()).toBe(afterImport + 2);
  });

  it("rejects issue references that are not synced", async () => {
    seedIssue(issueRow(7, daysAgo(3), { body: "- [ ] LOW: a.ts:1 First" }));
    await expect(service.import(env.githubProject, { issue: "#999" })).rejects.toThrow(
      "is not synced yet",
    );
    await expect(
      service.import(env.githubProject, { issue: "other/repo#7" }),
    ).rejects.toThrow("No project tracks other/repo");
  });
});

describe("tech debt checklist parsing", () => {
  it("keeps a marker id across an edited line and hashes content otherwise", () => {
    const marked =
      "- [ ] LOW: a.ts:1 Old text <!-- codeden:tech-debt 0123456789abcdef -->";
    const edited =
      "- [ ] LOW: a.ts:1 New text <!-- codeden:tech-debt 0123456789abcdef -->";
    expect(parseIssueChecklist(marked, "acme/widgets#1").findings[0]?.externalId).toBe(
      "0123456789abcdef",
    );
    expect(parseIssueChecklist(edited, "acme/widgets#1").findings[0]?.externalId).toBe(
      "0123456789abcdef",
    );
    const plain = parseIssueChecklist("- [ ] LOW: a.ts:1 Same", "acme/widgets#1").findings[0];
    const moved = parseIssueChecklist(
      "intro\n- [ ] LOW: a.ts:1 Same\noutro",
      "acme/widgets#1",
    ).findings[0];
    expect(plain?.externalId).toBe(moved?.externalId);
    // Another issue with the same line is another source identity, so another id.
    expect(parseIssueChecklist("- [ ] LOW: a.ts:1 Same", "acme/widgets#2").findings[0]?.externalId)
      .not.toBe(plain?.externalId);
  });
});

import { type GithubIssue, type GithubPr, type Project, WorkQueueQuery } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { githubIssues, githubPrs } from "../src/db/schema";
import { issueToRow, prToRow } from "../src/services/github/rows";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

let env: GithubEnv;
const P1 = "p-gh";
const P2 = "p-gh2";
const SYNCED = "2026-11-07T14:00:00.000Z";

beforeEach(() => {
  env = createGithubEnv();
});
afterEach(() => env.close());

const at = (clock: string) => `2026-11-07T${clock}.000Z`;

function issueRow(projectId: string, number: number, updated: string, state = "open"): GithubIssue {
  return {
    projectId,
    number,
    title: `Issue ${projectId}#${number}`,
    state: state as GithubIssue["state"],
    url: `https://github.com/acme/widgets/issues/${number}`,
    labels: [],
    author: "octo",
    body: "private body text",
    comments: 0,
    createdAt: updated,
    updatedAt: updated,
    closedAt: null,
    sessionIds: [],
  };
}

function prRow(
  projectId: string,
  number: number,
  updated: string,
  checksState: "failure" | "success" | "pending",
  state: GithubPr["state"] = "open",
): GithubPr {
  return {
    id: `${projectId}:${number}`,
    projectId,
    number,
    title: `PR ${projectId}#${number}`,
    state,
    url: `https://github.com/acme/widgets/pull/${number}`,
    author: "octo",
    headBranch: "codeden/task",
    baseBranch: "main",
    headSha: "abc123",
    checks: {
      state: checksState,
      total: 2,
      passed: checksState === "success" ? 2 : 1,
      failed: checksState === "failure" ? 1 : 0,
      pending: checksState === "pending" ? 1 : 0,
      checks: [],
    },
    reviewDecision: "none",
    reviews: [],
    mergeable: "unknown",
    linkedIssues: [],
    commits: [],
    sessionId: null,
    createdAt: updated,
    updatedAt: updated,
    mergedAt: null,
    closedAt: null,
  };
}

/** Two GitHub projects' projections, interleaved in time, plus a closed issue/PR and a local
 * project's stray row that must never surface. */
function seed(): void {
  const gadgets = {
    ...env.githubProject,
    id: P2,
    name: "gadgets",
    slug: "gadgets",
    kind: "github" as const,
    github: {
      owner: "acme",
      repo: "gadgets",
      remoteUrl: "https://github.com/acme/gadgets.git",
      defaultBranch: "main",
    },
  } as Project;
  env.store.append([{ type: "project.created", sessionId: null, payload: { project: gadgets } }]);
  const db = env.db.db;
  for (const issue of [
    issueRow(P1, 1, at("12:00:00")),
    issueRow(P1, 2, at("10:00:00")),
    issueRow(P1, 3, at("13:00:00"), "closed"),
    issueRow(P2, 1, at("11:00:00")),
    issueRow("p-local", 9, at("12:30:00")),
  ]) {
    db.insert(githubIssues).values(issueToRow(issue, SYNCED)).run();
  }
  for (const pr of [
    prRow(P1, 5, at("12:30:00"), "failure"),
    prRow(P1, 6, at("09:00:00"), "pending", "draft"),
    prRow(P1, 7, at("13:30:00"), "success", "merged"),
    prRow(P2, 2, at("12:30:00"), "success"),
  ]) {
    db.insert(githubPrs).values(prToRow(pr, SYNCED)).run();
  }
}

const label = (e: { kind: string; projectId: string; number: number }) =>
  `${e.kind}:${e.projectId}#${e.number}`;

describe("all-projects work queue", () => {
  it("merges every GitHub project's open issues and PRs into one newest-first list, red CI flagged by its checks", async () => {
    seed();
    const session = env.addSession({
      issue: { number: 1, url: "https://github.com/acme/widgets/issues/1" },
    });
    const res = await env.service.workQueue(WorkQueueQuery.parse({}));
    expect(res.connection.connected).toBe(true);
    expect(res.counts).toEqual({ issues: 3, prs: 3, failingChecks: 1, projects: 2 });
    expect(res.nextCursor).toBeNull();
    // The 12:30 tie keeps the queue order total: the later projectId first.
    expect(res.entries.map(label)).toEqual([
      `pr:${P2}#2`,
      `pr:${P1}#5`,
      `issue:${P1}#1`,
      `issue:${P2}#1`,
      `issue:${P1}#2`,
      `pr:${P1}#6`,
    ]);
    const failing = res.entries.find((e) => e.kind === "pr" && e.number === 5);
    expect(failing?.kind).toBe("pr");
    if (failing?.kind === "pr") {
      expect(failing.projectName).toBe("widgets");
      expect(failing.repo).toBe("acme/widgets");
      expect(failing.checks).toMatchObject({ state: "failure", failed: 1 });
    }
    const linked = res.entries.find((e) => e.kind === "issue" && e.number === 1);
    expect(linked?.kind).toBe("issue");
    if (linked?.kind === "issue") expect(linked.sessionIds).toEqual([session.id]);
    // Slim by design: no issue bodies in a queue page.
    expect(JSON.stringify(res.entries)).not.toContain("private body text");
  });

  it("pages with a cursor without repeats or gaps, and counts stay the full scope's", async () => {
    seed();
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const res = await env.service.workQueue(
        WorkQueueQuery.parse({ limit: 2, ...(cursor ? { cursor } : {}) }),
      );
      expect(res.counts).toEqual({ issues: 3, prs: 3, failingChecks: 1, projects: 2 });
      seen.push(...res.entries.map(label));
      cursor = res.nextCursor ?? undefined;
      if (!cursor) break;
    }
    expect(cursor).toBeUndefined();
    expect(seen).toHaveLength(6);
    expect(new Set(seen).size).toBe(6);
  });

  it("filters to issues, PRs or red CI, and to one project", async () => {
    seed();
    const red = await env.service.workQueue(WorkQueueQuery.parse({ kind: "failing_checks" }));
    expect(red.entries.map(label)).toEqual([`pr:${P1}#5`]);

    const issues = await env.service.workQueue(WorkQueueQuery.parse({ kind: "issue" }));
    expect(issues.entries.map(label)).toEqual([`issue:${P1}#1`, `issue:${P2}#1`, `issue:${P1}#2`]);

    const gadgets = await env.service.workQueue(WorkQueueQuery.parse({ projectId: P2 }));
    expect(gadgets.entries.map(label)).toEqual([`pr:${P2}#2`, `issue:${P2}#1`]);
    expect(gadgets.counts).toEqual({ issues: 1, prs: 1, failingChecks: 0, projects: 1 });

    const local = await env.service.workQueue(WorkQueueQuery.parse({ projectId: "p-local" }));
    expect(local.entries).toEqual([]);
    expect(local.counts).toEqual({ issues: 0, prs: 0, failingChecks: 0, projects: 0 });
  });

  it("rejects a malformed cursor", async () => {
    seed();
    await expect(
      env.service.workQueue(WorkQueueQuery.parse({ cursor: "not-a-cursor" })),
    ).rejects.toMatchObject({ code: "invalid_cursor" });
  });
});

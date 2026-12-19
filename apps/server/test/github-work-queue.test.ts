import {
  type GithubCheck,
  type GithubIssue,
  type GithubPr,
  type Project,
  WorkQueueQuery,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { githubIssues, githubPrs, githubSyncState } from "../src/db/schema";
import type { WorkQueueFactoryRail, WorkQueuePmRail } from "../src/services/github/github-service";
import { issueToRow, prToRow } from "../src/services/github/rows";
import { NoticeStore } from "../src/services/orchestration/notices";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

let env: GithubEnv;
/** Rail holders: the env is built in beforeEach, the rails filled in by the tests that need them. */
const rails: { pm?: WorkQueuePmRail; factory?: WorkQueueFactoryRail } = {};
const P1 = "p-gh";
const P2 = "p-gh2";
const SYNCED = "2026-11-07T14:00:00.000Z";
/** Fixed clock for sync-freshness and age filters: 2026-11-07 15:00 UTC. */
const NOW = Date.parse("2026-11-07T15:00:00.000Z");

beforeEach(() => {
  rails.pm = undefined;
  rails.factory = undefined;
  env = createGithubEnv({
    pmRail: () => rails.pm as WorkQueuePmRail,
    factoryRail: () => rails.factory as WorkQueueFactoryRail,
  });
});
afterEach(() => env.close());

const at = (clock: string) => `2026-11-07T${clock}.000Z`;

function issueRow(
  projectId: string,
  number: number,
  updated: string,
  state = "open",
  labels: string[] = [],
): GithubIssue {
  return {
    projectId,
    number,
    title: `Issue ${projectId}#${number}`,
    state: state as GithubIssue["state"],
    url: `https://github.com/acme/widgets/issues/${number}`,
    labels,
    author: "octo",
    body: "private body text",
    comments: 0,
    createdAt: updated,
    updatedAt: updated,
    closedAt: null,
    sessionIds: [],
  };
}

function namedChecks(state: "failure" | "success" | "pending"): GithubCheck[] {
  if (state === "failure") {
    return [
      { name: "ci / lint", status: "completed", conclusion: "success", url: null },
      { name: "ci / unit", status: "completed", conclusion: "failure", url: null },
      { name: "ci / e2e", status: "completed", conclusion: "timed_out", url: null },
    ];
  }
  if (state === "pending") {
    return [{ name: "ci / e2e", status: "in_progress", conclusion: null, url: null }];
  }
  return [
    { name: "ci / lint", status: "completed", conclusion: "success", url: null },
    { name: "ci / unit", status: "completed", conclusion: "success", url: null },
  ];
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
      checks: namedChecks(checksState),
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
 * project's stray row that must never surface as an entry. */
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
    issueRow(P1, 1, at("12:00:00"), "open", ["bug"]),
    issueRow(P1, 2, at("10:00:00"), "open", ["ci"]),
    issueRow(P1, 3, at("13:00:00"), "closed"),
    issueRow(P2, 1, at("11:00:00"), "open", ["bug", "ui"]),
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

function seedSync(
  projectId: string,
  lastSyncAt: string | null,
  lastError: string | null = null,
  rateLimitedUntil: string | null = null,
): void {
  env.db.db
    .insert(githubSyncState)
    .values({
      projectId,
      etags: {},
      since: null,
      baselineAt: null,
      lastSyncAt,
      lastError,
      rateLimitedUntil,
      updatedAt: SYNCED,
    })
    .run();
}

const label = (e: { kind: string; projectId: string; number: number }) =>
  `${e.kind}:${e.projectId}#${e.number}`;

describe("all-projects work queue", () => {
  it("merges every GitHub project's open issues and PRs into one newest-first list, red CI flagged by its checks", async () => {
    seed();
    const session = env.addSession({
      issue: { number: 1, url: "https://github.com/acme/widgets/issues/1" },
    });
    const prSession = env.addSession({
      pr: { number: 5, url: "https://github.com/acme/widgets/pull/5", state: "open" },
    });
    const res = await env.service.workQueue(WorkQueueQuery.parse({}));
    expect(res.connection.connected).toBe(true);
    // Projects in scope: both GitHub projects plus the local-only one (never absent).
    expect(res.counts).toEqual({ issues: 3, prs: 3, failingChecks: 1, projects: 3 });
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
      // The red tab says which checks failed, not just that some did.
      expect(failing.checks.failingChecks).toEqual(["ci / unit", "ci / e2e"]);
      expect(failing.waitingSince).toBe(failing.updatedAt);
      expect(failing.linkedSessionIds).toEqual([prSession.id]);
    }
    const linked = res.entries.find((e) => e.kind === "issue" && e.number === 1);
    expect(linked?.kind).toBe("issue");
    if (linked?.kind === "issue") {
      expect(linked.sessionIds).toEqual([session.id]);
      expect(linked.linkedSessionIds).toEqual([session.id]);
      expect(linked.waitingSince).toBe(linked.updatedAt);
    }
    // Slim by design: no issue bodies in a queue page.
    expect(JSON.stringify(res.entries)).not.toContain("private body text");
  });

  it("ranks newest-updated first even when the older entry is red CI (recorded decision)", async () => {
    // A fresh issue outranks an older failing PR under the chosen semantics; the Red CI tab
    // (failing_checks) is where the PR is found, not the head of All.
    const db = env.db.db;
    db.insert(githubIssues)
      .values(issueToRow(issueRow(P1, 9, at("14:00:00")), SYNCED))
      .run();
    db.insert(githubPrs)
      .values(prToRow(prRow(P1, 3, at("10:00:00"), "failure"), SYNCED))
      .run();
    const res = await env.service.workQueue(WorkQueueQuery.parse({}));
    expect(res.entries.map(label)).toEqual([`issue:${P1}#9`, `pr:${P1}#3`]);
    const red = await env.service.workQueue(WorkQueueQuery.parse({ kind: "failing_checks" }));
    expect(red.entries.map(label)).toEqual([`pr:${P1}#3`]);
  });

  it("pages with a cursor without repeats or gaps, and counts stay the full scope's", async () => {
    seed();
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const res = await env.service.workQueue(
        WorkQueueQuery.parse({ limit: 2, ...(cursor ? { cursor } : {}) }),
      );
      expect(res.counts).toEqual({ issues: 3, prs: 3, failingChecks: 1, projects: 3 });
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
    // The projects directory stays complete even with a project filter applied.
    expect(gadgets.projects.map((p) => p.id).sort()).toEqual([P1, P2, "p-local"].sort());
  });

  it("lists local-only projects in scope, labelled, with zero entries — never silently absent", async () => {
    seed();
    const local = await env.service.workQueue(WorkQueueQuery.parse({ projectId: "p-local" }));
    expect(local.entries).toEqual([]);
    expect(local.counts).toEqual({ issues: 0, prs: 0, failingChecks: 0, projects: 1 });
    expect(local.projects.find((p) => p.id === "p-local")).toEqual({
      id: "p-local",
      name: "notes",
      kind: "local",
      repo: null,
      lastSyncAt: null,
      sync: "local_only",
      lastError: null,
      factoryEnabled: false,
      factoryBlockedBy: "Local-only project: the factory needs a GitHub project",
    });
    expect(local.projects).toHaveLength(3);
    // Unfiltered, it is in the project list too (the stray local row never becomes an entry).
    const all = await env.service.workQueue(WorkQueueQuery.parse({}));
    expect(all.projects.map((p) => p.id).sort()).toEqual([P1, P2, "p-local"].sort());
    expect(all.entries.map(label)).not.toContain(`issue:p-local#9`);
  });

  it("labels each project's sync freshness against the stale threshold, never-synced included", async () => {
    seed();
    seedSync(P1, "2026-11-07T14:55:00.000Z");
    seedSync(P2, "2026-11-07T12:00:00.000Z", "rate limited");
    const res = await env.service.workQueue(WorkQueueQuery.parse({}), { now: () => NOW });
    const byId = new Map(res.projects.map((p) => [p.id, p]));
    expect(byId.get(P1)).toMatchObject({
      sync: "synced",
      lastSyncAt: "2026-11-07T14:55:00.000Z",
      lastError: null,
    });
    // 3h behind the 15-minute stale threshold (the syncer's max backoff): stale, with its error.
    expect(byId.get(P2)).toMatchObject({
      sync: "stale",
      lastSyncAt: "2026-11-07T12:00:00.000Z",
      lastError: "rate limited",
    });
    expect(byId.get("p-local")?.sync).toBe("local_only");
  });

  it("calls a GitHub project that never synced never_synced, factory off by default mode", async () => {
    seed();
    const res = await env.service.workQueue(WorkQueueQuery.parse({}), { now: () => NOW });
    const p1 = res.projects.find((p) => p.id === P1);
    expect(p1).toMatchObject({
      sync: "never_synced",
      lastSyncAt: null,
      factoryEnabled: false,
      factoryBlockedBy: "Factory is off for this project",
    });
  });

  it("calls a first attempt that was rate-limited stale, not never_synced, and holds it past the reset", async () => {
    seed();
    // First-ever attempt hit the limit: no successful sync, but sync is paused — the
    // project must not read as merely "not synced yet".
    seedSync(
      P1,
      null,
      "GitHub rate limit reached until 2026-11-07T16:00:00.000Z",
      "2026-11-07T16:00:00.000Z",
    );
    const res = await env.service.workQueue(WorkQueueQuery.parse({}), { now: () => NOW });
    expect(res.projects.find((p) => p.id === P1)).toMatchObject({
      sync: "stale",
      lastSyncAt: null,
      lastError: "GitHub rate limit reached until 2026-11-07T16:00:00.000Z",
    });
    // Still held after the reset time passes, until a poll succeeds at/after it.
    const after = await env.service.workQueue(WorkQueueQuery.parse({}), {
      now: () => Date.parse("2026-11-07T17:00:00.000Z"),
    });
    expect(after.projects.find((p) => p.id === P1)?.sync).toBe("stale");
  });

  it("filters by label (issues only) and by age against updatedAt", async () => {
    seed();
    const bug = await env.service.workQueue(WorkQueueQuery.parse({ label: "bug" }));
    expect(bug.entries.map(label)).toEqual([`issue:${P1}#1`, `issue:${P2}#1`]);

    // At 12:30 with olderThanDays=1 the cutoff is yesterday 12:30: everything updated before
    // today's 12:30 matches, the two 12:30 entries do not (strictly older).
    const old = await env.service.workQueue(WorkQueueQuery.parse({ olderThanDays: 1 }), {
      now: () => Date.parse("2026-11-08T12:30:00.000Z"),
    });
    expect(old.entries.map(label)).toEqual([
      `issue:${P1}#1`,
      `issue:${P2}#1`,
      `issue:${P1}#2`,
      `pr:${P1}#6`,
    ]);
  });

  it("sends an entry to its PM exactly once while pending, and again after delivery", async () => {
    seed();
    const notices = new NoticeStore(env.db.db, env.store);
    const created: string[] = [];
    rails.pm = {
      notify: (draft, wake) => {
        const made = notices.create({ ...draft, wake });
        if (made) created.push(made.id);
        return made;
      },
      hasUndeliveredNotice: (projectId, prefix) =>
        notices.byIdPrefix(projectId, prefix).some((n) => n.deliveredAt === null),
      noticesWithIdPrefix: (projectId, prefix) => notices.byIdPrefix(projectId, prefix),
    };
    const first = await env.service.sendWorkQueueItemToPm({
      projectId: P1,
      kind: "pr",
      number: 5,
    });
    expect(first).toMatchObject({ status: "sent", reason: null });
    expect(first.noticeId).toBe(`work-queue.send-to-pm:${P1}:pr:5`);
    expect(created).toHaveLength(1);

    const again = await env.service.sendWorkQueueItemToPm({
      projectId: P1,
      kind: "pr",
      number: 5,
    });
    expect(again.status).toBe("already_pending");
    expect(again.reason).toContain("Already sent");
    expect(created).toHaveLength(1);

    // Delivery (the PM's wake carried it) clears the key: a new send creates a new notice.
    notices.markDelivered([first.noticeId]);
    const third = await env.service.sendWorkQueueItemToPm({
      projectId: P1,
      kind: "pr",
      number: 5,
    });
    expect(third.status).toBe("sent");
    expect(third.noticeId).toBe(`work-queue.send-to-pm:${P1}:pr:5:2`);
    expect(created).toHaveLength(2);
    expect(env.events.filter((e) => e.type === "notice.created")).toHaveLength(2);
  });

  it("keeps entries apart when one number is a prefix of another (#1 after #10)", async () => {
    seed();
    env.db.db
      .insert(githubIssues)
      .values(issueToRow(issueRow(P1, 10, at("14:00:00")), SYNCED))
      .run();
    const notices = new NoticeStore(env.db.db, env.store);
    rails.pm = {
      notify: (draft, wake) => notices.create({ ...draft, wake }),
      hasUndeliveredNotice: (projectId, prefix) =>
        notices.byIdPrefix(projectId, prefix).some((n) => n.deliveredAt === null),
      noticesWithIdPrefix: (projectId, prefix) => notices.byIdPrefix(projectId, prefix),
    };
    const ten = await env.service.sendWorkQueueItemToPm({
      projectId: P1,
      kind: "issue",
      number: 10,
    });
    expect(ten.status).toBe("sent");
    // #10's pending notice must not read as #1's.
    const one = await env.service.sendWorkQueueItemToPm({
      projectId: P1,
      kind: "issue",
      number: 1,
    });
    expect(one).toMatchObject({ status: "sent", noticeId: `work-queue.send-to-pm:${P1}:issue:1` });
    const again = await env.service.sendWorkQueueItemToPm({
      projectId: P1,
      kind: "issue",
      number: 1,
    });
    expect(again.status).toBe("already_pending");
  });

  it("says an archived project's PM can't be reached instead of reporting a send", async () => {
    seed();
    const notices = new NoticeStore(env.db.db, env.store);
    rails.pm = {
      notify: (draft, wake) => notices.create({ ...draft, wake }),
      hasUndeliveredNotice: () => false,
      noticesWithIdPrefix: () => [],
    };
    const archived = { ...env.githubProject, archivedAt: at("14:00:00") };
    env.store.append([
      { type: "project.updated", sessionId: null, payload: { project: archived } },
    ]);
    await expect(
      env.service.sendWorkQueueItemToPm({ projectId: P1, kind: "issue", number: 1 }),
    ).rejects.toMatchObject({ code: "project_archived" });
  });

  it("starts factory work only where the factory runs: disabled, admitted, ticked, already-there", async () => {
    seed();
    const calls: string[] = [];
    let item: { id: string; stage: string } | null = null;
    rails.factory = {
      itemForWork: () => item,
      admit: async (_projectId, itemId) => {
        calls.push(`admit:${itemId}`);
      },
      tick: async (projectId) => {
        calls.push(`tick:${projectId}`);
      },
    };

    // Assisted mode (the env default): refused with the reason, nothing started.
    await expect(
      env.service.startWorkQueueFactoryItem({ projectId: P1, kind: "issue", number: 1 }),
    ).rejects.toMatchObject({ code: "factory_disabled" });
    expect(calls).toEqual([]);

    const factoryProject = {
      ...env.githubProject,
      autonomyMode: "software_factory",
    } as Project;
    env.store.append([
      { type: "project.updated", sessionId: null, payload: { project: factoryProject } },
    ]);

    // No item yet: the loop is ticked to pick the issue up.
    const ticked = await env.service.startWorkQueueFactoryItem({
      projectId: P1,
      kind: "issue",
      number: 1,
    });
    expect(ticked).toMatchObject({ status: "tick_requested", itemId: null });
    expect(calls).toEqual([`tick:${P1}`]);

    // An ignored item: admitted through the factory rail.
    item = { id: "fi-1", stage: "ignored" };
    const admitted = await env.service.startWorkQueueFactoryItem({
      projectId: P1,
      kind: "issue",
      number: 1,
    });
    expect(admitted).toMatchObject({ status: "admitted", itemId: "fi-1" });
    expect(calls).toEqual([`tick:${P1}`, "admit:fi-1"]);

    // An item already running: reported, nothing new started.
    item = { id: "fi-1", stage: "building" };
    const already = await env.service.startWorkQueueFactoryItem({
      projectId: P1,
      kind: "issue",
      number: 1,
    });
    expect(already).toMatchObject({ status: "already_in_factory", itemId: "fi-1" });
    expect(already.reason).toContain("building");
    expect(calls).toHaveLength(2);
  });

  it("prefers the factory's own intake when the rail has one", async () => {
    seed();
    const factoryProject = {
      ...env.githubProject,
      autonomyMode: "software_factory",
    } as Project;
    env.store.append([
      { type: "project.updated", sessionId: null, payload: { project: factoryProject } },
    ]);
    const calls: string[] = [];
    rails.factory = {
      itemForWork: () => null,
      admit: async () => undefined,
      tick: async () => undefined,
      takeIn: async (projectId, kind, number) => {
        calls.push(`takeIn:${projectId}:${kind}:${number}`);
        return { status: "tick_requested", itemId: "fi-9", reason: "Issue taken in." };
      },
    };
    const res = await env.service.startWorkQueueFactoryItem({
      projectId: P1,
      kind: "issue",
      number: 1,
    });
    expect(res).toMatchObject({ status: "tick_requested", itemId: "fi-9" });
    expect(calls).toEqual([`takeIn:${P1}:issue:1`]);
  });

  it("rejects a malformed cursor (strict ISO only)", async () => {
    seed();
    for (const cursor of [
      "not-a-cursor",
      "2026-11-07|1|p-gh",
      "2026-11-07T10:00:00|1|p-gh",
      "2026-13-07T10:00:00.000Z|1|p-gh",
    ]) {
      await expect(env.service.workQueue(WorkQueueQuery.parse({ cursor }))).rejects.toMatchObject({
        code: "invalid_cursor",
      });
    }
  });
});

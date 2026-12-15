import {
  type ConflictRecord,
  FactoryDigest,
  type FactoryItem,
  type GitHubPrRef,
  type InboxItem,
  type Session,
  type WorkSummary,
} from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { buildDailyControlSummary, dailyControlSummary } from "../src/services/control-summary";
import type { DigestNeed } from "../src/services/factory/digest";
import { ConflictService } from "../src/services/orchestration/conflicts";
import { sampleSession } from "./helpers";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

/**
 * The Control page's daily summary (#33) over scripted factory and session state. The clock
 * is pinned: the day and `now` are given, and every timestamp is built from local dates, so
 * the suite passes at any time of day and in any timezone. The last test gathers the same
 * state through the factory env (pinned `TEST_START` clock, scripted sessions and GitHub).
 */

const DAY = "2026-12-14";
const NOW = new Date(2026, 11, 14, 15, 0, 0);
const at = (dayOfMonth: number, hour = 10) => new Date(2026, 11, dayOfMonth, hour).toISOString();

const pr = (number: number, state: GitHubPrRef["state"] = "merged"): GitHubPrRef => ({
  number,
  url: `https://github.com/acme/app/pull/${number}`,
  state,
});
const issue = (number: number) => ({
  number,
  url: `https://github.com/acme/app/issues/${number}`,
});

function digest(shipped: FactoryDigest["shipped"]): FactoryDigest {
  return FactoryDigest.parse({
    id: "d1",
    projectId: "p1",
    day: DAY,
    shipped,
    rejected: [
      { itemId: "rejected-1", title: "Declined work", stage: "rejected", reason: "Not reproduced" },
    ],
    spend: { usd: 0, tokens: 0, budgetUsd: null, budgetTokens: null },
    waiting: [],
    text: "",
    createdAt: at(14, 9),
  });
}

function inbox(partial: Partial<InboxItem> & Pick<InboxItem, "id" | "kind">): InboxItem {
  return {
    status: "open",
    priority: "normal",
    notify: "needs_you",
    title: partial.id,
    body: null,
    projectId: "p1",
    sessionId: null,
    threadId: null,
    itemId: null,
    requestId: null,
    issue: null,
    pr: null,
    automationRunId: null,
    createdAt: at(14, 9),
    updatedAt: at(14, 9),
    resolvedAt: null,
    resolution: null,
    ...partial,
  } as InboxItem;
}

function session(partial: Partial<Session> & Pick<Session, "id" | "status">): Session {
  return {
    ...sampleSession,
    projectId: "p1",
    scope: { projectId: "p1" },
    title: "Session work",
    endedAt: at(14),
    ...partial,
  };
}

function factoryItem(
  partial: Partial<FactoryItem> & Pick<FactoryItem, "id" | "stage">,
): FactoryItem {
  return {
    title: partial.id,
    reason: null,
    builderSessionId: null,
    issue: null,
    pr: null,
    attempts: 0,
    ...partial,
  } as FactoryItem;
}

const need = (item: FactoryItem, kind: DigestNeed["kind"], label: string): DigestNeed => ({
  item,
  kind,
  need: label,
});

function conflict(id: string, purpose = "Ship the thing"): ConflictRecord {
  return {
    id,
    projectId: "p1",
    request: { purpose, workKey: "issue:33", startedBy: { kind: "user" } },
    existing: [
      {
        kind: "session",
        id: "existing-1",
        sessionId: "existing-session",
        projectId: "p1",
        startedBy: { kind: "user" },
        purpose,
        workKey: "issue:33",
        scope: { projectId: "p1" },
        progress: null,
        status: "running",
        startedAt: at(14, 9),
      },
    ],
    start: {},
    status: "open",
    resolution: null,
    outcome: null,
    createdAt: at(14, 9),
    resolvedAt: null,
  } as ConflictRecord;
}

const escalatedInboxId = (itemId: string) => `inbox:factory-escalated:${itemId}`;

describe("daily control summary (scripted)", () => {
  it("keeps factory merged, reverted and session work apart, each once", () => {
    const summary = buildDailyControlSummary({
      day: DAY,
      now: NOW,
      projects: [
        {
          projectId: "p1",
          projectName: "app",
          digest: digest([
            { itemId: "fi-1", title: "Factory merge", pr: pr(1), reverted: false },
            { itemId: "fi-2", title: "Reverted merge", pr: pr(2), reverted: true },
          ]),
          needsYou: [],
          pausedReason: null,
          inbox: [],
          conflicts: [],
          sessions: [
            // A person's own completed session whose PR merged today: went live, as a session.
            session({
              id: "own-1",
              status: "completed",
              pr: pr(3),
              issue: issue(33),
              title: "Hand-made fix",
            }),
            // The factory's own builder merged the same PR the digest shipped: not twice.
            session({
              id: "factory-builder",
              status: "completed",
              pr: pr(1),
              startedBy: { kind: "pm", id: "factory" },
            }),
            // Merged yesterday, PR still open, and still running: none of these went live today.
            session({ id: "old", status: "completed", pr: pr(4), endedAt: at(13) }),
            session({ id: "still-open", status: "completed", pr: pr(5, "open") }),
            session({ id: "running", status: "running", pr: pr(6), endedAt: null }),
          ],
        },
      ],
    });
    expect(summary.day).toBe(DAY);
    expect(summary.generatedAt).toBe(NOW.toISOString());
    expect(summary.projects).toHaveLength(1);
    const [project] = summary.projects;
    expect(project?.wentLive).toEqual([
      {
        source: "factory",
        title: "Factory merge",
        issue: null,
        pr: pr(1),
        sessionId: null,
        factoryItemId: "fi-1",
        reverted: false,
      },
      {
        source: "factory",
        title: "Reverted merge",
        issue: null,
        pr: pr(2),
        sessionId: null,
        factoryItemId: "fi-2",
        reverted: true,
      },
      {
        source: "session",
        title: "Hand-made fix",
        issue: issue(33),
        pr: pr(3),
        sessionId: "own-1",
        factoryItemId: null,
        reverted: false,
      },
    ]);
    expect(project?.counts).toEqual({ wentLive: 3, stuck: 0, needsAnswer: 0 });
  });

  it("needs an answer is exactly the inbox rule plus open conflicts, without duplicates", () => {
    const summary = buildDailyControlSummary({
      day: DAY,
      now: NOW,
      projects: [
        {
          projectId: "p1",
          projectName: "app",
          digest: null,
          needsYou: [],
          pausedReason: null,
          inbox: [
            inbox({ id: "q1", kind: "question", title: "Which database?", sessionId: "s-q" }),
            inbox({ id: "a1", kind: "approval", title: "Approve the deploy" }),
            inbox({ id: "spec1", kind: "spec_approval", title: "Approve the spec" }),
            inbox({
              id: "run1",
              kind: "run_failed",
              priority: "high",
              notify: "failure",
              title: "Run failed",
            }),
            inbox({
              id: "msg1",
              kind: "message",
              priority: "high",
              notify: "needs_you",
              title: "Escalated",
            }),
            inbox({
              id: "conflict-in-inbox",
              kind: "conflict",
              title: "Already running: Ship the thing",
            }),
            // Notices the inbox itself does not treat as waiting on you stay out.
            inbox({
              id: "notice1",
              kind: "message",
              priority: "low",
              notify: "needs_you",
              title: "FYI",
            }),
            inbox({ id: "notice2", kind: "pr_review", title: "PR ready for review" }),
            inbox({
              id: "notice3",
              kind: "run_failed",
              priority: "normal",
              notify: "failure",
              title: "Run failed (handled)",
            }),
            // Settled work is not waiting, whatever its kind.
            inbox({ id: "done1", kind: "question", status: "resolved", title: "Already answered" }),
            inbox({ id: "gone1", kind: "conflict", status: "dismissed", title: "Conflict gone" }),
          ],
          conflicts: [
            // The same conflict the inbox carries: once, from the inbox.
            conflict("conflict-in-inbox"),
            // An open conflict the inbox does not carry (scripted): still needs an answer.
            conflict("conflict-only"),
            { ...conflict("conflict-done"), status: "resolved" },
          ],
          sessions: [],
        },
      ],
    });
    const [project] = summary.projects;
    expect(project?.needsAnswer.map((n) => [n.inboxItemId, n.kind])).toEqual([
      ["q1", "question"],
      ["a1", "approval"],
      ["spec1", "spec_approval"],
      ["run1", "run_failed"],
      ["msg1", "message"],
      // The conflict the inbox carries: once, from the inbox (kind `conflict` waits by the same rule).
      ["conflict-in-inbox", "conflict"],
      // And the open conflict the inbox does not carry, added from the conflict record.
      ["conflict-only", "conflict"],
    ]);
    expect(project?.needsAnswer.at(-1)).toMatchObject({
      title: "Already running: Ship the thing",
      sessionId: "existing-session",
    });
    expect(project?.counts.needsAnswer).toBe(7);
  });

  it("stuck lists failed and escalated factory work and failed sessions in plain words, never rejected work", () => {
    const escalated = factoryItem({
      id: "fi-esc",
      stage: "escalated",
      title: "Protected area change",
      pr: pr(7),
    });
    const failed = factoryItem({
      id: "fi-fail",
      stage: "failed",
      title: "Flaky checks",
      reason: "Merge checks failed: tests",
      attempts: 3,
      builderSessionId: "builder-1",
    });
    const retrying = factoryItem({
      id: "fi-retry",
      stage: "failed",
      title: "Stopped with PR open",
      attempts: 1,
    });
    const summary = buildDailyControlSummary({
      day: DAY,
      now: NOW,
      projects: [
        {
          projectId: "p1",
          projectName: "app",
          // The digest's rejected list (declined work) never becomes stuck work.
          digest: digest([]),
          needsYou: [
            need(escalated, "merge", "Review and merge PR #7"),
            need(failed, "retry_or_dismiss", "Retry or dismiss: stopped without a pull request"),
            need(retrying, "retry", "Retry: stopped after 1 revise round"),
            // Answers owed, not stuck work: they belong to needs-an-answer.
            need(
              factoryItem({ id: "fi-spec", stage: "building" }),
              "approve_spec",
              "Approve the spec",
            ),
            need(
              factoryItem({ id: "fi-ask", stage: "building" }),
              "answer",
              "Answer the agent's question",
            ),
          ],
          pausedReason: null,
          inbox: [],
          conflicts: [],
          sessions: [
            session({
              id: "own-failed",
              status: "failed",
              title: "Broken session",
              pr: pr(8, "open"),
            }),
            session({ id: "own-cut", status: "interrupted", title: "Cut-off session" }),
            // The factory's own failed builder is the factory item's story, not a session entry.
            session({
              id: "builder-1",
              status: "failed",
              startedBy: { kind: "pm", id: "factory" },
            }),
            // Archived sessions were dealt with: not stuck any more.
            session({ id: "archived", status: "failed", archivedAt: at(14, 12) }),
          ],
          sessionErrors: new Map([["own-failed", "Provider crashed\nsecond line"]]),
        },
      ],
    });
    const [project] = summary.projects;
    expect(project?.stuck).toEqual([
      {
        source: "factory",
        title: "Protected area change",
        reason: "Review and merge PR #7",
        sessionId: null,
        factoryItemId: "fi-esc",
        inboxItemId: null,
        issue: null,
        pr: pr(7),
      },
      {
        source: "factory",
        title: "Flaky checks",
        reason: "Retry or dismiss: stopped without a pull request (Merge checks failed: tests)",
        sessionId: "builder-1",
        factoryItemId: "fi-fail",
        inboxItemId: null,
        issue: null,
        pr: null,
      },
      {
        source: "factory",
        title: "Stopped with PR open",
        reason: "Retry: stopped after 1 revise round",
        sessionId: null,
        factoryItemId: "fi-retry",
        inboxItemId: null,
        issue: null,
        pr: null,
      },
      {
        source: "session",
        title: "Broken session",
        reason: "Provider crashed",
        sessionId: "own-failed",
        factoryItemId: null,
        inboxItemId: null,
        issue: null,
        pr: pr(8, "open"),
      },
      {
        source: "session",
        title: "Cut-off session",
        reason: "The session was interrupted before it finished.",
        sessionId: "own-cut",
        factoryItemId: null,
        inboxItemId: null,
        issue: null,
        pr: null,
      },
    ]);
    expect(project?.counts.stuck).toBe(5);
  });

  it("never repeats in stuck what already needs an answer", () => {
    const escalated = factoryItem({
      id: "fi-esc",
      stage: "escalated",
      title: "Protected area change",
      pr: pr(7),
    });
    const asked = session({ id: "asked-session", status: "waiting", title: "Waiting session" });
    const base = {
      projectId: "p1",
      projectName: "app",
      digest: null,
      needsYou: [need(escalated, "merge", "Review and merge PR #7")],
      pausedReason: null,
      inbox: [
        inbox({
          id: escalatedInboxId("fi-esc"),
          kind: "pr_review",
          priority: "high",
          notify: "needs_you",
          title: "Escalated to you",
          pr: pr(7),
        }),
        inbox({ id: "q-asked", kind: "question", title: "Which way?", sessionId: "asked-session" }),
      ],
      conflicts: [] as ConflictRecord[],
      sessions: [
        asked,
        session({ id: "asked-session-failed", status: "failed", title: "Also failed" }),
      ],
    };
    const summary = buildDailyControlSummary({ day: DAY, now: NOW, projects: [base] });
    const [project] = summary.projects;
    // The escalated PR already needs an answer (its inbox item), so it is not also stuck.
    expect(project?.stuck.map((s) => s.title)).not.toContain("Protected area change");
    expect(project?.counts.needsAnswer).toBe(2);

    // The same escalated item without a waiting inbox item is stuck work.
    const stuckOnly = buildDailyControlSummary({
      day: DAY,
      now: NOW,
      projects: [{ ...base, inbox: [] }],
    });
    expect(
      stuckOnly.projects[0]?.stuck
        .filter((s) => s.source === "factory")
        .map((s) => s.factoryItemId),
    ).toEqual(["fi-esc"]);

    // A paused loop whose inbox item waits is needs-an-answer; without it, the loop is stuck.
    const paused = buildDailyControlSummary({
      day: DAY,
      now: NOW,
      projects: [
        {
          ...base,
          needsYou: [],
          sessions: [],
          inbox: [
            inbox({
              id: "inbox:factory-paused:p1",
              kind: "run_failed",
              priority: "high",
              notify: "failure",
              title: "Factory loop paused",
            }),
          ],
          pausedReason: "Three failures in a row",
        },
      ],
    });
    expect(paused.projects[0]?.stuck).toEqual([]);
    expect(paused.projects[0]?.needsAnswer.map((n) => n.inboxItemId)).toEqual([
      "inbox:factory-paused:p1",
    ]);
    const pausedStuck = buildDailyControlSummary({
      day: DAY,
      now: NOW,
      projects: [
        { ...base, needsYou: [], sessions: [], inbox: [], pausedReason: "Three failures in a row" },
      ],
    });
    expect(pausedStuck.projects[0]?.stuck).toEqual([
      {
        source: "loop",
        title: "Factory loop paused",
        reason: "Three failures in a row",
        sessionId: null,
        factoryItemId: null,
        inboxItemId: null,
        issue: null,
        pr: null,
      },
    ]);
  });

  it("omits quiet projects and keeps empty sections explicit on the ones it keeps", () => {
    const summary = buildDailyControlSummary({
      day: DAY,
      now: NOW,
      projects: [
        {
          projectId: "quiet",
          projectName: "quiet-app",
          digest: digest([]),
          needsYou: [],
          pausedReason: null,
          inbox: [inbox({ id: "notice", kind: "message", priority: "low", title: "FYI" })],
          conflicts: [],
          sessions: [session({ id: "done", status: "completed", pr: pr(9, "open") })],
        },
        {
          projectId: "p1",
          projectName: "app",
          digest: null,
          needsYou: [],
          pausedReason: null,
          inbox: [inbox({ id: "q1", kind: "question", title: "Which database?" })],
          conflicts: [],
          sessions: [],
        },
      ],
    });
    expect(summary.projects.map((p) => p.projectId)).toEqual(["p1"]);
    const [project] = summary.projects;
    expect(project?.wentLive).toEqual([]);
    expect(project?.stuck).toEqual([]);
    expect(project?.counts).toEqual({ wentLive: 0, stuck: 0, needsAnswer: 1 });
  });

  it("an entirely quiet day is an empty project list, not a blank guess", () => {
    const summary = buildDailyControlSummary({ day: DAY, now: NOW, projects: [] });
    expect(summary).toEqual({ day: DAY, generatedAt: NOW.toISOString(), projects: [] });
  });
});

describe("daily control summary (gathered)", () => {
  let env: FactoryEnv;
  afterEach(() => env?.close());

  it("reads the factory digest, needs and sessions of a factory project on the pinned clock", async () => {
    env = createFactoryEnv();
    await factorySteps(() => env).enable();

    const mergedPr: GitHubPrRef = {
      number: 900,
      url: "https://github.com/acme/app/pull/900",
      state: "merged",
    };
    env.factory.data.createItem({
      projectId: env.project.id,
      workKey: "issue:900",
      title: "Shipped work",
      summary: "Merged today",
      source: "issue",
      stage: "merged",
      mergedAt: new Date().toISOString(),
      pr: mergedPr,
    });
    env.factory.data.createItem({
      projectId: env.project.id,
      workKey: "issue:901",
      title: "Failed work",
      summary: "Stopped today",
      source: "issue",
      stage: "failed",
      reason: "Merge checks failed: tests",
      attempts: 2,
      finishedAt: new Date().toISOString(),
    });
    env.factory.data.createItem({
      projectId: env.project.id,
      workKey: "issue:902",
      title: "Declined work",
      summary: "Not reproduced",
      source: "issue",
      stage: "rejected",
      reason: "Not reproduced",
    });

    // A person's own session that completed today with its PR merged.
    const manual = await env.sessions.start({
      projectId: env.project.id,
      role: "agent",
      startedBy: { kind: "user" },
      purpose: "manual: hand-made fix",
      workspace: {},
    });
    if (manual.status !== "started") throw new Error("session start failed in test setup");
    env.repo.update(manual.sessionId, (s) => ({
      ...s,
      status: "completed",
      endedAt: new Date().toISOString(),
      pr: { number: 903, url: "https://github.com/acme/app/pull/903", state: "merged" },
    }));
    // A person's own failed session, with its run_failed notice carrying the error.
    const broken = await env.sessions.start({
      projectId: env.project.id,
      role: "agent",
      startedBy: { kind: "user" },
      purpose: "manual: broken work",
      workspace: {},
    });
    if (broken.status !== "started") throw new Error("session start failed in test setup");
    env.repo.update(broken.sessionId, (s) => ({
      ...s,
      status: "failed",
      endedAt: new Date().toISOString(),
    }));
    env.inbox.put({
      id: "run-failed-broken",
      kind: "run_failed",
      status: "open",
      priority: "normal",
      notify: "failure",
      title: "Session failed",
      body: "The provider crashed",
      projectId: env.project.id,
      sessionId: broken.sessionId,
      threadId: null,
      itemId: null,
      requestId: null,
      issue: null,
      pr: null,
      automationRunId: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      resolvedAt: null,
      resolution: null,
    });
    env.inbox.put({
      id: "question-1",
      kind: "question",
      status: "open",
      priority: "normal",
      notify: "needs_you",
      title: "Which database?",
      body: null,
      projectId: env.project.id,
      sessionId: manual.sessionId,
      threadId: null,
      itemId: null,
      requestId: "r1",
      issue: null,
      pr: null,
      automationRunId: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      resolvedAt: null,
      resolution: null,
    });

    const conflicts = new ConflictService({
      db: env.db.db,
      store: env.store,
      inbox: env.inbox,
      sessions: env.sessions,
      artifacts: { externalizeAttachments: async (input: unknown) => input } as never,
    });
    const recorded = conflicts.record(
      {
        projectId: env.project.id,
        role: "agent",
        startedBy: { kind: "user" },
        purpose: "manual: ship it again",
        workspace: {},
      } as never,
      [
        {
          kind: "session",
          id: manual.sessionId,
          sessionId: manual.sessionId,
          projectId: env.project.id,
          startedBy: { kind: "user" },
          purpose: "manual: hand-made fix",
          workKey: "request:hand-made-fix",
          scope: { projectId: env.project.id },
          progress: null,
          status: "completed",
          startedAt: new Date().toISOString(),
        } as WorkSummary,
      ],
    );

    const summary = dailyControlSummary({
      factory: env.factory,
      projects: env.factory.ctx.projects,
      inbox: env.inbox,
      repo: env.repo,
      conflicts,
    });

    expect(summary.day).toBe("2026-01-15");
    expect(summary.projects).toHaveLength(1);
    const [project] = summary.projects;
    expect(project?.projectName).toBe(env.project.name);
    expect(project?.wentLive.map((w) => [w.source, w.pr?.number])).toEqual([
      ["factory", 900],
      ["session", 903],
    ]);
    expect(project?.stuck.map((s) => [s.source, s.title])).toEqual([
      ["factory", "Failed work"],
      ["session", "manual: broken work"],
    ]);
    expect(project?.stuck.at(-1)?.reason).toBe("The provider crashed");
    // The question and the conflict (recorded as its inbox item) each need an answer, once.
    expect(project?.needsAnswer.map((n) => n.inboxItemId).sort()).toEqual(
      ["question-1", recorded.id].sort(),
    );
    expect(project?.counts).toEqual({ wentLive: 2, stuck: 2, needsAnswer: 2 });
    expect(project?.stuck.some((s) => s.source === "loop")).toBe(false);
  });
});

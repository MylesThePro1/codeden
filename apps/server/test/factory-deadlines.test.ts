import { dueState, type FactoryItem } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { dueInboxId } from "../src/services/factory/deadlines";
import { parseIssueDueAt } from "../src/services/factory/intake";
import { queueOrder } from "../src/services/factory/policy";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";

const HOUR = 3_600_000;

let env: FactoryEnv;
afterEach(() => env?.close());

const tick = () => env.factory.tick(env.project.id);
const item = (id: string) => env.factory.data.item(id) as FactoryItem;
const inNow = (ms: number) => new Date(env.now().getTime() + ms).toISOString();

function enable(limits: object = {}) {
  return env.factory.setMode(env.project.id, {
    mode: "software_factory",
    limits: { ...env.project.factoryLimits, autoMerge: true, ...limits },
  } as Parameters<FactoryEnv["factory"]["setMode"]>[1]);
}

/** A classified feature waiting for an agent, due in `dueInMs` (undated when omitted). */
function backlogItem(title: string, dueInMs?: number, score: number | null = null): FactoryItem {
  return env.factory.data.createItem({
    projectId: env.project.id,
    workKey: `issue:${title.length}-${Math.floor(Math.random() * 1_000_000)}`,
    title,
    summary: "Users want this soon",
    source: "issue",
    stage: "backlog",
    type: "feature",
    investigation: {
      kind: "analysis",
      outcome: "implement",
      summary: "Missing",
      details: "Build it",
      testPath: null,
      at: env.now().toISOString(),
    },
    score,
    dueAt: dueInMs === undefined ? null : inNow(dueInMs),
    acceptanceCriteria: ["It works"],
    issue: { number: 3, url: "https://github.com/acme/app/issues/3", title },
  });
}

const dueWarnings = () =>
  env.inbox
    .list({ projectId: env.project.id, status: "open" })
    .filter((i) => i.kind === "due_warning");

describe("deadline queue order (#31)", () => {
  it("ranks due-soon and overdue ahead of later-dated and undated within a tier, never above it", () => {
    const now = new Date(2026, 0, 15, 9);
    const at = (min: number) => new Date(Date.UTC(2026, 0, 15, 8, min)).toISOString();
    const due = (ms: number) => new Date(now.getTime() + ms).toISOString();
    const queued = [
      { id: "undated high", source: "issue", score: 1, createdAt: at(0), dueAt: null },
      { id: "later high", source: "issue", score: 1, createdAt: at(1), dueAt: due(7 * 24 * HOUR) },
      { id: "overdue low", source: "issue", score: 0, createdAt: at(3), dueAt: due(-HOUR) },
      { id: "due soon low", source: "issue", score: 0.1, createdAt: at(2), dueAt: due(12 * HOUR) },
      { id: "scout due soon", source: "discovery", score: 1, createdAt: at(4), dueAt: due(-HOUR) },
      { id: "failed undated", source: "failed_check", score: 0, createdAt: at(9), dueAt: null },
    ] as const;
    expect([...queued].sort((a, b) => queueOrder(a, b, now)).map((i) => i.id)).toEqual([
      "failed undated",
      "due soon low",
      "overdue low",
      "later high",
      "undated high",
      "scout due soon",
    ]);
  });

  it("starts the due-soon item ahead of an older undated one for the one free agent", async () => {
    env = createFactoryEnv();
    enable();
    env.updateProject({
      factoryLimits: { ...env.project.factoryLimits, maxConcurrentSessions: 1 },
    });
    const undated = backlogItem("Undated first");
    const due = backlogItem("Due second", 2 * HOUR);
    await tick();
    expect(item(due.id).stage).toBe("building");
    expect(item(undated.id).stage).toBe("backlog");
  });

  it("treats an unparseable due date as undated and never propagates NaN (#115 review)", () => {
    const now = new Date(2026, 0, 15, 9);
    const at = (min: number) => new Date(Date.UTC(2026, 0, 15, 8, min)).toISOString();
    const later = {
      id: "later",
      source: "issue",
      score: 0,
      createdAt: at(1),
      dueAt: new Date(now.getTime() + 7 * 24 * HOUR).toISOString(),
    } as const;
    const invalid = {
      id: "invalid",
      source: "issue",
      score: 1,
      createdAt: at(0),
      dueAt: "not-a-date",
    } as const;
    const undated = {
      id: "undated",
      source: "issue",
      score: 0.5,
      createdAt: at(2),
      dueAt: null,
    } as const;
    expect(dueState("not-a-date", now)).toBeNull();
    expect(Number.isFinite(queueOrder(invalid, later, now))).toBe(true);
    expect(Number.isFinite(queueOrder(later, invalid, now))).toBe(true);
    // Invalid ranks with undated (below later-dated), then score decides between the two.
    expect(
      [invalid, undated, later].sort((a, b) => queueOrder(a, b, now)).map((i) => i.id),
    ).toEqual(["later", "invalid", "undated"]);
  });

  it("reads the due state at the 24-hour boundary", () => {
    const now = new Date(2026, 0, 15, 9);
    const due = (ms: number) => new Date(now.getTime() + ms).toISOString();
    expect(dueState(null, now)).toBeNull();
    expect(dueState(due(0), now)).toBe("due_soon");
    expect(dueState(due(24 * HOUR), now)).toBe("due_soon");
    expect(dueState(due(24 * HOUR + 1), now)).toBe("scheduled");
    expect(dueState(due(-1), now)).toBe("overdue");
  });
});

describe("deadline intake and owner control (#31)", () => {
  it("parses a Due line from an issue body (date-only is end-of-day local)", () => {
    expect(parseIssueDueAt("Do it\nDue: 2026-01-20\nSoon")).toBe(
      new Date(2026, 0, 20, 23, 59, 59, 999).toISOString(),
    );
    expect(parseIssueDueAt("- Due: 2026-01-20T17:00:00.000Z")).toBe("2026-01-20T17:00:00.000Z");
    expect(parseIssueDueAt("Due: 2026-02-30")).toBeNull();
    expect(parseIssueDueAt("No date here")).toBeNull();
    expect(parseIssueDueAt(null)).toBeNull();
  });

  it("takes the due date from a new issue's Due line", async () => {
    env = createFactoryEnv();
    enable();
    env.gh.openIssue({
      projectId: env.project.id,
      title: "Ship the thing",
      author: "codeden",
      body: "Please\nDue: 2026-01-20",
    });
    await tick();
    const taken = env.factory.data.items(env.project.id).find((i) => i.title === "Ship the thing");
    expect(taken?.dueAt).toBe(new Date(2026, 0, 20, 23, 59, 59, 999).toISOString());
  });

  it("sets and clears the due date by the owner, and shows it in the status", async () => {
    env = createFactoryEnv();
    enable();
    const it = backlogItem("Owned deadline");
    const dueAt = inNow(3 * 24 * HOUR);
    expect(await env.factory.setDue(env.project.id, it.id, { dueAt })).toMatchObject({ dueAt });
    const status = await env.factory.status(env.project.id);
    expect([...status.backlog, ...status.inProgress].find((w) => w.id === it.id)?.dueAt).toBe(
      dueAt,
    );
    expect(await env.factory.setDue(env.project.id, it.id, { dueAt: null })).toMatchObject({
      dueAt: null,
    });
  });

  it("refuses a due date that doesn't parse (Invalid Date guard, #115 review)", async () => {
    env = createFactoryEnv();
    enable();
    const it = backlogItem("Guarded deadline");
    await expect(
      env.factory.setDue(env.project.id, it.id, { dueAt: "not-a-date" as never }),
    ).rejects.toMatchObject({ code: "invalid_due_at" });
    expect(item(it.id).dueAt).toBeNull();
  });
});

describe("deadline warnings (#31)", () => {
  it("warns once, retitles the same notice when overdue, and clears when the date is cleared", async () => {
    env = createFactoryEnv();
    enable();
    const it = backlogItem("Warn me", 12 * HOUR);
    await tick();
    const [notice] = dueWarnings();
    expect(notice).toMatchObject({
      id: dueInboxId(it.id),
      kind: "due_warning",
      status: "open",
    });
    expect(notice?.title).toMatch(/^Due soon:/);
    expect(item(it.id).nudges.due_warning).toBe(it.dueAt);

    // Repeating the tick doesn't nag.
    await tick();
    expect(dueWarnings()).toHaveLength(1);
    expect(env.inbox.find(dueInboxId(it.id))?.updatedAt).toBe(notice?.updatedAt);

    // Past the date: the same single notice reads as overdue.
    env.clock.offsetMs += 13 * HOUR;
    await tick();
    expect(dueWarnings()).toHaveLength(1);
    expect(env.inbox.find(dueInboxId(it.id))).toMatchObject({
      status: "open",
      title: expect.stringMatching(/^Overdue:/),
    });

    await env.factory.setDue(env.project.id, it.id, { dueAt: null });
    expect(env.inbox.find(dueInboxId(it.id))).toMatchObject({ status: "resolved" });
  });

  it("warns again for a new due date after the old warning was dismissed", async () => {
    env = createFactoryEnv();
    enable();
    const it = backlogItem("Dismiss then move", 12 * HOUR);
    await tick();
    const notice = env.inbox.find(dueInboxId(it.id)) as NonNullable<
      ReturnType<typeof env.inbox.find>
    >;
    env.inbox.close(notice, "dismissed", { reason: "later" });
    await tick();
    expect(env.inbox.find(dueInboxId(it.id))?.status).toBe("dismissed");
    await env.factory.setDue(env.project.id, it.id, { dueAt: inNow(2 * HOUR) });
    await tick();
    expect(env.inbox.find(dueInboxId(it.id))).toMatchObject({
      status: "open",
      title: expect.stringMatching(/^Due soon:/),
    });
  });

  it("resolves the warning when the work finishes", async () => {
    env = createFactoryEnv();
    enable();
    const it = backlogItem("Finish me", 1 * HOUR);
    await tick();
    expect(env.inbox.find(dueInboxId(it.id))?.status).toBe("open");
    env.factory.data.updateItem(it.id, (i) => ({
      ...i,
      stage: "merged",
      finishedAt: env.now().toISOString(),
    }));
    await tick();
    expect(env.inbox.find(dueInboxId(it.id))).toMatchObject({ status: "resolved" });
    expect(item(it.id).nudges.due_warning).toBeUndefined();
  });

  it("warns nothing for ignored work the factory never took on (#115 review)", async () => {
    env = createFactoryEnv();
    enable();
    const it = env.factory.data.createItem({
      projectId: env.project.id,
      workKey: "issue:77",
      title: "Untrusted, due soon",
      summary: "From someone untrusted",
      source: "issue",
      stage: "ignored",
      trust: "untrusted",
      author: "someone",
      dueAt: inNow(1 * HOUR),
      reason: "Opened by @someone, who is not a trusted author",
    });
    await tick();
    expect(env.inbox.find(dueInboxId(it.id))).toBeUndefined();
    expect(item(it.id).nudges.due_warning).toBeUndefined();
  });

  it("warns exactly once across a retry, whichever order finish and retry come in (#115 review)", async () => {
    env = createFactoryEnv();
    enable();
    const it = backlogItem("Retry me", 12 * HOUR);
    const finish = () =>
      env.factory.data.updateItem(it.id, (i) => ({
        ...i,
        stage: "rejected" as const,
        reason: "Not reproduced",
        finishedAt: env.now().toISOString(),
      }));

    await tick();
    const first = env.inbox.find(dueInboxId(it.id));
    expect(first?.status).toBe("open");

    // Finish, then retry before any tick settles the warning. Retry rebuilds the item's nudges
    // (dropping the warned marker), but the single open notice must survive untouched.
    finish();
    env.factory.retry(env.project.id, it.id, "rebuild");
    await tick();
    expect(dueWarnings()).toHaveLength(1);
    expect(env.inbox.find(dueInboxId(it.id))?.updatedAt).toBe(first?.updatedAt);

    // Finish again and let a tick settle it (notice resolved, marker cleared), then retry:
    // the new attempt warns again, exactly once, and repeating the tick doesn't nag.
    finish();
    await tick();
    expect(env.inbox.find(dueInboxId(it.id))?.status).toBe("resolved");
    env.factory.retry(env.project.id, it.id, "rebuild");
    await tick();
    expect(dueWarnings()).toHaveLength(1);
    const second = env.inbox.find(dueInboxId(it.id));
    expect(second).toMatchObject({
      status: "open",
      title: expect.stringMatching(/^Due soon:/),
    });
    expect(item(it.id).nudges.due_warning).toBe(it.dueAt);
    await tick();
    expect(dueWarnings()).toHaveLength(1);
    expect(env.inbox.find(dueInboxId(it.id))?.updatedAt).toBe(second?.updatedAt);
  });

  it("warns nothing while paused or stopped (and warns once moving again)", async () => {
    env = createFactoryEnv();
    enable();
    env.spend = { usd: 10, tokens: 0 };
    const it = backlogItem("Paused item", 1 * HOUR);
    await tick();
    expect(env.factory.data.loopOrNew(env.project.id).state).toBe("paused");
    expect(dueWarnings()).toHaveLength(0);

    env.spend = { usd: 0, tokens: 0 };
    await env.factory.resetBudget(env.project.id);
    await tick();
    expect(dueWarnings().map((w) => w.id)).toEqual([dueInboxId(it.id)]);

    const stopped = backlogItem("Stopped item", 1 * HOUR);
    env.updateProject({ killSwitch: true });
    await tick();
    expect(env.factory.data.loopOrNew(env.project.id).state).toBe("stopped");
    expect(env.inbox.find(dueInboxId(stopped.id))).toBeUndefined();
  });
});

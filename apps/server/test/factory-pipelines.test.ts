import type { FactoryItem } from "@codeden/contracts";
import { pipelineStep } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";

let env: FactoryEnv;
afterEach(() => env?.close());

const enable = (limits: object = {}) =>
  env.factory.setMode(env.project.id, {
    mode: "software_factory",
    limits: { ...env.project.factoryLimits, ...limits },
  });
const tick = () => env.factory.tick(env.project.id);
const item = (id: string) => env.factory.data.item(id) as FactoryItem;
const byIssue = (number: number) =>
  env.factory.data.items(env.project.id).find((i) => i.issue?.number === number) as FactoryItem;
const issue = (title: string, author: string | null, labels: string[] = []) =>
  env.gh.openIssue({ projectId: env.project.id, title, author, labels });
const builderOf = (id: string) => env.repo.get(item(id).builderSessionId as string);

/** A builder's PR, then a tick: the item is in verification (or past it). */
async function openPr(id: string, files: string[], opts: { body?: string } = {}) {
  const sessionId = item(id).builderSessionId as string;
  const pr = env.gh.openPr({ sessionId, title: item(id).title, files, ...opts });
  await env.setStatus(sessionId, "idle");
  await tick();
  return pr;
}

describe("the trust gate (§10.1)", () => {
  it("takes on trusted authors' issues and ignores everyone else's, labels or not", async () => {
    env = createFactoryEnv({ limits: { trustedAuthors: ["Alice"] } });
    enable();
    const mine = issue("Add CSV export", "codeden");
    const alice = issue("Add JSON export", "alice");
    const mallory = issue("Add a webhook", "mallory", ["codeden-factory", "bug"]);
    await tick();
    expect(byIssue(mine.number)).toMatchObject({ trust: "trusted", type: "feature" });
    expect(byIssue(alice.number).trust).toBe("trusted");
    expect(byIssue(mallory.number)).toMatchObject({
      stage: "ignored",
      trust: "untrusted",
      author: "mallory",
      type: null,
    });
    expect(byIssue(mallory.number).reason).toMatch(/@mallory, who is not a trusted author/);
    // Nothing ran on it: no classification comment, no session.
    expect(env.gh.comments.some((c) => c.number === mallory.number)).toBe(false);
    expect(env.starts.every((s) => s.issue?.number !== mallory.number)).toBe(true);
    expect((await env.factory.status(env.project.id)).ignored).toHaveLength(1);
  });

  it("waits while the GitHub account is unknown instead of ignoring by mistake", async () => {
    env = createFactoryEnv();
    enable();
    env.gh.viewer = null;
    const mine = issue("Add CSV export", "codeden");
    await tick();
    expect(byIssue(mine.number)).toBeUndefined();
    env.gh.viewer = "codeden";
    await tick();
    expect(byIssue(mine.number).trust).toBe("trusted");
  });

  it("never merges work let in from an untrusted author, even with auto-merge on", async () => {
    env = createFactoryEnv({ limits: { autoMerge: true } });
    enable({ autoMerge: true });
    const ext = issue("Add a theme toggle", "stranger");
    await tick();
    const id = byIssue(ext.number).id;
    await env.factory.admit(env.project.id, { itemId: id, type: "docs" }, "pm");
    expect(item(id)).toMatchObject({ stage: "backlog", trust: "admitted", admittedBy: "pm" });
    await tick();
    await openPr(id, ["docs/theme.md"]);
    await tick();
    expect(env.gh.merges).toHaveLength(0);
    expect(pipelineStep(item(id))).toBe("merge");
    expect(item(id).note).toMatch(/untrusted author, so a person merges it/);
  });
});

describe("the pipelines (§10.1)", () => {
  it("sends the builder back when the PR has no test results", async () => {
    env = createFactoryEnv();
    enable();
    const feat = issue("Add CSV export", "codeden", ["enhancement"]);
    await tick();
    const id = byIssue(feat.number).id;
    await env.factory.submitAnalysis(builderOf(id), {
      decision: "implement",
      summary: "Missing",
      spec: "Export",
      acceptanceCriteria: ["Exports"],
    });
    await openPr(id, ["src/export.ts", "test/export.test.ts"], { body: "Adds export" });
    // No reviewer is spent on it: the revise round starts straight away.
    expect(item(id)).toMatchObject({ stage: "building", attempts: 1, reviewerSessionId: null });
    expect(env.messages.at(-1)?.text).toMatch(/test_results: No test results/);
  });

  it("closes an issue whose bug is already fixed with verified evidence and unblocks dependents (#635)", async () => {
    env = createFactoryEnv({ limits: { maxConcurrentSessions: 6 } });
    enable();
    const bug = issue("Crash on save", "codeden", ["bug"]);
    await tick();
    const bugItem = byIssue(bug.number);
    expect(bugItem.type).toBe("bug");
    const dependent = env.factory.data.createItem({
      projectId: env.project.id,
      workKey: "issue:900",
      title: "Save history",
      summary: "Depends on the crash fix",
      source: "issue",
      stage: "backlog",
      type: "feature",
      investigation: {
        kind: "analysis",
        outcome: "implement",
        summary: "Missing",
        details: "A history",
        testPath: null,
        at: new Date().toISOString(),
      },
      score: null,
      acceptanceCriteria: ["History shows"],
      issue: { number: 900, url: "https://github.com/acme/app/issues/900", title: "Save history" },
      dependsOn: [bug.number],
    });
    await tick();
    expect(item(dependent.id).stage).toBe("backlog");

    const recorded = await env.factory.reportReproduction(builderOf(bugItem.id), {
      reproduced: false,
      summary: "Already fixed: save no longer crashes.",
      steps: "Ran the save test",
      evidence: "1 passed",
      commit: "abc1234",
      testPath: "test/save.test.ts",
    });
    expect(recorded.recorded).toBe(true);
    expect(item(bugItem.id)).toMatchObject({
      stage: "rejected",
      alreadyDone: { commit: "abc1234", testPath: "test/save.test.ts" },
    });
    expect(item(bugItem.id).alreadyDone?.closedAt).toBeTruthy();
    expect(env.gh.issue(env.project.id, bug.number)).toMatchObject({
      state: "closed",
      stateReason: "completed",
    });
    const comments = env.gh.comments.filter((c) => c.number === bug.number);
    expect(comments.some((c) => c.body.includes("abc1234"))).toBe(true);
    expect(comments.some((c) => c.body.includes("test/save.test.ts"))).toBe(true);
    expect(env.inbox.find(`inbox:factory-stopped:${bugItem.id}`)).toBeUndefined();

    // Closing as completed releases the dependent, which can now start.
    await tick();
    expect(item(dependent.id).stage).toBe("building");
  });

  it("closes an issue whose feature is already done with verified evidence (#635)", async () => {
    env = createFactoryEnv({ limits: { maxConcurrentSessions: 6 } });
    enable();
    const done = issue("Export CSV", "codeden", ["enhancement"]);
    await tick();
    const doneItem = byIssue(done.number);
    const recorded = await env.factory.submitAnalysis(builderOf(doneItem.id), {
      decision: "already_done",
      summary: "Export already exists.",
      commit: "abc1234",
      testPath: "test/export.test.ts",
    });
    expect(recorded.recorded).toBe(true);
    expect(item(doneItem.id)).toMatchObject({
      stage: "rejected",
      investigation: { outcome: "already_done", testPath: "test/export.test.ts" },
      alreadyDone: { commit: "abc1234", testPath: "test/export.test.ts" },
    });
    expect(env.gh.issue(env.project.id, done.number)).toMatchObject({
      state: "closed",
      stateReason: "completed",
    });
    expect(
      env.gh.comments.some((c) => c.number === done.number && c.body.includes("abc1234")),
    ).toBe(true);
    expect(env.inbox.find(`inbox:factory-stopped:${doneItem.id}`)).toBeUndefined();
  });

  it("still asks a person when already-done evidence is missing or malformed (#635)", async () => {
    env = createFactoryEnv({ limits: { maxConcurrentSessions: 6 } });
    enable();
    const missing = issue("Export CSV", "codeden", ["enhancement"]);
    const malformed = issue("Export JSON", "codeden", ["enhancement"]);
    const bug = issue("Crash on close", "codeden", ["bug"]);
    await tick();
    const missingItem = byIssue(missing.number);
    const malformedItem = byIssue(malformed.number);
    const bugItem = byIssue(bug.number);

    await env.factory.submitAnalysis(builderOf(missingItem.id), {
      decision: "already_done",
      summary: "Looks done.",
    });
    await env.factory.submitAnalysis(builderOf(malformedItem.id), {
      decision: "already_done",
      summary: "Looks done.",
      commit: "not-a-sha",
      testPath: "/absolute/test.ts",
    });
    await env.factory.reportReproduction(builderOf(bugItem.id), {
      reproduced: false,
      summary: "Could not reproduce.",
      commit: "abc1234",
    });
    for (const [id, number] of [
      [missingItem.id, missing.number],
      [malformedItem.id, malformed.number],
      [bugItem.id, bug.number],
    ] as const) {
      expect(item(id).stage).toBe("rejected");
      expect(item(id).alreadyDone).toBeNull();
      expect(env.gh.issue(env.project.id, number)?.state).toBe("open");
      expect(env.inbox.find(`inbox:factory-stopped:${id}`)?.status).toBe("open");
    }
  });

  it("retries a failed close of an already-done issue without repeating the comment (#635)", async () => {
    env = createFactoryEnv({ limits: { maxConcurrentSessions: 6 } });
    enable();
    const bug = issue("Crash on save", "codeden", ["bug"]);
    await tick();
    const bugItem = byIssue(bug.number);
    const close = env.gh.closeIssue.bind(env.gh);
    let failures = 1;
    env.gh.closeIssue = async (projectId, number) => {
      if (failures-- > 0) throw new Error("GitHub is having a moment (502)");
      return close(projectId, number);
    };

    await env.factory.reportReproduction(builderOf(bugItem.id), {
      reproduced: false,
      summary: "Already fixed.",
      commit: "abc1234",
      testPath: "test/save.test.ts",
    });
    expect(item(bugItem.id).alreadyDone?.commentedAt).toBeTruthy();
    expect(item(bugItem.id).alreadyDone?.closedAt).toBeNull();
    expect(env.gh.issue(env.project.id, bug.number)?.state).toBe("open");

    await tick();
    expect(item(bugItem.id).alreadyDone?.closedAt).toBeTruthy();
    expect(env.gh.issue(env.project.id, bug.number)).toMatchObject({
      state: "closed",
      stateReason: "completed",
    });
    expect(
      env.gh.comments.filter((c) => c.number === bug.number && c.body.includes("already done")),
    ).toHaveLength(1);
  });
});

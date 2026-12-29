import type { FactoryItem } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

/**
 * Finished-PR conflicts and rebuild stalls (#636): a conflicted PR is rebased by its agent with
 * a bounded request count, then rebuilt once; a rebuild that finds the change already on the
 * default branch closes the old PR with a comment instead of leaving it open. Protected areas
 * keep their human merge gate.
 */

let env: FactoryEnv;
afterEach(() => env?.close());
const { item, tick, enable, backlogItem, verifying, readAgainSoon } = factorySteps(() => env);

async function start() {
  env = createFactoryEnv({ limits: { maxConcurrentSessions: 8 } });
  await enable("software_factory");
}

async function rebuildConflicted(pr: { mergeable: string }, id: string) {
  pr.mergeable = "conflicting";
  await tick();
  expect(item(id).nudges.rebase_1).toBeDefined();
  for (const n of [2, 3]) {
    await env.setStatus(item(id).builderSessionId as string, "idle");
    await tick();
    expect(item(id).nudges[`rebase_${n}`]).toBeDefined();
  }
  const oldBuilder = item(id).builderSessionId as string;
  const oldPr = item(id).pr?.number;
  await env.setStatus(oldBuilder, "idle");
  await tick();
  // The third agent turn leaves the conflicts in place: the item is rebuilt from main once,
  // and no fourth rebase request goes to the old PR's agent.
  const rebuilt = item(id);
  expect(rebuilt.stage).toBe("building");
  expect(rebuilt.rebuiltFrom?.number).toBe(oldPr);
  expect(rebuilt.pr).toBeNull();
  expect(rebuilt.nudges.rebase_4).toBeUndefined();
  expect(rebuilt.builderSessionId).toBeTruthy();
  expect(rebuilt.builderSessionId).not.toBe(oldBuilder);
  return { oldBuilder, newBuilder: rebuilt.builderSessionId as string, oldPr };
}

describe("factory conflict repair and rebuild stalls", () => {
  it("asks the PR agent to rebase at most three times, then rebuilds the item once", async () => {
    await start();
    const built = await verifying();
    const { oldPr } = await rebuildConflicted(built.pr, built.id);
    expect(oldPr).toBe(built.pr.ref.number);
    expect(env.messages.filter((m) => m.sessionId === built.builder).length).toBeGreaterThanOrEqual(
      3,
    );
  });

  it("closes the old PR with a comment when a rebuild reports the change is already on base", async () => {
    await start();
    const built = await verifying();
    const { newBuilder, oldPr } = await rebuildConflicted(built.pr, built.id);
    const old = env.gh.prs.get(oldPr as number);
    expect(old).toBeDefined();
    if (!old) throw new Error("Expected the original pull request");
    // GitHub refuses the first close: the report still settles the item, and the loop retries
    // the close on its next tick rather than leaving the old PR open.
    env.gh.closeFailures = 1;
    const session = env.repo.get(newBuilder);
    const reported = await env.factory.reportAlreadyOnBase(session, {
      summary: "The feature is already implemented in src/counter.ts on main",
    });
    expect(reported.recorded).toBe(true);
    const settled = item(built.id);
    expect(settled).toMatchObject({
      stage: "rejected",
      reason:
        "Already on the default branch: The feature is already implemented in src/counter.ts on main",
    });
    expect(settled.alreadyOnBase).toMatchObject({
      summary: "The feature is already implemented in src/counter.ts on main",
      closedAt: null,
    });
    expect(old.ref.state).toBe("open");

    // Submitting the same report again is safe and doesn't settle a second time.
    const again = await env.factory.reportAlreadyOnBase(session, {
      summary: "The feature is already implemented in src/counter.ts on main",
    });
    expect(again.recorded).toBe(false);

    await tick();
    expect(env.gh.closed.map((c) => c.number)).toEqual([oldPr]);
    expect(
      env.gh.comments.some(
        (c) => c.number === oldPr && /already on the default branch/i.test(c.body),
      ),
    ).toBe(true);
    expect(old.ref.state).toBe("closed");
    const closed = item(built.id);
    expect(closed.rebuiltFrom?.state).toBe("closed");
    expect(closed.alreadyOnBase?.closedAt).toBeTruthy();
    // No replacement pull request was opened.
    expect(env.gh.prs.size).toBe(1);
    // Repeating the report after the close comments nothing more.
    const comments = env.gh.comments.length;
    const after = await env.factory.reportAlreadyOnBase(session, {
      summary: "The feature is already implemented in src/counter.ts on main",
    });
    expect(after.recorded).toBe(false);
    expect(env.gh.comments.length).toBe(comments);
  });

  it("keeps a protected-area PR escalated for a person to merge", async () => {
    await start();
    const created = backlogItem("Update setup", 31);
    await tick();
    const builder = item(created.id).builderSessionId as string;
    const pr = env.gh.openPr({
      sessionId: builder,
      title: created.title,
      files: [".codeden/project.json", "src/counter.ts", "test/counter.test.ts"],
      checks: "success",
    });
    await env.setStatus(builder, "idle");
    await tick();
    await tick();
    expect(item(created.id).stage).toBe("escalated");
    expect(item(created.id).reason).toMatch(/protected areas/);
    expect(env.gh.merges).toHaveLength(0);

    // The new already-on-base report is only for a rebuild, not a way around this gate.
    await expect(
      env.factory.reportAlreadyOnBase(env.repo.get(builder), {
        summary: "Not a rebuild",
      }),
    ).rejects.toMatchObject({ code: "not_a_rebuild" });

    // Even a conflicted protected PR is rebased for the person, never merged or de-escalated.
    pr.mergeable = "conflicting";
    readAgainSoon(created.id);
    await tick();
    expect(item(created.id).nudges.rebase_1).toBeDefined();
    expect(item(created.id).stage).toBe("escalated");
    env.gh.rebase(pr, "resolved-protected", "success");
    readAgainSoon(created.id);
    await tick();
    const kept: FactoryItem = item(created.id);
    expect(kept.stage).toBe("escalated");
    expect(kept.reason).toMatch(/protected areas/);
    expect(env.gh.merges).toHaveLength(0);
  });
});

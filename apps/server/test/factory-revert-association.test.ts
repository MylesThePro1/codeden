import type { FactoryItem, ReviewVerdictInit } from "@codeden/contracts";
import { ReviewVerdict } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";

const APPROVE: ReviewVerdictInit = {
  verdict: "approve",
  summary: "Meets the criteria",
  criteria: [{ criterion: "Counter increments", met: true }],
  vision: { aligned: true },
  tests: { adequate: true },
  security: { concerns: [] },
};

let env: FactoryEnv;
afterEach(() => env?.close());

const enable = () =>
  env.factory.setMode(env.project.id, {
    mode: "software_factory",
    limits: { ...env.project.factoryLimits, autoMerge: true },
  } as Parameters<FactoryEnv["factory"]["setMode"]>[1]);

const tick = () => env.factory.tick(env.project.id);
const items = (stage?: FactoryItem["stage"]) =>
  env.factory.data.items(env.project.id, stage ? [stage] : undefined);
const item = (id: string) => env.factory.data.item(id) as FactoryItem;

function backlogItem(): FactoryItem {
  return env.factory.data.createItem({
    projectId: env.project.id,
    workKey: "issue:3",
    title: "Add a counter",
    summary: "Users want to count things",
    source: "discovery",
    stage: "backlog",
    type: "feature",
    investigation: {
      kind: "analysis",
      outcome: "implement",
      summary: "Missing",
      details: "A counter",
      testPath: null,
      at: new Date().toISOString(),
    },
    score: 0.5,
    acceptanceCriteria: ["Counter increments"],
    issue: { number: 3, url: "https://github.com/acme/app/issues/3", title: "Add a counter" },
  });
}

async function review(target: FactoryItem, verdict: ReviewVerdictInit = APPROVE) {
  const current = item(target.id);
  const session = env.repo.get(current.reviewerSessionId as string);
  await env.factory.submitReview(session, ReviewVerdict.parse(verdict));
  // The reviewer's turn ended: it gives its agent slot back.
  await env.setStatus(session.id, "idle");
}

/**
 * Build, merge and then revert an item's PR, leaving the item back in a revise round with
 * its original builder. Returns the item and its merged (reverted) PR number.
 */
async function revertedItem(): Promise<{
  target: FactoryItem;
  builder: string;
  originalPr: number;
}> {
  env = createFactoryEnv();
  // Not an exact revert: it gets the normal review, as in the incident.
  env.gh.revertsExact = false;
  enable();
  const target = backlogItem();
  await tick();
  const building = item(target.id);
  const builder = building.builderSessionId as string;
  const original = env.gh.openPr({
    sessionId: builder,
    title: target.title,
    files: ["src/counter.ts", "test/counter.test.ts"],
  });
  await env.setStatus(builder, "idle");
  await tick();
  await review(item(target.id));
  await tick();
  expect(item(target.id).stage).toBe("watching");
  env.gh.commitState.set(item(target.id).mergeSha as string, "failure");
  await tick();
  expect(item(target.id).stage).toBe("reverted");
  const revert = items().find((i) => i.source === "revert") as FactoryItem;
  await review(item(revert.id));
  await tick();
  // The revert merged; the next tick resumes the loop and sends the work back to its builder.
  await tick();
  expect(item(target.id).stage).toBe("building");
  return { target, builder, originalPr: original.ref.number };
}

describe("a factory item after an automatic revert", () => {
  it("keeps the replacement PR its builder opens", async () => {
    const { target, builder, originalPr } = await revertedItem();
    // The session still carries the merged PR that was reverted (as when it opened the
    // replacement with `gh pr create` rather than `create_pull_request`).
    const merged = env.gh.prRef(env.project.id, originalPr);
    env.repo.update(builder, (s) => ({ ...s, pr: merged }));
    const replacement = env.gh.openPr({
      sessionId: builder,
      title: "Fix the counter",
      files: ["src/counter.ts", "test/counter.test.ts"],
    });
    await env.setStatus(builder, "idle");
    await tick();
    const current = item(target.id);
    expect(current.pr?.number).toBe(replacement.ref.number);
    expect(current.pr?.number).not.toBe(originalPr);
    expect(current.stage).toBe("verifying");
  }, 30_000);

  it("stays failed, not merged, when its builder stops before the replacement PR", async () => {
    const { target, builder } = await revertedItem();
    await env.sessions.stop(builder);
    await tick();
    expect(item(target.id).stage).toBe("failed");
    // A merged PR from before the revert must not finish the item.
    await tick();
    expect(item(target.id).stage).toBe("failed");
  }, 30_000);
});

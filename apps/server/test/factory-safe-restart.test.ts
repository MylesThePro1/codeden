import type { FactoryItem, ReviewVerdictInit } from "@codeden/contracts";
import { ReviewVerdict } from "@codeden/contracts";
import { afterEach, expect, it } from "vitest";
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
const item = (id: string) => env.factory.data.item(id) as FactoryItem;

/** A classified feature, already analyzed, waiting for an agent. */
function backlogItem(title: string): FactoryItem {
  return env.factory.data.createItem({
    projectId: env.project.id,
    workKey: `issue:${Math.floor(Math.random() * 1000) + 1}`,
    title,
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
    issue: { number: 3, url: "https://github.com/acme/app/issues/3", title },
  });
}

/** Take an item from building through its PR, review and merge. */
async function finish(id: string) {
  const sessionId = item(id).builderSessionId as string;
  env.gh.openPr({
    sessionId,
    title: item(id).title,
    files: ["src/counter.ts", "test/counter.test.ts"],
  });
  await env.setStatus(sessionId, "idle");
  await tick();
  const reviewer = env.repo.get(item(id).reviewerSessionId as string);
  await env.factory.submitReview(reviewer, ReviewVerdict.parse(APPROVE));
  await tick();
  await tick();
}

/**
 * Safe restart (#18): "Finish and pause" lets running work end, saves the queue and continues
 * after a PC restart. The closest control today is the kill switch's drain ("Finish current
 * work, then stop"), which ends by turning the kill switch on: after a restart the saved queue
 * stays parked instead of continuing.
 */
it("continues the saved queue after a PC restart once a drain finished the running work", async () => {
  env = createFactoryEnv();
  await enable();
  const running = backlogItem("Running");
  await tick();
  const queued = backlogItem("Queued");

  // The owner finishes the running work before turning the PC off.
  await env.factory.setKillSwitch(env.project.id, true, { mode: "drain" });
  await finish(running.id);
  expect(item(running.id).stage).toBe("merged");
  expect(item(queued.id).stage).toBe("backlog");

  // The PC restarted: a fresh server over the same database, with the queue saved.
  env.restart();
  await tick();

  // The saved queue continues on its own.
  expect(item(queued.id).stage).toBe("building");
}, 60_000);

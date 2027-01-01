import { type FactoryItem, type FactoryLimits, isBudgetPause, ModelInfo } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

/**
 * Both sessions of a feature's split spec/build plan count against the item's spend cap and the
 * factory's daily budget (#587), and the item records the spec step's provider and model.
 */

let env: FactoryEnv;
afterEach(() => env?.close());

const feature = (id: string) => env.factory.data.item(id) as FactoryItem;

function featureItem(): string {
  return env.factory.data.createItem({
    projectId: env.project.id,
    workKey: "issue:587",
    title: "Add CSV export",
    summary: "Users want CSV export",
    source: "issue",
    stage: "backlog",
    type: "feature",
    issue: {
      number: 587,
      url: "https://github.com/acme/app/issues/587",
      title: "Add CSV export",
    },
  }).id;
}

async function specThenBuilder(limits: Partial<FactoryLimits>) {
  env = createFactoryEnv({ providers: ["claude", "opencode"], limits });
  env.models.opencode = [
    ModelInfo.parse({
      id: "opencode-go/opus",
      label: "Opus",
      isDefault: true,
      free: true,
    }),
  ];
  const steps = factorySteps(() => env);
  steps.enable("software_factory", {
    tuning: {
      specApproval: true,
      builderProvider: "claude",
      specProvider: "opencode",
      specModel: "opencode-go/opus",
    },
  });
  const id = featureItem();
  await steps.tick();
  const specSession = feature(id).builderSessionId as string;
  expect(env.repo.get(specSession)).toMatchObject({
    provider: "opencode",
    model: "opencode-go/opus",
  });
  await env.factory.submitAnalysis(env.repo.get(specSession), {
    decision: "implement",
    summary: "Export a CSV file",
    spec: "Add a CSV export with quoted fields.",
    acceptanceCriteria: ["CSV export includes a header row"],
  });
  await env.setStatus(specSession, "idle");
  await env.factory.decideSpec(env.project.id, id, { decision: "approve" });
  await steps.tick();
  const builderSession = feature(id).builderSessionId as string;
  expect(builderSession).not.toBe(specSession);
  return { steps, id, specSession, builderSession };
}

describe("the per-item spend cap covers spec and build sessions (#587)", () => {
  it("stops an item when the spec and builder sessions together reach its cap", async () => {
    const { steps, id, specSession, builderSession } = await specThenBuilder({
      itemBudget: { usd: 5 },
    });
    expect(feature(id)).toMatchObject({
      builderProvider: "claude",
      specSessionId: specSession,
      specProvider: "opencode",
      specModel: "opencode-go/opus",
    });
    env.spendOn(specSession, 3);
    env.spendOn(builderSession, 3);
    await steps.tick();
    expect(feature(id)).toMatchObject({
      stage: "failed",
      failureKind: "stuck",
      reason: "Spend cap reached: $6.00 of $5.00 for this item",
    });
  });

  it("pauses the factory when those sessions together reach the daily budget", async () => {
    const { steps, specSession, builderSession } = await specThenBuilder({
      dailyBudget: { usd: 5 },
    });
    env.spendOn(specSession, 3);
    env.spendOn(builderSession, 3);
    await steps.tick();
    const loop = env.factory.data.loop(env.project.id);
    expect(loop?.state).toBe("paused");
    expect(isBudgetPause(loop?.pausedReason ?? null)).toBe(true);
  });
});

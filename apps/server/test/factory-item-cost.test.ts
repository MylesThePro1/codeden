import type { FactoryLimits } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { stuckInboxId } from "../src/services/factory/stuck";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { APPROVE, factorySteps } from "./support/factory-steps";

/**
 * What each factory item cost and the optional per-item spend cap (#325): every session that
 * worked on an item counts toward its cost, from the usage ledger, and an item that reaches the
 * cap stops for a person.
 */

let env: FactoryEnv;
afterEach(() => env?.close());
const { item, tick, enable, backlogItem, verifying, review } = factorySteps(() => env);

const capped = (itemBudget: FactoryLimits["itemBudget"]) =>
  createFactoryEnv({ limits: { itemBudget } });
const status = () => env.factory.status(env.project.id);
const workItem = async (id: string) => {
  const s = await status();
  return [...s.backlog, ...s.inProgress, ...s.recent].find((w) => w.id === id);
};

describe("the per-item spend cap (#325)", () => {
  it("stops an item that reaches its cap and leaves it for a person", async () => {
    env = capped({ usd: 5 });
    await enable();
    const { id, builder } = await verifying();
    const reviewer = item(id).reviewerSessionId as string;
    expect(env.repo.get(reviewer).status).toBe("running");

    env.spendOn(builder, 2.5);
    env.spendOn(reviewer, 2.4);
    await tick();
    expect(item(id).stage).toBe("verifying");
    expect((await workItem(id))?.cost?.cap).toEqual({
      usd: 5,
      tokens: null,
      spentUsd: 4.9,
      spentTokens: 490_000,
    });

    env.spendOn(reviewer, 0.2);
    await tick();
    expect(item(id)).toMatchObject({
      stage: "failed",
      failureKind: "stuck",
      reason: "Spend cap reached: $5.10 of $5.00 for this item",
    });
    // Its running reviewer was stopped; the idle builder had nothing to stop.
    expect(env.stopped).toContain(reviewer);
    expect(env.stopped).not.toContain(builder);
    expect(env.inbox.find(stuckInboxId(id))).toMatchObject({
      status: "open",
      body: expect.stringMatching(/retry the item to give it a fresh \$5\.00/),
    });
    // Not a failure of its work: the streak that pauses the loop doesn't grow.
    expect(env.factory.data.loop(env.project.id)?.consecutiveFailures).toBe(0);
  });

  it("never stops an item for its spend without a cap", async () => {
    env = createFactoryEnv();
    await enable();
    const created = backlogItem();
    await tick();
    const builder = item(created.id).builderSessionId as string;
    env.spendOn(builder, 1_000, { tokens: 1e9 });
    await tick();
    expect(item(created.id).stage).toBe("building");
    expect(env.stopped).toEqual([]);
    expect((await workItem(created.id))?.cost?.cap).toBeNull();
  });

  /** Verification whose review turn takes the item over its $5.00 cap ($4.70 + $0.40). */
  async function reviewedOverCap(checks: "success" | "pending", verdict = APPROVE) {
    env = capped({ usd: 5 });
    await enable();
    const v = await verifying(checks);
    const reviewer = item(v.id).reviewerSessionId as string;
    env.spendOn(v.builder, 4.7);
    env.spendOn(reviewer, 0.4);
    review(v.id, verdict);
    return { ...v, reviewer };
  }

  it("merges approved work its review took over the cap: merging spends nothing (#415)", async () => {
    const { id, reviewer } = await reviewedOverCap("success");
    // The verdict lands mid-turn: the reviewer still at work is stopped, the work goes on.
    expect(env.repo.get(reviewer).status).toBe("running");
    await tick();
    expect(env.stopped).toEqual([reviewer]);
    expect(item(id)).toMatchObject({ stage: "watching", reason: null, failureKind: null });
    expect(env.gh.merges).toHaveLength(1);
  });

  it("starts no revise round for work over its cap whose review asked for changes (#415)", async () => {
    const changes = { ...APPROVE, verdict: "request_changes" as const, summary: "Missing a test" };
    const { id, builder, reviewer } = await reviewedOverCap("success", changes);
    await env.setStatus(reviewer, "idle");
    const messages = env.messages.length;
    await tick();
    expect(item(id)).toMatchObject({
      stage: "failed",
      failureKind: "stuck",
      attempts: 0,
      reason: "Spend cap reached: $5.10 of $5.00 for this item",
      note: expect.stringMatching(/starts no agent work on it until it is retried$/),
    });
    expect(env.messages.slice(messages).filter((m) => m.sessionId === builder)).toEqual([]);
    expect(env.inbox.find(stuckInboxId(id))?.status).toBe("open");
  });
});

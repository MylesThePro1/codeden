import { isBudgetPause } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

/**
 * A delegate child of a factory session is ordinary work for that factory item/project (#385):
 * its spend counts toward the item's per-item cap and the factory's daily budget. A delegate is
 * started with startedBy {kind:"agent"} and its own delegate: work key, so it must not disappear
 * from those totals.
 */

let env: FactoryEnv;
afterEach(() => env?.close());
const { item, tick, enable, backlogItem } = factorySteps(() => env);

async function delegateOf(parentSessionId: string, workKey = "delegate:g1:d1") {
  const res = await env.sessions.start({
    projectId: env.project.id,
    role: "agent",
    startedBy: { kind: "agent", id: parentSessionId },
    parentSessionId,
    workKey,
    purpose: "Delegated task",
  } as Parameters<FactoryEnv["sessions"]["start"]>[0]);
  if (res.status !== "started") throw new Error(`not started: ${res.status}`);
  await env.setStatus(res.sessionId, "idle");
  return res.sessionId;
}

describe("delegate spend counts toward the factory daily budget (#385)", () => {
  it("counts a factory session's delegate child, not an unrelated user session", async () => {
    env = createFactoryEnv({ limits: { dailyBudget: { usd: 5 } } });
    await enable();
    const created = backlogItem();
    await tick();
    const builder = item(created.id).builderSessionId as string;
    expect(builder).toBeTruthy();

    const child = await delegateOf(builder);
    // Unrelated user session: not factory work, must not count toward the factory budget.
    const other = await env.sessions.start({
      projectId: env.project.id,
      role: "agent",
      startedBy: { kind: "user" },
      workKey: "issue:999",
    } as Parameters<FactoryEnv["sessions"]["start"]>[0]);
    if (other.status !== "started") throw new Error("not started");
    await env.setStatus(other.sessionId, "idle");
    env.spendOn(other.sessionId, 99);
    env.spendOn(child, 4);
    await tick();
    // $4 (delegate, counted) + $99 (unrelated user, excluded) => under $5.
    expect(env.factory.data.loop(env.project.id)?.state).toBe("building");

    env.spendOn(child, 2);
    await tick();
    // $6 (delegate, counted) => over $5.
    const loop = env.factory.data.loop(env.project.id);
    expect(loop?.state).toBe("paused");
    expect(isBudgetPause(loop?.pausedReason ?? null)).toBe(true);
  });
});

describe("delegate spend counts toward the per-item cap (#385)", () => {
  it("stops an item when its builder's delegate child reaches the item cap", async () => {
    env = createFactoryEnv({ limits: { itemBudget: { usd: 5 } } });
    await enable();
    const created = backlogItem();
    await tick();
    const builder = item(created.id).builderSessionId as string;
    expect(item(created.id).stage).toBe("building");

    const child = await delegateOf(builder);
    // Unrelated session (not this item's, not its delegate): must not count.
    const other = await env.sessions.start({
      projectId: env.project.id,
      role: "agent",
      startedBy: { kind: "user" },
      workKey: "issue:999",
    } as Parameters<FactoryEnv["sessions"]["start"]>[0]);
    if (other.status !== "started") throw new Error("not started");
    await env.setStatus(other.sessionId, "idle");
    env.spendOn(other.sessionId, 99);

    env.spendOn(child, 6);

    await tick();

    expect(item(created.id)).toMatchObject({
      stage: "failed",
      failureKind: "stuck",
      reason: "Spend cap reached: $6.00 of $5.00 for this item",
    });

    const res = await env.factory.itemResponse(env.project.id, item(created.id));
    // Cost counts the delegate child's turn; the unrelated user session is excluded.
    expect(res.cost).toMatchObject({ usd: 6, sessions: 1, turns: 1 });
  });
});

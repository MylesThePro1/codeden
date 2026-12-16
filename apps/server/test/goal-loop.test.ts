import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { usageLedger } from "../src/db/schema-usage";
import { createGoalEnv, type GoalEnv, until, user, verdict, wait } from "./support/goal-env";

let g: GoalEnv;

beforeEach(() => {
  g = createGoalEnv();
});

afterEach(async () => {
  await g.close();
});

describe("verified goal mode (#85)", () => {
  it("verifies evidence, continues once, then completes on the next evidence", async () => {
    g.verdicts.push(
      verdict(false, "the changed file has no test", "Add the missing test"),
      verdict(true, "the file and a passing check are in the evidence"),
    );
    g.queuedTurns.push({
      files: [{ path: "src/a.ts", additions: 3, deletions: 1 }],
      checks: [{ command: "pnpm test", status: "passed" }],
      usage: { inputTokens: 100, outputTokens: 50 },
    });
    const id = g.newSession({ objective: "Add the feature with tests" });
    const first = g.turn(id, user("Add the feature"), {
      prose: "All done! I confidently finished everything, no tests needed.",
      files: [{ path: "src/a.ts", additions: 5, deletions: 0 }],
      checks: [{ command: "pnpm test", status: "failed" }],
      usage: { inputTokens: 200, outputTokens: 100 },
    });
    await until(() => g.sends().length === 1);
    expect(g.sends()[0]).toMatchObject({ from: "codeden", goalRound: 1 });
    expect(g.sends()[0]?.text).toContain("Add the missing test");
    expect(g.card(id, first)?.data.outcome).toBe("continuing");
    // The verifier saw evidence only: objective, diff stat, checks — never the prose.
    expect(g.utilityCalls[0]?.system).toContain("evidence only");
    expect(g.utilityCalls[0]?.prompt).toContain("Add the feature with tests");
    expect(g.utilityCalls[0]?.prompt).toContain("src/a.ts (+5/-0)");
    expect(g.utilityCalls[0]?.prompt).toContain("pnpm test: failed");
    expect(g.utilityCalls[0]?.prompt).not.toContain("confidently finished");

    await until(() => g.goal(id)?.state === "complete");
    await wait(30);
    expect(g.sends()).toHaveLength(1);
    expect(g.utilityCalls).toHaveLength(2);
    expect(g.goal(id)?.round).toBe(1);
    expect(g.goal(id)?.lastVerdict?.met).toBe(true);
    expect(g.card(id, "u2")?.data.outcome).toBe("complete");
    // Goal turns are ledgered as their own kind.
    const ledger = g.env.db.db.select().from(usageLedger).all();
    expect(ledger.find((r) => r.turnId === "u2")?.kind).toBe("goal");
    expect(ledger.find((r) => r.turnId === first)?.kind).toBe("work");
  });

  it("never passes on prose alone: a met verdict with no evidence still continues", async () => {
    g.verdicts.push(verdict(true, "the agent says it is done"));
    const id = g.newSession({ objective: "Improve the docs" });
    const first = g.turn(id, user("Improve the docs"), {
      prose: "I have definitely improved the docs. Trust me.",
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    await until(() => g.sends().length === 1);
    expect(g.sends()[0]).toMatchObject({ from: "codeden", goalRound: 1 });
    expect(g.goal(id)?.state).toBe("active");
    expect(g.goal(id)?.lastVerdict?.met).toBe(false);
    expect(g.card(id, first)?.data.outcome).toBe("continuing");
    expect(g.card(id, first)?.data.verdict?.reason).toContain("No changed files");
  });

  it("stops at the token budget with a notice and sends nothing more", async () => {
    const id = g.newSession({ objective: "Ship it", tokenBudget: 1000 });
    const first = g.turn(id, user("Ship it"), {
      files: [{ path: "src/a.ts", additions: 9 }],
      usage: { inputTokens: 900, outputTokens: 200 },
    });
    await until(() => g.goal(id)?.state === "budget_spent");
    await wait(30);
    expect(g.sends()).toEqual([]);
    expect(g.utilityCalls).toEqual([]);
    expect(g.goal(id)?.tokensSpent).toBe(1100);
    expect(g.card(id, first)?.data).toMatchObject({
      outcome: "budget_spent",
      tokensSpent: 1100,
      tokenBudget: 1000,
    });
    expect(g.card(id, first)?.data.reason).toContain("token budget");
    expect(g.env.events.some((e) => e.type === "goal.budget_spent")).toBe(true);
  });

  it("stops at the factory daily budget in a factory session, without verifying", async () => {
    g.factoryReason = "daily budget reached ($10.00 of $10.00)";
    const id = g.newSession({ objective: "Ship it" });
    const first = g.turn(id, user("Ship it"), {
      files: [{ path: "src/a.ts", additions: 1 }],
      usage: { inputTokens: 10, outputTokens: 10 },
    });
    await until(() => g.goal(id)?.state === "budget_spent");
    await wait(30);
    expect(g.sends()).toEqual([]);
    expect(g.utilityCalls).toEqual([]);
    expect(g.card(id, first)?.data.reason).toContain("daily budget");
  });

  it("refuses a may-train verifier on a blocking project before any round", async () => {
    const provider = g.providersList[0];
    if (!provider) throw new Error("no provider");
    g.providersList = [
      {
        ...provider,
        models: provider.models.map((m) => ({
          ...m,
          dataPolicy: {
            training: "may-train" as const,
            retention: "unknown" as const,
            source: null,
            checkedAt: null,
          },
        })),
      },
    ];
    const id = g.newSession({ objective: "Ship it" });
    const first = g.turn(id, user("Ship it"), {
      files: [{ path: "src/a.ts", additions: 1 }],
      usage: { inputTokens: 10, outputTokens: 10 },
    });
    await until(() => g.goal(id)?.state === "failed");
    await wait(30);
    expect(g.utilityCalls).toEqual([]);
    expect(g.sends()).toEqual([]);
    expect(g.card(id, first)?.data.reason).toContain("may train");
    expect(g.env.events.some((e) => e.type === "goal.failed")).toBe(true);
  });

  it("pauses on an open question and resumes after the person answers", async () => {
    g.verdicts.push(verdict(false, "still missing", "Do the next thing"));
    g.queuedTurns.push({ files: [{ path: "src/b.ts", additions: 2 }] });
    const id = g.newSession({ objective: "Ship it" });
    // A deferred question outlives its turn (an approval would be cancelled by the turn
    // ending, and a goal never answers its own approvals either way).
    g.turn(id, user("Ship it"), {
      files: [{ path: "src/a.ts", additions: 1 }],
      openQuestion: true,
      usage: { inputTokens: 10, outputTokens: 10 },
    });
    await until(() => g.goal(id)?.state === "paused");
    expect(g.goal(id)?.pausedReason).toBe("question");
    await wait(30);
    expect(g.sends()).toEqual([]);
    expect(g.utilityCalls).toEqual([]);

    g.closeQuestion(id);
    await g.sessions.send(id, { input: user("answered, continue"), whenBusy: "queue" }, "user");
    await until(() => g.utilityCalls.length >= 1 && g.sends().length >= 2);
    expect(g.sends()[0]?.text).toBe("answered, continue");
    expect(g.sends()[1]).toMatchObject({ from: "codeden", goalRound: 1 });
    expect(g.goal(id)?.pausedReason).toBeUndefined();
    expect(g.env.events.some((e) => e.type === "goal.verified")).toBe(true);
  });

  it("sets, pauses, resumes and stops a goal with PATCH, logging goal.set", async () => {
    const id = g.newSession();
    const set = await g.sessions.update(id, {
      goal: { objective: "Ship it", tokenBudget: 5000, maxRounds: 2 },
    });
    expect(set.goal).toMatchObject({
      objective: "Ship it",
      state: "active",
      round: 0,
      tokenBudget: 5000,
      maxRounds: 2,
    });
    expect(g.env.events.some((e) => e.type === "goal.set")).toBe(true);
    expect((await g.sessions.update(id, { goalState: "paused" })).goal?.state).toBe("paused");
    expect((await g.sessions.update(id, { goalState: "paused" })).goal?.pausedReason).toBe("user");
    const resumed = await g.sessions.update(id, { goalState: "active" });
    expect(resumed.goal).toMatchObject({ state: "active", round: 0, tokensSpent: 0 });
    expect((await g.sessions.update(id, { goalState: "stopped" })).goal?.state).toBe("stopped");
  });
});

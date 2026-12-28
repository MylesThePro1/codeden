import { describe, expect, it } from "vitest";
import {
  ModelPrice,
  RateLimitWindow,
  SessionUsage,
  UsageBudget,
  UsageEntry,
  UsageQuery,
  UsageSettings,
} from "../src";

const totals = {
  inputTokens: 10,
  outputTokens: 20,
  cacheReadTokens: 300,
  cacheWriteTokens: 40,
  reasoningTokens: 5,
  costUsd: 0.12,
  estimatedCostUsd: 0,
  notionalCostUsd: 0,
  unpricedTurns: 0,
  turns: 1,
  unreportedTurns: 0,
  estimatedTokenTurns: 0,
  sessions: 1,
  cacheHitRate: 0.86,
};

describe("usage contracts", () => {
  it("fills settings defaults", () => {
    expect(UsageSettings.parse({})).toEqual({
      prices: [],
      budgets: [],
      costsDisplayOnly: false,
      rateLimitWarnPercent: 85,
      timezone: null,
    });
    expect(
      UsageBudget.parse({ id: "b1", projectId: null, period: "daily", limitUsd: 5 }),
    ).toMatchObject({ warnAtPercent: 80, enabled: true });
    expect(
      UsageBudget.safeParse({ id: "b", projectId: null, period: "daily", limitUsd: 0 }).success,
    ).toBe(false);
  });

  it("round-trips ledger rows, prices, limits and session usage", () => {
    const entry = {
      sessionId: "s1",
      turnId: "t1",
      projectId: null,
      provider: "claude",
      model: "claude-sonnet-4-5",
      role: "agent",
      source: "user",
      automationId: null,
      inputTokens: 1,
      outputTokens: 2,
      cacheReadTokens: 3,
      cacheWriteTokens: 4,
      reasoningTokens: 0,
      reportedCostUsd: 0.01,
      costUsd: 0.01,
      costSource: "reported",
      // What the turn was for (#155 added it to the ledger with a `work` default); the parse
      // fills it in, so the fixture carries it to round-trip.
      kind: "work",
      ts: "2026-11-07T10:00:00.000Z",
    };
    // `kind` has a default for rows written before goal turns were ledgered separately.
    expect(UsageEntry.parse(entry)).toEqual({ ...entry, kind: "work" });
    expect(UsageEntry.parse({ ...entry, kind: "goal" }).kind).toBe("goal");
    const price = {
      provider: "codex",
      model: "gpt-5.2",
      inputPerMTok: 1.75,
      outputPerMTok: 14,
      cacheReadPerMTok: 0.175,
      cacheWritePerMTok: 0,
      asOf: "2026-11-07",
    };
    expect(ModelPrice.parse(price)).toEqual(price);
    const window = {
      provider: "claude",
      windowId: "5h",
      label: "5-hour",
      status: "warning",
      usedPercent: 91,
      usedPercentAt: "2026-11-07T09:30:00.000Z",
      resetsAt: "2026-11-07T12:00:00.000Z",
      observedAt: "2026-11-07T10:00:00.000Z",
      stale: false,
    };
    expect(RateLimitWindow.parse(window)).toEqual(window);
    // An estimate computed by CodeDen from its own records (e.g. OpenCode Go).
    const estimated = { ...window, provider: "opencode-go", estimated: true };
    expect(RateLimitWindow.parse(estimated)).toEqual(estimated);
    // A status-only reading: no percentage, so no time for one.
    const statusOnly = { ...window, status: "ok", usedPercent: null, usedPercentAt: null };
    expect(RateLimitWindow.parse(statusOnly)).toEqual(statusOnly);
    const subagent = {
      itemId: "toolu_1",
      costUsd: 0.0421,
      costSource: "estimated",
      models: [
        {
          model: "claude-haiku-5-5",
          label: "Haiku 5.5",
          inputTokens: 12,
          outputTokens: 900,
          cacheReadTokens: 410_000,
          cacheWriteTokens: 38_000,
          reasoningTokens: 0,
          costUsd: 0.0421,
          costSource: "estimated",
        },
      ],
    };
    const session = {
      sessionId: "s1",
      totals,
      billing: "subscription",
      turns: [],
      subagents: [subagent],
    };
    expect(SessionUsage.parse(session)).toEqual(session);
    // A response from before subagent costs reads as having none.
    const { subagents: _none, ...older } = session;
    expect(SessionUsage.parse(older).subagents).toEqual([]);
  });

  it("validates report queries", () => {
    expect(UsageQuery.safeParse({ from: "2026-11-01", to: "2026-11-07" }).success).toBe(true);
    expect(UsageQuery.safeParse({ from: "yesterday", to: "2026-11-07" }).success).toBe(false);
  });
});

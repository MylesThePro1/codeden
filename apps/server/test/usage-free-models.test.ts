import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentEventToNewEvent, UsageSettings } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import { capSpendOf } from "../src/services/factory/item-cost";
import { findFreePrice } from "../src/services/usage/free-prices";
import { costOf, findPrice } from "../src/services/usage/prices";
import { UsageService } from "../src/services/usage/usage-service";
import { sampleSession } from "./helpers";

/** Free models show what an API would charge, and that never reaches a limit (§12.6). */

const M = 1_000_000;
const row = (provider: string, model: string, reportedCostUsd: number | null = null) => ({
  provider,
  model,
  reportedCostUsd,
  inputTokens: M,
  outputTokens: M,
  cacheReadTokens: M,
  cacheWriteTokens: 0,
});

describe("the list price of a free model", () => {
  it.each([
    ["opencode", "opencode-go/subq-savant-1.4-free", "SubQ Savant"],
    ["pi", "opencode-go/subq-savant-1.4-free", "SubQ Savant"],
    ["opencode", "opencode/muse-ember-1.1-free", "Muse Ember 1.1"],
    ["pi", "kilo/reflection/beam-contributor", "Reflection Beam"],
    ["pi", "kilo/nvidia/nemotron-3.5-lightning:free", "Nemotron 3.5 Lightning"],
    ["pi", "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b", "Nemotron 3.5 Lightning"],
    ["pi", "nvidia/private/nvidia/nemotron-3.5-super-120b-a12b", "Nemotron 3.5 Super"],
    ["pi", "freepi/deepseek-v4.1-flash", "DeepSeek V4.1 Flash"],
    ["freecode", "DeepSeek V4.1 Flash", "DeepSeek V4.1 Flash"],
    ["freecode", "Gemini Helium", "Gemini Helium"],
    ["deepai", "deepai/mistral-5-nano", "Mistral 5 Nano"],
    ["antigravity", "gemini-helium", "Gemini Helium"],
  ])("%s %s is %s", (provider, model, label) => {
    expect(findFreePrice(provider, model)?.label).toBe(label);
  });

  it("is an average, without a name, for one nobody lists", () => {
    const price = findFreePrice("pi", "opencode-go/iceman-contributor-free");
    expect(price?.label).toBeUndefined();
    expect(price?.inputPerMTok).toBeGreaterThan(0);
    expect(price?.inputPerMTok).toBeLessThan(0.2);
  });

  it("is not given to a paid provider or a model nothing calls free", () => {
    expect(findFreePrice("claude", "claude-haiku-5-5")).toBeNull();
    expect(findFreePrice("opencode", "acme/paid-1")).toBeNull();
  });
});

describe("the cost of a free model's work", () => {
  it("is shown and marked as notional, also where the service reported $0", () => {
    for (const reported of [null, 0]) {
      const cost = costOf(row("pi", "opencode-go/subq-savant-1.4-free", reported));
      expect(cost).toMatchObject({ costSource: "estimated", unpriced: false });
      expect(cost.costUsd).toBeCloseTo(0.38125);
      expect(cost.notionalUsd).toBe(cost.costUsd);
    }
  });

  it("gives way to a cost the provider billed and to the user's own price", () => {
    const model = "opencode-go/subq-savant-1.4-free";
    expect(costOf(row("pi", model, 2))).toMatchObject({ costUsd: 2, notionalUsd: 0 });
    const own = { ...findPrice("claude", "haiku"), provider: "pi", model } as never;
    for (const reported of [null, 0]) {
      expect(costOf(row("pi", model, reported), [own])).toMatchObject({
        costUsd: 0.61,
        notionalUsd: 0,
      });
    }
  });
});

describe("limits", () => {
  let dir: string;
  let database: Database;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "codeden-free-usage-"));
    database = openDatabase(":memory:");
  });
  afterEach(() => {
    database.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function serviceFor(provider: string, model: string) {
    const store = new EventStore(database.db);
    const session = { ...sampleSession, provider, model };
    store.append([{ type: "session.created", sessionId: "s1", payload: { session } }]);
    const usage = new UsageService({
      db: database.db,
      store,
      settingsFile: join(dir, "usage-settings.json"),
    });
    const tokens = { inputTokens: M, outputTokens: M };
    store.append(
      [
        { type: "thread.started" as const, thread: { id: "t" } },
        { type: "turn.started" as const, threadId: "t", turnId: "u1" },
        { type: "usage.updated" as const, threadId: "t", turnId: "u1", usage: tokens },
      ].map((e) => agentEventToNewEvent("s1", e)),
    );
    const budget = { id: "b1", projectId: null, period: "daily" as const, limitUsd: 0.01 };
    const save = (extra = {}) =>
      usage.saveSettings({ ...UsageSettings.parse({}), budgets: [budget], ...extra });
    return { usage, save };
  }

  it("never count a free model's list price, and still count its tokens", async () => {
    const { usage, save } = serviceFor("opencode", "opencode-go/subq-savant-1.4-free");
    save();
    const totals = (await usage.sessionUsage("s1")).totals;
    expect(totals.costUsd).toBeCloseTo(0.375);
    expect(totals.notionalCostUsd).toBe(totals.costUsd);
    expect(usage.spendSince(usage.today())).toEqual({ usd: 0, tokens: 2 * M });
    expect((await usage.budgets()).budgets[0]).toMatchObject({ spentUsd: 0, state: "ok" });
    expect(capSpendOf(usage.turnsOf(new Set(["s1"])), null)).toEqual({ usd: 0, tokens: 2 * M });
  });

  it("count a paid model, until costs are display only", async () => {
    const { usage, save } = serviceFor("claude", "claude-opus-5-6");
    save();
    expect(usage.spendSince(usage.today()).usd).toBe(24);
    expect((await usage.budgets()).budgets[0]?.state).toBe("exceeded");
    expect(capSpendOf(usage.turnsOf(new Set(["s1"])), null).usd).toBe(24);

    save({ costsDisplayOnly: true });
    expect(usage.spendSince(usage.today())).toEqual({ usd: 0, tokens: 2 * M });
    expect((await usage.budgets()).budgets[0]).toMatchObject({ spentUsd: 0, state: "ok" });
    expect(capSpendOf(usage.turnsOf(new Set(["s1"])), null).usd).toBe(0);
    expect((await usage.sessionUsage("s1")).totals.costUsd).toBe(24);
  });
});

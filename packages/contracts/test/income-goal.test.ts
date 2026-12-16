import { describe, expect, it } from "vitest";
import {
  INCOME_STALE_MS,
  IncomeGoal,
  IncomeGoalProgress,
  incomeGoalProgress,
  SetIncomeGoalRequest,
  UpdateIncomeFigureRequest,
} from "../src/income-goal";

const DAY = 86_400_000;
const t0 = Date.parse("2026-12-01T09:00:00.000Z");

/** A scripted source: the owner pastes a value at `at`; `now` judges it. No live calls. */
const scripted = (over: Partial<ReturnType<typeof IncomeGoal.parse>> = {}) =>
  IncomeGoal.parse({
    goalAmount: 5000,
    period: "monthly",
    currency: "USD",
    currentAmount: 1250,
    sourceLabel: "Payout account",
    updatedAt: new Date(t0).toISOString(),
    ...over,
  });

describe("income goal progress math", () => {
  it("reads unset while no goal is set, whatever figure is stored", () => {
    const unset = incomeGoalProgress(IncomeGoal.parse({}), t0);
    expect(unset).toMatchObject({ state: "unset", currentAmount: null, reached: false });
    expect(IncomeGoalProgress.parse(unset)).toEqual(unset);

    const stray = incomeGoalProgress(scripted({ goalAmount: null }), t0);
    expect(stray.state).toBe("unset");
    expect(stray.currentAmount).toBeNull();
  });

  it("reads unknown (missing) with no figure pasted, never zero or on-goal", () => {
    const p = incomeGoalProgress(scripted({ currentAmount: null, updatedAt: null }), t0 + DAY);
    expect(p).toMatchObject({
      state: "unknown",
      unknownReason: "missing",
      currentAmount: null,
      remainingAmount: null,
      percentComplete: null,
      reached: false,
    });
    expect(IncomeGoalProgress.parse(p)).toEqual(p);
  });

  it("reads a fresh figure as known: percent, remaining gap, source and freshness", () => {
    const p = incomeGoalProgress(scripted(), t0 + DAY);
    expect(p).toMatchObject({
      state: "known",
      unknownReason: null,
      currentAmount: 1250,
      remainingAmount: 3750,
      percentComplete: 25,
      reached: false,
      sourceLabel: "Payout account",
      freshUntil: new Date(t0 + INCOME_STALE_MS.monthly).toISOString(),
    });
  });

  it("keeps a pasted zero distinct from missing: known at 0%, whole goal remaining", () => {
    const p = incomeGoalProgress(scripted({ currentAmount: 0 }), t0);
    expect(p).toMatchObject({
      state: "known",
      currentAmount: 0,
      remainingAmount: 5000,
      percentComplete: 0,
      reached: false,
    });
  });

  it("reads reached at and over the goal, with no remaining gap", () => {
    const at = incomeGoalProgress(scripted({ currentAmount: 5000 }), t0);
    expect(at).toMatchObject({ reached: true, remainingAmount: 0, percentComplete: 100 });
    const over = incomeGoalProgress(scripted({ currentAmount: 6500 }), t0);
    expect(over).toMatchObject({ reached: true, remainingAmount: 0, percentComplete: 130 });
  });

  it("goes stale after one period: fresh at the boundary, unknown just past it", () => {
    const boundary = t0 + INCOME_STALE_MS.monthly;
    expect(incomeGoalProgress(scripted(), boundary).state).toBe("known");

    const stale = incomeGoalProgress(scripted(), boundary + 1);
    expect(stale).toMatchObject({
      state: "unknown",
      unknownReason: "stale",
      currentAmount: null,
      remainingAmount: null,
      percentComplete: null,
      reached: false,
      // The source and when it was pasted are still named, so the owner knows to refresh.
      sourceLabel: "Payout account",
      updatedAt: new Date(t0).toISOString(),
      freshUntil: null,
    });
  });

  it("stales each period on its own clock (weekly goes stale in a month, yearly does not)", () => {
    const month = t0 + 30 * DAY;
    expect(incomeGoalProgress(scripted({ period: "weekly" }), month).unknownReason).toBe("stale");
    expect(incomeGoalProgress(scripted({ period: "yearly" }), month).state).toBe("known");
    expect(incomeGoalProgress(scripted({ period: "yearly" }), t0 + 367 * DAY).state).toBe(
      "unknown",
    );
  });

  it("treats a figure stamped in the future as fresh, not stale", () => {
    expect(incomeGoalProgress(scripted(), t0 - DAY).state).toBe("known");
  });
});

describe("income goal requests", () => {
  it("round-trips the goal and figure requests", () => {
    expect(
      SetIncomeGoalRequest.parse({ goalAmount: 5000, period: "monthly", currency: "USD" }),
    ).toEqual({ goalAmount: 5000, period: "monthly", currency: "USD" });
    expect(
      UpdateIncomeFigureRequest.parse({ currentAmount: 1250, sourceLabel: "Payout account" }),
    ).toEqual({ currentAmount: 1250, sourceLabel: "Payout account" });
    expect(UpdateIncomeFigureRequest.parse({ currentAmount: null })).toEqual({
      currentAmount: null,
    });
  });

  it("rejects a non-positive goal and a negative figure", () => {
    const goal = { goalAmount: 5000, period: "monthly", currency: "USD" };
    expect(() => SetIncomeGoalRequest.parse({ ...goal, goalAmount: 0 })).toThrow();
    expect(() => SetIncomeGoalRequest.parse({ ...goal, goalAmount: -1 })).toThrow();
    expect(() => UpdateIncomeFigureRequest.parse({ currentAmount: -5 })).toThrow();
  });

  it("carries no secret: an apiKey smuggled into the figure request is dropped", () => {
    const sentinel = "sk-test-sentinel-secret-value";
    const parsed = UpdateIncomeFigureRequest.parse({
      currentAmount: 1250,
      sourceLabel: "Manual entry",
      apiKey: sentinel,
      secret: sentinel,
    });
    expect(parsed).toEqual({ currentAmount: 1250, sourceLabel: "Manual entry" });
    expect(JSON.stringify(parsed)).not.toContain(sentinel);
  });
});

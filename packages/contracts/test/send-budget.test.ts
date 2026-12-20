import { describe, expect, it } from "vitest";
import {
  adaptiveSessionSendBudgetMs,
  SESSION_SEND_CAP_MS,
  SESSION_SEND_FLOOR_MS,
  sendTimeoutDetail,
} from "../src/send-budget";

/**
 * A send's deadline covers its own step, not the wait before it (#280): the wait and the send
 * are sized separately from their measured latency, each from a floor well past the old fixed
 * 30 s, growing with load and stopping at the runner watchdog's threshold.
 */
describe("session send budgets", () => {
  it("never uses the old fixed 30 s: the floor covers a checkpoint and the provider", () => {
    expect(adaptiveSessionSendBudgetMs()).toBe(SESSION_SEND_FLOOR_MS);
    expect(SESSION_SEND_FLOOR_MS).toBeGreaterThan(30_000);
  });

  it("grows with measured latency and with sends in flight, and is capped", () => {
    const base = adaptiveSessionSendBudgetMs({ cores: 6 });
    expect(adaptiveSessionSendBudgetMs({ cores: 6, measuredP95Ms: 60_000 })).toBeGreaterThan(base);
    expect(adaptiveSessionSendBudgetMs({ cores: 6, activeSends: 8 })).toBeGreaterThan(base);
    expect(adaptiveSessionSendBudgetMs({ cores: 6, measuredP95Ms: 10_000_000 })).toBe(
      SESSION_SEND_CAP_MS,
    );
  });

  it("gives a smaller machine more room, never below the floor", () => {
    expect(adaptiveSessionSendBudgetMs({ cores: 2 })).toBeGreaterThan(
      adaptiveSessionSendBudgetMs({ cores: 8 }),
    );
    expect(adaptiveSessionSendBudgetMs({ cores: 2 })).toBeGreaterThanOrEqual(SESSION_SEND_FLOOR_MS);
  });

  it("names step, elapsed and budget in a send timeout, and the wait when known", () => {
    const detail = sendTimeoutDetail({
      step: "send",
      elapsedMs: 121_000,
      budgetMs: 120_000,
      waitedMs: 17_000,
    });
    expect(detail).toContain("step=send");
    expect(detail).toContain("elapsed=121000ms");
    expect(detail).toContain("budget=120000ms");
    expect(detail).toContain("waited=17000ms");
    expect(sendTimeoutDetail({ step: "waiting", elapsedMs: 1, budgetMs: 2 })).not.toContain(
      "waited=",
    );
  });
});

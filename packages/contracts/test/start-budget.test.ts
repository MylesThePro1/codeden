import { describe, expect, it } from "vitest";
import { RunnerCommand } from "../src/runner/commands";
import { adaptiveStartBudgetMs, StartLatencyWindow, startTimeoutDetail } from "../src/start-budget";

/**
 * Adaptive start budgets (#114): a budget grows with measured start latency, with the starts
 * active or waiting ahead of it, and on machines with fewer cores — and never exceeds its cap
 * or drops below its floor. Timeout detail names the step, elapsed, budget and attempt.
 */
describe("adaptive start budgets", () => {
  it("grows with measured p95 latency and is capped", () => {
    const base = { floorMs: 20_000, capMs: 120_000, cores: 6 };
    expect(adaptiveStartBudgetMs(base)).toBe(20_000);
    expect(adaptiveStartBudgetMs({ ...base, measuredP95Ms: 10_000 })).toBe(30_000);
    expect(adaptiveStartBudgetMs({ ...base, measuredP95Ms: 1_000_000 })).toBe(120_000);
  });

  it("grows with active and waiting starts ahead of it", () => {
    const base = { floorMs: 20_000, capMs: 600_000, cores: 6, measuredP95Ms: 10_000 };
    const idle = adaptiveStartBudgetMs(base);
    expect(adaptiveStartBudgetMs({ ...base, activeStarts: 4 })).toBeGreaterThan(idle);
    expect(adaptiveStartBudgetMs({ ...base, waitingStarts: 10 })).toBeGreaterThan(idle);
    expect(adaptiveStartBudgetMs({ ...base, activeStarts: 4, waitingStarts: 10 })).toBeGreaterThan(
      adaptiveStartBudgetMs({ ...base, waitingStarts: 10 }),
    );
  });

  it("gives a smaller machine a larger budget, never below the floor", () => {
    const base = { floorMs: 20_000, capMs: 600_000 };
    expect(adaptiveStartBudgetMs({ ...base, cores: 2 })).toBeGreaterThan(
      adaptiveStartBudgetMs({ ...base, cores: 8 }),
    );
    expect(adaptiveStartBudgetMs({ ...base, cores: 2 })).toBeGreaterThanOrEqual(20_000);
  });

  it("tracks the p95 of recent start latencies", () => {
    const window = new StartLatencyWindow(4);
    expect(window.p95()).toBeUndefined();
    for (const ms of [100, 200, 300, 10_000]) window.push(ms);
    expect(window.p95()).toBe(10_000);
    for (let i = 0; i < 4; i++) window.push(50);
    expect(window.count).toBe(4);
    expect(window.p95()).toBe(50);
  });

  it("names step, elapsed, budget and attempt in timeout detail", () => {
    const detail = startTimeoutDetail({
      step: "opening",
      elapsedMs: 1500,
      budgetMs: 2000,
      attempt: 1,
    });
    expect(detail).toContain("step=opening");
    expect(detail).toContain("elapsed=1500ms");
    expect(detail).toContain("budget=2000ms");
    expect(detail).toContain("attempt=1");
  });

  it("carries an optional budget on session.start and round-trips it", () => {
    const cmd = RunnerCommand.parse({
      name: "session.start",
      sessionId: "s1",
      providerId: "fake",
      options: {
        sessionId: "s1",
        role: "agent",
        cwd: "/tmp/x",
        autonomy: "auto",
        mcpServers: [],
        additionalDirectories: [],
        planMode: false,
      },
      timeoutMs: 300_000,
    });
    expect(cmd.name === "session.start" ? cmd.timeoutMs : undefined).toBe(300_000);
  });
});

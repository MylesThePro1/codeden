import { describe, expect, it } from "vitest";
import { rateLimitAlerts } from "../src/services/usage/alerts";

const base = {
  provider: "opencode-go",
  windowId: "weekly",
  status: "ok" as const,
  usedPercent: 82,
  usedPercentAt: "2026-12-29T10:00:00.000Z",
  resetsAt: "2026-12-29T15:00:00.000Z",
  observedAt: "2026-12-29T10:00:00.000Z",
  label: "Weekly",
  stale: false,
};

describe("rateLimitAlerts", () => {
  it("keeps one alert id when the reset time drifts across an hour boundary", () => {
    const before = rateLimitAlerts([{ ...base, resetsAt: "2026-12-29T14:59:45.000Z" }], 80);
    const after = rateLimitAlerts([{ ...base, resetsAt: "2026-12-29T15:00:10.000Z" }], 80);
    const later = rateLimitAlerts([{ ...base, resetsAt: "2026-12-29T15:00:25.000Z" }], 80);
    expect(before[0]?.id).toBe(after[0]?.id);
    expect(after[0]?.id).toBe(later[0]?.id);
  });

  it("uses a different id for the next window", () => {
    const now = rateLimitAlerts([{ ...base, resetsAt: "2026-12-29T15:00:10.000Z" }], 80);
    const next = rateLimitAlerts([{ ...base, resetsAt: "2026-12-29T20:00:10.000Z" }], 80);
    expect(now[0]?.id).not.toBe(next[0]?.id);
  });

  it("uses a different id when the window becomes limited", () => {
    const warning = rateLimitAlerts(
      [{ ...base, status: "ok", usedPercent: 82, resetsAt: "2026-12-29T15:00:10.000Z" }],
      80,
    );
    const limited = rateLimitAlerts(
      [{ ...base, status: "limited", usedPercent: 100, resetsAt: "2026-12-29T15:00:10.000Z" }],
      80,
    );
    expect(warning[0]?.id).not.toBe(limited[0]?.id);
  });
});

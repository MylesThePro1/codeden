import { describe, expect, it } from "vitest";
import { DiagnosticsReport } from "../src";

const report = {
  generatedAt: "2026-12-16T10:00:00.000Z",
  sessionsByProvider: [
    { provider: "claude", sessions: 2 },
    { provider: "codex", sessions: 1 },
  ],
  toolLatency: {
    sampledCalls: 3,
    totalCalls: 4,
    coverage: 0.75,
    p50Ms: 200,
    p90Ms: 300,
    p95Ms: 300,
  },
};

describe("diagnostics report", () => {
  it("round-trips counts and latency with its coverage", () => {
    const first = DiagnosticsReport.parse(report);
    expect(DiagnosticsReport.parse(JSON.parse(JSON.stringify(first)))).toEqual(first);
  });

  it("rejects a negative count and a coverage above one", () => {
    expect(
      DiagnosticsReport.safeParse({
        ...report,
        sessionsByProvider: [{ provider: "claude", sessions: -1 }],
      }).success,
    ).toBe(false);
    expect(
      DiagnosticsReport.safeParse({
        ...report,
        toolLatency: { ...report.toolLatency, coverage: 1.5 },
      }).success,
    ).toBe(false);
  });
});

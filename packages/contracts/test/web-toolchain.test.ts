import { describe, expect, it } from "vitest";
import { WebToolchainReport, WebToolchainResponse } from "../src";

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: unknown): T =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

const stage = (id: string, state: string, command: string | null) => ({
  id,
  state,
  command,
  runner: null,
  evidence: [] as string[],
});

const report = {
  projectId: "p1",
  projectName: "shop",
  dir: "/work/shop",
  state: "ready",
  framework: { id: "next", evidence: ["package.json (next)", "next.config.ts"] },
  packageManager: "pnpm",
  stages: [
    stage("dev", "configured", "pnpm run dev"),
    stage("build", "configured", "pnpm run build"),
    stage("test", "inferred", "pnpm exec vitest"),
    stage("lint", "missing", null),
    stage("typecheck", "inferred", "pnpm exec tsc --noEmit"),
    stage("e2e", "configured", "pnpm run e2e"),
    stage("accessibility", "configured", "pnpm run e2e"),
  ],
  deployTargets: ["vercel"],
  reasons: [{ code: "test-missing" as const, detail: "nothing names the test stage" }],
  checkedAt: 1_000,
  cached: false,
};

describe("web toolchain contracts", () => {
  it("round-trips a report and its response", () => {
    expect(roundTrip(WebToolchainReport, report)).toEqual(report);
    expect(roundTrip(WebToolchainResponse, { reports: [report] }).reports).toHaveLength(1);
  });

  it("rejects unknown states, frameworks and reason codes", () => {
    expect(WebToolchainReport.safeParse({ ...report, state: "great" }).success).toBe(false);
    expect(
      WebToolchainReport.safeParse({ ...report, framework: { id: "jquery", evidence: [] } })
        .success,
    ).toBe(false);
    expect(
      WebToolchainReport.safeParse({
        ...report,
        reasons: [{ code: "made-up", detail: "x" }],
      }).success,
    ).toBe(false);
    expect(
      WebToolchainReport.safeParse({
        ...report,
        stages: [{ ...stage("dev", "configured", "pnpm dev"), state: "guessed" }],
      }).success,
    ).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { isDtcgTokens, WebToolchainReport, WebToolchainResponse } from "../src";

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
  designToCode: {
    tool: "figma" as const,
    state: "not-configured" as const,
    reason: "mcp-config-missing" as const,
    evidence: [".mcp.json (not found)"],
    codeConnect: false,
  },
  designTokens: {
    state: "authored" as const,
    files: ["tokens/base.json"],
    styleDictionary: false,
    evidence: ["tokens/base.json (DTCG)"],
  },
  libraries: [
    { category: "charts" as const, name: "recharts", evidence: ["package.json (recharts)"] },
  ],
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

  it("recognises DTCG token trees", () => {
    expect(isDtcgTokens({ color: { brand: { $value: "#fff", $type: "color" } } })).toBe(true);
    expect(isDtcgTokens({ color: { $type: "color", brand: { $value: "#fff" } } })).toBe(true);
    expect(isDtcgTokens({ $value: "4px" })).toBe(true);
    expect(isDtcgTokens({ color: "#fff" })).toBe(false);
    expect(isDtcgTokens({ $schema: "https://json.schemastore.org/package.json" })).toBe(false);
    expect(isDtcgTokens("$value")).toBe(false);
    expect(isDtcgTokens([])).toBe(false);
  });
});

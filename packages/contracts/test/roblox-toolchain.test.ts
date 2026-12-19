import { describe, expect, it } from "vitest";
import { ROBLOX_PROJECT_MARKERS, RobloxToolchainReport, robloxToolchainState } from "../src";

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: unknown): T =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

const report = {
  cwd: "C:/projects/game",
  state: "rojo-luau-ready" as const,
  projectFiles: ["default.project.json", "src/shared/main.luau"],
  tools: [
    { id: "rojo" as const, label: "Rojo", path: "C:/tools/rojo.exe", version: "7.5.1" },
    { id: "luau" as const, label: "Luau CLI", path: "C:/tools/luau.exe", version: null },
  ],
  studio: { found: false, mcpLauncher: null },
  notes: ["Rojo found"],
  checkedAt: 1_767_000_000_000,
  cached: false,
};

describe("Roblox toolchain contracts", () => {
  it("round-trips a report and rejects an unknown state or tool", () => {
    expect(roundTrip(RobloxToolchainReport, report)).toEqual(report);
    expect(RobloxToolchainReport.safeParse({ ...report, state: "studio-ready" }).success).toBe(
      false,
    );
    expect(
      RobloxToolchainReport.safeParse({
        ...report,
        tools: [{ ...report.tools[0], id: "rbxmk" }],
      }).success,
    ).toBe(false);
  });

  it("names the state from tools first, then project files", () => {
    expect(robloxToolchainState({ hasRojo: true, hasLuau: true, hasProjectFiles: true })).toBe(
      "rojo-luau-ready",
    );
    expect(robloxToolchainState({ hasRojo: true, hasLuau: false, hasProjectFiles: true })).toBe(
      "rojo-only",
    );
    expect(robloxToolchainState({ hasRojo: false, hasLuau: true, hasProjectFiles: false })).toBe(
      "luau-only",
    );
    expect(robloxToolchainState({ hasRojo: false, hasLuau: false, hasProjectFiles: true })).toBe(
      "project-only",
    );
    expect(robloxToolchainState({ hasRojo: false, hasLuau: false, hasProjectFiles: false })).toBe(
      "nothing-detected",
    );
  });

  it("lists the documented project markers", () => {
    expect(ROBLOX_PROJECT_MARKERS).toContain("default.project.json");
    expect(new Set(ROBLOX_PROJECT_MARKERS).size).toBe(ROBLOX_PROJECT_MARKERS.length);
  });
});

import { describe, expect, it } from "vitest";
import {
  BuildCacheEnv,
  checksOf,
  hookMatches,
  PROJECT_CONFIG_FORMAT,
  parseProjectConfig,
} from "../src";

const parse = (value: unknown) => parseProjectConfig(JSON.stringify(value));

describe("BuildCacheEnv", () => {
  it("keeps the shared Go cache flag over a JSON round trip", () => {
    const env = BuildCacheEnv.parse({ projectId: "p1", go: true });
    expect(JSON.parse(JSON.stringify(env))).toEqual({ projectId: "p1", go: true });
  });

  it("rejects a Go cache flag that is not a boolean", () => {
    expect(BuildCacheEnv.safeParse({ projectId: "p1", go: "yes" }).success).toBe(false);
  });
});

describe("parseProjectConfig", () => {
  it("reads a valid file without problems", () => {
    const { config, problems } = parse({
      setup: ["pnpm install"],
      devServer: { command: "pnpm dev", port: 5173 },
      defaultProvider: "codex",
      checks: ["pnpm typecheck", { command: "pnpm test", timeoutSec: 900 }],
      repoMap: true,
    });
    expect(problems).toEqual([]);
    expect(config?.repoMap).toBe(true);
    expect(config?.repoMapMode).toBe("outline");
    expect(parse({ repoMap: true, repoMapMode: "ranked" }).config?.repoMapMode).toBe("ranked");
    expect(parse({ repoMapMode: "invalid" }).config).toBeNull();
    expect(parse({}).config?.repoMap).toBe(false);
    expect(parse({}).config?.repoMapMode).toBe("outline");
    expect(parse({}).config?.doneGate).toBe(true);
    expect(parse({ doneGate: false }).config?.doneGate).toBe(false);
    expect(checksOf(config)).toEqual([
      { command: "pnpm typecheck" },
      { command: "pnpm test", timeoutSec: 900 },
    ]);
  });

  it("reports an unknown key with the key it most likely meant, and keeps the rest", () => {
    const { config, problems } = parse({ setup: ["pnpm install"], check: "pnpm test" });
    expect(problems).toEqual(["check: unknown key, ignored; did you mean `checks`?"]);
    expect(config?.setup).toEqual(["pnpm install"]);
    expect(parse({ colour: 1 }).problems).toEqual(["colour: unknown key, ignored"]);
  });

  it("reports a wrong type and gives no config", () => {
    const { config, problems } = parse({ checks: "x" });
    expect(config).toBeNull();
    expect(problems[0]).toMatch(/^checks: .*expected array/);
    expect(problems.at(-1)).toMatch(/whole file is ignored/);
    expect(parseProjectConfig("{ checks: [] }").problems[0]).toMatch(/^not valid JSON/);
    expect(parse({ doneGate: "no" }).problems[0]).toMatch(/^doneGate: .*expected boolean/);
  });

  it("reads hooks, and refuses a malformed one", () => {
    const { config } = parse({
      hooks: [
        { event: "post_tool", command: "pnpm lint", matcher: "Edit" },
        { event: "turn_end", command: "echo done", timeoutSec: 30 },
      ],
    });
    expect(config?.hooks).toEqual([
      { event: "post_tool", command: "pnpm lint", matcher: "Edit" },
      { event: "turn_end", command: "echo done", timeoutSec: 30 },
    ]);
    // An unknown event, a bad timeout or an unknown key invalidates the whole file, as checks do.
    expect(parse({ hooks: [{ event: "on_save", command: "x" }] }).config).toBeNull();
    expect(
      parse({ hooks: [{ event: "turn_end", command: "x", timeoutSec: 0 }] }).config,
    ).toBeNull();
    expect(parse({ hooks: [{ event: "turn_end", command: "x", shell: true }] }).config).toBeNull();
  });

  it("matches post_tool hooks by tool name", () => {
    const hook = { event: "post_tool" as const, command: "x" };
    expect(hookMatches(hook, "Bash")).toBe(true);
    expect(hookMatches({ ...hook, matcher: "Edit" }, "edit")).toBe(true);
    expect(hookMatches({ ...hook, matcher: "Edit" }, "Bash")).toBe(false);
  });

  it("reads the shared build cache opt-ins, off by default", () => {
    const { config } = parse({
      sharedCargoTarget: true,
      gradleBuildCache: true,
      sccache: true,
      sharedTurbo: true,
      sharedUvCache: true,
      sharedGoCache: true,
    });
    expect(config).toMatchObject({
      sharedCargoTarget: true,
      gradleBuildCache: true,
      sccache: true,
      sharedTurbo: true,
      sharedUvCache: true,
      sharedGoCache: true,
    });
    expect(parse({}).config).toMatchObject({
      sharedCargoTarget: false,
      gradleBuildCache: false,
      sccache: false,
      sharedTurbo: false,
      sharedUvCache: false,
      sharedGoCache: false,
    });
  });

  it("describes every key of the format", () => {
    for (const key of [
      "setup",
      "devServer",
      "defaultProvider",
      "checks",
      "maxConcurrentBuilds",
      "sharedCargoTarget",
      "gradleBuildCache",
      "sccache",
      "sharedTurbo",
      "sharedUvCache",
      "sharedGoCache",
      "hooks",
      "repoMap",
      "doneGate",
    ]) {
      expect(PROJECT_CONFIG_FORMAT).toContain(`\`${key}\``);
    }
  });
});

describe("BuildCacheEnv", () => {
  it("keeps the shared Turbo flag over a JSON round trip", () => {
    const env = BuildCacheEnv.parse({ projectId: "p1", turbo: true });
    expect(JSON.parse(JSON.stringify(env))).toEqual({ projectId: "p1", turbo: true });
  });

  it("rejects a Turbo flag that is not a boolean", () => {
    expect(BuildCacheEnv.safeParse({ projectId: "p1", turbo: "yes" }).success).toBe(false);
  });
});

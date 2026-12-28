import { describe, expect, it } from "vitest";
import {
  CHECK_RUN_NOTICE,
  CheckRunData,
  checkLabel,
  checksOf,
  checkTimeoutMs,
  Item,
  isMinecraftCheck,
  MinecraftSmokeConfig,
  ProjectChecksResponse,
  ProjectConfigFile,
  RunnerCommand,
  RunnerCommandResults,
  Session,
  StartSessionRequest,
  UpdateSessionRequest,
  UserInput,
} from "../src";
import { sampleSession } from "./fixtures";

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: unknown): T =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

describe("project checks contracts", () => {
  it("reads checks from .codeden/project.json as strings or definitions", () => {
    const config = roundTrip(ProjectConfigFile, {
      checks: ["pnpm typecheck", { command: "pnpm test", timeoutSec: 900 }],
    });
    expect(checksOf(config)).toEqual([
      { command: "pnpm typecheck" },
      { command: "pnpm test", timeoutSec: 900 },
    ]);
    expect(ProjectConfigFile.parse({}).checks).toEqual([]);
    expect(checksOf(null)).toEqual([]);
    expect(checkTimeoutMs({ command: "x" })).toBe(600_000);
    expect(checkTimeoutMs({ command: "x", timeoutSec: 5 })).toBe(5_000);
    expect(ProjectConfigFile.safeParse({ checks: "pnpm test" }).success).toBe(false);
    expect(ProjectConfigFile.safeParse({ checks: [""] }).success).toBe(false);
    expect(ProjectConfigFile.safeParse({ checks: [{ command: "x", timeoutSec: 0 }] }).success).toBe(
      false,
    );
    expect(ProjectConfigFile.safeParse({ checks: Array(21).fill("x") }).success).toBe(false);
    expect(ProjectConfigFile.parse({}).maxConcurrentBuilds).toBe(1);
    expect(roundTrip(ProjectConfigFile, { maxConcurrentBuilds: 3 }).maxConcurrentBuilds).toBe(3);
    for (const bad of [0, 21, 1.5]) {
      expect(ProjectConfigFile.safeParse({ maxConcurrentBuilds: bad }).success).toBe(false);
    }
  });

  it("reads a project's cleanup declaration, defaulting to nothing", () => {
    expect(ProjectConfigFile.parse({}).cleanup).toEqual({ teardown: [], disposable: [] });
    const config = roundTrip(ProjectConfigFile, {
      cleanup: { teardown: ["docker compose down"], disposable: [".venv/**", "**/__pycache__/**"] },
    });
    expect(config.cleanup).toEqual({
      teardown: ["docker compose down"],
      disposable: [".venv/**", "**/__pycache__/**"],
    });
    // Strict: a typo is a config error, not silently ignored.
    expect(
      ProjectConfigFile.safeParse({ cleanup: { teardown: ["x"], disposable: [], extra: 1 } })
        .success,
    ).toBe(false);
    expect(ProjectConfigFile.safeParse({ cleanup: { teardown: [""] } }).success).toBe(false);
    // Globs stay inside the worktree.
    for (const outside of ["../x", "/etc/**", "C:/Windows/**"]) {
      expect(
        ProjectConfigFile.safeParse({ cleanup: { disposable: [outside] } }).success,
        outside,
      ).toBe(false);
    }
    expect(
      ProjectConfigFile.safeParse({ cleanup: { teardown: Array(11).fill("x") } }).success,
    ).toBe(false);
  });

  it("reads a Minecraft smoke check from .codeden/project.json with its defaults (#104)", () => {
    const config = roundTrip(ProjectConfigFile, {
      checks: [
        "pnpm test",
        {
          minecraft: { preset: "paper", jar: "server/paper.jar", eula: true },
          timeoutSec: 300,
        },
      ],
    });
    const checks = checksOf(config);
    expect(checks[0] && isMinecraftCheck(checks[0])).toBe(false);
    expect(checks[1]).toEqual({
      minecraft: {
        preset: "paper",
        jar: "server/paper.jar",
        java: "java",
        heapMb: 2048,
        args: [],
        plugins: [],
        mods: [],
        eula: true,
        readyText: "Done (",
        stopText: "Stopping",
        stopCommand: "stop",
        commands: [],
        expectLog: [],
        forbidLog: [],
        stopTimeoutSec: 30,
        logFile: "codeden-minecraft-smoke.log",
      },
      timeoutSec: 300,
    });
    expect(checks[1] && isMinecraftCheck(checks[1])).toBe(true);
    expect(checks[1] && checkLabel(checks[1])).toBe(
      "minecraft smoke (paper): java -Xmx2048M -jar server/paper.jar nogui",
    );
    expect(checks[1] && checkTimeoutMs(checks[1])).toBe(300_000);
    expect(checks[0] && checkLabel(checks[0])).toBe("pnpm test");
  });

  it("rejects a malformed Minecraft smoke check, and a check that is both shapes or neither", () => {
    const bad = (minecraft: unknown) =>
      ProjectConfigFile.safeParse({ checks: [{ minecraft }] }).success;
    const base = { jar: "paper.jar", eula: true };
    expect(bad(base)).toBe(true);
    expect(bad({ jar: "paper.jar" })).toBe(false); // no eula acceptance
    expect(bad({ ...base, eula: false })).toBe(false);
    expect(bad({ eula: true })).toBe(false); // no jar
    expect(bad({ ...base, jar: "" })).toBe(false);
    expect(bad({ ...base, jar: "C:\\evil.jar" })).toBe(false);
    expect(bad({ ...base, jar: "../evil.jar" })).toBe(false);
    expect(bad({ ...base, heapMb: 255 })).toBe(false);
    expect(bad({ ...base, heapMb: 16_385 })).toBe(false);
    expect(bad({ ...base, port: 65_536 })).toBe(false);
    expect(bad({ ...base, stopTimeoutSec: 0 })).toBe(false);
    expect(bad({ ...base, stopTimeoutSec: 301 })).toBe(false);
    expect(bad({ ...base, readyText: "" })).toBe(false);
    expect(bad({ ...base, logFile: "../evil.log" })).toBe(false);
    expect(bad({ ...base, logFile: "C:\\evil.log" })).toBe(false);
    expect(bad({ ...base, plugins: ["../evil.jar"] })).toBe(false);
    expect(bad({ ...base, unknown: 1 })).toBe(false); // strict: no unknown keys
    expect(bad("java -jar paper.jar")).toBe(false);
    // A client preset parses (the runner refuses it with its reason before launching).
    expect(bad({ ...base, preset: "client" })).toBe(true);
    // Both shapes at once, and neither shape, are rejected rather than silently dropped.
    const both = { command: "pnpm test", minecraft: { jar: "paper.jar", eula: true } };
    expect(ProjectConfigFile.safeParse({ checks: [both] }).success).toBe(false);
    expect(ProjectConfigFile.safeParse({ checks: [{}] }).success).toBe(false);
    expect(MinecraftSmokeConfig.parse(base)).toMatchObject({
      preset: "paper",
      eula: true,
      heapMb: 2048,
      logFile: "codeden-minecraft-smoke.log",
    });
  });

  it("carries a frozen Minecraft smoke check on the session and over the runner protocol", () => {
    const checks = {
      commands: [
        {
          minecraft: MinecraftSmokeConfig.parse({
            preset: "mod-server",
            jar: "server/fabric-server-launch.jar",
            eula: true,
            mods: ["mods/example.jar"],
          }),
        },
      ],
      untilPass: true,
      maxRounds: 3,
    };
    expect(roundTrip(Session, { ...sampleSession, checks }).checks).toEqual(checks);
    const run = {
      name: "check.run" as const,
      sessionId: "s1",
      cwd: "/wt/s1",
      minecraft: checks.commands[0]?.minecraft,
      timeoutMs: 600_000,
    };
    expect(roundTrip(RunnerCommand, run)).toEqual(run);
  });

  it("carries the frozen checks and the loop setting on the session", () => {
    const checks = {
      commands: [{ command: "pnpm test", timeoutSec: 60 }],
      untilPass: true,
      maxRounds: 3,
    };
    expect(roundTrip(Session, { ...sampleSession, checks }).checks).toEqual(checks);
    expect(roundTrip(Session, sampleSession).checks).toBeUndefined();
    expect(roundTrip(Session, { ...sampleSession, checks: null }).checks).toBeNull();
    expect(
      Session.safeParse({ ...sampleSession, checks: { ...checks, maxRounds: 11 } }).success,
    ).toBe(false);
    // The round count lives beside them (#412).
    const counted = { ...checks, round: 3, capReached: true };
    expect(roundTrip(Session, { ...sampleSession, checks: counted }).checks).toEqual(counted);
    expect(Session.safeParse({ ...sampleSession, checks: { ...checks, round: 0 } }).success).toBe(
      false,
    );
  });

  it("turns the loop on when a session starts and with PATCH", () => {
    const start = roundTrip(StartSessionRequest, {
      projectId: "p1",
      untilChecksPass: true,
      checkRounds: 5,
    });
    expect(start).toMatchObject({ untilChecksPass: true, checkRounds: 5 });
    expect(StartSessionRequest.safeParse({ projectId: "p1", checkRounds: 0 }).success).toBe(false);
    expect(roundTrip(UpdateSessionRequest, { untilChecksPass: false })).toEqual({
      untilChecksPass: false,
    });
    expect(roundTrip(UpdateSessionRequest, { checkRounds: 2 })).toEqual({ checkRounds: 2 });
    // The commands never come from a request.
    expect(roundTrip(UpdateSessionRequest, { checkRounds: 2, checks: ["rm -rf /"] })).toEqual({
      checkRounds: 2,
    });
  });

  it("marks the loop's own message with its round", () => {
    const input = roundTrip(UserInput, { text: "fix", from: "codeden", checksRound: 2 });
    expect(input.checksRound).toBe(2);
    expect(UserInput.safeParse({ text: "x", checksRound: 0 }).success).toBe(false);
  });

  it("describes a check run's card as a typed notice", () => {
    const data = {
      round: 1,
      maxRounds: 3,
      checks: [
        { command: "pnpm typecheck", status: "passed", exitCode: 0, durationMs: 1200 },
        {
          command: "pnpm test",
          status: "failed",
          exitCode: 1,
          durationMs: 5300,
          output: "1 failed",
          truncated: true,
        },
      ],
      outcome: "continuing",
    };
    expect(roundTrip(CheckRunData, data)).toEqual(data);
    const waiting = { ...data, waiting: 2, globalWaiting: { ahead: 3, lanes: 2 } };
    delete (waiting as { outcome?: unknown }).outcome;
    expect(roundTrip(CheckRunData, waiting)).toMatchObject({
      waiting: 2,
      globalWaiting: { ahead: 3, lanes: 2 },
    });
    const pressure = {
      ...waiting,
      pressure: {
        reason: "cpu_memory",
        cpuPercent: 94.2,
        availableBytes: 512 * 1024 ** 2,
        totalBytes: 16 * 1024 ** 3,
      },
    };
    expect(roundTrip(CheckRunData, pressure).pressure).toEqual(pressure.pressure);
    expect(CheckRunData.safeParse({ ...waiting, pressure: { reason: "other" } }).success).toBe(
      false,
    );
    expect(CheckRunData.safeParse({ ...data, waiting: 0 }).success).toBe(false);
    expect(
      CheckRunData.safeParse({ ...data, globalWaiting: { ahead: -1, lanes: 2 } }).success,
    ).toBe(false);
    expect(CheckRunData.safeParse({ ...data, globalWaiting: { ahead: 0, lanes: 0 } }).success).toBe(
      false,
    );
    const item = roundTrip(Item, {
      id: "checks-t1",
      kind: "notice",
      status: "completed",
      level: "warning",
      code: CHECK_RUN_NOTICE,
      message: "1 of 2 checks failed",
      data,
    });
    expect(item.kind === "notice" && CheckRunData.parse(item.data).outcome).toBe("continuing");
    expect(CheckRunData.safeParse({ ...data, checks: [] }).success).toBe(false);
    expect(CheckRunData.safeParse({ ...data, outcome: "maybe" }).success).toBe(false);
  });

  it("runs and cancels a check on the runner", () => {
    const run = {
      name: "check.run" as const,
      sessionId: "s1",
      cwd: "/wt/s1",
      command: "pnpm test",
      timeoutMs: 600_000,
      ciEnv: false,
    };
    expect(roundTrip(RunnerCommand, run)).toEqual(run);
    expect(RunnerCommand.safeParse({ ...run, timeoutMs: 0 }).success).toBe(false);
    const cancel = { name: "check.cancel" as const, sessionId: "s1" };
    expect(roundTrip(RunnerCommand, cancel)).toEqual(cancel);
    const result = {
      exitCode: null,
      timedOut: true,
      cancelled: false,
      durationMs: 10,
      output: "slow",
      truncated: false,
    };
    expect(roundTrip(RunnerCommandResults["check.run"], result)).toEqual(result);
    expect(roundTrip(RunnerCommandResults["check.cancel"], { cancelled: true })).toEqual({
      cancelled: true,
    });
  });

  it("lists a project's checks for the new-session view", () => {
    const body = { checks: [{ command: "pnpm lint" }], problems: ["check: unknown key, ignored"] };
    expect(roundTrip(ProjectChecksResponse, body)).toEqual({ ...body, suggestion: null });
    // A server from before `problems` and `suggestion` still parses.
    expect(ProjectChecksResponse.parse({ checks: [] })).toEqual({
      checks: [],
      problems: [],
      suggestion: null,
    });
  });
});

import { describe, expect, it } from "vitest";
import {
  BACKGROUND_LIMIT,
  BACKGROUND_RUN_NOTICE,
  BackgroundCommand,
  BackgroundRunData,
  backgroundGlobalLimitForCores,
  backgroundLabel,
  backgroundRunItemId,
  Item,
  RunnerCommand,
  RunnerCommandResults,
  RunnerEvent,
  tailOf,
} from "../src";

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: unknown): T =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

const command = {
  id: "bg-1",
  sessionId: "s1",
  label: "pnpm build",
  command: "pnpm build",
  state: "running" as const,
  startedAt: "2026-12-14T10:00:00.000Z",
  exitCode: null,
  outputTail: "",
  outputChars: 0,
};

describe("background command contracts (#86)", () => {
  it("carries a command from start to finish", () => {
    expect(roundTrip(BackgroundCommand, command)).toEqual(command);
    const done = {
      ...command,
      state: "completed" as const,
      endedAt: "2026-12-14T10:01:00.000Z",
      exitCode: 0,
      durationMs: 60_000,
      outputTail: "built",
      outputTruncated: true,
      outputChars: 9000,
      outputRef: "artifact-1",
      pid: 4242,
    };
    expect(roundTrip(BackgroundCommand, done)).toEqual(done);
    expect(BackgroundCommand.safeParse({ ...command, state: "maybe" }).success).toBe(false);
    expect(BackgroundCommand.safeParse({ ...command, outputTail: "x".repeat(4001) }).success).toBe(
      false,
    );
    expect(BACKGROUND_RUN_NOTICE).toBe("background_command");
    expect(backgroundRunItemId("bg-1")).toBe("background-bg-1");
  });

  it("describes the completion card as a typed notice", () => {
    const data = { command: { ...command, state: "failed" as const, exitCode: 1 } };
    expect(roundTrip(BackgroundRunData, data)).toEqual(data);
    const item = roundTrip(Item, {
      id: "background-bg-1",
      kind: "notice",
      status: "completed",
      level: "warning",
      code: BACKGROUND_RUN_NOTICE,
      message: "Background command `pnpm build` failed (exit 1)",
      data,
    });
    expect(item.kind === "notice" && BackgroundRunData.parse(item.data).command.state).toBe(
      "failed",
    );
  });

  it("starts, polls and stops a command on the runner", () => {
    const start = {
      name: "background.start" as const,
      sessionId: "s1",
      cwd: "/wt/s1",
      command: "pnpm build",
      timeoutMs: 600_000,
      limit: BACKGROUND_LIMIT,
    };
    expect(roundTrip(RunnerCommand, start)).toEqual(start);
    expect(RunnerCommand.safeParse({ ...start, timeoutMs: 0 }).success).toBe(false);
    expect(RunnerCommand.safeParse({ ...start, limit: 0 }).success).toBe(false);
    const poll = { name: "background.poll" as const, sessionId: "s1", commandId: "bg-1" };
    expect(roundTrip(RunnerCommand, poll)).toEqual(poll);
    const stop = { name: "background.stop" as const, sessionId: "s1", commandId: "bg-1" };
    expect(roundTrip(RunnerCommand, stop)).toEqual(stop);
    const stopSession = { name: "background.stopSession" as const, sessionId: "s1" };
    expect(roundTrip(RunnerCommand, stopSession)).toEqual(stopSession);
    expect(roundTrip(RunnerCommandResults["background.start"], command)).toEqual(command);
    expect(roundTrip(RunnerCommandResults["background.stopSession"], { stopped: 2 })).toEqual({
      stopped: 2,
    });
    const withGlobal = { ...start, globalLimit: 5 };
    expect(roundTrip(RunnerCommand, withGlobal)).toEqual(withGlobal);
    expect(RunnerCommand.safeParse({ ...start, globalLimit: 0 }).success).toBe(false);
    const list = { name: "background.list" as const, sessionId: "s1" };
    expect(roundTrip(RunnerCommand, list)).toEqual(list);
    expect(roundTrip(RunnerCommand, { name: "background.list" })).toEqual({
      name: "background.list",
    });
    expect(roundTrip(RunnerCommandResults["background.list"], { commands: [command] })).toEqual({
      commands: [command],
    });
    const event = {
      kind: "background.completed" as const,
      sessionId: "s1",
      command: { ...command, state: "completed" as const, exitCode: 0 },
      output: "full log",
    };
    expect(roundTrip(RunnerEvent, event)).toEqual(event);
    expect(RunnerEvent.safeParse({ ...event, output: "x".repeat(1_000_001) }).success).toBe(false);
  });

  it("bounds the box-wide lane by cores minus one", () => {
    expect(backgroundGlobalLimitForCores(6)).toBe(5);
    expect(backgroundGlobalLimitForCores(2)).toBe(1);
    expect(backgroundGlobalLimitForCores(1)).toBe(1);
    expect(backgroundGlobalLimitForCores(0)).toBe(1);
  });

  it("labels and tails output", () => {
    expect(backgroundLabel("pnpm build")).toBe("pnpm build");
    expect(backgroundLabel("\n  pnpm build  \nrollup")).toBe("pnpm build");
    expect(backgroundLabel("x", "  named  ")).toBe("named");
    expect(backgroundLabel("y".repeat(100))).toHaveLength(80);
    expect(backgroundLabel("y".repeat(100))).toMatch(/…$/);
    expect(tailOf("abcdef", 3)).toBe("def");
    expect(tailOf("ab", 3)).toBe("ab");
  });
});

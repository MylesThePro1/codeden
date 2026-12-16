import { describe, expect, it } from "vitest";
import {
  ProviderCapabilities,
  RewindPreviewResponse,
  RewindScope,
  RewindSessionRequest,
  RewindSessionResponse,
  RunnerCommand,
  RunnerCommandResults,
  RunnerEvent,
} from "../src";

function roundTrip<T>(schema: { parse: (v: unknown) => T }, value: unknown): T {
  const first = schema.parse(value);
  const second = schema.parse(JSON.parse(JSON.stringify(first)));
  expect(second).toEqual(first);
  return second;
}

const capabilities = {
  resume: true,
  steer: false,
  interrupt: true,
  approvals: true,
  userQuestions: false,
  subagents: false,
  rollback: false,
  fork: true,
  images: false,
  planMode: false,
  reasoningEffort: false,
  mcp: true,
  skills: false,
};

describe("rewind contracts", () => {
  it("keeps rewind and compactFocus optional on capabilities (absent counts as false)", () => {
    const parsed = ProviderCapabilities.parse(capabilities);
    expect(parsed.rewind).toBeUndefined();
    expect(parsed.compactFocus).toBeUndefined();
    const flagged = roundTrip(ProviderCapabilities, {
      ...capabilities,
      rewind: true,
      compactFocus: true,
    });
    expect(flagged.rewind).toBe(true);
    expect(flagged.compactFocus).toBe(true);
  });

  it("round-trips the rewind request and response", () => {
    expect(RewindScope.options).toEqual(["code", "conversation", "both"]);
    expect(
      roundTrip(RewindSessionRequest, { turnId: "u1", scope: "both", summarizeFocus: "keep auth" }),
    ).toEqual({ turnId: "u1", scope: "both", summarizeFocus: "keep auth" });
    expect(roundTrip(RewindSessionRequest, { turnId: "u1", scope: "code" })).toEqual({
      turnId: "u1",
      scope: "code",
    });
    expect(RewindSessionRequest.safeParse({ turnId: "u1", scope: "files" }).success).toBe(false);
    expect(
      RewindSessionRequest.safeParse({ turnId: "u1", scope: "code", summarizeFocus: " " }).success,
    ).toBe(false);
    expect(
      roundTrip(RewindSessionResponse, {
        turnId: "u1",
        scope: "conversation",
        checkpointIndex: null,
        summarizeMode: "whole",
      }),
    ).toEqual({
      turnId: "u1",
      scope: "conversation",
      checkpointIndex: null,
      restored: [],
      deleted: [],
      summarizeMode: "whole",
    });
    expect(
      roundTrip(RewindSessionResponse, {
        turnId: "u1",
        scope: "both",
        checkpointIndex: 2,
        restored: ["a.txt"],
        deleted: ["b.txt", "untracked.txt"],
        summarizeMode: "focused",
      }).deleted,
    ).toEqual(["b.txt", "untracked.txt"]);
    expect(
      roundTrip(RewindPreviewResponse, {
        turnId: "u1",
        checkpointIndex: 1,
        losses: [
          { path: "a.txt", change: "restore" },
          { path: "b.txt", change: "delete" },
        ],
        dirty: ["manual.txt"],
      }).losses,
    ).toEqual([
      { path: "a.txt", change: "restore" },
      { path: "b.txt", change: "delete" },
    ]);
    expect(
      RewindPreviewResponse.safeParse({
        turnId: "u1",
        checkpointIndex: 1,
        losses: [{ path: "a.txt", change: "keep" }],
        dirty: [],
      }).success,
    ).toBe(false);
  });

  it("round-trips the runner commands: focused compaction and the rewind close", () => {
    expect(roundTrip(RunnerCommand, { name: "session.compact", sessionId: "s1" })).toEqual({
      name: "session.compact",
      sessionId: "s1",
    });
    expect(
      roundTrip(RunnerCommand, { name: "session.compact", sessionId: "s1", focus: "keep auth" }),
    ).toEqual({ name: "session.compact", sessionId: "s1", focus: "keep auth" });
    expect(roundTrip(RunnerCommand, { name: "session.rewind", sessionId: "s1" })).toEqual({
      name: "session.rewind",
      sessionId: "s1",
    });
    roundTrip(RunnerCommandResults["session.rewind"], {});
    roundTrip(RunnerCommandResults["session.compact"], {});
  });

  it("round-trips a rewound process exit (the session keeps its status)", () => {
    const event = {
      kind: "session.process",
      sessionId: "s1",
      state: "exited",
      reason: "rewound",
    };
    expect(roundTrip(RunnerEvent, event)).toMatchObject({ reason: "rewound" });
    expect(RunnerEvent.safeParse({ ...event, reason: "reset" }).success).toBe(false);
  });
});

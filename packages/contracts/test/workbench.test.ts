import { describe, expect, it } from "vitest";
import {
  DiffResult,
  DiffScope,
  EditQueuedMessageRequest,
  EventEnvelope,
  GitPushRequest,
  GitStashList,
  GitStashRequest,
  QueuedMessage,
  QueuedMessageList,
  RestoreFilesRequest,
  RunnerCommand,
  RunnerEvent,
  SendQueuedNowResponse,
  SessionResult,
  TerminalClientMessage,
  TerminalQuery,
} from "../src";

const ts = "2026-11-07T10:00:00.000Z";
const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: T) =>
  expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);

describe("workbench contracts", () => {
  it("round-trips the new domain events", () => {
    const events = [
      { type: "runner.draining", payload: { runnerId: "r", reason: "upgrade" } },
      {
        type: "session.setup",
        payload: {
          sessionId: "s",
          step: { command: "pnpm i", status: "running", output: "ok", updatedAt: ts },
        },
      },
      {
        type: "checkpoint.created",
        payload: {
          checkpoint: {
            sessionId: "s",
            index: 1,
            ref: "refs/codeden/checkpoints/s/1",
            commit: "abc",
            turnId: "u1",
            createdAt: ts,
          },
        },
      },
      {
        type: "message.queued",
        payload: {
          message: {
            id: "m",
            sessionId: "s",
            input: { text: "hi", attachments: [] },
            from: "pm",
            createdAt: ts,
          },
        },
      },
      { type: "message.dequeued", payload: { sessionId: "s", messageId: "m", reason: "sent" } },
      { type: "message.dequeued", payload: { sessionId: "s", messageId: "m", reason: "deleted" } },
      {
        type: "message.edited",
        payload: { sessionId: "s", messageId: "m", text: "hello instead", at: ts },
      },
      { type: "pty.exited", payload: { ptyId: "p", exitCode: null } },
    ];
    for (const e of events)
      roundTrip(EventEnvelope, { seq: 1, sessionId: null, ts, ...e } as never);
  });

  it("still parses queued messages written before senders were recorded", () => {
    const old = {
      seq: 1,
      sessionId: "s",
      ts,
      type: "message.queued",
      payload: { message: { id: "m", sessionId: "s", input: { text: "hi" }, createdAt: ts } },
    };
    const parsed = EventEnvelope.parse(old);
    expect(parsed.type === "message.queued" && parsed.payload.message).toEqual({
      id: "m",
      sessionId: "s",
      input: { text: "hi", attachments: [] },
      from: "user",
      createdAt: ts,
    });
    const dropped = {
      ...old,
      type: "message.dequeued",
      payload: { sessionId: "s", messageId: "m", reason: "dropped" },
    };
    expect(EventEnvelope.parse(dropped)).toEqual(dropped);
  });

  it("round-trips the queue API shapes", () => {
    const message = {
      id: "m",
      sessionId: "s",
      input: { text: "hi", attachments: [] },
      from: "user" as const,
      createdAt: ts,
    };
    roundTrip(QueuedMessageList, {
      messages: [message, { ...message, id: "n", from: "orchestrator" }],
    });
    roundTrip(QueuedMessageList, {
      messages: [message],
      hold: { reason: "The runner is away", retryAt: ts, attempts: 2, state: "retrying" },
    });
    roundTrip(QueuedMessageList, {
      messages: [message],
      hold: { reason: "The worktree is gone", retryAt: ts, attempts: 3, state: "failed" },
    });
    roundTrip(EditQueuedMessageRequest, { text: "hello instead" });
    for (const status of ["steered", "interrupted", "sent", "queued"] as const) {
      roundTrip(SendQueuedNowResponse, { status });
    }
    expect(SendQueuedNowResponse.safeParse({ status: "rejected" }).success).toBe(false);
    expect(
      QueuedMessageList.safeParse({ messages: [], hold: { reason: "", retryAt: ts, attempts: 0 } })
        .success,
    ).toBe(false);
    expect(QueuedMessage.safeParse({ ...message, from: "someone" }).success).toBe(false);
  });

  it("refuses a git remote that starts with '-'", () => {
    roundTrip(GitPushRequest, { remote: "origin", forceWithLease: true });
    roundTrip(GitPushRequest, {});
    for (const remote of ["--receive-pack=calc", "-o", "-"]) {
      expect([remote, GitPushRequest.safeParse({ remote }).success]).toEqual([remote, false]);
    }
  });

  it("round-trips the git stash request and result", () => {
    roundTrip(GitStashRequest, { action: "push", message: "my stash" });
    roundTrip(GitStashRequest, { action: "pop", index: 0 });
    for (const action of ["list", "push", "drop", "apply"]) {
      expect(GitStashRequest.safeParse({ action }).success).toBe(action !== "list");
    }
    expect(GitStashRequest.safeParse({ action: "pop", index: -1 }).success).toBe(false);
    roundTrip(GitStashList, {
      stashes: [{ index: 0, sha: "abc", message: "On main: x", createdAt: ts }],
    });
    const nothing = GitStashList.parse({ stashes: [], nothingToStash: true });
    expect(nothing.nothingToStash).toBe(true);
  });

  it("carries runner exit reasons and the oneShot command", () => {
    roundTrip(RunnerEvent, {
      kind: "session.process",
      sessionId: "s",
      state: "exited",
      reason: "runner_exit",
      interruptedTurn: true,
    });
    roundTrip(RunnerCommand, { name: "provider.oneShot", providerId: "claude", prompt: "hi" });
  });

  it("validates diffs, restores, results and terminal messages", () => {
    roundTrip(DiffScope, { kind: "turn", turnId: "u1" });
    roundTrip(DiffScope, { kind: "compare", sessionId: "s2" });
    expect(DiffScope.safeParse({ kind: "compare" }).success).toBe(false);
    roundTrip(DiffResult, {
      scope: { kind: "session" },
      files: [{ path: "a.txt", change: "add", additions: 1, deletions: 0, patch: "+hi" }],
      turns: [{ id: "u1", index: 1, label: "Turn 1", at: ts }],
    });
    roundTrip(DiffResult, {
      scope: { kind: "compare", sessionId: "s2" },
      files: [],
      turns: [],
      against: { sessionId: "s2", index: 3, at: ts },
    });
    expect(
      DiffResult.safeParse({
        scope: { kind: "compare", sessionId: "s2" },
        files: [],
        turns: [],
        against: { sessionId: "s2", index: -1, at: ts },
      }).success,
    ).toBe(false);
    expect(RestoreFilesRequest.safeParse({}).success).toBe(false);
    expect(RestoreFilesRequest.safeParse({ turnId: "u1", index: 1 }).success).toBe(false);
    roundTrip(RestoreFilesRequest, { index: 0, paths: ["a.txt"] });
    roundTrip(SessionResult, { outcome: "success", summary: "Done", at: ts });
    roundTrip(TerminalClientMessage, { type: "resize", cols: 80, rows: 24 });
    expect(TerminalQuery.parse({ cols: "100" })).toEqual({ cols: 100, rows: 30 });
  });
});

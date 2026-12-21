import { describe, expect, it } from "vitest";
import { Session } from "../src/entities/session";

const base = {
  id: "s1",
  projectId: null,
  role: "agent",
  parentSessionId: null,
  startedBy: { kind: "user" },
  purpose: "p",
  workKey: "request:test",
  scope: { projectId: null },
  progress: null,
  title: null,
  provider: "fake",
  model: null,
  effort: null,
  autonomy: "auto",
  status: "idle",
  cwd: "/tmp",
  worktreePath: null,
  branch: null,
  baseBranch: null,
  issue: null,
  pr: null,
  resumeToken: null,
  runnerId: null,
  automationRunId: null,
  rootThreadId: null,
  createdAt: "2026-11-07T10:00:00.000Z",
  updatedAt: "2026-11-07T10:00:00.000Z",
  endedAt: null,
};

describe("Session pin/snooze fields", () => {
  it("parses old sessions without pinned/snoozedUntil", () => {
    const parsed = Session.parse(base);
    expect(parsed.pinned).toBeUndefined();
    expect(parsed.snoozedUntil).toBeUndefined();
  });

  it("round-trips pinned and snoozedUntil", () => {
    const parsed = Session.parse({
      ...base,
      pinned: true,
      snoozedUntil: "2026-11-07T11:00:00.000Z",
    });
    expect(parsed.pinned).toBe(true);
    expect(parsed.snoozedUntil).toBe("2026-11-07T11:00:00.000Z");
    expect(Session.parse(parsed)).toEqual(parsed);
  });
});

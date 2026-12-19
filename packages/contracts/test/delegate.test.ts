import { describe, expect, it } from "vitest";
import {
  DELEGATE_CAP_DEFAULT,
  DelegateRecord,
  DelegateTaskRequest,
  delegatePresetCap,
  delegateWorkKey,
  isDelegateWorkKey,
  minAutonomy,
  Session,
  StartSessionRequest,
} from "../src";
import { sampleSession, ts } from "./fixtures";

describe("delegate_task (#88)", () => {
  it("round-trips a delegation request with a schema and a group", () => {
    const req = DelegateTaskRequest.parse({
      goal: "Review the auth change",
      context: "Focus on token refresh.",
      provider: "fake-alt",
      model: "fake-alt-1",
      effort: "high",
      autonomy: "auto",
      worktree: "copy",
      preset: "review",
      outputSchema: { type: "object", required: ["ok"], properties: { ok: { type: "boolean" } } },
      group: "sweep-1",
      groupSize: 2,
    });
    expect(DelegateTaskRequest.parse(JSON.parse(JSON.stringify(req)))).toEqual(req);
    expect(DelegateTaskRequest.safeParse({ goal: "" }).success).toBe(false);
    expect(DelegateTaskRequest.safeParse({ goal: "x", groupSize: 0 }).success).toBe(false);
    expect(DelegateTaskRequest.safeParse({ goal: "x", worktree: "elsewhere" }).success).toBe(false);
  });

  it("round-trips the record kept with a delegate child", () => {
    const record = DelegateRecord.parse({
      id: "d1",
      parentSessionId: "p1",
      group: "sweep-1",
      groupSize: 2,
      preset: "editor",
      goal: "Implement it",
      outputSchema: { type: "object" },
      state: "done",
      corrections: 1,
      schemaValid: false,
      schemaErrors: ["must be JSON"],
      resultText: "raw",
      lastActivityAt: ts,
      stalledLevel: 1,
      approvalNotified: ["inbox-1"],
      deliveredAt: ts,
    });
    expect(DelegateRecord.parse(JSON.parse(JSON.stringify(record)))).toEqual(record);
    // Absent reporting fields default: still running, no corrections yet.
    const fresh = DelegateRecord.parse({ id: "d2", parentSessionId: "p1", group: "g", goal: "x" });
    expect(fresh.state).toBe("running");
    expect(fresh.corrections).toBe(0);
    expect(fresh.approvalNotified).toEqual([]);
  });

  it("carries the delegation link on a start request", () => {
    const req = StartSessionRequest.parse({
      projectId: "p1",
      purpose: "Delegate",
      delegate: { id: "d1", parentSessionId: "p1", group: "g", goal: "Do it" },
    });
    expect(req.delegate?.parentSessionId).toBe("p1");
  });

  it("caps a child's permissions at its parent's and at its preset's", () => {
    expect(DELEGATE_CAP_DEFAULT).toBe(3);
    expect(minAutonomy("full", "auto")).toBe("auto");
    expect(minAutonomy("read_only", "full")).toBe("read_only");
    expect(minAutonomy("supervised", "supervised")).toBe("supervised");
    // Unrestricted is above Full: a child inherits it only when the parent has it too.
    expect(minAutonomy("unrestricted", "full")).toBe("full");
    expect(minAutonomy("full", "unrestricted")).toBe("full");
    expect(minAutonomy("unrestricted", "unrestricted")).toBe("unrestricted");
    expect(minAutonomy("unrestricted", "read_only")).toBe("read_only");
    expect(delegatePresetCap("architect")).toBe("read_only");
    expect(delegatePresetCap("review")).toBe("read_only");
    expect(delegatePresetCap("editor")).toBeNull();
    expect(delegatePresetCap(undefined)).toBeNull();
  });

  it("makes unique grouped work keys", () => {
    const a = delegateWorkKey("Sweep 1", "abcdef12-3456");
    const b = delegateWorkKey("Sweep 1", "98765432-1");
    expect(a).toBe("delegate:sweep-1:abcdef12");
    expect(a).not.toBe(b);
    expect(isDelegateWorkKey(a)).toBe(true);
    expect(isDelegateWorkKey("issue:12")).toBe(false);
  });

  it("records an agent-started delegate child", () => {
    const parsed = Session.parse({
      ...sampleSession,
      startedBy: { kind: "agent", id: "parent-1" },
      parentSessionId: "parent-1",
    });
    expect(parsed.startedBy).toEqual({ kind: "agent", id: "parent-1" });
  });
});

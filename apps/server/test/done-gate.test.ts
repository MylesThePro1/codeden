import { describe, expect, it } from "vitest";
import type { Session } from "@codeden/contracts";
import {
  doneGateMessage,
  isDoneGateEligible,
  verifyDoneGate,
} from "../src/services/sessions/done-gate";

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: "s1",
    projectId: "p1",
    role: "agent",
    parentSessionId: null,
    startedBy: "user",
    purpose: "code",
    workKey: null,
    scope: null,
    progress: null,
    title: null,
    provider: "codex",
    model: "gpt-5",
    effort: null,
    autonomy: "auto",
    status: "idle",
    cwd: "/tmp/work",
    worktreePath: "/tmp/work",
    branch: "codeden/test",
    baseBranch: "main",
    issue: { number: 577, url: "https://github.com/acme/widgets/issues/577" },
    pr: null,
    resumeToken: null,
    runnerId: "runner-1",
    automationRunId: null,
    rootThreadId: "t1",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    endedAt: null,
    ...overrides,
  } as Session;
}

describe("done gate (#577)", () => {
  it("fails when there is no open PR for a linked issue", () => {
    const result = verifyDoneGate({
      session: session({ pr: null }),
      issue: { title: "Fix bug", body: "Do the thing" },
      changedPaths: ["apps/server/src/x.ts"],
      tests: "pnpm test",
    });
    expect(result.ok).toBe(false);
    expect(result.missing).toContain("no pull request is open yet");
    expect(doneGateMessage(result)).toContain("no pull request is open yet");
  });

  it("fails on an empty diff", () => {
    const result = verifyDoneGate({
      session: session({
        pr: { number: 2, url: "https://github.com/acme/widgets/pull/2", state: "open" },
      }),
      issue: { title: "Fix bug", body: "No paths named here" },
      changedPaths: [],
      tests: "pnpm test",
    });
    expect(result.ok).toBe(false);
    expect(result.missing).toContain("no changes");
  });

  it("fails when the diff touches none of the paths named by the issue", () => {
    const result = verifyDoneGate({
      session: session({
        pr: { number: 2, url: "https://github.com/acme/widgets/pull/2", state: "open" },
      }),
      issue: {
        title: "Fix the gate",
        body: "Update apps/server/src/mcp/tools/finish.ts to verify the gate.",
      },
      changedPaths: ["apps/web/src/App.tsx"],
      tests: "pnpm test",
    });
    expect(result.ok).toBe(false);
    expect(result.missing).toEqual([
      "diff touches none of the paths named by the issue: apps/server/src/mcp/tools/finish.ts",
    ]);
  });

  it("passes after the PR is open when diff and evidence are present", () => {
    const result = verifyDoneGate({
      session: session({
        pr: { number: 2, url: "https://github.com/acme/widgets/pull/2", state: "open" },
      }),
      issue: { title: "Fix bug", body: "No paths named here" },
      changedPaths: ["apps/server/src/x.ts"],
      tests: "pnpm test: passed",
    });
    expect(result.ok).toBe(true);
    expect(result.missing).toEqual([]);
  });

  it("treats a draft PR as open and accepts a touched named path", () => {
    const result = verifyDoneGate({
      session: session({
        pr: { number: 2, url: "https://github.com/acme/widgets/pull/2", state: "draft" },
      }),
      issue: {
        title: "Fix the gate",
        body: "Update apps/server/src/mcp/tools/finish.ts to verify the gate.",
      },
      changedPaths: ["apps/server/src/mcp/tools/finish.ts"],
      tests: "pnpm test",
    });
    expect(result.ok).toBe(true);
  });

  it("reports missing test evidence", () => {
    const result = verifyDoneGate({
      session: session({
        pr: { number: 2, url: "https://github.com/acme/widgets/pull/2", state: "open" },
      }),
      issue: { title: "Fix bug", body: "No paths named here" },
      changedPaths: ["apps/server/src/x.ts"],
      tests: "   ",
    });
    expect(result.ok).toBe(false);
    expect(result.missing).toContain("test evidence is missing");
  });
});

describe("done gate eligibility (#576)", () => {
  it("never gates when doneGate is false", () => {
    expect(isDoneGateEligible(session(), { doneGate: false })).toBe(false);
  });

  it("never gates a session without a linked issue", () => {
    expect(isDoneGateEligible(session({ issue: null }), { doneGate: true })).toBe(false);
  });

  it("never gates PM, orchestrator, or read-only sessions", () => {
    expect(isDoneGateEligible(session({ role: "pm" }), { doneGate: true })).toBe(false);
    expect(isDoneGateEligible(session({ role: "orchestrator" }), { doneGate: true })).toBe(false);
    expect(isDoneGateEligible(session({ autonomy: "read_only" }), { doneGate: true })).toBe(false);
  });

  it("gates an eligible agent session by default", () => {
    expect(isDoneGateEligible(session(), null)).toBe(true);
    expect(isDoneGateEligible(session(), { doneGate: true })).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import {
  BoxAccountRequest,
  BoxAccountResult,
  defaultSettings,
  ProviderCapabilities,
  RunnerCommand,
  RunnerCommandResults,
  RunnerPool,
  StartSessionRequest,
  StorageCancelResult,
  StorageReport,
  WorkspaceAction,
  WorkspaceState,
} from "../src";

describe("workspace lifecycle", () => {
  it("keeps account challenges out of persistent leases and restricts approval to OpenAI", () => {
    expect(
      StartSessionRequest.parse(
        JSON.parse(JSON.stringify({ projectId: "p", useSubscription: true })),
      ),
    ).toMatchObject({ useSubscription: true });
    const slot = {
      provider: "codex",
      repository: "acme/site",
      purpose: "personal",
      identity: "subscription",
      phase: "ready",
      since: "2026-12-12T00:00:00Z",
    };
    expect(RunnerPool.parse(JSON.parse(JSON.stringify(slot)))).toEqual(slot);
    const req = { action: "login", recordId: "box", sessionId: "task" };
    expect(BoxAccountRequest.parse(JSON.parse(JSON.stringify(req)))).toEqual(req);
    const response = {
      state: "pending",
      userCode: "DEMO-ONLY",
      verificationUrl: "https://auth.openai.com/codex/device",
      expiresAt: slot.since,
    };
    expect(BoxAccountResult.parse(JSON.parse(JSON.stringify(response)))).toEqual(response);
    expect(
      BoxAccountResult.safeParse({ ...response, verificationUrl: "https://example.com" }).success,
    ).toBe(false);
    expect(WorkspaceState.parse({ ...response, loginSince: slot.since })).toEqual({
      loginSince: slot.since,
    });
    expect(defaultSettings().worktrees).toMatchObject({
      personalBoxProjects: [],
      factoryBoxProjects: [],
    });
  });
  it("only advertises credential variable names", () => {
    const schema = ProviderCapabilities.pick({ runnerCredentials: true, boxLogin: true });
    const input = {
      boxLogin: "device",
      runnerCredentials: ["EXAMPLE_API_KEY", "EXAMPLE_AUTH_TOKEN"],
    };
    expect(schema.parse(JSON.parse(JSON.stringify(input)))).toEqual(input);
    expect(schema.safeParse({ runnerCredentials: ["PATH"] }).success).toBe(false);
  });
  it("round-trips a role checkout without disclosing the server path", () => {
    expect(RunnerCommand.parse({ name: "workspace.role" })).toEqual({ name: "workspace.role" });
    expect(RunnerCommandResults["workspace.role"].parse({ cwd: "/role" })).toEqual({
      cwd: "/role",
    });
  });
  it("round-trips closing a worktree's tools", () => {
    const command = { name: "workspace.tools", path: "/wt/p/s1", sessionIds: ["s1"] };
    expect(RunnerCommand.parse(command)).toEqual(command);
    expect(RunnerCommandResults["workspace.tools"].parse({ terminals: 1, browsers: 0 })).toEqual({
      terminals: 1,
      browsers: 0,
    });
    expect(
      RunnerCommandResults["workspace.inspect"].parse({
        blocker: null,
        changes: true,
        trackedChanges: true,
        bytes: 0,
        head: "a".repeat(40),
        branch: "b",
        singleLinkBytes: 0,
      }).trackedChanges,
    ).toBe(true);
  });
  it("requires content identities and applies retention to clean PR workspaces", () => {
    const state = {
      owner: "task",
      waiting: {
        retryAt: "2026-12-13T12:00:00Z",
        reason: "Sign in",
        login: { name: "codeden-task", command: "codex login --device-auth" },
      },
      releasing: true,
      backend: "local",
      starting: { step: "setup", detail: "pnpm install", since: "2026-12-13T12:00:00Z" },
      recovery: {
        head: "1".repeat(40),
        tree: "2".repeat(40),
        index: "3".repeat(40),
        branch: "feature",
      },
    };
    expect(WorkspaceState.parse(JSON.parse(JSON.stringify(state)))).toEqual(state);
    // Removal retries (#128, #637): attempts, first failure, next due time, last error, cancel.
    const failing = {
      ...state,
      cleanup: {
        attempts: 2,
        firstFailedAt: "2026-12-13T12:00:00.000Z",
        nextRetryAt: "2026-12-13T12:15:00.000Z",
        lastError: "Runner command workspace.remove timed out",
        blocker: "timeout",
      },
    };
    expect(WorkspaceState.parse(JSON.parse(JSON.stringify(failing)))).toEqual(failing);
    const cancelled = { ...state, cleanup: { attempts: 1, cancelled: true } };
    expect(WorkspaceState.parse(JSON.parse(JSON.stringify(cancelled)))).toEqual(cancelled);
    const kept = {
      ...state,
      cleanup: { attempts: 0, kept: "The worktree has uncommitted changes, so it was kept" },
    };
    expect(WorkspaceState.parse(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
    // Why a checkout went missing outside a recorded removal, kept with the session.
    const gone = {
      ...state,
      removedReason: {
        at: "2026-12-13T12:30:00Z",
        reason: "The session's worktree no longer exists.",
      },
    };
    expect(WorkspaceState.parse(JSON.parse(JSON.stringify(gone)))).toEqual(gone);
    expect(WorkspaceState.safeParse({ cleanup: { attempts: -1 } }).success).toBe(false);
    const saved = {
      ...state,
      backend: "upstash-box",
      backup: { digest: "3".repeat(64), refs: "4".repeat(64), bytes: 1200 },
    };
    expect(WorkspaceState.parse(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
    expect(
      WorkspaceState.safeParse({ ...saved, backup: { ...saved.backup, digest: "../bad" } }).success,
    ).toBe(false);
    expect(WorkspaceAction.parse({ action: "backup-box", sessionId: "task" }).action).toBe(
      "backup-box",
    );
    expect(WorkspaceState.safeParse({ recovery: { head: "main", branch: "main" } }).success).toBe(
      false,
    );
    expect(WorkspaceAction.parse({ action: "release", sessionId: "task", force: true })).toEqual({
      action: "release",
      sessionId: "task",
    });
    expect(defaultSettings().worktrees).toMatchObject({
      policy: 2,
      cleanup: true,
      afterDays: 1,
      mergedMinutes: 30,
      idleMinutes: 15,
      factoryBoxBackups: false,
      boxDeviceLogin: false,
    });
    const report = {
      rows: [],
      boxes: { count: 1, cpuSeconds: 1.4 },
      backupBytes: 1200,
      freeBytes: 100,
      unknown: [],
      branches: 4,
      checkpoints: 5,
      trashBytes: 0,
      artifactBytes: 0,
      databaseBytes: 1,
      usage: [
        {
          backend: "upstash-box",
          activeMinutes: 1,
          estimatedUsd: 0.1,
          observedCpuSeconds: 3,
          incomplete: true,
        },
      ],
    };
    expect(StorageReport.parse(report)).toEqual(report);
    const measured = {
      ...report,
      scanning: true,
      measuredAt: "2026-12-19T10:00:00.000Z",
    };
    expect(StorageReport.parse(measured)).toEqual(measured);
    expect(StorageCancelResult.parse({ cancelled: true })).toEqual({ cancelled: true });
  });
});

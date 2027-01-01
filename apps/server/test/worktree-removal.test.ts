import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultSettings, type InboxItem, type Session } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import type { EventStore } from "../src/events/store";
import type { RunnerPort } from "../src/services/runner-port";
import { folderKey, type SessionRepo } from "../src/services/sessions/repo";
import {
  WorktreeCleanup,
  type WorktreeCleanupDeps,
} from "../src/services/sessions/worktree-cleanup";
import { sampleSession } from "./helpers";

/**
 * Worktree removal boundedness (#128): a runner that always times out must not be retried by
 * the sweep forever. Scripted runner/repo/inbox over the real `WorktreeCleanup`, with a fake
 * clock and instant sleeps: no real-timer waits.
 */

class RunnerError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const busyError = () => Object.assign(new Error("database is locked"), { errcode: 5 });

class FakeRepo {
  readonly sessions = new Map<string, Session>();
  private readonly transitioning = new Set<string>();
  /** Fail the next N `workspaceUpdate` calls with a database-busy error. */
  busyUpdates = 0;

  add(session: Session) {
    this.sessions.set(session.id, session);
  }
  get(id: string): Session {
    const s = this.sessions.get(id);
    if (!s) throw new Error(`No session ${id}`);
    return s;
  }
  find(id: string) {
    const s = this.sessions.get(id);
    return s ? { session: s, usage: null, startMeta: null } : undefined;
  }
  inFolder(folder: string): Session[] {
    const key = folderKey(folder);
    return [...this.sessions.values()].filter(
      (s) =>
        (s.cwd && folderKey(s.cwd) === key) ||
        (s.worktreePath && folderKey(s.worktreePath) === key),
    );
  }
  moving(id: string) {
    return this.transitioning.has(id);
  }
  async exclusive<T>(ids: string[], action: () => Promise<T>): Promise<T> {
    if (ids.some((id) => this.moving(id))) throw new Error("Workspace is busy");
    for (const id of ids) this.transitioning.add(id);
    try {
      return await action();
    } finally {
      for (const id of ids) this.transitioning.delete(id);
    }
  }
  workspaceUpdate(ids: string[], change: (session: Session) => Session) {
    if (this.busyUpdates > 0) {
      this.busyUpdates--;
      throw busyError();
    }
    for (const id of ids) this.sessions.set(id, change(this.get(id)));
  }
  update(id: string, change: (s: Session) => Session): Session {
    const next = change(this.get(id));
    this.sessions.set(id, next);
    return next;
  }
  withWorktrees(): Session[] {
    return [...this.sessions.values()].filter(
      (s) => s.role === "agent" && s.worktreePath && !s.worktreeRemovedAt,
    );
  }
  workspaceSessions(): Session[] {
    return [...this.sessions.values()].filter((s) => s.worktreePath || s.workspace);
  }
  agentsOf(projectId: string): Session[] {
    return [...this.sessions.values()].filter(
      (s) => s.role === "agent" && s.projectId === projectId,
    );
  }
}

type Handler = (command: { name: string }) => Promise<unknown>;

class FakeRunner {
  calls: string[] = [];
  removeCalls = 0;
  handler: Handler = async () => ({});
  readonly port: RunnerPort;
  constructor(remote = false) {
    this.port = {
      isConnected: () => true,
      runnerId: () => null,
      providers: () => [],
      mcpProxyUrl: () => null,
      waitForConnection: async () => true,
      // A runner other than the home one: it may not share the server's disk.
      ...(remote ? { remote: () => ({}) } : {}),
      request: async (command, _timeoutMs, options) => {
        this.calls.push(command.name);
        if (command.name === "workspace.remove") this.removeCalls++;
        const answer = this.handler(command as { name: string });
        const signal = options?.signal;
        if (!signal) return (await answer) as never;
        // The real client stops waiting when the signal aborts; the fake runner's command
        // keeps running, as the runner's would.
        return (await new Promise<unknown>((resolve, reject) => {
          const abort = () => reject(new RunnerError("cancelled", "cancelled"));
          if (signal.aborted) abort();
          else signal.addEventListener("abort", abort, { once: true });
          answer.then(resolve, reject);
        })) as never;
      },
    };
  }
}

class FakeInbox {
  readonly items = new Map<string, InboxItem>();
  /** Fail the next N writes with a database-busy error. */
  busyPuts = 0;
  busyCloses = 0;
  readonly find = (id: string) => this.items.get(id);
  readonly put = (item: InboxItem) => {
    if (this.busyPuts > 0) {
      this.busyPuts--;
      throw busyError();
    }
    this.items.set(item.id, item);
    return item;
  };
  readonly close = (item: InboxItem, status: "resolved" | "dismissed") => {
    if (this.busyCloses > 0) {
      this.busyCloses--;
      throw busyError();
    }
    const next = { ...item, status };
    this.items.set(item.id, next);
    return next;
  };
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A real folder, so removal's crash reconcile sees it still there (not missing). */
function worktreeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "codeden-removal-"));
  dirs.push(dir);
  return dir;
}

function session(over: Partial<Session> = {}): Session {
  return {
    ...sampleSession,
    id: "s1",
    projectId: "p1",
    role: "agent",
    status: "stopped",
    cwd: "/wt/p1/s1",
    worktreePath: worktreeDir(),
    branch: "codeden/x",
    archivedAt: "2026-11-07T10:00:00.000Z",
    ...over,
  };
}

const inspectOk = {
  blocker: null,
  changes: false,
  bytes: 0,
  head: "a".repeat(40),
  branch: "codeden/x",
  singleLinkBytes: 0,
  recovery: { head: "a".repeat(40), branch: "codeden/x" },
};

/** A `workspace.remove` that really deletes the folder, as the runner's removal does. */
function removeFolder(dir: string): () => Promise<unknown> {
  return async () => {
    rmSync(dir, { recursive: true, force: true });
    return { removed: true };
  };
}

/** Runner script: busy/inspect/stop succeed; `workspace.remove` runs `onRemove`. */
function script(
  onRemove: () => Promise<unknown>,
  extra: Partial<Record<string, Handler>> = {},
): Handler {
  return async (command) => {
    const custom = extra[command.name];
    if (custom) return custom(command);
    switch (command.name) {
      case "workspace.busy":
        return { busy: false };
      case "workspace.inspect":
        return inspectOk;
      case "session.stop":
        return {};
      case "workspace.remove":
        return onRemove();
      default:
        return {};
    }
  };
}

interface Harness {
  cleanup: WorktreeCleanup;
  repo: FakeRepo;
  runner: FakeRunner;
  inbox: FakeInbox;
  clock: { now: number };
  sleeps: number[];
}

function harness(
  over: Partial<WorktreeCleanupDeps> = {},
  opts: { remote?: boolean } = {},
): Harness {
  const repo = new FakeRepo();
  const runner = new FakeRunner(opts.remote);
  const inbox = new FakeInbox();
  const clock = { now: Date.parse("2026-11-20T12:00:00.000Z") };
  const sleeps: number[] = [];
  const deps: WorktreeCleanupDeps = {
    repo: repo as unknown as SessionRepo,
    projects: { get: () => ({ path: "/repo" }) } as unknown as WorktreeCleanupDeps["projects"],
    store: { subscribe: () => () => undefined } as unknown as EventStore,
    settings: () => defaultSettings(),
    runner: runner.port,
    stopSession: async () => undefined,
    inbox,
    retryDelaysMs: [1, 1],
    sweepRetryDelaysMs: [5 * 60_000, 15 * 60_000],
    // 0.5 is no jitter: the scheduled times stay exact unless a test asks otherwise.
    random: () => 0.5,
    dbBusyDelaysMs: [1, 1, 1],
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    now: () => new Date(clock.now),
    meter: { invalidate: () => undefined, refresh: async () => 0 } as never,
    log: () => undefined,
    ...over,
  };
  const cleanup = new WorktreeCleanup(deps);
  return { cleanup, repo, runner, inbox, clock, sleeps };
}

const MIN = 60_000;

describe("worktree removal (#128)", () => {
  it("retries a transient failure with backoff and stays out of the inbox until the long threshold (#637)", async () => {
    const h = harness();
    h.repo.add(session());
    h.runner.handler = script(async () => {
      throw new RunnerError("git_failed", "git worktree list failed");
    });

    await h.cleanup.removeWorktree("s1", { force: false });
    expect(h.runner.removeCalls).toBe(1);
    // The sweep does not retry before the scheduled time, then retries when due.
    await h.cleanup.sweep();
    expect(h.runner.removeCalls).toBe(1);
    let runs = 1;
    for (let i = 0; i < 4; i++) {
      h.clock.now = Date.parse(h.repo.get("s1").workspace?.cleanup?.nextRetryAt ?? "") + 1;
      await h.cleanup.sweep();
      runs++;
      expect(h.repo.get("s1").workspace?.cleanup?.attempts).toBe(runs);
      expect(h.repo.get("s1").workspace?.cleanup?.nextRetryAt).toBeDefined();
      expect(h.inbox.items.size).toBe(0);
    }
    // Past the long threshold one item appears, saying honestly when the next try is.
    h.clock.now += 24 * 60 * MIN;
    await h.cleanup.sweep();
    const item = [...h.inbox.items.values()][0];
    expect(item?.kind).toBe("cleanup_failed");
    expect(item?.body).not.toContain("stopped");
    expect(item?.body).toContain("CodeDen will try again");
    expect(h.repo.get("s1").workspace?.cleanup?.nextRetryAt).toBeDefined();
  });

  it.each([
    ["timeout", 1],
    ["git_timeout", 3],
  ])(
    "backs off a removal that ran out of time (%s) without spending an attempt",
    async (code, calls) => {
      const h = harness({ sweepRetryDelaysMs: undefined, random: () => 0.5 });
      h.repo.add(session());
      h.runner.handler = script(async () => {
        throw new RunnerError(code, "Runner command workspace.remove timed out");
      });

      const first = await h.cleanup.removeWorktree("s1", { force: false });
      expect(first.status).toBe("failed");
      // A command timeout is not retried in-call: one five-minute deadline per run, at most.
      expect(h.runner.removeCalls).toBe(calls);
      expect(h.repo.get("s1").workspace?.cleanup).toMatchObject({ attempts: 0, timeouts: 1 });
      await h.cleanup.sweep();
      expect(h.runner.removeCalls).toBe(calls);

      // Busy runs wait longer each time.
      const waits: number[] = [];
      const due = () => Date.parse(h.repo.get("s1").workspace?.cleanup?.nextRetryAt ?? "");
      for (let run = 2; run <= 4; run++) {
        waits.push(due() - h.clock.now);
        h.clock.now = due();
        await h.cleanup.sweep();
      }
      expect(waits[1]).toBeGreaterThan(waits[0] ?? 0);
      expect(waits[2]).toBeGreaterThan(waits[1] ?? 0);
      expect(h.repo.get("s1").workspace?.cleanup).toMatchObject({ attempts: 0, timeouts: 4 });
      // A busy machine is retried quietly: no inbox item before the long threshold.
      expect(h.inbox.items.size).toBe(0);

      // It keeps retrying with the wait capped, and the inbox is told after the long
      // threshold instead of the retries stopping.
      const before = h.runner.removeCalls;
      for (let run = 0; run < 36; run++) {
        h.clock.now = due();
        await h.cleanup.sweep();
      }
      expect(h.runner.removeCalls).toBeGreaterThan(before);
      expect(h.repo.get("s1").workspace?.cleanup?.nextRetryAt).toBeDefined();
      expect(h.repo.get("s1").workspace?.cleanup?.timeouts ?? 0).toBeGreaterThan(8);
      expect([...h.inbox.items.values()][0]?.body).toContain("too busy to finish in time");
    },
  );

  it("completes a removal that timed out once in git, on its in-call retry (#175)", async () => {
    const h = harness();
    h.repo.add(session());
    let removes = 0;
    h.runner.handler = script(async () => {
      removes++;
      if (removes === 1)
        throw new RunnerError("git_timeout", "git worktree remove timed out after 60 s");
      return { removed: true };
    });

    const outcome = await h.cleanup.removeWorktree("s1", { force: false });
    expect(outcome.status).toBe("removed");
    expect(removes).toBe(2);
    expect(h.repo.get("s1").worktreeRemovedAt).toBeTruthy();
    expect(h.repo.get("s1").workspace?.cleanup).toBeUndefined();
  });

  it("backs off exponentially with jitter, and defers while the runner is saturated (#175)", async () => {
    const h = harness({
      sweepRetryDelaysMs: [1_000, 4_000],
      saturationDeferMs: 500,
      random: () => 1, // +20% jitter
    });
    h.repo.add(session());
    h.runner.handler = script(async () => {
      throw new RunnerError("git_timeout", "git rev-parse timed out after 180 s");
    });

    const start = h.clock.now;
    await h.cleanup.removeWorktree("s1", { force: false });
    const afterFirst = h.repo.get("s1").workspace?.cleanup;
    expect(afterFirst?.timeouts).toBe(1);
    expect(Date.parse(afterFirst?.nextRetryAt ?? "") - start).toBe(1_200);

    // Due, but the runner is busy starting sessions: deferred without a runner call or attempt.
    h.clock.now += 1_200;
    h.cleanup.deps.saturated = () => true;
    const calls = h.runner.removeCalls;
    await h.cleanup.sweep();
    expect(h.runner.removeCalls).toBe(calls);
    const deferred = h.repo.get("s1").workspace?.cleanup;
    expect(deferred?.timeouts).toBe(1);
    expect(Date.parse(deferred?.nextRetryAt ?? "") - h.clock.now).toBe(500);

    // Once it is free again, the next run doubles the wait (4 s, +20%).
    h.clock.now += 500;
    h.cleanup.deps.saturated = () => false;
    await h.cleanup.sweep();
    const second = h.repo.get("s1").workspace?.cleanup;
    expect(second?.timeouts).toBe(2);
    expect(Date.parse(second?.nextRetryAt ?? "") - h.clock.now).toBe(4_800);
  });

  it("removes the worktree while a session.start is wedged and stop times out", async () => {
    const h = harness({
      stopSession: async () => {
        throw new RunnerError("timeout", "Runner command session.stop timed out");
      },
    });
    h.repo.add(session({ status: "starting" }));
    h.runner.handler = script(async () => ({ removed: true }), {
      // A start that never answers: removal must not wait behind it.
      "session.start": () => new Promise(() => undefined),
      "session.stop": async () => {
        throw new RunnerError("timeout", "Runner command session.stop timed out");
      },
    });
    void h.runner.port.request({
      name: "session.start",
      sessionId: "s1",
      providerId: "fake",
      options: {
        sessionId: "s1",
        role: "agent",
        cwd: "/wt/p1/s1",
        autonomy: "auto",
        mcpServers: [],
        additionalDirectories: [],
        planMode: false,
      },
    } as never);

    const archived = await h.cleanup.archive("s1");
    expect(archived.worktree.status).toBe("removed");
    expect(h.runner.removeCalls).toBe(1);
    expect(h.repo.get("s1").worktreeRemovedAt).toBeTruthy();
  });

  it("a database-busy inbox write does not fail a removal that worked", async () => {
    const h = harness();
    const s = session();
    h.repo.add(s);
    // A prior failure item exists; resolving it hits the busy database.
    h.inbox.items.set("inbox:s1:worktree-cleanup", {
      id: "inbox:s1:worktree-cleanup",
      kind: "cleanup_failed",
      status: "open",
      priority: "normal",
      notify: "failure",
      title: "Couldn't remove the worktree",
      body: "earlier failure",
      projectId: "p1",
      sessionId: "s1",
      threadId: null,
      itemId: null,
      requestId: null,
      issue: null,
      pr: null,
      automationRunId: null,
      createdAt: "2026-11-20T11:00:00.000Z",
      updatedAt: "2026-11-20T11:00:00.000Z",
      resolvedAt: null,
      resolution: null,
    });
    h.inbox.busyCloses = 99;
    h.runner.handler = script(async () => ({ removed: true }));

    const outcome = await h.cleanup.removeWorktree("s1", { force: true });
    expect(outcome.status).toBe("removed");
  });

  it("retries a database-busy inbox put inside the removal, then records the failure", async () => {
    const h = harness();
    h.repo.add(session());
    h.inbox.busyPuts = 2;
    h.runner.handler = script(async () => {
      throw new RunnerError("remove_failed", "could not delete");
    });

    const outcome = await h.cleanup.removeWorktree("s1", { force: false, manual: true });
    expect(outcome.status).toBe("failed");
    expect([...h.inbox.items.values()][0]?.body).toContain("could not delete");
  });

  it("Cancel stops pending retries: no further attempts from the run or the sweep", async () => {
    let releaseSleep: (() => void) | undefined;
    let sleepCalls = 0;
    const h = harness({
      sleep: () =>
        new Promise<void>((resolve) => {
          sleepCalls++;
          releaseSleep = resolve;
        }),
    });
    h.repo.add(session());
    h.runner.handler = script(async () => {
      throw new RunnerError("remove_failed", "could not delete");
    });

    const run = h.cleanup.removeWorktree("s1", { force: false, manual: true });
    // Yield until the run reaches its backoff sleep (event-loop turns only, no timers).
    for (let i = 0; i < 5_000 && sleepCalls === 0; i++)
      await new Promise((resolve) => setImmediate(resolve));
    expect(sleepCalls).toBe(1);
    expect(h.runner.removeCalls).toBe(1);

    const cancelled = h.cleanup.cancelRemoval("s1");
    expect(cancelled.workspace?.cleanup?.cancelled).toBe(true);
    const outcome = await run;
    expect(outcome).toEqual({ status: "failed", message: "Removal cancelled" });
    expect(h.runner.removeCalls).toBe(1);
    releaseSleep?.();

    h.clock.now += 24 * 60 * MIN;
    await h.cleanup.sweep();
    expect(h.runner.removeCalls).toBe(1);
    expect(h.repo.get("s1").workspace?.cleanup?.cancelled).toBe(true);
    expect(h.repo.get("s1").workspace?.cleanup?.nextRetryAt).toBeUndefined();
  });

  it("Retry now (archive again) tries immediately despite a scheduled backoff and can succeed", async () => {
    const h = harness();
    h.repo.add(session());
    h.runner.handler = script(async () => {
      throw new RunnerError("git_failed", "git worktree list failed");
    });
    await h.cleanup.removeWorktree("s1", { force: false });
    h.clock.now += 5 * MIN;
    await h.cleanup.sweep();
    h.clock.now += 15 * MIN;
    await h.cleanup.sweep();
    expect(h.repo.get("s1").workspace?.cleanup?.attempts).toBe(3);
    const callsWhenExhausted = h.runner.removeCalls;

    h.runner.handler = script(async () => ({ removed: true }));
    const retried = await h.cleanup.archive("s1");
    expect(retried.worktree.status).toBe("removed");
    expect(h.runner.removeCalls).toBe(callsWhenExhausted + 1);
    expect(h.repo.get("s1").workspace?.cleanup).toBeUndefined();
    expect(h.inbox.items.size).toBe(0);
  });

  it("a blocked inspection is a visible, permanent failure, not a silent keep (#752)", async () => {
    const h = harness();
    const dir = worktreeDir();
    h.repo.add(session({ worktreePath: dir }));
    h.runner.handler = script(async () => ({ removed: true }), {
      "workspace.inspect": async () => ({
        ...inspectOk,
        blocker: "Ignored files outside known build directories: cache/",
        blockerCode: "ignored_files",
      }),
    });

    const result = await h.cleanup.archive("s1");
    expect(h.repo.get("s1").archivedAt).toBeTruthy();
    expect(result.worktree.status).toBe("failed");
    expect(result.worktree.message).toContain("Ignored files");
    const state = h.repo.get("s1").workspace?.cleanup;
    expect(state?.attempts).toBe(1);
    expect(state?.permanent).toBe(true);
    expect(state?.nextRetryAt).toBeUndefined();
    const item = [...h.inbox.items.values()][0];
    expect(item?.kind).toBe("cleanup_failed");
    expect(item?.permanent).toBe(true);
    expect(item?.body).toContain("Ignored files");
    expect(item?.body).toContain("Retrying won't clear this");
    // Nothing was removed on a refusal.
    expect(existsSync(dir)).toBe(true);

    // A deterministic failure is not retried by the sweep, even much later, without a cancel.
    const inspects = () => h.runner.calls.filter((name) => name === "workspace.inspect").length;
    const beforeDue = inspects();
    h.clock.now += 24 * 60 * MIN;
    await h.cleanup.sweep();
    expect(inspects()).toBe(beforeDue);

    // Retry now (archive again) resets the bound and removes it once the runner allows it.
    h.runner.handler = script(removeFolder(dir));
    const retried = await h.cleanup.archive("s1");
    expect(retried.worktree.status).toBe("removed");
    expect(existsSync(dir)).toBe(false);
    expect(h.repo.get("s1").workspace?.cleanup).toBeUndefined();
    expect(item && h.inbox.items.get(item.id)?.status).toBe("resolved");
  });

  it("records why a drifted branch was released and a failed cleanup with the outcome", async () => {
    const h = harness();
    const dir = worktreeDir();
    h.repo.add(session({ worktreePath: dir }));
    h.runner.handler = script(
      async () => ({
        removed: true,
        teardown: [
          {
            command: "docker compose down",
            exitCode: 1,
            ok: false,
            outputTail: "no such service",
          },
        ],
      }),
      {
        "workspace.inspect": async () => ({
          ...inspectOk,
          releaseReason: "the branch moved or detached, but abc123 is pushed (origin/x)",
        }),
      },
    );

    const result = await h.cleanup.archive("s1");
    expect(result.worktree.status).toBe("removed");
    expect(result.worktree.message).toContain("Released:");
    expect(result.worktree.message).toContain("Cleanup failed:");
    expect(h.repo.get("s1").workspace?.attempts?.[0]?.result).toContain("Released:");
  });

  it("Release anyway removes a worktree the normal inspection refuses, even while busy", async () => {
    const h = harness();
    const dir = worktreeDir();
    h.repo.add(session({ worktreePath: dir }));
    let busy = false;
    h.runner.handler = script(removeFolder(dir), {
      "workspace.busy": async () => ({ busy }),
      "workspace.inspect": async (command) =>
        (command as { release?: boolean }).release
          ? {
              ...inspectOk,
              releaseReason: "Ignored files that may exist only here: cache/",
              recovery: { head: "a".repeat(40), branch: "codeden/x" },
            }
          : {
              ...inspectOk,
              blocker: "Ignored files that may exist only here: cache/",
              blockerCode: "ignored_files",
            },
    });

    const blocked = await h.cleanup.archive("s1");
    expect(blocked.worktree.status).toBe("failed");
    // An open terminal doesn't stop the release: the runner closes it before deleting.
    busy = true;
    const forced = await h.cleanup.archive("s1", { force: true });
    expect(forced.worktree.status).toBe("removed");
    expect(existsSync(dir)).toBe(false);
  });

  it("closes a missing checkout as removed, keeping its branch", async () => {
    const h = harness();
    h.repo.add(session());
    h.runner.handler = script(async () => ({ removed: true }), {
      "workspace.inspect": async () => ({
        ...inspectOk,
        missing: true,
        recovery: { head: "a".repeat(40), branch: "codeden/x" },
      }),
    });

    const result = await h.cleanup.archive("s1");
    expect(result.worktree.status).toBe("removed");
    expect(h.repo.get("s1").worktreeRemovedAt).toBeTruthy();
    expect(h.repo.get("s1").workspace?.cleanup).toBeUndefined();
  });

  it("retries while a terminal is open instead of failing at once", async () => {
    const h = harness();
    h.repo.add(session());
    let busy = 2;
    h.runner.handler = script(async () => ({ removed: true }), {
      "workspace.busy": async () => ({ busy: busy-- > 0 }),
    });

    const result = await h.cleanup.archive("s1");
    expect(result.worktree.status).toBe("removed");
    expect(h.sleeps.length).toBeGreaterThan(0);
  });

  it("cleans every finished worktree and reports each result", async () => {
    const h = harness();
    const dir = worktreeDir();
    h.repo.add(session({ id: "done", worktreePath: dir }));
    h.repo.add(
      session({ id: "live", status: "running", worktreePath: worktreeDir(), cwd: "/wt/p1/live" }),
    );
    h.runner.handler = script(removeFolder(dir));

    const results = await h.cleanup.cleanAll();
    const byId = new Map(results.map((r) => [r.sessionId, r]));
    expect(byId.get("done")?.status).toBe("removed");
    expect(byId.get("live")?.status).toBe("skipped");
    expect(existsSync(dir)).toBe(false);
  });

  it("records a kept-changes keep and stops the sweep re-inspecting it (#752)", async () => {
    const h = harness();
    const dir = worktreeDir();
    h.repo.add(session({ worktreePath: dir }));
    h.runner.handler = script(async () => ({ removed: true }), {
      "workspace.inspect": async () => ({ ...inspectOk, changes: true, recovery: undefined }),
    });

    const kept = await h.cleanup.archive("s1");
    expect(kept.worktree.status).toBe("kept_changes");
    expect(h.repo.get("s1").workspace?.cleanup?.kept).toContain("uncommitted");
    const inspects = () => h.runner.calls.filter((name) => name === "workspace.inspect").length;
    const beforeSweep = inspects();
    await h.cleanup.sweep();
    expect(inspects()).toBe(beforeSweep);

    // Forcing it removes the folder for real.
    h.runner.handler = script(removeFolder(dir));
    const forced = await h.cleanup.archive("s1", { force: true });
    expect(forced.worktree.status).toBe("removed");
    expect(existsSync(dir)).toBe(false);
    expect(h.repo.get("s1").worktreeRemovedAt).toBeTruthy();
  });

  it("archives an in-place session without a worktree command", async () => {
    const h = harness();
    h.repo.add(session({ worktreePath: null, cwd: "/repo", branch: null }));
    h.runner.handler = script(async () => ({ removed: true }));

    const result = await h.cleanup.archive("s1");
    expect(result.worktree.status).toBe("none");
    expect(h.runner.calls).not.toContain("workspace.remove");
  });

  it("records a keep instead of silently ignoring a worktree with no project", async () => {
    const h = harness();
    h.repo.add(session({ worktreePath: worktreeDir(), projectId: null }));

    const result = await h.cleanup.archive("s1");
    expect(result.worktree.status).toBe("failed");
    expect(h.repo.get("s1").workspace?.cleanup?.kept).toContain("no project");
    expect(h.runner.calls).not.toContain("workspace.remove");
  });

  it("removes the worktree of a session archived outside the archive endpoint", async () => {
    const h = harness();
    const dir = worktreeDir();
    h.repo.add(session({ worktreePath: dir, archivedAt: null }));
    // What a handoff or a role retirement writes directly: archived, worktree untouched.
    h.repo.update("s1", (s) => ({ ...s, archivedAt: new Date(h.clock.now).toISOString() }));
    h.runner.handler = script(removeFolder(dir));

    const removed = await h.cleanup.sweep();
    expect(removed).toEqual(["s1"]);
    expect(h.repo.get("s1").worktreeRemovedAt).toBeTruthy();
    expect(existsSync(dir)).toBe(false);
  });

  it("archives a factory item's session through the same bounded removal", async () => {
    const h = harness();
    const dir = worktreeDir();
    h.repo.add(session({ worktreePath: dir, startedBy: { kind: "pm", id: "factory" } }));
    h.runner.handler = script(removeFolder(dir));

    await h.cleanup.archiveFactory("s1");
    expect(h.repo.get("s1").archivedAt).toBeTruthy();
    expect(h.repo.get("s1").worktreeRemovedAt).toBeTruthy();
    expect(existsSync(dir)).toBe(false);
  });

  it("never marks a remote runner's worktree removed from the server's disk", async () => {
    const dir = join(tmpdir(), `coden-missing-${Date.now()}-${Math.random()}`);
    expect(existsSync(dir)).toBe(false);
    const failingRunner = script(
      async () => {
        throw new RunnerError("timeout", "Runner command workspace.remove timed out");
      },
      {
        "workspace.inspect": async () => {
          throw new RunnerError("timeout", "Runner command workspace.inspect timed out");
        },
      },
    );

    // The home runner shares this disk: a missing folder settles the release.
    const local = harness();
    local.repo.add(session({ worktreePath: dir, workspace: { releasing: true, owner: "s1" } }));
    local.runner.handler = failingRunner;
    await local.cleanup.sweep();
    expect(local.repo.get("s1").worktreeRemovedAt).toBeTruthy();

    // A remote runner's checkout is elsewhere: the local miss proves nothing.
    const remote = harness({}, { remote: true });
    remote.repo.add(session({ worktreePath: dir, workspace: { releasing: true, owner: "s1" } }));
    remote.runner.handler = failingRunner;
    await remote.cleanup.sweep();
    expect(remote.repo.get("s1").worktreeRemovedAt).toBeFalsy();
    expect(remote.repo.get("s1").workspace?.releasing).toBe(false);
  });

  it("other work proceeds while a failed removal waits for its next retry", async () => {
    const h = harness();
    h.repo.add(session());
    h.repo.add(session({ id: "s2", cwd: "/wt/p1/s2" }));
    // Per-session behaviour: s2's folder is removed, s1's times out.
    h.runner.handler = async (command) => {
      if (command.name === "workspace.busy") return { busy: false };
      if (command.name === "workspace.inspect") return inspectOk;
      if (command.name === "session.stop") return {};
      if (command.name === "workspace.remove") {
        const path = (command as { path?: string }).path ?? "";
        if (path === h.repo.get("s2").worktreePath) return { removed: true };
        throw new RunnerError("timeout", "Runner command workspace.remove timed out");
      }
      return {};
    };

    await h.cleanup.removeWorktree("s1", { force: false });
    const callsWhileWaiting = h.runner.removeCalls;
    const removed = await h.cleanup.sweep();
    expect(removed).toEqual(["s2"]);
    expect(h.repo.get("s2").worktreeRemovedAt).toBeTruthy();
    // s1 was not retried early; s2's removal is the only extra runner remove call.
    expect(h.runner.removeCalls).toBe(callsWhileWaiting + 1);
  });

  it("refuses to remove the worktree of a live session with queued messages", async () => {
    const h = harness({ hasPendingWork: (id) => id === "s1" });
    h.repo.add(session({ status: "idle", archivedAt: null }));
    h.runner.handler = script(async () => ({ removed: true }));

    const result = await h.cleanup.removeWorktree("s1", { force: false });
    expect(result.status).toBe("failed");
    expect(result.message).toContain("Active work");
    expect(h.runner.calls).not.toContain("workspace.remove");
  });

  it("marks a session whose worktree a removal took while a message queued", async () => {
    let queued = false;
    const h = harness({ hasPendingWork: () => queued });
    const dir = worktreeDir();
    h.repo.add(session({ worktreePath: dir, archivedAt: null }));
    // The message arrives while the removal already runs, after its guard.
    h.runner.handler = script(async () => {
      queued = true;
      rmSync(dir, { recursive: true, force: true });
      return { removed: true };
    });

    const result = await h.cleanup.removeWorktree("s1", { force: false });
    expect(result.status).toBe("removed");
    expect(h.repo.get("s1").workspace?.removedReason?.reason).toContain("queued");
  });

  it("cancels an in-flight removal at once instead of waiting out its deadline", async () => {
    const h = harness();
    h.repo.add(session());
    h.runner.handler = script(() => new Promise(() => undefined));

    const run = h.cleanup.removeWorktree("s1", { force: false, manual: true });
    for (let i = 0; i < 5_000 && !h.runner.calls.includes("workspace.remove"); i++)
      await new Promise((r) => setImmediate(r));
    expect(h.runner.calls).toContain("workspace.remove");

    h.cleanup.cancelRemoval("s1");
    await expect(run).resolves.toEqual({ status: "failed", message: "Removal cancelled" });
    expect(h.runner.removeCalls).toBe(1);
  });

  it("saves uncommitted changes to a recovery point and releases automatically (#637)", async () => {
    const h = harness();
    const dir = worktreeDir();
    h.repo.add(session({ worktreePath: dir }));
    const recovery = {
      head: "a".repeat(40),
      branch: "codeden/x",
      tree: "b".repeat(40),
      index: "c".repeat(40),
    };
    const reserves: Array<string | undefined> = [];
    h.runner.handler = script(removeFolder(dir), {
      "workspace.inspect": async (command) => {
        reserves.push((command as { reserve?: string }).reserve);
        return { ...inspectOk, changes: true, recovery };
      },
    });

    const archived = await h.cleanup.archive("s1");
    expect(archived.worktree.status).toBe("removed");
    // The plain removal asks the runner to save first: no person is needed for dirty work.
    expect(reserves).toEqual(["save"]);
    expect(h.repo.get("s1").worktreeRemovedAt).toBeTruthy();
    expect(h.repo.get("s1").workspace?.recovery).toMatchObject(recovery);
    expect(existsSync(dir)).toBe(false);
    expect(h.repo.get("s1").workspace?.cleanup).toBeUndefined();
    expect(h.inbox.items.size).toBe(0);
  });

  it("keeps a saved recovery point when a retry finds the checkout missing (#439)", async () => {
    const saved = {
      head: "a".repeat(40),
      branch: "codeden/x",
      tree: "b".repeat(40),
      index: "c".repeat(40),
    };
    // The missing checkout reports only the branch tip, a different tip, or nothing.
    for (const next of [
      { head: saved.head, branch: saved.branch },
      { head: "d".repeat(40), branch: saved.branch },
      undefined,
    ]) {
      const h = harness();
      h.repo.add(session({ workspace: { recovery: saved } }));
      h.runner.handler = script(async () => ({ removed: true }), {
        "workspace.inspect": async () => ({
          ...inspectOk,
          missing: true,
          changes: false,
          recovery: next,
        }),
      });

      const result = await h.cleanup.removeWorktree("s1", { force: false, manual: true });
      expect(result.status).toBe("removed");
      // The pinned tree/index stay reachable from the session's recovery point.
      expect(h.repo.get("s1").workspace?.recovery).toMatchObject({
        head: saved.head,
        tree: saved.tree,
        index: saved.index,
      });
    }
  });

  it("pushes the branch first when the owner asks, then releases", async () => {
    const h = harness();
    const dir = worktreeDir();
    h.repo.add(session({ worktreePath: dir, branch: "codeden/x" }));
    let pushed = false;
    h.runner.handler = script(removeFolder(dir), {
      "git.push": async () => {
        pushed = true;
        return { remote: "origin", branch: "codeden/x" };
      },
      "workspace.inspect": async () =>
        pushed
          ? inspectOk
          : {
              ...inspectOk,
              recovery: undefined,
              blocker: "Branch changed: 2 commits are not on origin. Push the branch.",
              blockerCode: "branch_changed",
            },
    });

    const kept = await h.cleanup.archive("s1");
    expect(kept.worktree.status).toBe("failed");
    expect(h.repo.get("s1").workspace?.cleanup?.blocker).toBe("unpushed_commits");
    expect(h.runner.calls).not.toContain("git.push");

    const resolved = await h.cleanup.storage.act({ sessionId: "s1", action: "push" });
    expect(resolved.ok).toBe(true);
    expect(h.runner.calls).toContain("git.push");
    expect(h.repo.get("s1").worktreeRemovedAt).toBeTruthy();
    expect(existsSync(dir)).toBe(false);
  });

  it("closes a worktree's tools on request, then removes it", async () => {
    const h = harness();
    const dir = worktreeDir();
    h.repo.add(session({ worktreePath: dir }));
    let busy = true;
    h.runner.handler = script(removeFolder(dir), {
      "workspace.busy": async () => ({ busy }),
      "workspace.tools": async () => {
        busy = false;
        return { terminals: 1, browsers: 1 };
      },
    });

    const kept = await h.cleanup.archive("s1");
    expect(kept.worktree.status).toBe("failed");
    expect(kept.worktree.message).toContain("terminal or browser");
    expect(h.repo.get("s1").workspace?.cleanup?.blocker).toBe("in_use");

    const resolved = await h.cleanup.storage.act({ sessionId: "s1", action: "close-tools" });
    expect(resolved.ok).toBe(true);
    expect(resolved.message).toContain("Closed 1 terminal and the browser");
    expect(h.repo.get("s1").worktreeRemovedAt).toBeTruthy();
    expect(existsSync(dir)).toBe(false);
  });
});

import { join } from "node:path";
import type { RunnerCommandName, RunnerCommandOf } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { McpTokenStore } from "../src/mcp/tokens";
import type { ProjectService } from "../src/services/projects/project-service";
import type { RunnerPort } from "../src/services/runner-port";
import { type LauncherDeps, SessionLauncher } from "../src/services/sessions/launcher";
import { sweepStalledStarts } from "../src/services/sessions/start-progress";
import { StartSlots } from "../src/services/sessions/start-slots";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

/**
 * A start's real steps can never be eternal (#5): a step that hangs hits its budget, the slot is
 * released, the session fails once with a clear reason, a second start of the same session never
 * runs, Retry starts the same session again, and the queue serves projects in order. Waiting for
 * a start slot has no deadline (#633): queued starts stay queued past every timeout and start as
 * slots free.
 */

type Command = RunnerCommandOf<RunnerCommandName>;
type Handler = (command: Command) => Promise<unknown>;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T = unknown>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let env: GithubEnv;
let slots: StartSlots;

beforeEach(() => {
  env = createGithubEnv();
  slots = new StartSlots(1);
});

afterEach(async () => {
  vi.useRealTimers();
  await env.close();
});

function launcherWith(runner: RunnerPort, extra: Partial<LauncherDeps> = {}): SessionLauncher {
  return new SessionLauncher({
    repo: env.repo,
    projects: { get: () => env.githubProject } as unknown as ProjectService,
    runner,
    inbox: env.inbox,
    home: env.dir,
    worktreesDir: join(env.dir, "wt"),
    orchestratorDir: join(env.dir, "orchestrator"),
    tokens: new McpTokenStore(env.db.db),
    startSlots: slots,
    ...extra,
  });
}

/** A runner whose commands answer from `handlers`, or promptly with a small default. */
function fakeRunner(handlers: Partial<Record<RunnerCommandName, Handler>> = {}) {
  const calls: string[] = [];
  const runner = {
    isConnected: () => true,
    runnerId: () => "r1",
    providers: () => [],
    mcpProxyUrl: () => null,
    waitForConnection: async () => true,
    request: (async (command: Command, _timeoutMs?: number) => {
      calls.push(command.name);
      const handler = handlers[command.name];
      if (handler) return handler(command);
      if (command.name === "workspace.prepare")
        return { cwd: join(env.dir, "wt"), created: true, setup: [] };
      if (command.name === "session.start") return { resumeToken: "resume-1" };
      return {};
    }) as RunnerPort["request"],
  } as unknown as RunnerPort;
  return { runner, calls };
}

describe("a start's deadline (#5)", () => {
  it("ends a hanging step at its budget: clear failure, runner stopped, slot released", async () => {
    vi.useFakeTimers();
    const hanging = deferred();
    const stops: string[] = [];
    const { runner, calls } = fakeRunner({
      "workspace.prepare": () => hanging.promise,
      "session.stop": async () => {
        stops.push("stop");
        return {};
      },
    });
    const launcher = launcherWith(runner, { startHardTimeoutMs: 100 });
    const session = env.addSession({ status: "starting" });
    void launcher.launch(session.id, { workspace: { mode: "worktree" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(env.repo.get(session.id).workspace?.starting?.step).toBe("workspace");

    await vi.advanceTimersByTimeAsync(100);
    const after = env.repo.get(session.id);
    expect(after.status).toBe("failed");
    // No marker left: the session is not "starting" with no timer behind it.
    expect(after.workspace?.starting).toBeUndefined();
    // The slot went back to the pool, and the runner was told to stop what it opened.
    expect(slots.busy("r1")).toBe(false);
    expect(stops).toEqual(["stop"]);
    const items = env.inbox.list({ sessionId: session.id });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "run_failed", status: "open" });
    expect(items[0]?.body).toMatch(/timed out/i);
    expect(items[0]?.body).toMatch(/Retry/);

    // The hanging step answering later changes nothing: no zombie start opens the session.
    hanging.resolve({ cwd: join(env.dir, "wt"), created: true, setup: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(env.repo.get(session.id).status).toBe("failed");
    expect(calls).not.toContain("session.start");
  });

  it("keeps a start waiting for a slot past every timeout, then starts it when the slot frees", async () => {
    vi.useFakeTimers();
    const held = await slots.acquire("r1");
    const { runner, calls } = fakeRunner();
    const launcher = launcherWith(runner, { startHardTimeoutMs: 10_000 });
    const session = env.addSession({ status: "starting" });
    const launching = launcher.launch(session.id, { workspace: { mode: "worktree" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(env.repo.get(session.id).workspace?.starting?.step).toBe("waiting");
    expect(slots.waitingFor("r1")).toBe(1);

    // Past the old queue budget (5-15 min), the no-progress window (10 min) and the hard wall
    // (30 min): the wait still never fails the start, and the queue still holds it.
    await vi.advanceTimersByTimeAsync(31 * 60_000);
    expect(env.repo.get(session.id).status).toBe("starting");
    expect(env.repo.get(session.id).workspace?.starting).toMatchObject({ step: "waiting" });
    expect(env.inbox.list({ sessionId: session.id })).toHaveLength(0);
    expect(slots.waitingFor("r1")).toBe(1);

    held();
    await launching;
    expect(env.repo.get(session.id).status).toBe("idle");
    expect(env.repo.get(session.id).workspace?.starting).toBeUndefined();
    expect(calls).toContain("workspace.prepare");
    expect(calls).toContain("session.start");
  });

  it("takes a stopped queued start out of the line, and it never opens", async () => {
    vi.useFakeTimers();
    const held = await slots.acquire("r1");
    const { runner, calls } = fakeRunner();
    const launcher = launcherWith(runner);
    const session = env.addSession({ status: "starting" });
    const launching = launcher.launch(session.id, { workspace: { mode: "worktree" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(slots.waitingFor("r1")).toBe(1);

    // Stop cancels the attempt: the wait ends, it leaves the line, and nothing opens.
    expect(launcher.cancel(session.id, "stopped")).toBe(true);
    await launching;
    expect(slots.waitingFor("r1")).toBe(0);
    held();
    expect(slots.busy("r1")).toBe(false);
    expect(calls).not.toContain("workspace.prepare");
    expect(calls).not.toContain("session.start");
    expect(env.inbox.list({ sessionId: session.id })).toHaveLength(0);
  });

  it("keeps more queued starts than slots queued past every timeout, and opens them in order", async () => {
    vi.useFakeTimers();
    const held = await slots.acquire("r1");
    const order: string[] = [];
    const { runner } = fakeRunner({
      "session.start": (command) => {
        if (command.name !== "session.start") return Promise.resolve({});
        order.push(command.sessionId);
        return Promise.resolve({ resumeToken: `resume-${command.sessionId}` });
      },
    });
    // Default hard wall (30 min): each start's hard clock counts from its slot, so the ones
    // queued behind the held slot outlast it while they wait.
    const launcher = launcherWith(runner);
    const first = env.addSession({ status: "starting" });
    const second = env.addSession({ status: "starting" });
    const third = env.addSession({ status: "starting" });
    const fourth = env.addSession({ status: "starting" });
    const sessions = [first, second, third, fourth];
    const launches = sessions.map((s) =>
      launcher.launch(s.id, { workspace: { mode: "worktree" } }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(slots.waitingFor("r1")).toBe(4);
    expect(env.repo.get(first.id).workspace?.starting).toMatchObject({ step: "waiting" });
    expect(env.repo.get(fourth.id).workspace?.starting).toMatchObject({
      step: "waiting",
      detail: "3 starts ahead",
    });

    // Past the old queue budget (15 min), the no-progress window (10 min) and the hard wall
    // (30 min): every queued start is still in line and the sweep leaves them all alone.
    await vi.advanceTimersByTimeAsync(31 * 60_000);
    expect(
      sweepStalledStarts({
        repo: env.repo,
        inbox: env.inbox,
        live: (id) => launcher.isStarting(id),
        cancel: (id) => void launcher.cancel(id, "superseded"),
      }),
    ).toEqual([]);
    for (const s of sessions) {
      const current = env.repo.get(s.id);
      expect(current.status).toBe("starting");
      expect(current.workspace?.starting).toMatchObject({ step: "waiting" });
      expect(current.workspace?.starting?.stalled).toBeUndefined();
      expect(env.inbox.list({ sessionId: s.id })).toHaveLength(0);
      expect(launcher.isStarting(s.id)).toBe(true);
    }
    expect(slots.waitingFor("r1")).toBe(4);

    // Slots free one at a time: each queued start opens in order.
    held();
    await Promise.all(launches);
    expect(order).toEqual(sessions.map((s) => s.id));
    for (const s of sessions) {
      const current = env.repo.get(s.id);
      expect(current.status).toBe("idle");
      expect(current.workspace?.starting).toBeUndefined();
      expect(launcher.isStarting(s.id)).toBe(false);
    }
    expect(slots.busy("r1")).toBe(false);
    expect(slots.waitingFor("r1")).toBe(0);
  });

  it("runs one start per session, and Retry starts it again", async () => {
    vi.useFakeTimers();
    const firstPrepare = deferred();
    let prepareCalls = 0;
    let startCalls = 0;
    const { runner } = fakeRunner({
      "workspace.prepare": () => {
        prepareCalls++;
        return prepareCalls === 1
          ? firstPrepare.promise
          : Promise.resolve({ cwd: join(env.dir, "wt"), created: true, setup: [] });
      },
      "session.start": async () => {
        startCalls++;
        return { resumeToken: "resume-2" };
      },
    });
    const launcher = launcherWith(runner, { startHardTimeoutMs: 100 });
    const session = env.addSession({ status: "starting" });
    void launcher.launch(session.id, { workspace: { mode: "worktree" } });
    await vi.advanceTimersByTimeAsync(0);

    // A second start of the same session starts nothing new.
    void launcher.launch(session.id, { workspace: { mode: "worktree" } });
    await expect(launcher.resume(env.repo.get(session.id))).rejects.toMatchObject({
      code: "session_exists",
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(prepareCalls).toBe(1);
    expect(startCalls).toBe(0);

    // The hanging step hits its budget.
    await vi.advanceTimersByTimeAsync(100);
    expect(env.repo.get(session.id).status).toBe("failed");

    // Retry (the inbox's Retry sends a message; resume is the same start) opens it now.
    await launcher.resume(env.repo.get(session.id));
    expect(prepareCalls).toBe(2);
    expect(startCalls).toBe(1);
    expect(env.repo.get(session.id).workspace?.starting).toBeUndefined();
    expect(slots.busy("r1")).toBe(false);
  });

  it("serves the queue in order across projects", async () => {
    vi.useFakeTimers();
    const held = await slots.acquire("r1");
    const order: string[] = [];
    const gates = new Map<string, Deferred<unknown>>();
    const { runner } = fakeRunner({
      "session.start": (command) => {
        if (command.name !== "session.start") return Promise.resolve({});
        order.push(command.sessionId);
        const gate = deferred();
        gates.set(command.sessionId, gate);
        return gate.promise;
      },
    });
    const launcher = launcherWith(runner, { startHardTimeoutMs: 20_000 });
    const a = env.addSession({ status: "starting", projectId: env.githubProject.id });
    const b = env.addSession({ status: "starting", projectId: env.localProject.id });
    const c = env.addSession({ status: "starting", projectId: env.githubProject.id });
    for (const s of [a, b, c]) void launcher.launch(s.id, { workspace: { mode: "worktree" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(slots.waitingFor("r1")).toBe(3);

    held();
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual([a.id]);
    gates.get(a.id)?.resolve({ resumeToken: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual([a.id, b.id]);
    gates.get(b.id)?.resolve({ resumeToken: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual([a.id, b.id, c.id]);
    gates.get(c.id)?.resolve({ resumeToken: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(slots.busy("r1")).toBe(false);
  });

  it("clears every timer when a start succeeds", async () => {
    vi.useFakeTimers();
    const before = vi.getTimerCount();
    const { runner } = fakeRunner();
    const launcher = launcherWith(runner);
    const session = env.addSession({ status: "starting" });
    void launcher.launch(session.id, { workspace: { mode: "worktree" } });
    await vi.advanceTimersByTimeAsync(0);
    const after = env.repo.get(session.id);
    expect(after.status).toBe("idle");
    expect(after.workspace?.starting).toBeUndefined();
    expect(slots.busy("r1")).toBe(false);
    expect(vi.getTimerCount()).toBe(before);
  });
});

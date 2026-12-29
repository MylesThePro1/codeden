import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agentEventToNewEvent,
  SESSION_SEND_FLOOR_MS,
  type Session,
  type UserInput,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import { RunnerCommandError, type RunnerRequestOptions } from "../src/runner/client";
import type { RunnerPort } from "../src/services/runner-port";
import type { SessionLauncher } from "../src/services/sessions/launcher";
import { Outbox } from "../src/services/sessions/outbox";
import { QueueService } from "../src/services/sessions/queue";
import { SessionRepo } from "../src/services/sessions/repo";
import { SessionService, type SessionServiceDeps } from "../src/services/sessions/session-service";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

let dir: string;
let database: Database;
let store: EventStore;
let repo: SessionRepo;
let outbox: Outbox;
const worktrees: string[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-outbox-"));
  database = openDatabase(join(dir, "codeden.db"));
  store = new EventStore(database.db);
  store.append([{ type: "session.created", sessionId: "s1", payload: { session: sampleSession } }]);
  repo = new SessionRepo(database.db, store);
  outbox = new Outbox(database.db, store);
});

afterEach(async () => {
  vi.useRealTimers();
  database.close();
  await removeTree(dir);
  for (const path of worktrees.splice(0)) await removeTree(path);
});

const input = (text: string): UserInput => ({ text, attachments: [] });
const texts = () => outbox.list("s1").map((m) => m.input.text);
const unavailable = () => new RunnerCommandError("runner_unavailable", "Runner is not connected");

/** A session service over the real repo and outbox, with a scripted runner. */
function service(opts: {
  status: Session["status"];
  send: (text: string) => Promise<void>;
  hosted?: { sessionId: string; state: "idle" | "running" | "closing" | "suspended" }[];
  /** What recreating a removed worktree does (default: nothing). */
  restore?: () => Promise<void>;
  /** Whether the runner is draining for a restart (default: never). */
  draining?: () => boolean;
}) {
  repo.update("s1", (s) => ({ ...s, status: opts.status }));
  const sent: string[] = [];
  /** What each send was given: its deadlines and phase hooks (#280). */
  const calls: Array<{ timeoutMs?: number; options?: RunnerRequestOptions }> = [];
  const runner = {
    isConnected: () => true,
    isDraining: () => opts.draining?.() ?? false,
    runnerId: () => "r1",
    providers: () => [],
    request: vi.fn(
      async (
        command: { name: string; input?: UserInput },
        timeoutMs?: number,
        options?: RunnerRequestOptions,
      ) => {
        if (command.name === "runner.status") {
          return {
            sessions: (opts.hosted ?? []).map((s) => ({
              ...s,
              providerId: "fake",
              resumeToken: null,
            })),
            ptys: [],
            journal: { lastSeq: 0, unacked: 0 },
            draining: false,
          };
        }
        if (command.name !== "session.send") return {};
        calls.push({ timeoutMs, options });
        await opts.send(command.input?.text ?? "");
        sent.push(command.input?.text ?? "");
        return {};
      },
    ),
  } as unknown as RunnerPort;
  const launcher = {
    fail: vi.fn(),
    resume: vi.fn(),
    restoreWorktree: vi.fn(opts.restore ?? (async () => {})),
  };
  const sessions = new SessionService({
    repo,
    runner,
    outbox,
    launcher: launcher as unknown as SessionLauncher,
    artifacts: {
      externalizeAttachments: (i: UserInput) => i,
      resolveAttachments: (i: UserInput) => i,
    },
    outboxRetryMs: 1_000,
  } as unknown as SessionServiceDeps);
  return { sessions, launcher, sent, calls };
}

describe("queued message delivery", () => {
  it("puts a message back in its place when the runner is away, and retries later", async () => {
    vi.useFakeTimers();
    let away = true;
    const { sessions, launcher, sent } = service({
      status: "idle",
      send: async () => {
        if (away) throw unavailable();
      },
    });
    outbox.push("s1", input("one"));
    outbox.push("s1", input("two"));

    await sessions.flushOutbox("s1");
    expect(texts()).toEqual(["one", "two"]);
    expect(launcher.fail).not.toHaveBeenCalled();
    expect(repo.get("s1").status).toBe("idle");
    // Delivery pauses instead of looping on the status change.
    await sessions.flushOutbox("s1");
    expect(sent).toEqual([]);

    away = false;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sent).toEqual(["one"]);
    expect(texts()).toEqual(["two"]);
  });

  it("splits a send's deadline: a wait allowance, then the send's own after dequeue (#280)", async () => {
    const { sessions, calls } = service({ status: "idle", send: async () => {} });
    outbox.push("s1", input("one"));
    await sessions.flushOutbox("s1");
    expect(calls).toHaveLength(1);
    const [call] = calls;
    // Both phases get at least the floor; the send's clock is re-armed from the progress.
    expect(call?.timeoutMs).toBeGreaterThanOrEqual(SESSION_SEND_FLOOR_MS);
    expect(call?.options?.rearmOnProgressMs).toBeGreaterThanOrEqual(SESSION_SEND_FLOOR_MS);
    expect(call?.options?.onProgress).toBeTypeOf("function");
  });

  it("holds a message while the runner drains, and delivers it once the runner is ready", async () => {
    let draining = true;
    const { sessions, launcher, sent } = service({
      status: "idle",
      send: async () => {
        if (draining) throw new RunnerCommandError("draining", "Runner is draining");
      },
    });
    outbox.push("s1", input("one"));
    await sessions.flushOutbox("s1");
    // Back in the queue, not failed: a drain is a restart, not a refusal.
    expect(texts()).toEqual(["one"]);
    expect(launcher.fail).not.toHaveBeenCalled();

    draining = false;
    sessions.releaseOutboxes();
    await sessions.flushOutbox("s1");
    expect(sent).toEqual(["one"]);
    expect(texts()).toEqual([]);
  });

  it("starts no new turn on a draining runner, so its drain can finish", async () => {
    let draining = true;
    const { sessions, launcher, sent, calls } = service({
      status: "idle",
      draining: () => draining,
      send: async () => {},
    });
    outbox.push("s1", input("from the PM"));
    await sessions.flushOutbox("s1");
    // Nothing reached the old runner; the message waits, and the session is not failed.
    expect(calls).toEqual([]);
    expect(texts()).toEqual(["from the PM"]);
    expect(launcher.fail).not.toHaveBeenCalled();
    expect(repo.get("s1").status).toBe("idle");

    draining = false;
    sessions.releaseOutboxes();
    await sessions.flushOutbox("s1");
    expect(sent).toEqual(["from the PM"]);
  });

  it("queues the user's own message during a restart instead of failing it", async () => {
    let draining = true;
    const { sessions, sent } = service({
      status: "idle",
      draining: () => draining,
      send: async () => {},
    });
    const result = await sessions.send("s1", { input: input("hello"), whenBusy: "queue" }, "user");
    expect(result).toEqual({ status: "queued" });
    expect(sent).toEqual([]);

    draining = false;
    sessions.releaseOutboxes();
    await sessions.flushOutbox("s1");
    expect(sent).toEqual(["hello"]);
  });

  it("delivers held messages as soon as the runner is ready again", async () => {
    let away = true;
    const { sessions, sent } = service({
      status: "idle",
      send: async () => {
        if (away) throw unavailable();
      },
    });
    outbox.push("s1", input("one"));
    await sessions.flushOutbox("s1");
    expect(texts()).toEqual(["one"]);

    away = false;
    sessions.releaseOutboxes();
    await sessions.flushOutbox("s1");
    expect(sent).toEqual(["one"]);
    expect(texts()).toEqual([]);
  });

  it("delivers the next queued message after a failed turn", async () => {
    const { sessions, sent } = service({ status: "failed", send: async () => {} });
    outbox.push("s1", input("after the failure"));
    await sessions.flushOutbox("s1");
    expect(sent).toEqual(["after the failure"]);
  });

  it("keeps the message and fails the session once on a delivery error that is not transient", async () => {
    const { sessions, launcher } = service({
      status: "idle",
      send: async () => {
        throw new RunnerCommandError("provider_error", "The provider refused");
      },
    });
    outbox.push("s1", input("one"));
    await sessions.flushOutbox("s1");
    expect(texts()).toEqual(["one"]);
    expect(launcher.fail).toHaveBeenCalledTimes(1);
    await sessions.flushOutbox("s1");
    expect(launcher.fail).toHaveBeenCalledTimes(1);
    // The hold says why, and it is a wait with an end, not a silent forever.
    expect(sessions.holdInfo("s1")).toMatchObject({ attempts: 1 });
    expect(sessions.holdInfo("s1")?.reason).toContain("The provider refused");
  });

  it("retries a failed delivery by itself: a permanent-looking failure never strands the queue", async () => {
    vi.useFakeTimers();
    let refuse = true;
    const { sessions, sent } = service({
      status: "idle",
      send: async () => {
        if (refuse) throw new RunnerCommandError("provider_error", "The provider refused");
      },
    });
    outbox.push("s1", input("one"));
    await sessions.flushOutbox("s1");
    expect(sent).toEqual([]);
    expect(sessions.holdInfo("s1")?.attempts).toBe(1);

    refuse = false;
    // No event and no manual retry: the hold's own backoff (retryMs × 4 for a refusal) retries.
    await vi.advanceTimersByTimeAsync(4_000);
    expect(sent).toEqual(["one"]);
    expect(texts()).toEqual([]);
    expect(sessions.holdInfo("s1")).toBeUndefined();
  });

  it("send now starts a turn even when a hold had paused delivery", async () => {
    let refuse = true;
    const { sessions, sent } = service({
      status: "idle",
      send: async () => {
        if (refuse) throw new RunnerCommandError("provider_error", "The provider refused");
      },
    });
    outbox.push("s1", input("one"));
    await sessions.flushOutbox("s1");
    expect(sessions.holdInfo("s1")).toBeDefined();
    expect(sent).toEqual([]);

    refuse = false;
    const queue = new QueueService({
      outbox,
      repo,
      sessions,
      artifacts: { artifactForPath: () => undefined },
      providers: () => [],
    });
    const one = outbox.peek("s1");
    if (!one) throw new Error("missing queued message");
    await expect(queue.sendNow("s1", one.id)).resolves.toEqual({ status: "sent" });
    expect(sent).toEqual(["one"]);
    expect(texts()).toEqual([]);
  });

  it("drains a queue left by a restart, holds and all gone", async () => {
    vi.useFakeTimers();
    const first = service({
      status: "idle",
      send: async () => {
        throw new RunnerCommandError("provider_error", "The provider refused");
      },
    });
    outbox.push("s1", input("one"));
    await first.sessions.flushOutbox("s1");
    expect(first.sessions.holdInfo("s1")).toBeDefined();

    // A restart: a new service over the same log has no holds and reconciles the queue.
    const second = service({ status: "idle", send: async () => {} });
    await second.sessions.reconcileQueued();
    expect(second.sent).toEqual(["one"]);
    expect(texts()).toEqual([]);
  });

  it("a send behind a phantom turn starts exactly one turn and clears the stranded entry", async () => {
    // A lost turn end left the session busy, with an old message queued behind it.
    const { sessions, sent } = service({ status: "waiting", send: async () => {} });
    const old = outbox.push(
      "s1",
      input("old"),
      "user",
      new Date(Date.now() - 5 * 60_000).toISOString(),
    );
    await expect(
      sessions.send("s1", { input: input("new"), whenBusy: "queue" }, "user"),
    ).resolves.toEqual({ status: "queued" });
    // Exactly one turn, for the oldest message; the new one waits behind it.
    expect(sent).toEqual(["old"]);
    expect(outbox.list("s1").map((m) => m.input.text)).toEqual(["new"]);
    expect(outbox.dequeuedReason("s1", old.id)).toBe("sent");
    expect(repo.get("s1").status).toBe("running");
  });

  it("reconciles an idle session's queue with no event to nudge it", async () => {
    const { sessions, sent } = service({ status: "idle", send: async () => {} });
    outbox.push("s1", input("one"));
    await sessions.reconcileQueued();
    expect(sent).toEqual(["one"]);
  });

  it("closes a turn the runner no longer has and delivers the queue", async () => {
    const { sessions, sent } = service({
      status: "running",
      hosted: [{ sessionId: "s1", state: "idle" }],
      send: async () => {},
    });
    outbox.push("s1", input("one"), "user", new Date(Date.now() - 5 * 60_000).toISOString());
    await sessions.reconcileQueued();
    // The lost turn was closed and the waiting message started its own turn.
    expect(sent).toEqual(["one"]);
    expect(texts()).toEqual([]);
    expect(repo.get("s1").status).toBe("running");
  });

  it("leaves a turn the runner is really running alone", async () => {
    const { sessions, sent } = service({
      status: "running",
      hosted: [{ sessionId: "s1", state: "running" }],
      send: async () => {},
    });
    outbox.push("s1", input("one"), "user", new Date(Date.now() - 5 * 60_000).toISOString());
    await sessions.reconcileQueued();
    expect(repo.get("s1").status).toBe("running");
    expect(sent).toEqual([]);
    expect(texts()).toEqual(["one"]);
  });

  it("a refused turn leaves no hold: the turn's end delivers the message", async () => {
    let turnRunning = true;
    const { sessions, sent } = service({
      status: "running",
      send: async () => {
        if (turnRunning) throw new RunnerCommandError("turn_running", "A turn is already running");
      },
    });
    outbox.push("s1", input("one"));
    await sessions.flushOutbox("s1");
    expect(texts()).toEqual(["one"]);
    expect(sessions.holdInfo("s1")).toBeUndefined();

    turnRunning = false;
    repo.update("s1", (s) => ({ ...s, status: "idle" }));
    await sessions.flushOutbox("s1");
    expect(sent).toEqual(["one"]);
  });

  it("queues a message from a PM or the orchestrator while the runner is away; the user's fails", async () => {
    const { sessions } = service({
      status: "idle",
      send: async () => {
        throw unavailable();
      },
    });
    await expect(
      sessions.send(
        "s1",
        { input: input("from the orchestrator"), whenBusy: "queue" },
        "orchestrator",
      ),
    ).resolves.toEqual({ status: "queued" });
    expect(outbox.list("s1").map((m) => [m.input.text, m.from])).toEqual([
      ["from the orchestrator", "orchestrator"],
    ]);
    await expect(
      sessions.send("s1", { input: input("from the user"), whenBusy: "queue" }, "user"),
    ).rejects.toMatchObject({ status: 503, code: "runner_unavailable" });
    // A wake (`reject`) is retried by its scheduler instead.
    await expect(
      sessions.send("s1", { input: input("wake"), whenBusy: "reject" }, "codeden"),
    ).rejects.toMatchObject({ code: "runner_unavailable" });
    expect(texts()).toEqual(["from the orchestrator"]);
  });
});

describe("a provider reports that its conversation is still running (#657)", () => {
  it("queues the follow-up instead of failing it", async () => {
    const { sessions } = service({
      status: "idle",
      send: async () => {
        throw new RunnerCommandError(
          "command_failed",
          "This conversation is still running. Wait for it to finish",
        );
      },
    });

    await expect(
      sessions.send("s1", { input: input("follow up"), whenBusy: "queue" }, "user"),
    ).resolves.toEqual({ status: "queued" });
    expect(texts()).toEqual(["follow up"]);
  });
});

describe("a send the runner answers too late (#657)", () => {
  const timeout = () => new RunnerCommandError("timeout", "Runner command session.send timed out");
  let turns = 0;
  /** The runner starts the turn and its events reach the server, but the answer doesn't. */
  const startsThenTimesOut = async () => {
    turns += 1;
    store.append([
      agentEventToNewEvent("s1", { type: "thread.started", thread: { id: "t1" } }),
      agentEventToNewEvent("s1", { type: "turn.started", threadId: "t1", turnId: `u${turns}` }),
    ]);
    throw timeout();
  };

  it("counts a queued message as delivered once its turn started: no idle session, no resend", async () => {
    const { sessions, launcher } = service({ status: "idle", send: startsThenTimesOut });
    const one = outbox.push("s1", input("one"), "orchestrator");
    outbox.push("s1", input("two"), "automation");

    await sessions.flushOutbox("s1");
    expect(repo.get("s1").status).toBe("running");
    expect(texts()).toEqual(["two"]);
    expect(launcher.fail).not.toHaveBeenCalled();
    expect(outbox.dequeuedReason("s1", one.id)).toBe("sent");

    // Not held: the turn's end delivers the next message at once, with no retry wait.
    repo.update("s1", (s) => ({ ...s, status: "idle" }));
    await sessions.flushOutbox("s1");
    expect(texts()).toEqual([]);
  });

  it("answers the sender `sent` when the turn its message started is already running", async () => {
    const { sessions } = service({ status: "idle", send: startsThenTimesOut });
    await expect(
      sessions.send("s1", { input: input("hello"), whenBusy: "queue" }, "user"),
    ).resolves.toEqual({ status: "sent" });
    expect(repo.get("s1").status).toBe("running");
    expect(texts()).toEqual([]);
  });

  it("still puts the message back when no turn started", async () => {
    const { sessions } = service({
      status: "idle",
      send: async () => {
        throw timeout();
      },
    });
    outbox.push("s1", input("one"), "orchestrator");
    await sessions.flushOutbox("s1");
    expect(repo.get("s1").status).toBe("idle");
    expect(texts()).toEqual(["one"]);
  });
});

describe("repeated requests while a turn runs (#657)", () => {
  it("queues a message waiting word for word from the same sender once; the user's always", async () => {
    const { sessions, sent } = service({ status: "running", send: async () => {} });
    const send = (text: string, from: "orchestrator" | "automation" | "user") =>
      sessions.send("s1", { input: input(text), whenBusy: "queue" }, from);

    for (const [text, from] of [
      ["status?", "orchestrator"],
      ["status?", "orchestrator"],
      ["status?", "automation"],
      ["status?", "user"],
      ["status?", "user"],
      ["status of #12?", "orchestrator"],
      ["status?", "automation"],
    ] as const) {
      await expect(send(text, from)).resolves.toEqual({ status: "queued" });
    }
    expect(outbox.list("s1").map((m) => [m.input.text, m.from])).toEqual([
      ["status?", "orchestrator"],
      ["status?", "automation"],
      ["status?", "user"],
      ["status?", "user"],
      ["status of #12?", "orchestrator"],
    ]);

    // Once delivered, the same request queues again.
    repo.update("s1", (s) => ({ ...s, status: "idle" }));
    await sessions.flushOutbox("s1");
    expect(sent).toEqual(["status?"]);
    repo.update("s1", (s) => ({ ...s, status: "running" }));
    await send("status?", "orchestrator");
    expect(outbox.list("s1").map((m) => m.from)).toEqual([
      "automation",
      "user",
      "user",
      "orchestrator",
      "orchestrator",
    ]);
  });
});

describe("decorated input", () => {
  it("tells the decorator whether the runner took the turn", async () => {
    let away = true;
    const { sessions, sent } = service({
      status: "idle",
      send: async () => {
        if (away) throw unavailable();
      },
    });
    const delivered = vi.fn();
    const failed = vi.fn();
    sessions.setInputDecorator((_session, raw) => ({
      input: { ...raw, text: `digest\n\n${raw.text}` },
      delivered,
      failed,
    }));
    await expect(
      sessions.send("s1", { input: input("hello"), whenBusy: "queue" }, "user"),
    ).rejects.toMatchObject({ code: "runner_unavailable" });
    expect(failed).toHaveBeenCalledTimes(1);
    expect(delivered).not.toHaveBeenCalled();

    away = false;
    await sessions.send("s1", { input: input("hello"), whenBusy: "queue" }, "user");
    expect(sent).toEqual(["digest\n\nhello"]);
    expect(delivered).toHaveBeenCalledTimes(1);
    expect(failed).toHaveBeenCalledTimes(1);
  });
});

describe("a queued message whose worktree is gone", () => {
  /** A real worktree folder, cleaned up with the test. */
  function worktreeDir(): string {
    const path = mkdtempSync(join(tmpdir(), "codeden-wt-"));
    worktrees.push(path);
    return path;
  }

  function ownWorktree(path: string) {
    repo.update("s1", (s) => ({ ...s, worktreePath: path, cwd: path, branch: "codeden/x" }));
  }

  it("recreates the worktree once, then sends the queued message", async () => {
    const path = worktreeDir();
    ownWorktree(path);
    rmSync(path, { recursive: true, force: true });
    const { sessions, launcher, sent } = service({
      status: "idle",
      send: async () => {},
      restore: async () => {
        mkdirSync(path, { recursive: true });
        repo.update("s1", (s) => ({ ...s, worktreeRemovedAt: null }));
      },
    });
    outbox.push("s1", input("one"));

    await sessions.flushOutbox("s1");
    expect(launcher.restoreWorktree).toHaveBeenCalledTimes(1);
    expect(sent).toEqual(["one"]);
    expect(texts()).toEqual([]);
    expect(sessions.holdInfo("s1")).toBeUndefined();
  });

  it("stops with a reason after one failed recreate, never retrying forever", async () => {
    vi.useFakeTimers();
    const path = worktreeDir();
    ownWorktree(path);
    rmSync(path, { recursive: true, force: true });
    const { sessions, launcher, sent } = service({
      status: "idle",
      send: async () => {},
      restore: async () => {
        throw new Error(
          "The original branch is missing. Select a recovery point before continuing.",
        );
      },
    });
    outbox.push("s1", input("one"));

    await sessions.flushOutbox("s1");
    const hold = sessions.holdInfo("s1");
    expect(hold?.state).toBe("failed");
    expect(hold?.reason).toContain("could not be recreated");
    expect(hold?.reason).toContain("branch is missing");
    // The session keeps the reason, so its removed checkout is accounted for.
    expect(repo.get("s1").worktreeRemovedAt).toBeTruthy();
    expect(repo.get("s1").workspace?.removedReason?.reason).toContain("no longer exists");

    // Neither another delivery pass nor any timer tries again by itself.
    await sessions.flushOutbox("s1");
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(launcher.restoreWorktree).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);
    expect(texts()).toEqual(["one"]);
  });

  it("recovers from a runner's cwd_missing answer and delivers", async () => {
    const path = worktreeDir();
    ownWorktree(path);
    let first = true;
    const { sessions, launcher, sent } = service({
      status: "idle",
      send: async () => {
        if (!first) return;
        first = false;
        throw new RunnerCommandError("cwd_missing", `${path} does not exist on this runner`);
      },
      restore: async () => {
        repo.update("s1", (s) => ({ ...s, worktreeRemovedAt: null }));
      },
    });
    outbox.push("s1", input("one"));

    await sessions.flushOutbox("s1");
    expect(launcher.restoreWorktree).toHaveBeenCalledTimes(1);
    expect(sent).toEqual(["one"]);
    expect(sessions.holdInfo("s1")).toBeUndefined();
  });

  it("stops retrying after the hold's attempts run out; only an explicit retry tries again", async () => {
    vi.useFakeTimers();
    let tries = 0;
    const { sessions } = service({
      status: "idle",
      send: async () => {
        tries += 1;
        throw new RunnerCommandError("provider_error", "The provider refused");
      },
    });
    outbox.push("s1", input("one"));
    await sessions.flushOutbox("s1");
    for (let i = 0; i < 20 && sessions.holdInfo("s1")?.state !== "failed"; i++) {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    }
    expect(sessions.holdInfo("s1")).toMatchObject({ state: "failed" });
    const tried = tries;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(tries).toBe(tried);

    // Send now is the one explicit retry.
    sessions.releaseQueueHold("s1");
    await sessions.flushOutbox("s1");
    expect(tries).toBe(tried + 1);
  });
});

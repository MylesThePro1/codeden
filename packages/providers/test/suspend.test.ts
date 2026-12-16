import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Query } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent, SessionOptions } from "@codeden/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaudeSession } from "../src/claude/session";
import { CodexAdapter } from "../src/codex/adapter";
import { FakeProvider } from "../src/fake/adapter";
import { chunk, fakeAcp, isTurnEnd, permission } from "./support/fake-acp";

/**
 * Idle suspension (#99): `ProviderSession.suspend()` releases the resident process/query and
 * the next send resumes the same conversation. OpenCode's own cases live in
 * `opencode-session.test.ts`; these cover Claude (fake SDK query), Codex (fake app-server
 * process), ACP/Cursor (stub agent process) and the Fake provider.
 */

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Wait for a condition, saying what it waited for (Inside Vitest's per-test timeout). */
async function waitFor(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const rootEnds = (events: AgentEvent[]) =>
  events.filter((e) => isTurnEnd(e) && e.threadId.endsWith(":thread-root"));

const suspendedNotices = (events: AgentEvent[]) =>
  events.filter(
    (e) =>
      e.type === "item.completed" &&
      e.item.kind === "notice" &&
      e.item.code === "provider_suspended",
  );

// --------------------------------------------------------------------------- Claude

interface FakeClaudeQuery {
  close: () => void;
  closed: boolean;
  options: Record<string, unknown>;
}

/**
 * A stand-in for the SDK's `query()`: each prompt yields an init (same session id), one
 * assistant text and a result — a whole turn. `holdResult` keeps a turn open until released.
 */
function fakeClaudeSdk(opts: { noInit?: boolean; backgroundTask?: boolean } = {}) {
  const launches: FakeClaudeQuery[] = [];
  let releaseResult = () => {};
  let resultGate = Promise.resolve();
  let releaseTask = () => {};
  const taskGate = new Promise<void>((resolve) => {
    releaseTask = resolve;
  });
  const query = ((params: { prompt: AsyncIterable<unknown>; options: Record<string, unknown> }) => {
    let finish = () => {};
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const record: FakeClaudeQuery = {
      close: () => finish(),
      closed: false,
      options: params.options,
    };
    const close = record.close;
    record.close = () => {
      record.closed = true;
      close();
    };
    launches.push(record);
    const q = {
      [Symbol.asyncIterator]: async function* () {
        for await (const _prompt of params.prompt) {
          if (!opts.noInit) {
            yield { type: "system", subtype: "init", session_id: "claude-1", model: "claude-x" };
          }
          yield {
            type: "assistant",
            message: { id: "m1", content: [{ type: "text", text: "Hi" }], usage: {} },
            parent_tool_use_id: null,
          };
          if (opts.backgroundTask) {
            yield {
              type: "system",
              subtype: "task_started",
              task_id: "task-1",
              tool_use_id: "bash-1",
              description: "sleep 100",
            };
          }
          await resultGate;
          yield {
            type: "result",
            subtype: "success",
            is_error: false,
            stop_reason: "end_turn",
            session_id: "claude-1",
          };
          if (opts.backgroundTask) {
            await taskGate;
            yield {
              type: "system",
              subtype: "task_notification",
              task_id: "task-1",
              status: "completed",
            };
          }
        }
        await done;
      },
      setPermissionMode: async () => undefined,
      setModel: async () => undefined,
      applyFlagSettings: async () => undefined,
      interrupt: async () => undefined,
      supportedModels: async () => [],
      supportedCommands: async () => [],
      mcpServerStatus: async () => [],
      close: record.close,
    };
    return q as unknown as Query;
  }) as unknown as ConstructorParameters<typeof ClaudeSession>[1]["query"];
  return {
    query,
    launches,
    /** Hold the next result (and any after) until `release`. */
    hold: () => {
      resultGate = new Promise<void>((resolve) => {
        releaseResult = resolve;
      });
    },
    release: () => releaseResult(),
    /** Let the background task's notification through (its turn already ended). */
    releaseTask: () => releaseTask(),
  };
}

const claudeBase: SessionOptions = {
  sessionId: "s-suspend",
  role: "agent",
  cwd: import.meta.dirname,
  autonomy: "auto",
  mcpServers: [],
  additionalDirectories: [],
  planMode: false,
};

describe("Claude idle suspension", () => {
  const sessions: ClaudeSession[] = [];
  afterEach(async () => {
    await Promise.all(sessions.splice(0).map((s) => s.close()));
  });

  function openClaude(sdk: ReturnType<typeof fakeClaudeSdk>) {
    const events: AgentEvent[] = [];
    const session = new ClaudeSession(
      { ...claudeBase },
      {
        executable: { kind: "native", path: "/bin/claude" } as never,
        query: sdk.query,
      },
    );
    sessions.push(session);
    void (async () => {
      for await (const e of session.events) events.push(e);
    })();
    return { session, events };
  }

  it("suspend ends the query; the next send resumes the same conversation with a notice", async () => {
    const sdk = fakeClaudeSdk();
    const { session, events } = openClaude(sdk);
    await session.send({ text: "hello", attachments: [] });
    await waitFor(() => rootEnds(events).length === 1, "first turn to end");
    expect(session.resumeToken()).toBe("claude-1");
    const first = sdk.launches[0];
    expect(first?.closed).toBe(false);

    await session.suspend?.();
    expect(first?.closed).toBe(true);
    expect(sdk.launches).toHaveLength(1);

    const before = events.length;
    await session.send({ text: "again", attachments: [] });
    await waitFor(() => rootEnds(events).length === 2, "second turn to end");
    expect(session.resumeToken()).toBe("claude-1");
    // A fresh query, resuming claude-1 rather than starting over.
    expect(sdk.launches).toHaveLength(2);
    expect(sdk.launches[1]?.options.resume).toBe("claude-1");
    expect(suspendedNotices(events.slice(before))).toHaveLength(1);
    // The suspended query's end was not read as a crash.
    expect(events.some((e) => e.type === "turn.failed")).toBe(false);
  });

  it("never suspends during a running turn", async () => {
    const sdk = fakeClaudeSdk();
    const { session, events } = openClaude(sdk);
    sdk.hold();
    await session.send({ text: "hello", attachments: [] });
    await waitFor(() => events.some((e) => e.type === "turn.started"), "turn to start");
    await expect(session.suspend?.()).rejects.toMatchObject({ code: "busy" });
    expect(sdk.launches[0]?.closed).toBe(false);
    sdk.release();
    await waitFor(() => rootEnds(events).length === 1, "turn to end");
    await session.suspend?.();
    expect(sdk.launches[0]?.closed).toBe(true);
  });

  it("never suspends while a background (non-subagent) task outlives its turn", async () => {
    const sdk = fakeClaudeSdk({ backgroundTask: true });
    const { session, events } = openClaude(sdk);
    await session.send({ text: "hello", attachments: [] });
    await waitFor(() => rootEnds(events).length === 1, "turn to end");
    await expect(session.suspend?.()).rejects.toMatchObject({ code: "busy" });
    expect(sdk.launches[0]?.closed).toBe(false);
    sdk.releaseTask();
    // Once the notification is pumped through, suspending works.
    const deadline = Date.now() + 8000;
    for (;;) {
      try {
        await session.suspend?.();
        break;
      } catch {
        if (Date.now() > deadline) throw new Error("suspend never succeeded after notification");
        await new Promise((r) => setTimeout(r, 10));
      }
    }
    expect(sdk.launches[0]?.closed).toBe(true);
  });

  it("never suspends without a resume token (nothing to resume yet)", async () => {
    const sdk = fakeClaudeSdk({ noInit: true });
    const { session } = openClaude(sdk);
    await expect(session.suspend?.()).rejects.toMatchObject({ code: "busy" });
    expect(sdk.launches[0]?.closed).toBe(false);
  });
});

// --------------------------------------------------------------------------- Codex

const fakeCodex = {
  kind: "node-script" as const,
  path: process.execPath,
  script: join(import.meta.dirname, "fixtures", "fake-codex", "app-server.mjs"),
};

const codexBase: SessionOptions = {
  sessionId: "s-codex-suspend",
  role: "agent",
  cwd: tmpdir(),
  autonomy: "auto",
  mcpServers: [],
  additionalDirectories: [],
  planMode: false,
};

describe("Codex idle suspension", () => {
  const sessions: { close(): Promise<void> }[] = [];
  const envKeys = [
    "FAKE_CODEX_LOG",
    "FAKE_CODEX_ARCHIVE",
    "FAKE_CODEX_REQUESTS",
    "FAKE_CODEX_PIDFILE",
    "FAKE_CODEX_ARCHIVE_DELAY_MS",
  ];
  afterEach(async () => {
    await Promise.all(sessions.splice(0).map((s) => s.close()));
    for (const key of envKeys) delete process.env[key];
  });

  function codexHome(archived: string[] = []) {
    const dir = mkdtempSync(join(tmpdir(), "codeden-codex-suspend-"));
    const archive = join(dir, "archived.json");
    const pidfile = join(dir, "pids.txt");
    writeFileSync(archive, JSON.stringify(archived));
    process.env.FAKE_CODEX_LOG = join(dir, "log.jsonl");
    process.env.FAKE_CODEX_ARCHIVE = archive;
    process.env.FAKE_CODEX_PIDFILE = pidfile;
    return { dir, archive, pidfile };
  }

  const pidsOf = (pidfile: string) =>
    (existsSync(pidfile) ? readFileSync(pidfile, "utf8") : "")
      .split("\n")
      .map((line) => Number(line.trim()))
      .filter((n) => n > 0);

  const archivedIds = (archive: string): string[] =>
    existsSync(archive) ? (JSON.parse(readFileSync(archive, "utf8")) as string[]) : [];

  async function openCodex() {
    const session = await new CodexAdapter({ executable: fakeCodex }).openSession({ ...codexBase });
    const provider = session as unknown as { suspend?: () => Promise<void> };
    sessions.push(session);
    const events: AgentEvent[] = [];
    void (async () => {
      for await (const e of session.events) events.push(e);
    })();
    return { session, events, suspend: provider.suspend?.bind(session) };
  }

  it("suspend archives the thread and ends the app-server; the next send resumes it", async () => {
    const { archive, pidfile } = codexHome();
    const { session, events, suspend } = await openCodex();
    await session.send({ text: "hello", attachments: [] });
    await waitFor(() => rootEnds(events).length === 1, "turn to end");
    expect(session.resumeToken()).toBe("thread-1");
    await waitFor(() => archivedIds(archive).includes("thread-1"), "thread to be archived");
    const [firstPid] = pidsOf(pidfile);
    expect(firstPid).toBeGreaterThan(0);

    await suspend?.();
    await waitFor(() => !alive(firstPid as number), "app-server to exit");
    expect(events.some((e) => e.type === "turn.failed")).toBe(false);
    expect(session.resumeToken()).toBe("thread-1");

    await session.send({ text: "again", attachments: [] });
    await waitFor(() => rootEnds(events).length === 2, "second turn to end");
    expect(session.resumeToken()).toBe("thread-1");
    expect(suspendedNotices(events)).toHaveLength(1);
    const pids = pidsOf(pidfile);
    expect(pids).toHaveLength(2);
    expect(pids[1]).not.toBe(firstPid);
    // Two real app-server boots: a busy machine needs more than the default timeout.
  }, 20_000);

  it("never suspends a session whose agent spawned sub-agents", async () => {
    const { archive, pidfile } = codexHome();
    const scripted = join(mkdtempSync(join(tmpdir(), "codeden-codex-suspend-")), "spawn.json");
    writeFileSync(
      scripted,
      JSON.stringify([
        {
          method: "item/started",
          notify: true,
          params: {
            item: {
              type: "collabAgentToolCall",
              id: "call-spawn",
              tool: "spawnAgent",
              status: "inProgress",
              senderThreadId: "thread-1",
              receiverThreadIds: [],
              prompt: "Find every caller",
              model: null,
              reasoningEffort: null,
              agentsStates: {},
            },
          },
        },
      ]),
    );
    process.env.FAKE_CODEX_REQUESTS = scripted;
    const { session, events, suspend } = await openCodex();
    await session.send({ text: "Use a helper", attachments: [] });
    await waitFor(() => rootEnds(events).length === 1, "turn to end");
    await new Promise((r) => setTimeout(r, 200));
    await expect(suspend?.()).rejects.toMatchObject({ code: "busy" });
    const [pid] = pidsOf(pidfile);
    expect(alive(pid as number)).toBe(true);
    await session.close();
    expect(archivedIds(archive)).toEqual(["thread-1"]);
  }, 20_000);

  it("a send arriving while suspend archives unparks the thread itself, and suspend refuses", async () => {
    const { pidfile } = codexHome();
    process.env.FAKE_CODEX_ARCHIVE_DELAY_MS = "2000";
    const { session, events, suspend } = await openCodex();
    const suspending = suspend?.();
    const settled = suspending?.then(
      () => null,
      (e: unknown) => e,
    );
    // The archive is still in flight (2 s): this send unparks on the same app-server.
    await session.send({ text: "hello", attachments: [] });
    await expect(settled).resolves.toMatchObject({ code: "busy" });
    await waitFor(() => rootEnds(events).length === 1, "turn to end");
    expect(session.resumeToken()).toBe("thread-1");
    const [pid] = pidsOf(pidfile);
    expect(alive(pid as number)).toBe(true);
  }, 20_000);
});

// --------------------------------------------------------------------------- ACP (Cursor stub)

describe("ACP idle suspension", () => {
  const acp = fakeAcp();
  const { logged, open } = acp;

  it("suspend ends the agent process; the next send loads the same session", async () => {
    const pidfile = join(acp.dir, "pids.txt");
    const { session, reader } = await open([chunk("Hi."), { stopReason: "end_turn" }], {
      env: { FAKE_ACP_PIDFILE: pidfile },
    });
    await reader.turn("hello");
    expect(session.resumeToken()).toBe("sess-1");
    const [firstPid] = (existsSync(pidfile) ? readFileSync(pidfile, "utf8") : "")
      .split("\n")
      .map((line) => Number(line.trim()))
      .filter((n) => n > 0);
    expect(firstPid).toBeGreaterThan(0);

    await session.suspend?.();
    await waitFor(() => !alive(firstPid as number), "agent to exit");
    expect(reader.all.some((e) => e.type === "turn.failed")).toBe(false);

    const events = await reader.turn("again");
    expect(events.at(-1)).toMatchObject({ type: "turn.completed" });
    expect(session.resumeToken()).toBe("sess-1");
    // Resumed through session/load (not a new session) in a fresh process.
    expect(logged("session/load").filter((m) => m.params.sessionId === "sess-1")).toHaveLength(1);
    expect(logged("session/new")).toHaveLength(1);
    expect(suspendedNotices(events)).toHaveLength(1);
    // Two real agent boots: a busy machine needs more than the default timeout.
  }, 20_000);

  it("never suspends while an approval is open", async () => {
    const { session, reader } = await open(
      [
        permission({
          toolCallId: "w",
          kind: "execute",
          title: "rm",
          rawInput: { command: "rm -rf /tmp/x" },
        }),
        chunk("Done."),
        { stopReason: "end_turn" },
      ],
      { autonomy: "supervised" },
    );
    reader.answer = () => undefined; // held open
    await session.send({ text: "Clean up", attachments: [] });
    const asked = await reader.until(
      (e) => e.type === "item.started" && e.item.kind === "approval_request",
    );
    await expect(session.suspend?.()).rejects.toMatchObject({ code: "busy" });
    if (asked.type === "item.started" && asked.item.kind === "approval_request") {
      await session.respond(asked.item.requestId, { kind: "approval", decision: "allow_once" });
    }
    await reader.until(isTurnEnd);
    await session.suspend?.();
  }, 20_000);
});

// --------------------------------------------------------------------------- Fake

describe("Fake idle suspension", () => {
  it("records the suspension and refuses during an approval-waiting turn", async () => {
    const adapter = new FakeProvider();
    const session = await adapter.openSession({ ...codexBase, sessionId: "s-fake-suspend" });
    const events: AgentEvent[] = [];
    void (async () => {
      for await (const e of session.events) events.push(e);
    })();
    try {
      await session.suspend?.();
      await session.send({ text: "hello", attachments: [] });
      await vi.waitFor(() => expect(rootEnds(events).length).toBe(1), { timeout: 3000 });
      expect(suspendedNotices(events)).toHaveLength(1);
      expect(session.resumeToken()).toBe("fake-s-fake-suspend");

      await session.send({ text: "please [approval]", attachments: [] });
      await vi.waitFor(
        () =>
          expect(
            events.some((e) => e.type === "item.started" && e.item.kind === "approval_request"),
          ).toBe(true),
        { timeout: 3000 },
      );
      await expect(session.suspend?.()).rejects.toMatchObject({ code: "busy" });
      const asked = events.find(
        (e) => e.type === "item.started" && e.item.kind === "approval_request",
      );
      if (asked?.type === "item.started" && asked.item.kind === "approval_request") {
        await session.respond(asked.item.requestId, { kind: "approval", decision: "allow_once" });
      }
      await vi.waitFor(() => expect(rootEnds(events).length).toBe(2), { timeout: 3000 });
    } finally {
      await session.close();
    }
  });
});

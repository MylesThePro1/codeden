import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, ItemOf, SessionOptions } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProviderSession } from "../src/adapter";
import { OpenCodeAdapter, type OpenCodeAdapterOptions } from "../src/opencode/adapter";
import { classifyOpenCodeError } from "../src/opencode/errors";
import type { OpenCodeUtilityModel } from "../src/opencode/one-shot";
import { validateEventStream } from "../src/replay/validate";

const fakeOpenCode = {
  kind: "node-script" as const,
  path: process.execPath,
  script: join(import.meta.dirname, "fixtures", "fake-opencode", "opencode.mjs"),
};

type Logged = {
  pid: number;
  kind: string;
  method?: string;
  path?: string;
  query?: string;
  body?: Record<string, unknown>;
  config?: Record<string, unknown>;
  hasPassword?: boolean;
  electron?: string | null;
  extraEnv?: string | null;
};

let dir: string;
const logFile = () => join(dir, "requests.log");
const logged = (): Logged[] =>
  existsSync(logFile())
    ? readFileSync(logFile(), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
const requests = (path: RegExp, method?: string) =>
  logged().filter(
    (r) => r.kind === "request" && path.test(r.path ?? "") && (!method || r.method === method),
  );

function options(extra: Partial<SessionOptions> = {}): SessionOptions {
  return {
    sessionId: "s1",
    role: "agent",
    cwd: dir,
    autonomy: "auto",
    mcpServers: [],
    additionalDirectories: [],
    planMode: false,
    ...extra,
  };
}

const isRootEnd = (e: AgentEvent) =>
  (e.type === "turn.completed" || e.type === "turn.failed" || e.type === "turn.interrupted") &&
  e.threadId.endsWith(":thread-root");

/** Reads a session's events; answers approvals and questions with `answer`. */
class Reader {
  readonly all: AgentEvent[] = [];
  private readonly it: AsyncIterator<AgentEvent>;
  answer: (item: ItemOf<"approval_request"> | ItemOf<"user_question">) => unknown = () => ({
    kind: "approval",
    decision: "allow_once",
  });

  constructor(private readonly session: ProviderSession) {
    this.it = session.events[Symbol.asyncIterator]();
  }

  async until(match: (e: AgentEvent) => boolean, timeoutMs = 8000): Promise<AgentEvent> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const next = await Promise.race([
        this.it.next(),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error("timed out waiting for an event")),
            deadline - Date.now(),
          ),
        ),
      ]);
      if (next.done) throw new Error("event stream ended");
      const e = next.value;
      this.all.push(e);
      if (
        e.type === "item.started" &&
        (e.item.kind === "approval_request" || e.item.kind === "user_question")
      ) {
        const response = this.answer(e.item);
        // biome-ignore lint/suspicious/noExplicitAny: test helper
        if (response) await this.session.respond(e.item.requestId, response as any);
      }
      if (match(e)) return e;
    }
  }

  async turn(text: string): Promise<AgentEvent[]> {
    const from = this.all.length;
    await this.session.send({ text, attachments: [] });
    await this.until(isRootEnd);
    return this.all.slice(from);
  }
}

const sessions: ProviderSession[] = [];
/** The fake's lists are complete at once: settle them in milliseconds, not the product's ~1.6 s. */
const catalog = { pollMs: 10, settlePolls: 2 };
const adapter = (extra: Partial<OpenCodeAdapterOptions> = {}) =>
  new OpenCodeAdapter({ executable: fakeOpenCode, noGuardPlugin: true, catalog, ...extra });

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Wait for a condition the fake server's log shows (a process exits on its own time). */
async function waitFor(check: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for the fake server");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function open(extra: Partial<SessionOptions> = {}, a = adapter()) {
  const session = await a.openSession(options(extra));
  sessions.push(session);
  return { session, reader: new Reader(session) };
}

const completed = (events: AgentEvent[], kind: string) =>
  events.filter(
    (e): e is Extract<AgentEvent, { type: "item.completed" }> =>
      e.type === "item.completed" && e.item.kind === kind,
  );

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-opencode-"));
  process.env.FAKE_OPENCODE_LOG = logFile();
  process.env.FAKE_OPENCODE_STATE = join(dir, "state.json");
});

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
  delete process.env.FAKE_OPENCODE_LOG;
  delete process.env.FAKE_OPENCODE_STATE;
  delete process.env.FAKE_OPENCODE_MODE;
  delete process.env.FAKE_OPENCODE_MODELS_DELAY_MS;
  delete process.env.FAKE_OPENCODE_URL_DELAY_MS;
});

describe("OpenCode session", () => {
  it("creates the session in the worktree with CodeDen's rules, model and instructions", async () => {
    const { session, reader } = await open({
      model: "anthropic/claude-opus-5-5",
      effort: "high",
      systemPrompt: "You are a CodeDen agent.",
      env: { CODEDEN_TEST_EXTRA: "yes" },
    });
    await reader.until((e) => e.type === "session.updated" && !!e.resumeToken);
    const create = requests(/^\/api\/session$/, "POST")[0];
    expect(create?.body).toMatchObject({
      location: { directory: dir },
      model: { providerID: "anthropic", id: "claude-opus-5-5", variant: "high" },
      permissions: expect.arrayContaining([
        { action: "edit", resource: "*", effect: "ask" },
        { action: "shell", resource: "*", effect: "ask" },
        { action: "external_directory", resource: "*", effect: "ask" },
      ]),
    });
    expect(requests(/instructions\/entries\/codeden$/)[0]?.body).toEqual({
      value: "You are a CodeDen agent.",
    });
    const start = logged().find((r) => r.kind === "start");
    expect(start).toMatchObject({ hasPassword: true, electron: null, extraEnv: "yes" });
    expect(session.resumeToken()).toMatch(/^ses_/);
    // Archived in OpenCode's own session list, right after it is created.
    const archive = requests(/^\/api\/session\/ses_[^/]+$/, "PATCH");
    expect(archive.map((r) => [r.path, r.body])).toEqual([
      [`/api/session/${session.resumeToken()}`, { archived: true }],
    ]);
  });

  it("uses an available effort for the configured default before refreshing the picker", async () => {
    const { reader } = await open({ effort: "xhigh" });
    const events = await reader.turn("hello");
    expect(events.at(-1)).toMatchObject({ type: "turn.completed" });
    expect(requests(/^\/api\/session$/, "POST")[0]?.body?.model).toEqual({
      providerID: "anthropic",
      id: "claude-opus-5-5",
      variant: "high",
    });
  });

  it("uses an available effort for an explicit model before refreshing the picker", async () => {
    const { reader } = await open({ model: "openai/gpt-5.5", effort: "high" });
    await reader.turn("hello");
    expect(requests(/^\/api\/session$/, "POST")[0]?.body?.model).toEqual({
      providerID: "openai",
      id: "gpt-5.5",
      variant: "medium",
    });
  });

  it("uses an available effort when switching to a different model before refreshing the picker", async () => {
    const { session, reader } = await open({ model: "anthropic/claude-opus-5-5", effort: "high" });
    await reader.turn("hello");
    await session.configure?.({ model: "openai/gpt-5.5", effort: "high" });
    await reader.turn("hello");
    expect(requests(/\/model$/, "POST").at(-1)?.body?.model).toEqual({
      providerID: "openai",
      id: "gpt-5.5",
      variant: "medium",
    });
  });

  it("uses the session's available efforts when the picker has an older model list", async () => {
    const a = adapter();
    await a.refreshModels();
    process.env.FAKE_OPENCODE_MODE = "narrow-efforts";
    const { reader } = await open({ model: "anthropic/claude-opus-5-5", effort: "high" }, a);
    await reader.turn("hello");
    expect(requests(/^\/api\/session$/, "POST")[0]?.body?.model).toEqual({
      providerID: "anthropic",
      id: "claude-opus-5-5",
      variant: "low",
    });
  });

  it("uses the explicit model's default effort when its catalog cannot be read", async () => {
    process.env.FAKE_OPENCODE_MODE = "models-error";
    const { reader } = await open({ model: "openai/gpt-5.5", effort: "high" });
    const events = await reader.turn("hello");
    expect(events.at(-1)).toMatchObject({ type: "turn.completed" });
    expect(requests(/^\/api\/session$/, "POST")[0]?.body?.model).toEqual({
      providerID: "openai",
      id: "gpt-5.5",
    });
  });

  it("still runs when OpenCode can't archive the session", async () => {
    process.env.FAKE_OPENCODE_MODE = "no-archive";
    const { session, reader } = await open();
    const events = await reader.turn("hello");
    expect(events.at(-1)).toMatchObject({ type: "turn.completed" });
    expect(session.resumeToken()).toMatch(/^ses_/);
    expect(requests(/^\/api\/session\/ses_[^/]+$/, "PATCH")[0]?.body).toEqual({ archived: true });
  });

  it("maps a plain turn: reasoning, text, usage with cost", async () => {
    const a = adapter();
    await a.refreshModels();
    const { reader } = await open({}, a);
    const events = await reader.turn("hello");
    expect(events.at(-1)).toMatchObject({ type: "turn.completed" });
    expect(completed(events, "reasoning")[0]?.item).toMatchObject({ text: "Thinking. " });
    expect(completed(events, "assistant_message")[0]?.item).toMatchObject({
      text: "Hello from fake OpenCode.",
    });
    const usage = events.filter((e) => e.type === "usage.updated").at(-1);
    expect(usage).toMatchObject({
      usage: {
        inputTokens: 100,
        outputTokens: 25,
        reasoningTokens: 5,
        cachedInputTokens: 10,
        costUsd: 0.0025,
        contextWindow: 200000,
      },
    });
    expect(validateEventStream(reader.all)).toEqual([]);
  });

  it("auto-approves safe edits and commands at auto, with the diff on the file edit", async () => {
    const { reader } = await open();
    reader.answer = () => {
      throw new Error("no approval expected at auto");
    };
    const edit = await reader.turn("edit");
    const item = completed(edit, "tool_call")[0]?.item;
    expect(item).toMatchObject({
      toolKind: "file_edit",
      status: "completed",
      changes: [{ path: join(dir, "a.txt"), change: "modify", additions: 1, deletions: 1 }],
    });
    const shell = await reader.turn("shell");
    expect(completed(shell, "tool_call")[0]?.item).toMatchObject({
      toolKind: "command",
      command: "pnpm test",
      exitCode: 0,
      status: "completed",
    });
    expect(requests(/permission\/.+\/reply$/).map((r) => r.body)).toEqual([
      { decision: "once" },
      { decision: "once" },
    ]);
    // Approved by policy: no approval card, but both calls are in the transcript from start
    // to finish, like Claude's policy-approved calls.
    const turns = [...edit, ...shell];
    expect(
      turns.some(
        (e) =>
          (e.type === "item.started" || e.type === "item.completed") &&
          e.item.kind === "approval_request",
      ),
    ).toBe(false);
    const started = turns.filter((e) => e.type === "item.started" && e.item.kind === "tool_call");
    expect(started.map((e) => e.type === "item.started" && e.item.id)).toEqual(
      [...completed(edit, "tool_call"), ...completed(shell, "tool_call")].map((e) => e.item.id),
    );
  });

  it("asks the user for risky commands; a denial reaches the agent with a message", async () => {
    const { reader } = await open();
    const seen: ItemOf<"approval_request">[] = [];
    reader.answer = (item) => {
      if (item.kind === "approval_request") seen.push(item);
      return { kind: "approval", decision: "deny", message: "Not on main" };
    };
    const events = await reader.turn("push");
    expect(seen[0]).toMatchObject({
      action: "git_destructive",
      command: "git push --force origin main",
      options: ["allow_once", "allow_session", "deny"],
    });
    expect(completed(events, "approval_request")[0]?.item).toMatchObject({
      status: "declined",
      decision: "deny",
    });
    expect(completed(events, "tool_call")[0]?.item).toMatchObject({ status: "declined" });
    expect(events.at(-1)).toMatchObject({ type: "turn.completed" });
    expect(requests(/permission\/.+\/reply$/).at(-1)?.body).toEqual({
      decision: "reject",
      message: "Not on main",
    });
  });

  it("asks for every edit in supervised mode and remembers allow_session (never OpenCode's always)", async () => {
    const { reader } = await open({ autonomy: "supervised" });
    let asked = 0;
    reader.answer = () => {
      asked += 1;
      return { kind: "approval", decision: "allow_session" };
    };
    await reader.turn("edit");
    await reader.turn("edit");
    expect(asked).toBe(1);
    const replies = requests(/permission\/.+\/reply$/).map((r) => r.body?.decision);
    expect(replies).toEqual(["once", "once"]);
  });

  it("applies an autonomy change from the next tool call (live)", async () => {
    const { session, reader } = await open();
    let asked = 0;
    reader.answer = () => {
      asked += 1;
      return { kind: "approval", decision: "allow_once" };
    };
    await reader.turn("shell");
    expect(asked).toBe(0);
    await session.setAutonomy?.("supervised");
    await reader.turn("shell");
    expect(asked).toBe(1);
  });

  it("refuses edits and writing commands in read-only sessions without asking", async () => {
    const { reader } = await open({ readOnly: true });
    reader.answer = () => {
      throw new Error("read-only sessions never ask");
    };
    const events = await reader.turn("edit");
    expect(completed(events, "tool_call")[0]?.item).toMatchObject({ status: "declined" });
    const reply = requests(/permission\/.+\/reply$/)[0]?.body;
    expect(reply).toMatchObject({ decision: "reject" });
    expect(String(reply?.message)).toMatch(/read-only/);
  });

  it("round-trips the question tool as a user_question", async () => {
    const { reader } = await open();
    reader.answer = (item) =>
      item.kind === "user_question"
        ? { kind: "answer", answers: { q0: ["Blue"], q1: ["Small", "Large"] } }
        : undefined;
    const events = await reader.turn("ask");
    const question = events.find(
      (e) => e.type === "item.started" && e.item.kind === "user_question",
    );
    expect(question).toMatchObject({
      item: {
        questions: [
          { id: "q0", header: "Colour", question: "Which colour?", allowFreeText: true },
          { id: "q1", multiSelect: true, options: [{ label: "Small" }, { label: "Large" }] },
        ],
      },
    });
    expect(requests(/form\/.+\/reply$/)[0]?.body).toEqual({
      answer: { q0: "blue", q1: ["s", "l"] },
    });
    expect(completed(events, "tool_call")).toEqual([]);
  });

  it("maps todowrite to a todo list and subagents to child threads", async () => {
    const { reader } = await open();
    const todo = await reader.turn("todo");
    expect(
      todo.find((e) => e.type === "item.started" && e.item.kind === "todo_list"),
    ).toMatchObject({
      item: {
        todos: [
          { text: "First", status: "in_progress" },
          { text: "Second", status: "pending" },
        ],
      },
    });
    const sub = await reader.turn("subagent");
    const thread = sub.find((e) => e.type === "thread.started");
    expect(thread).toMatchObject({
      thread: { parentThreadId: "s1:thread-root", agentType: "explore" },
    });
    const childId = thread?.type === "thread.started" ? thread.thread.id : "";
    expect(
      sub.some(
        (e) =>
          e.type === "item.completed" &&
          e.threadId === childId &&
          e.item.kind === "assistant_message" &&
          e.item.text === "Found 3 files.",
      ),
    ).toBe(true);
    expect(completed(sub, "subagent")[0]?.item).toMatchObject({
      status: "completed",
      summary: "Found 3 files.",
    });
    expect(validateEventStream(reader.all)).toEqual([]);
  });

  it("injects CodeDen's MCP server with its headers and shows its tools as MCP calls", async () => {
    const { reader } = await open({
      mcpServers: [
        {
          transport: "http",
          name: "codeden",
          url: "http://127.0.0.1:9/mcp",
          headers: { Authorization: "Bearer role-token" },
          toolTimeoutSec: 600,
          trusted: true,
        },
      ],
    });
    const events = await reader.turn("mcp");
    const config = logged().find((r) => r.kind === "start")?.config;
    // A shared server holds no session's MCP servers in its process config (issue #170)...
    expect(config).toEqual({});
    // ...the session registers its own at its own directory instead.
    const registered = logged().find(
      (r) =>
        r.kind === "request" && r.method === "PUT" && r.path === "/api/experimental/mcp/codeden",
    );
    expect(registered?.query).toBe(`?location[directory]=${encodeURIComponent(dir)}`);
    expect(registered?.body).toEqual({
      config: {
        type: "remote",
        url: "http://127.0.0.1:9/mcp",
        headers: { Authorization: "Bearer role-token" },
        oauth: false,
        codemode: false,
        timeout: { execution: 600000 },
      },
    });
    expect(completed(events, "tool_call")[0]?.item).toMatchObject({
      toolKind: "mcp",
      server: "codeden",
      tool: "finish",
      toolName: "codeden_finish",
    });
    // The token is in the server's environment only, never on its command line.
    const start = logged().find((r) => r.kind === "start") as { args?: string[] } | undefined;
    expect(JSON.stringify(start?.args)).not.toContain("role-token");
  });

  it("interrupts a running turn and stays usable", async () => {
    const { session, reader } = await open();
    await session.send({ text: "slow", attachments: [] });
    await reader.until((e) => e.type === "item.delta");
    await session.interrupt();
    const end = await reader.until(isRootEnd);
    expect(end).toMatchObject({ type: "turn.interrupted", reason: "user" });
    // The text that streamed before the interrupt is kept, not replaced with nothing.
    const streamed = reader.all
      .filter((e) => e.type === "item.delta")
      .map((e) => (e.type === "item.delta" && e.delta.type === "text" ? e.delta.text : ""))
      .join("");
    expect(streamed.length).toBeGreaterThan(0);
    expect(completed(reader.all, "assistant_message").at(-1)?.item).toMatchObject({
      status: "cancelled",
      text: streamed,
    });
    expect((await reader.turn("hello")).at(-1)).toMatchObject({ type: "turn.completed" });
  });

  it("steers a running turn", async () => {
    const { session, reader } = await open();
    await session.send({ text: "slow", attachments: [] });
    await reader.until((e) => e.type === "item.delta");
    await session.steer?.({ text: "also say hi", attachments: [] });
    await reader.until(isRootEnd);
    expect(requests(/\/prompt$/).at(-1)?.body).toMatchObject({
      text: "also say hi",
      delivery: "steer",
    });
    expect(
      reader.all.some(
        (e) =>
          e.type === "item.completed" &&
          e.item.kind === "assistant_message" &&
          e.item.text === "steered: also say hi",
      ),
    ).toBe(true);
    // Both the prompt and the steer are in the transcript, in the same turn.
    const sent = completed(reader.all, "user_message");
    expect(sent.map((e) => e.item.kind === "user_message" && e.item.input.text)).toEqual([
      "slow",
      "also say hi",
    ]);
    expect(new Set(sent.map((e) => e.turnId)).size).toBe(1);
  });

  it("follows an execution OpenCode starts without a send: a steer delivered after the turn", async () => {
    const { session, reader } = await open({ autonomy: "supervised" });
    let requestId = "";
    reader.answer = (item) => {
      requestId = item.requestId;
      return undefined; // answered below, once the steer is queued
    };
    await session.send({ text: "shell", attachments: [] });
    await reader.until((e) => e.type === "item.started" && e.item.kind === "approval_request");
    // The step waits on the approval, so the steer is still queued when the turn ends.
    await session.steer?.({ text: "also say hi", attachments: [] });
    await session.respond(requestId, { kind: "approval", decision: "allow_once" });
    const first = await reader.until(isRootEnd);
    expect(first).toMatchObject({ type: "turn.completed" });
    const firstTurn = first.type === "turn.completed" ? first.turnId : "";

    // OpenCode then runs the steer as an execution of its own: it opens a new turn, and the
    // agent's reply lands in it.
    const at = reader.all.length;
    const late = await reader.until((e) => e.type === "turn.started", 3000);
    expect(late).toMatchObject({ threadId: "s1:thread-root" });
    const lateTurn = late.type === "turn.started" ? late.turnId : "";
    expect(lateTurn).not.toBe(firstTurn);
    const end = await reader.until(isRootEnd);
    expect(end).toMatchObject({ type: "turn.completed", turnId: lateTurn });
    expect(completed(reader.all.slice(at), "assistant_message")[0]).toMatchObject({
      turnId: lateTurn,
      item: { text: "Hello from fake OpenCode." },
    });
    expect(validateEventStream(reader.all)).toEqual([]);
  });

  it("records what was sent as the turn's user message, sender included", async () => {
    const { session, reader } = await open({ systemPrompt: "You are a CodeDen agent." });
    const events = await reader.turn("hello");
    // Right after the turn starts, before anything the agent does; the role prompt stays out.
    const start = events.findIndex((e) => e.type === "turn.started");
    expect(events[start + 1]).toMatchObject({
      type: "item.completed",
      turnId: (events[start] as { turnId: string }).turnId,
      item: { kind: "user_message", status: "completed", input: { text: "hello" } },
    });
    expect(completed(events, "user_message")).toHaveLength(1);
    // A PM's brief keeps its sender, so the transcript shows it as a brief card.
    const at = reader.all.length;
    await session.send({ text: "hello", attachments: [], from: "pm" });
    await reader.until(isRootEnd);
    expect(completed(reader.all.slice(at), "user_message")[0]?.item).toMatchObject({
      kind: "user_message",
      input: { text: "hello", from: "pm" },
    });
    expect(validateEventStream(reader.all)).toEqual([]);
  });

  it("reports provider errors as a failed turn", async () => {
    const { reader } = await open();
    const events = await reader.turn("fail");
    expect(events.at(-1)).toMatchObject({
      type: "turn.failed",
      error: { code: "opencode_provider_auth", message: "Invalid API key", kind: "auth" },
    });
    const retry = await reader.turn("retry");
    expect(
      retry.find((e) => e.type === "item.completed" && e.item.kind === "notice"),
    ).toMatchObject({
      item: { level: "warning", code: "retrying" },
    });
  });

  // Issue #16: every session shares OpenCode's one database, so a busy write is temporary.
  it("retries a prompt OpenCode refused because the shared database was busy", async () => {
    process.env.FAKE_OPENCODE_MODE = "database-busy-once";
    const { reader } = await open({}, adapter({ databaseRetryDelaysMs: [0] }));
    const events = await reader.turn("hello");
    expect(events.at(-1)).toMatchObject({ type: "turn.completed" });
    // Refused once (nothing ran), then the same prompt once: never queued twice.
    expect(requests(/\/prompt$/)).toHaveLength(2);
  });

  it("marks a turn that hit the shared database as transient, so the session is continued", async () => {
    const { reader } = await open();
    const events = await reader.turn("busy");
    expect(events.at(-1)).toMatchObject({
      type: "turn.failed",
      error: { kind: "transient", message: "Storage is in use by another process" },
    });
  });

  it("retries a server start that lost the shared database's migration race", async () => {
    process.env.FAKE_OPENCODE_MODE = "database-busy-at-start";
    const { session } = await open({}, adapter({ databaseRetryDelaysMs: [0] }));
    expect(session.resumeToken()).toMatch(/^ses_/);
    expect(requests(/^\/api\/session$/, "POST")).toHaveLength(1);
  });

  it("takes an empty balance for a limit, whatever the message talks about", () => {
    const message =
      "This model is billed from your balance. Your balance is empty. Add balance at https://example.com/account/auth";
    for (const error of [
      { type: "provider.quota", message, status: 402 },
      { type: "provider.quota", message },
      { type: "provider.other", message: "Payment required", status: 402 },
    ])
      expect(classifyOpenCodeError(error as never)).toEqual({ kind: "usage_limit" });
    expect(
      classifyOpenCodeError({ type: "provider.auth", message: "Invalid API key" } as never),
    ).toEqual({
      kind: "auth",
    });
  });

  it("switches model and effort for the next turn", async () => {
    const { session, reader } = await open({ model: "anthropic/claude-opus-5-5" });
    await session.configure?.({ model: "openai/gpt-5.5", effort: "medium" });
    await reader.turn("hello");
    expect(requests(/\/model$/, "POST").at(-1)?.body).toEqual({
      model: { providerID: "openai", id: "gpt-5.5", variant: "medium" },
    });
    expect(
      reader.all.some((e) => e.type === "session.updated" && e.model === "openai/gpt-5.5"),
    ).toBe(true);
  });

  // Issue #585: a custom provider's model (`9router/Worker`) OpenCode's list doesn't have.
  it("sends a custom model as is, without guessing a variant, and refuses a bare id", async () => {
    const a = adapter();
    await a.refreshModels();
    const { session, reader } = await open({ model: "9router/Worker", effort: "high" }, a);
    await reader.until((e) => e.type === "session.updated" && !!e.resumeToken);
    // OpenCode fails the turn on a variant the model lacks; the listed one keeps its effort.
    expect(requests(/^\/api\/session$/, "POST")[0]?.body?.model).toEqual({
      providerID: "9router",
      id: "Worker",
    });
    await session.configure?.({ model: "anthropic/claude-opus-5-5" });
    await reader.turn("hello");
    expect(requests(/\/model$/, "POST").at(-1)?.body).toEqual({
      model: { providerID: "anthropic", id: "claude-opus-5-5", variant: "high" },
    });
    await expect(a.openSession(options({ model: "Worker" }))).rejects.toThrow(
      /OpenCode model "Worker" needs its provider/,
    );
  });

  it("survives a server crash: the turn fails, the next send resumes the same session", async () => {
    const { session, reader } = await open();
    await reader.turn("hello");
    const token = session.resumeToken();
    const crash = await reader.turn("crash");
    expect(crash.at(-1)).toMatchObject({
      type: "turn.failed",
      error: { code: "provider_exited", kind: "transient" },
    });
    const after = await reader.turn("hello");
    expect(after.at(-1)).toMatchObject({ type: "turn.completed" });
    expect(session.resumeToken()).toBe(token);
    expect(
      new Set(
        logged()
          .filter((r) => r.kind === "start")
          .map((r) => r.pid),
      ).size,
    ).toBe(2);
    expect(requests(/^\/api\/session\/ses_[^/]+$/, "PATCH").length).toBeGreaterThan(0);
  });

  it("resumes a session after a restart and starts a new one when it is gone", async () => {
    const a = adapter();
    const first = await open({}, a);
    await first.reader.turn("hello");
    const token = first.session.resumeToken();
    await first.session.close();

    const resumed = await open({ resumeToken: token }, a);
    await resumed.reader.until((e) => e.type === "session.updated" && !!e.resumeToken);
    expect(resumed.session.resumeToken()).toBe(token);
    expect(requests(/^\/api\/session$/, "POST")).toHaveLength(1);
    // Archived again on resume (a no-op for OpenCode once archived).
    expect(
      requests(/^\/api\/session\/ses_[^/]+$/, "PATCH").filter((r) => r.body?.archived === true),
    ).toHaveLength(2);
    await resumed.session.close();

    const fresh = await open({ resumeToken: "ses_missing" }, a);
    const events = await fresh.reader.turn("hello");
    expect(fresh.session.resumeToken()).not.toBe("ses_missing");
    expect(
      events.find((e) => e.type === "item.completed" && e.item.kind === "notice"),
    ).toMatchObject({
      item: { code: "resume_failed" },
    });
  });

  it("stops the server on close (stdin closes, the process exits)", async () => {
    const { session, reader } = await open();
    await reader.turn("hello");
    const pid = logged().find((r) => r.kind === "start")?.pid as number;
    await session.close();
    expect(logged().some((r) => r.kind === "stdin-closed" && r.pid === pid)).toBe(true);
    expect(() => process.kill(pid, 0)).toThrow();
  });

  // Issue #4: an idle session kept its `opencode serve` (and its memory) for ever.
  it("closes an idle server and reopens it for the next message, resuming the session", async () => {
    const a = adapter({ idleTimeoutMs: 150 });
    const { session, reader } = await open(
      { model: "anthropic/claude-opus-5-5", effort: "high" },
      a,
    );
    await reader.turn("hello");
    const token = session.resumeToken();
    const first = logged().find((r) => r.kind === "start")?.pid as number;

    await waitFor(() => !alive(first));
    // The idle exit is not a crash: no failed turn, and the token survives for the resume.
    expect(reader.all.some((e) => e.type === "turn.failed")).toBe(false);
    expect(session.resumeToken()).toBe(token);

    const events = await reader.turn("hello again");
    expect(events.at(-1)).toMatchObject({ type: "turn.completed" });
    // Same OpenCode session (history, model, permissions): resumed, not recreated.
    expect(session.resumeToken()).toBe(token);
    expect(requests(/^\/api\/session$/, "POST")).toHaveLength(1);
    expect(requests(new RegExp(`^/api/session/${token}$`), "GET")).toHaveLength(1);
    expect(requests(/\/model$/, "POST").at(-1)?.body?.model).toEqual({
      providerID: "anthropic",
      id: "claude-opus-5-5",
      variant: "high",
    });
    const permissions = requests(/^\/api\/session\/ses_[^/]+$/, "PATCH").filter(
      (r) => r.body?.permissions,
    );
    expect(permissions).toHaveLength(1);
    expect(permissions[0]?.body?.permissions).toEqual(
      expect.arrayContaining([
        { action: "edit", resource: "*", effect: "ask" },
        { action: "shell", resource: "*", effect: "ask" },
      ]),
    );
    // A new server process for the resumed session.
    const starts = logged().filter((r) => r.kind === "start");
    expect(starts).toHaveLength(2);
    expect(starts.at(-1)?.pid).not.toBe(first);
  });

  it("never closes the server during a running turn", async () => {
    const { session, reader } = await open({}, adapter({ idleTimeoutMs: 150 }));
    const pid = logged().find((r) => r.kind === "start")?.pid as number;
    await session.send({ text: "slow", attachments: [] });
    await reader.until((e) => e.type === "item.delta");
    // Well past the idle timeout, mid-turn: the server stays.
    const until = Date.now() + 450;
    await waitFor(() => Date.now() >= until);
    expect(alive(pid)).toBe(true);
    await session.steer?.({ text: "also say hi", attachments: [] });
    await reader.until(isRootEnd);
    // Once the turn ends, the idle countdown runs and the server closes.
    await waitFor(() => !alive(pid));
  });

  it("never closes the server while an approval is open", async () => {
    const { session, reader } = await open(
      { autonomy: "supervised" },
      adapter({ idleTimeoutMs: 150 }),
    );
    const pid = logged().find((r) => r.kind === "start")?.pid as number;
    let requestId = "";
    reader.answer = (item) => {
      requestId = item.requestId;
      return undefined; // held open below, past the idle timeout
    };
    await session.send({ text: "shell", attachments: [] });
    await reader.until((e) => e.type === "item.started" && e.item.kind === "approval_request");
    const until = Date.now() + 450;
    await waitFor(() => Date.now() >= until);
    expect(alive(pid)).toBe(true);
    await session.respond(requestId, { kind: "approval", decision: "allow_once" });
    await reader.until(isRootEnd);
    await waitFor(() => !alive(pid));
  });

  it("never closes the server while a question is open", async () => {
    const { session, reader } = await open(
      { autonomy: "supervised" },
      adapter({ idleTimeoutMs: 150 }),
    );
    const pid = logged().find((r) => r.kind === "start")?.pid as number;
    let requestId = "";
    reader.answer = (item) => {
      requestId = item.requestId;
      return undefined; // held open below, past the idle timeout
    };
    await session.send({ text: "ask", attachments: [] });
    await reader.until((e) => e.type === "item.started" && e.item.kind === "user_question");
    const until = Date.now() + 450;
    await waitFor(() => Date.now() >= until);
    expect(alive(pid)).toBe(true);
    await session.respond(requestId, {
      kind: "answer",
      answers: { q0: ["Blue"], q1: ["Small", "Large"] },
    });
    await reader.until(isRootEnd);
    await waitFor(() => !alive(pid));
  });

  it("never closes the server while a background shell is running", async () => {
    const { session, reader } = await open({}, adapter({ idleTimeoutMs: 150 }));
    await reader.turn("background");
    const token = session.resumeToken();
    const pid = logged().find((r) => r.kind === "start")?.pid as number;
    // The turn ended but its shell still runs: past the idle timeout, the server stays.
    const until = Date.now() + 450;
    await waitFor(() => Date.now() >= until);
    expect(alive(pid)).toBe(true);
    await reader.turn("haltbg");
    await waitFor(() => !alive(pid));
    expect(session.resumeToken()).toBe(token);
  });

  // Issue #99: the runner suspends every provider alike through ProviderSession.suspend().
  it("suspend() closes the server, and the next message resumes the same session with a notice", async () => {
    const { session, reader } = await open({}, adapter({ idleTimeoutMs: 60_000 }));
    await reader.turn("hello");
    const token = session.resumeToken();
    const pid = logged().find((r) => r.kind === "start")?.pid as number;

    await session.suspend?.();
    await waitFor(() => !alive(pid));
    expect(reader.all.some((e) => e.type === "turn.failed")).toBe(false);
    expect(session.resumeToken()).toBe(token);

    const events = await reader.turn("hello again");
    expect(events.at(-1)).toMatchObject({ type: "turn.completed" });
    expect(session.resumeToken()).toBe(token);
    expect(
      events.some(
        (e) =>
          e.type === "item.completed" &&
          e.item.kind === "notice" &&
          e.item.code === "provider_suspended",
      ),
    ).toBe(true);
    // Resumed, not recreated: still one POST /api/session, and a second server process.
    expect(requests(/^\/api\/session$/, "POST")).toHaveLength(1);
    expect(logged().filter((r) => r.kind === "start")).toHaveLength(2);
    // Two real server boots and two turns: a busy machine needs more than the default.
  }, 30_000);

  it("suspend() refuses while a turn runs or an approval is open, then works", async () => {
    const { session, reader } = await open({}, adapter({ idleTimeoutMs: 60_000 }));
    const pid = logged().find((r) => r.kind === "start")?.pid as number;
    await session.send({ text: "slow", attachments: [] });
    // Longer waits than the Reader default: this asserts under a loaded machine, not speed.
    await reader.until((e) => e.type === "item.delta", 20_000);
    await expect(session.suspend?.()).rejects.toMatchObject({ code: "busy" });
    expect(alive(pid)).toBe(true);
    await session.steer?.({ text: "finish up", attachments: [] });
    await reader.until(isRootEnd, 20_000);
    await session.suspend?.();
    await waitFor(() => !alive(pid));
  }, 30_000);

  it("idleSuspendMs 0 in the session options keeps the server (the setting off, #99)", async () => {
    const { reader } = await open({ idleSuspendMs: 0 });
    await reader.turn("hello");
    const pid = logged().find((r) => r.kind === "start")?.pid as number;
    const until = Date.now() + 450;
    await waitFor(() => Date.now() >= until);
    expect(alive(pid)).toBe(true);
  });
  // Issue #64: a server whose process lives but whose HTTP API hangs.
  it("drops a wedged-but-alive server on a transport failure and resumes on the next message", async () => {
    process.env.FAKE_OPENCODE_MODE = "hang-after-start";
    const { session, reader } = await open({}, adapter({ requestTimeoutMs: 300 }));
    await reader.turn("hello");
    const token = session.resumeToken();
    const first = logged().find((r) => r.kind === "start")?.pid as number;
    // The wedged server hangs the prompt: a status-0 transport failure, not a turn answer.
    await expect(session.send({ text: "hello again", attachments: [] })).rejects.toThrow(/failed/);
    await waitFor(() => !alive(first));
    // The next message starts a fresh server and resumes the same OpenCode session.
    const events = await reader.turn("hello");
    expect(events.at(-1)).toMatchObject({ type: "turn.completed" });
    expect(session.resumeToken()).toBe(token);
    const starts = logged().filter((r) => r.kind === "start");
    expect(starts).toHaveLength(2);
    expect(starts.at(-1)?.pid).not.toBe(first);
  }, 30_000);
});

describe("OpenCode shared servers (#170)", () => {
  const starts = () => logged().filter((r) => r.kind === "start");

  it("serves several sessions from one server, keeping their turns apart", async () => {
    const a = adapter();
    const first = await open({}, a);
    const second = await open({}, a);
    const third = await open({}, a);
    expect(starts()).toHaveLength(1);
    expect(new Set([first, second, third].map((s) => s.session.resumeToken())).size).toBe(3);

    await Promise.all([
      first.reader.turn("hello"),
      second.reader.turn("hello"),
      third.reader.turn("hello"),
    ]);
    for (const { reader } of [first, second, third]) {
      const ends = reader.all.filter(isRootEnd);
      expect(ends).toHaveLength(1);
      expect(ends[0]).toMatchObject({ type: "turn.completed" });
      // Only this session's events: the others' turns on the same server never leak in.
      expect(completed(reader.all, "assistant_message")).toHaveLength(1);
      expect(validateEventStream(reader.all)).toEqual([]);
    }
  });

  it("keeps sessions with different start settings (login, env) on their own servers", async () => {
    const a = adapter();
    await open({ env: { CODEDEN_TEST_EXTRA: "one" } }, a);
    await open({ env: { CODEDEN_TEST_EXTRA: "two" } }, a);
    expect(starts()).toHaveLength(2);
    // The same settings again join the existing server.
    await open({ env: { CODEDEN_TEST_EXTRA: "one" } }, a);
    expect(starts()).toHaveLength(2);
    expect(
      starts()
        .map((s) => (s as { extraEnv?: string }).extraEnv)
        .sort(),
    ).toEqual(["one", "two"]);
  });

  it("cancelling one session's start leaves the shared server for the other", async () => {
    process.env.FAKE_OPENCODE_URL_DELAY_MS = "300";
    const a = adapter();
    const controller = new AbortController();
    const cancelled = a.openSession(options({ sessionId: "cancelled" }), undefined, {
      signal: controller.signal,
    });
    const kept = a.openSession(options({ sessionId: "kept" }));
    controller.abort();
    await expect(cancelled).rejects.toThrow(/abort/i);
    const session = await kept;
    sessions.push(session);
    // One start for both, and the cancelled session did not close it.
    expect(starts()).toHaveLength(1);
    const reader = new Reader(session);
    expect((await reader.turn("hello")).at(-1)).toMatchObject({ type: "turn.completed" });
  });

  it("keeps each session's MCP server and token at its own directory", async () => {
    const a = adapter();
    const other = mkdtempSync(join(tmpdir(), "codeden-opencode-other-"));
    const mcp = (token: string) => ({
      transport: "http" as const,
      name: "codeden",
      url: "http://127.0.0.1:9/mcp",
      headers: { Authorization: `Bearer ${token}` },
    });
    await open({ mcpServers: [mcp("token-one")] }, a);
    await open({ cwd: other, mcpServers: [mcp("token-two")] }, a);
    // One server, and each session registered its own MCP entry for its own folder.
    expect(starts()).toHaveLength(1);
    const puts = logged().filter(
      (r) =>
        r.kind === "request" && r.method === "PUT" && r.path === "/api/experimental/mcp/codeden",
    );
    expect(puts).toHaveLength(2);
    const byDirectory = new Map(
      puts.map((r) => [
        new URLSearchParams((r.query ?? "").slice(1)).get("location[directory]"),
        (r.body?.config as { headers?: { Authorization?: string } })?.headers?.Authorization,
      ]),
    );
    expect(byDirectory.get(dir)).toBe("Bearer token-one");
    expect(byDirectory.get(other)).toBe("Bearer token-two");
  });

  it("never puts two sessions with MCP servers in one folder on one server", async () => {
    const a = adapter();
    const mcp = (token: string) => ({
      transport: "http" as const,
      name: "codeden",
      url: "http://127.0.0.1:9/mcp",
      headers: { Authorization: `Bearer ${token}` },
    });
    // A parent and a delegate child that shares its folder (worktree "none").
    const parent = await open({ mcpServers: [mcp("parent-token")] }, a);
    const child = await open({ mcpServers: [mcp("child-token")] }, a);
    expect(starts()).toHaveLength(2);
    const tokenByPid = new Map(
      logged()
        .filter((r) => r.kind === "request" && r.path === "/api/experimental/mcp/codeden")
        .map((r) => [
          r.pid,
          (r.body?.config as { headers?: { Authorization?: string } })?.headers?.Authorization,
        ]),
    );
    // Each server holds only its own session's token, so neither replaced the other's.
    expect([...tokenByPid.values()].sort()).toEqual(["Bearer child-token", "Bearer parent-token"]);
    for (const { reader } of [parent, child]) {
      expect((await reader.turn("hello")).at(-1)).toMatchObject({ type: "turn.completed" });
    }
    // A session without MCP servers in the same folder still shares.
    await open({}, a);
    expect(starts()).toHaveLength(2);
    // Once the parent closes, its folder is free again on the server it used.
    await parent.session.close();
    await open({ mcpServers: [mcp("next-token")] }, a);
    expect(starts()).toHaveLength(2);
  });

  it("routes each session's approval to its own policy on a shared server", async () => {
    const a = adapter();
    const first = await open({ autonomy: "supervised" }, a);
    const second = await open({ autonomy: "supervised" }, a);
    expect(starts()).toHaveLength(1);
    const requestIds: string[][] = [[], []];
    first.reader.answer = (item) => {
      requestIds[0]?.push(item.requestId);
      return { kind: "approval", decision: "allow_once" };
    };
    second.reader.answer = (item) => {
      requestIds[1]?.push(item.requestId);
      return { kind: "approval", decision: "allow_once" };
    };
    await Promise.all([first.reader.turn("shell"), second.reader.turn("shell")]);
    // One approval each: neither session saw (or answered) the other's request.
    expect(requestIds[0]).toHaveLength(1);
    expect(requestIds[1]).toHaveLength(1);
    expect(requestIds[0]?.[0]).not.toBe(requestIds[1]?.[0]);
    for (const { reader } of [first, second]) {
      expect(completed(reader.all, "tool_call")[0]?.item).toMatchObject({ status: "completed" });
      expect(validateEventStream(reader.all)).toEqual([]);
    }
  });

  it("recovers every session on it when a shared server crashes", async () => {
    const a = adapter();
    const first = await open({}, a);
    const second = await open({}, a);
    await first.reader.turn("hello");
    await second.reader.turn("hello");
    const tokens = [first.session.resumeToken(), second.session.resumeToken()];
    const crashed = starts()[0]?.pid as number;

    // Both sessions have a turn running when the server exits: both turns fail, and both
    // sessions have handled the exit by the time their failure is read.
    const [crashing, victim] = await Promise.all([
      first.reader.turn("crash"),
      second.reader.turn("slow"),
    ]);
    for (const turn of [crashing, victim]) {
      expect(turn.at(-1)).toMatchObject({
        type: "turn.failed",
        error: { code: "provider_exited", kind: "transient" },
      });
    }
    await waitFor(() => !alive(crashed));

    // Both resume the same OpenCode sessions on one replacement server.
    const [again1, again2] = await Promise.all([
      first.reader.turn("hello"),
      second.reader.turn("hello"),
    ]);
    expect(again1.at(-1)).toMatchObject({ type: "turn.completed" });
    expect(again2.at(-1)).toMatchObject({ type: "turn.completed" });
    expect([first.session.resumeToken(), second.session.resumeToken()]).toEqual(tokens);
    expect(starts()).toHaveLength(2);
    expect(starts()[1]?.pid).not.toBe(crashed);
  });

  it("closing one session leaves the other serving; the last close ends the server", async () => {
    const a = adapter();
    const first = await open({}, a);
    const second = await open({}, a);
    const pid = starts()[0]?.pid as number;
    await first.session.close();
    expect(alive(pid)).toBe(true);
    expect((await second.reader.turn("hello")).at(-1)).toMatchObject({ type: "turn.completed" });
    await second.session.close();
    await waitFor(() => !alive(pid));
  });

  it("closes the server once every session on it is idle, and resumes on the next message", async () => {
    const a = adapter({ idleTimeoutMs: 150 });
    const first = await open({}, a);
    const second = await open({}, a);
    const pid = starts()[0]?.pid as number;
    const token = second.session.resumeToken();
    await waitFor(() => !alive(pid));
    expect(first.reader.all.some((e) => e.type === "turn.failed")).toBe(false);

    const events = await second.reader.turn("hello again");
    expect(events.at(-1)).toMatchObject({ type: "turn.completed" });
    expect(second.session.resumeToken()).toBe(token);
    expect(starts()).toHaveLength(2);
  });

  it("falls back to a private server with MCP in its config when OpenCode lacks the runtime route", async () => {
    process.env.FAKE_OPENCODE_MODE = "no-runtime-mcp";
    const a = adapter();
    const { reader } = await open(
      {
        mcpServers: [{ transport: "http", name: "codeden", url: "http://127.0.0.1:9/mcp" }],
      },
      a,
    );
    await reader.turn("mcp");
    const started = starts();
    expect(started).toHaveLength(2);
    expect(started.at(-1)?.config).toMatchObject({
      mcp: { servers: { codeden: { type: "remote" } } },
    });
  });

  it("leaves no process behind: the server and its child are gone after the last close", async () => {
    process.env.FAKE_OPENCODE_MODE = "tree";
    const a = adapter();
    const session = await open({}, a);
    await session.reader.turn("hello");
    const server = starts()[0]?.pid as number;
    const child = logged().find((r) => r.kind === "child")?.pid as number;
    expect(alive(server)).toBe(true);
    expect(alive(child)).toBe(true);

    await session.session.close();
    await waitFor(() => !alive(server));
    await waitFor(() => !alive(child));
  }, 20_000);
});

describe("OpenCode utility model", () => {
  const utilities: OpenCodeUtilityModel[] = [];
  const utility = (a = adapter()): OpenCodeUtilityModel => {
    const util = a.utilityModel() as OpenCodeUtilityModel;
    utilities.push(util);
    return util;
  };
  afterEach(async () => {
    await Promise.all(utilities.splice(0).map((u) => u.close()));
  });

  it("runs a tool-less one-shot through generate/text, system prompt first", async () => {
    const util = utility();
    const text = await util.runOneShot({
      prompt: "Summarise",
      system: "Be brief",
      model: "opencode-go/free-chat",
    });
    expect(text).toBe("echo: Be brief\n\n---\n\nSummarise via opencode-go/free-chat");
    expect(util.providerId).toBe("opencode");
  });

  it("never falls back to OpenCode's paid default: a free model runs instead", async () => {
    const util = utility();
    // The default is Opus on Anthropic, paid; no model chosen means a free one.
    expect(await util.runOneShot({ prompt: "Title", model: util.defaultModel })).toBe(
      "echo: Title via opencode-go/free-chat",
    );
    expect(await util.runOneShot({ prompt: "Title", model: "default" })).toBe(
      "echo: Title via opencode-go/free-chat",
    );
    // An explicitly chosen paid model is never sent either.
    expect(await util.runOneShot({ prompt: "Title", model: "anthropic/claude-opus-5-5" })).toBe(
      "echo: Title via opencode-go/free-chat",
    );
  });

  it("waits for the model list before sending a model chosen in Settings", async () => {
    // A real OpenCode prints its URL before its provider and model lists are loaded; a request
    // sent right away fails with "Model not found" (#14), costing a whole server start.
    process.env.FAKE_OPENCODE_MODELS_DELAY_MS = "3000";
    const util = utility();
    expect(await util.runOneShot({ prompt: "Title", model: "opencode-go/free-chat" })).toBe(
      "echo: Title via opencode-go/free-chat",
    );
  });

  it("reuses one server for several jobs and closes it when idle", async () => {
    const util = utility(adapter({ utilityIdleMs: 50 }));
    // Two jobs at once share the start, and the server after it.
    expect(
      await Promise.all([util.runOneShot({ prompt: "One" }), util.runOneShot({ prompt: "Two" })]),
    ).toEqual(["echo: One via opencode-go/free-chat", "echo: Two via opencode-go/free-chat"]);
    expect(logged().filter((r) => r.kind === "start")).toHaveLength(1);
    // Idle: the server closes itself, and the next job starts a fresh one.
    await waitFor(() => logged().some((r) => r.kind === "stdin-closed"));
    await util.runOneShot({ prompt: "Three" });
    expect(logged().filter((r) => r.kind === "start")).toHaveLength(2);
  });

  it("refuses to run when the model list can't be read (unknown free status)", async () => {
    process.env.FAKE_OPENCODE_MODE = "models-error";
    const util = utility();
    await expect(util.runOneShot({ prompt: "Title" })).rejects.toThrow(/No free OpenCode model/);
  });

  // Issue #64: a server whose process lives but whose HTTP API hangs.
  it("drops a wedged-but-alive server after a transport failure and serves the next job on a fresh one", async () => {
    process.env.FAKE_OPENCODE_MODE = "hang-after-start";
    const util = utility(adapter({ requestTimeoutMs: 300 }));
    expect(await util.runOneShot({ prompt: "One" })).toBe("echo: One via opencode-go/free-chat");
    const first = logged().find((r) => r.kind === "start")?.pid as number;
    await expect(util.runOneShot({ prompt: "Two" })).rejects.toThrow(/failed/);
    await waitFor(() => !alive(first));
    expect(await util.runOneShot({ prompt: "Three" })).toBe(
      "echo: Three via opencode-go/free-chat",
    );
    const starts = logged().filter((r) => r.kind === "start");
    expect(starts).toHaveLength(2);
    expect(starts.at(-1)?.pid).not.toBe(first);
    // Two server starts, two catalog reads and a hang: past the default timeout when busy.
  }, 30_000);

  it("keeps its server after a model-level 4xx instead of restarting it", async () => {
    const util = utility();
    await expect(
      util.runOneShot({ prompt: "Title", model: "opencode-go/broken-free" }),
    ).rejects.toThrow(/Bad request/);
    expect(await util.runOneShot({ prompt: "Title", model: "opencode-go/free-chat" })).toBe(
      "echo: Title via opencode-go/free-chat",
    );
    expect(logged().filter((r) => r.kind === "start")).toHaveLength(1);
  });
});

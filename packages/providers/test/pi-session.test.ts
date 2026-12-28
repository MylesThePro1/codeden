import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, ItemOf, RuntimeResponse, SessionOptions } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProviderSession } from "../src/adapter";
import { PiAdapter } from "../src/pi/adapter";
import { validateEventStream } from "../src/replay/validate";

const fakePi = {
  kind: "node-script" as const,
  path: process.execPath,
  script: join(import.meta.dirname, "fixtures", "fake-pi", "pi.mjs"),
};

type Logged = Record<string, unknown>;
let dir: string;
const home = () => join(dir, "codeden");
const logFile = () => join(dir, "pi.log");
const argvFile = () => join(dir, "pi-argv.json");
const logged = (): Logged[] =>
  existsSync(logFile())
    ? readFileSync(logFile(), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Logged)
    : [];
const received = (type: string): Logged[] =>
  logged()
    .map((entry) => entry.received as Logged | undefined)
    .filter((entry): entry is Logged => entry?.type === type);
const argv = (): string[] => JSON.parse(readFileSync(argvFile(), "utf8")) as string[];

function setup(): void {
  dir = mkdtempSync(join(tmpdir(), "codeden-pi-test-"));
}

/** A session's options with a scripted Pi turn (`steps`), logged and isolated per test. */
function options(steps: unknown[], extra: Partial<SessionOptions> = {}): SessionOptions {
  const script = join(dir, `script-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(script, JSON.stringify(steps));
  return {
    sessionId: "s1",
    role: "agent",
    cwd: dir,
    autonomy: "auto",
    mcpServers: [],
    additionalDirectories: [],
    planMode: false,
    codedenHome: home(),
    systemPrompt: "You are CodeDen's agent.",
    ...extra,
    env: {
      FAKE_PI_LOG: logFile(),
      FAKE_PI_ARGV: argvFile(),
      FAKE_PI_SCRIPT: script,
      ...extra.env,
    },
  };
}

const isTurnEnd = (e: AgentEvent) =>
  e.type === "turn.completed" || e.type === "turn.failed" || e.type === "turn.interrupted";

type Request = ItemOf<"approval_request"> | ItemOf<"user_question">;

/** Reads a session's events, answering approvals with `answer`. */
class Reader {
  readonly all: AgentEvent[] = [];
  private readonly it: AsyncIterator<AgentEvent>;
  answer: (item: Request) => RuntimeResponse | undefined = () => ({
    kind: "approval",
    decision: "allow_once",
  });

  constructor(private readonly session: ProviderSession) {
    this.it = session.events[Symbol.asyncIterator]();
  }

  async until(match: (e: AgentEvent) => boolean): Promise<AgentEvent> {
    for (;;) {
      const next = await this.it.next();
      if (next.done) throw new Error("event stream ended");
      const e = next.value;
      this.all.push(e);
      if (
        e.type === "item.started" &&
        (e.item.kind === "approval_request" || e.item.kind === "user_question")
      ) {
        const response = this.answer(e.item);
        if (response) await this.session.respond(e.item.requestId, response);
      }
      if (match(e)) return e;
    }
  }

  async turn(text: string): Promise<AgentEvent[]> {
    const from = this.all.length;
    await this.session.send({ text, attachments: [] });
    await this.until(isTurnEnd);
    return this.all.slice(from);
  }
}

const sessions: ProviderSession[] = [];
async function open(steps: unknown[], extra: Partial<SessionOptions> = {}) {
  const adapter = new PiAdapter({ executable: fakePi });
  const session = await adapter.openSession(options(steps, extra));
  sessions.push(session);
  return { session, reader: new Reader(session), adapter };
}

const completedOf = (events: AgentEvent[], kind: string) =>
  events.flatMap((e) => (e.type === "item.completed" && e.item.kind === kind ? [e.item] : []));

/** A scripted turn: a text answer with usage and a clean settle. */
const answerTurn = (text = "Done.", input = 100, output = 5) => [
  { event: { type: "message_start", message: { role: "assistant", content: [] } } },
  {
    event: {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: text },
    },
  },
  {
    event: {
      type: "message_end",
      message: {
        role: "assistant",
        provider: "anthropic",
        model: "claude-sonnet-4-20250514",
        content: [{ type: "text", text }],
        usage: { input, output, cacheRead: 0, cacheWrite: 0, cost: { total: 0.002 } },
        stopReason: "stop",
      },
    },
  },
  { settle: true },
];

/** The shape DeepSeek really sends: a zero-width space, and the slash before the bars. */
const dsmlAsText = [
  "<\u200B\uFF5CDSML\uFF5C calls>",
  '<\u200B\uFF5CDSML\uFF5C invoke name="bash">',
  '<\u200B\uFF5CDSML\uFF5C parameter name="command" string="true">git status<\u200B/\uFF5CDSML\uFF5C parameter>',
  "<\u200B/\uFF5CDSML\uFF5C invoke>",
  "<\u200B/\uFF5CDSML\uFF5C calls>",
].join("\n");

/** The correction prompts CodeDen sent after the turn's own prompt. */
const corrections = () => received("prompt").slice(1);

/** Assistant message steps without the end-of-run marker. */
const assistantSteps = (text: string) => answerTurn(text).slice(0, -1);

/** A turn that calls one tool through the gate: Pi starts the call, then its gate asks CodeDen. */
const toolTurn = (
  gate: { toolCallId: string; toolName: string; input: Record<string, unknown> },
  text = "Ran it.",
) => [
  { event: { type: "message_start", message: { role: "assistant", content: [] } } },
  { event: { type: "tool_execution_start", ...gate, args: gate.input } },
  { gate },
  ...answerTurn(text),
];

beforeEach(setup);

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
});

describe("Pi sessions", () => {
  it("sends a same-turn correction for DSML calls written at the end of a reply", async () => {
    const { reader } = await open([
      ...answerTurn(dsmlAsText),
      { followUps: [answerTurn("I called the tool properly.")] },
    ]);

    const events = await reader.turn("Check the repository");
    expect(corrections()).toHaveLength(1);
    expect(corrections()[0]?.message).toMatch(/written as text and did not run/i);
    expect(corrections()[0]?.message).toMatch(/call the tools properly/i);
    expect(events.filter((event) => event.type === "turn.started")).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "turn.completed" });
  });

  it("does not retry DSML quoted in a code block", async () => {
    const { reader } = await open(
      answerTurn(`\u0060\u0060\u0060xml\n${dsmlAsText}\n\u0060\u0060\u0060`),
    );

    const events = await reader.turn("Explain this example");
    expect(corrections()).toHaveLength(0);
    expect(events.at(-1)).toMatchObject({ type: "turn.completed" });
  });

  it("fails clearly after two correction prompts for repeated text calls", async () => {
    const { reader } = await open([
      ...answerTurn(dsmlAsText),
      { followUps: [answerTurn(dsmlAsText), answerTurn(dsmlAsText)] },
    ]);

    const events = await reader.turn("Check the repository");
    expect(corrections()).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({
      type: "turn.failed",
      error: {
        code: "text_tool_call_retry_exhausted",
        kind: "fatal",
        retryable: false,
        message: expect.stringMatching(/after 2 correction prompts/i),
      },
    });
  });

  it("resets the retry count after a real tool call", async () => {
    const gate = { toolCallId: "reset-count", toolName: "bash", input: { command: "git status" } };
    const toolCall = {
      type: "toolCall",
      id: gate.toolCallId,
      name: gate.toolName,
      arguments: gate.input,
    };
    const { reader } = await open([
      ...answerTurn(dsmlAsText),
      {
        followUps: [
          [
            ...assistantSteps(dsmlAsText),
            {
              event: { type: "message_start", message: { role: "assistant", content: [toolCall] } },
            },
            { event: { type: "tool_execution_start", ...gate, args: gate.input } },
            { gate },
            ...assistantSteps(dsmlAsText),
            { settle: true },
          ],
          answerTurn(dsmlAsText),
          answerTurn("Done properly."),
        ],
      },
    ]);

    const events = await reader.turn("Check the repository");
    expect(corrections()).toHaveLength(3);
    expect(events.at(-1)).toMatchObject({ type: "turn.completed" });
  });

  it("completes when one correction prompt gets a normal reply", async () => {
    const { reader } = await open([
      ...answerTurn(dsmlAsText),
      { followUps: [answerTurn("Done properly.")] },
    ]);

    const events = await reader.turn("Check the repository");
    expect(corrections()).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "turn.completed" });
    expect(validateEventStream(reader.all)).toEqual([]);
  });

  it("lets Stop interrupt Pi while a text-call correction is running", async () => {
    const { session, reader } = await open([
      ...answerTurn(dsmlAsText),
      {
        followUps: [
          [
            { event: { type: "agent_start" } },
            { event: { type: "message_start", message: { role: "assistant", content: [] } } },
            {
              event: {
                type: "message_update",
                assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
              },
            },
            { hang: true },
          ],
        ],
      },
    ]);

    await session.send({ text: "Check the repository", attachments: [] });
    await reader.until((event) => event.type === "turn.started");
    await reader.until((event) => event.type === "item.started" && event.item.kind === "reasoning");
    expect(corrections()).toHaveLength(1);
    await session.interrupt();
    expect(await reader.until(isTurnEnd)).toMatchObject({
      type: "turn.interrupted",
      reason: "user",
    });
    expect(received("abort")).toHaveLength(1);
  });

  it("runs a turn through Pi's RPC mode and reports the session", async () => {
    const { session, reader, adapter } = await open(answerTurn("Hello there."));

    const events = await reader.turn("Say hi");
    const assistant = events.find(
      (e) => e.type === "item.completed" && e.item.kind === "assistant_message",
    );
    expect(assistant).toMatchObject({ item: { text: "Hello there.", status: "completed" } });
    expect(events.at(-1)).toMatchObject({ type: "turn.completed", stopReason: "end_turn" });
    expect(events.filter((e) => e.type === "usage.updated").at(-1)).toMatchObject({
      usage: {
        inputTokens: 100,
        outputTokens: 5,
        costUsd: 0.002,
        contextTokens: 105,
        contextWindow: 200000,
      },
    });
    const updates = reader.all.filter((e) => e.type === "session.updated");
    expect(updates[0]).toMatchObject({
      resumeToken: "/tmp/codeden-pi/fake-session-1.jsonl",
      model: "anthropic/claude-sonnet-4-20250514",
    });
    expect(updates[1]).toMatchObject({
      commands: [
        { name: "fix-tests", kind: "command" },
        { name: "review", kind: "command" },
        { name: "skill:tdd", kind: "skill" },
      ],
    });
    expect(session.resumeToken()).toBe("/tmp/codeden-pi/fake-session-1.jsonl");
    expect(validateEventStream(reader.all)).toEqual([]);

    // CodeDen runs Pi for this session only: its own session folder, its gate, and no trust in
    // the worktree's own Pi resources. The role prompt goes in Pi's own system prompt.
    expect(argv().slice(0, 2)).toEqual(["--mode", "rpc"]);
    expect(argv()).toContain("--no-approve");
    expect(argv()[argv().indexOf("--session-dir") + 1]).toBe(join(home(), "pi", "sessions"));
    expect(argv()[argv().indexOf("--extension") + 1]).toMatch(/codeden-gate\.js$/);
    const promptPath = argv()[argv().indexOf("--append-system-prompt") + 1] as string;
    expect(promptPath).toMatch(/system\.md$/);
    expect(readFileSync(promptPath, "utf8")).toBe("You are CodeDen's agent.");
    expect(argv()).not.toContain("--session");
    expect(adapter.models()[0]).toMatchObject({
      id: "anthropic/claude-sonnet-4-20250514",
      label: "Claude Sonnet 4",
      isDefault: true,
      efforts: ["minimal", "low", "medium", "high"],
      contextWindow: 200000,
    });
  });

  it("keeps usage Pi sends on message_update or turn_end when a message has none on its end", async () => {
    const { reader } = await open([
      { event: { type: "message_start", message: { role: "assistant", content: [] } } },
      {
        event: {
          type: "message_update",
          usage: { input: 72, output: 9, cacheRead: 0, cacheWrite: 0 },
          assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Ok." },
        },
      },
      {
        event: {
          type: "message_end",
          message: {
            role: "assistant",
            provider: "anthropic",
            model: "claude-sonnet-4-20250514",
            content: [{ type: "text", text: "Ok." }],
            stopReason: "stop",
          },
        },
      },
      { settle: true },
    ]);
    const events = await reader.turn("Hi");
    expect(events.filter((e) => e.type === "usage.updated").at(-1)).toMatchObject({
      usage: { inputTokens: 72, outputTokens: 9 },
    });

    const turnEnd = await open([
      { event: { type: "message_start", message: { role: "assistant", content: [] } } },
      {
        event: {
          type: "turn_end",
          message: {
            role: "assistant",
            content: [],
            usage: { input: 30, output: 4, cacheRead: 0, cacheWrite: 0 },
          },
        },
      },
      { settle: true },
    ]);
    const second = await turnEnd.reader.turn("Hi again");
    expect(second.filter((e) => e.type === "usage.updated").at(-1)).toMatchObject({
      usage: { inputTokens: 30, outputTokens: 4 },
    });
  });

  it("streams text, thinking and tool activity into items", async () => {
    const { reader } = await open([
      { event: { type: "message_start", message: { role: "assistant", content: [] } } },
      {
        event: {
          type: "message_update",
          assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
        },
      },
      {
        event: {
          type: "message_update",
          assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Hmm " },
        },
      },
      {
        event: {
          type: "message_update",
          assistantMessageEvent: { type: "text_start", contentIndex: 1 },
        },
      },
      {
        event: {
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Look" },
        },
      },
      {
        event: {
          type: "message_end",
          message: {
            role: "assistant",
            provider: "anthropic",
            model: "claude-sonnet-4-20250514",
            content: [
              { type: "thinking", thinking: "Hmm " },
              { type: "text", text: "Look" },
            ],
            usage: { input: 10, output: 2 },
            stopReason: "toolUse",
          },
        },
      },
      {
        event: {
          type: "tool_execution_start",
          toolCallId: "t1",
          toolName: "bash",
          args: { command: "ls" },
        },
      },
      {
        event: {
          type: "tool_execution_update",
          toolCallId: "t1",
          toolName: "bash",
          partialResult: { content: [{ type: "text", text: "a.txt" }] },
        },
      },
      {
        event: {
          type: "tool_execution_end",
          toolCallId: "t1",
          toolName: "bash",
          result: { content: [{ type: "text", text: "a.txt\nb.txt" }] },
          isError: false,
          durationMs: 12,
        },
      },
      { settle: true },
    ]);
    const events = await reader.turn("Look around");
    expect(completedOf(events, "reasoning")[0]).toMatchObject({
      text: "Hmm ",
      status: "completed",
    });
    expect(completedOf(events, "assistant_message")[0]).toMatchObject({ text: "Look" });
    expect(completedOf(events, "tool_call")[0]).toMatchObject({
      toolKind: "command",
      command: "ls",
      output: { text: "a.txt\nb.txt" },
      durationMs: 12,
    });
    const outputDelta = events
      .filter((e) => e.type === "item.delta")
      .map((e) => e.delta)
      .find((d) => d.type === "tool_output");
    expect(outputDelta).toMatchObject({ type: "tool_output", text: "a.txt" });
    expect(validateEventStream(reader.all)).toEqual([]);
  });

  it("asks the policy before a tool runs, and the user when the level needs them", async () => {
    const { reader } = await open(
      toolTurn({ toolCallId: "tc1", toolName: "bash", input: { command: "pnpm test" } }),
      { autonomy: "supervised" },
    );

    const events = await reader.turn("Run the tests");
    const approval = events.find(
      (e) => e.type === "item.started" && e.item.kind === "approval_request",
    );
    expect(approval).toMatchObject({
      item: { action: "command", command: "pnpm test", toolCallItemId: "tool-tc1" },
    });
    expect(
      events.find((e) => e.type === "item.completed" && e.item.kind === "approval_request"),
    ).toMatchObject({
      item: { decision: "allow_once", decidedBy: "user" },
    });
    expect(logged().find((entry) => entry.gate)).toMatchObject({
      answer: { value: JSON.stringify({ decision: "allow_once" }) },
    });
    expect(validateEventStream(reader.all)).toEqual([]);
  });

  it("keeps item ids within the contract when a model's tool-call id is very long", async () => {
    const { reader } = await open(
      toolTurn({
        toolCallId: `call_1|${"x".repeat(420)}`,
        toolName: "bash",
        input: { command: "pnpm test" },
      }),
      { autonomy: "supervised" },
    );

    const events = await reader.turn("Run the tests");
    const items = events.flatMap((e) =>
      e.type === "item.started" || e.type === "item.completed" ? [e.item] : [],
    );
    expect(items.every((item) => item.id.length <= 200)).toBe(true);
    const call = items.find((item) => item.kind === "tool_call");
    expect(call?.id).toMatch(/^tool-[0-9a-f]{64}$/);
    expect(items.find((item) => item.kind === "approval_request")).toMatchObject({
      toolCallItemId: call?.id,
    });
    expect(validateEventStream(reader.all)).toEqual([]);
  });

  it("refuses an edit in a read-only session, with the reason for the model", async () => {
    const { reader } = await open(
      toolTurn({ toolCallId: "tc2", toolName: "write", input: { path: "a.txt", content: "x" } }),
      { autonomy: "read_only" },
    );

    const events = await reader.turn("Write a file");
    // A refusal the policy makes on the spot: recorded as declined, never shown as a question.
    expect(
      events.find((e) => e.type === "item.started" && e.item.kind === "approval_request"),
    ).toBeUndefined();
    expect(
      events.find((e) => e.type === "item.completed" && e.item.kind === "approval_request"),
    ).toMatchObject({
      item: { status: "declined", decision: "deny", decidedBy: "policy" },
    });
    const answer = JSON.parse(
      String(
        (logged().find((entry) => entry.gate)?.answer as { value?: string } | undefined)?.value,
      ),
    ) as { decision: string; reason?: string };
    expect(answer.decision).toBe("deny");
    expect(answer.reason).toMatch(/read-only/i);
    expect(completedOf(events, "tool_call")[0]).toMatchObject({
      toolKind: "file_edit",
      status: "failed",
    });
  });

  it("registers CodeDen's MCP servers from a private config, and trusts their tools", async () => {
    const codeden = {
      transport: "http" as const,
      name: "codeden",
      url: "http://127.0.0.1:4000/mcp",
      headers: { Authorization: "Bearer test" },
      trusted: true,
    };
    const { reader } = await open(
      toolTurn({ toolCallId: "tc3", toolName: "mcp__codeden__finish", input: { summary: "done" } }),
      { autonomy: "supervised", mcpServers: [codeden] },
    );

    const events = await reader.turn("Finish");
    expect(
      events.find((e) => e.type === "item.started" && e.item.kind === "approval_request"),
    ).toBeUndefined();
    expect(completedOf(events, "tool_call")[0]).toMatchObject({
      toolKind: "mcp",
      server: "codeden",
      tool: "finish",
      status: "completed",
    });
    expect(logged().find((entry) => entry.gate)).toMatchObject({
      answer: { value: JSON.stringify({ decision: "allow_once" }) },
    });
    // The gate reads the server list (with its bearer token) from a private file, never argv.
    expect(logged().find((entry) => entry.mcpConfig)).toMatchObject({
      mcpConfig: {
        servers: [
          {
            name: "codeden",
            config: {
              url: "http://127.0.0.1:4000/mcp",
              headers: { Authorization: "Bearer test" },
              exposure: "direct",
            },
          },
        ],
      },
    });
    const extension = readFileSync(argv()[argv().indexOf("--extension") + 1] as string, "utf8");
    expect(extension).toContain("registerMcpServer");
    expect(extension).not.toContain("Bearer test");
  });

  it("interrupts a running turn with Pi's abort", async () => {
    const { session, reader } = await open([{ event: { type: "agent_start" } }, { hang: true }]);

    const from = reader.all.length;
    await session.send({ text: "Long job", attachments: [] });
    await reader.until((e) => e.type === "turn.started");
    await session.steer?.({ text: "Stop soon", attachments: [] });
    await session.interrupt();
    const end = await reader.until(isTurnEnd);
    expect(end).toMatchObject({ type: "turn.interrupted", reason: "user" });
    expect(received("abort")).toHaveLength(1);
    expect(received("steer")).toHaveLength(1);
    expect(reader.all.slice(from).filter((e) => e.type === "turn.failed")).toEqual([]);
    expect(validateEventStream(reader.all)).toEqual([]);
  });

  it("compacts on demand as a turn of its own, with Pi's notices", async () => {
    const { session, reader } = await open(answerTurn("ok"));

    const from = reader.all.length;
    await session.compact?.();
    await reader.until(isTurnEnd);
    const events = reader.all.slice(from);
    expect(events.find((e) => e.type === "item.started")).toMatchObject({
      item: { kind: "notice", code: "compacting", status: "in_progress" },
    });
    expect(
      events.find((e) => e.type === "item.completed" && e.item.kind === "notice"),
    ).toMatchObject({
      item: { code: "context_compacted", message: "Context compacted", status: "completed" },
    });
    expect(events.at(-1)).toMatchObject({ type: "turn.completed" });
    expect(validateEventStream(reader.all)).toEqual([]);
  });

  it("refuses to run without CodeDen's gate, as a slow start that can be tried again", async () => {
    const adapter = new PiAdapter({ executable: fakePi, startTimeoutMs: 300 });
    const session = await adapter
      .openSession(options(answerTurn(), { env: { FAKE_PI_NO_GATE: "1" } }))
      .catch((error: unknown) => error);
    expect(session).toMatchObject({
      name: "ProviderSessionError",
      code: "gate_timeout",
      kind: "transient",
    });
  });

  it.each([
    ["error: unknown option '--extension'", "setup"],
    ["FATAL: out of memory", "transient"],
  ])(
    "calls an exit before the gate too old only when Pi refused an option: %s",
    async (stderr, kind) => {
      const script = join(dir, "exiting-pi.mjs");
      writeFileSync(script, `console.error(${JSON.stringify(stderr)}); process.exitCode = 1;`);
      const adapter = new PiAdapter({
        executable: { kind: "node-script", path: process.execPath, script },
      });
      const error = await adapter.openSession(options(answerTurn())).catch((e: unknown) => e);
      expect(error).toMatchObject({ name: "ProviderSessionError", kind });
    },
  );

  it("resumes Pi's own session file", async () => {
    const token = "/tmp/codeden-pi/earlier.jsonl";
    const { session } = await open(answerTurn(), { resumeToken: token });
    expect(argv()[argv().indexOf("--session") + 1]).toBe(token);
    expect(session.resumeToken()).toBe(token);
  });

  it("resumes the live session file and reports its token after Pi exits mid-turn", async () => {
    const crash = [
      { event: { type: "message_start", message: { role: "assistant", content: [] } } },
      { exit: 3 },
    ];
    const { session, reader } = await open(crash, {
      env: { FAKE_PI_SESSION_PER_PROCESS: "1" },
    });
    const first = session.resumeToken();
    expect(first).toMatch(/^\/tmp\/codeden-pi\/fake-session-\d+\.jsonl$/);
    expect(argv()).not.toContain("--session");

    await session.send({ text: "First", attachments: [] });
    const firstEnd = await reader.until(isTurnEnd);
    expect(firstEnd).toMatchObject({ type: "turn.failed", error: { code: "provider_exited" } });

    const from = reader.all.length;
    await session.send({ text: "Second", attachments: [] });
    const secondEnd = await reader.until(isTurnEnd);
    expect(secondEnd).toMatchObject({ type: "turn.failed", error: { code: "provider_exited" } });

    expect(argv()).toContain("--session");
    expect(argv()[argv().indexOf("--session") + 1]).toBe(first);
    expect(received("get_state")).toHaveLength(2);
    const files = logged().flatMap((entry) =>
      typeof entry.sessionFile === "string" ? [entry.sessionFile] : [],
    );
    expect(files).toHaveLength(2);
    expect(files[0]).toBe(first);
    expect(files[1]).not.toBe(first);
    expect(session.resumeToken()).toBe(files[1]);
    expect(reader.all.slice(from)).toContainEqual(
      expect.objectContaining({ type: "session.updated", resumeToken: files[1] }),
    );
  });

  it("refuses a command Pi will not accept, as a failed turn", async () => {
    const { session, reader } = await open(answerTurn(), { env: { FAKE_PI_FAIL_PROMPT: "1" } });
    await session.send({ text: "Hi", attachments: [] });
    const end = await reader.until(isTurnEnd);
    expect(end).toMatchObject({ type: "turn.failed", error: { code: "prompt_failed" } });
    expect(validateEventStream(reader.all)).toEqual([]);
  });

  it("maps notices and the session's own changes", async () => {
    const { reader } = await open([
      { dialog: { method: "notify", message: "Heads up", notifyType: "warning" } },
      { event: { type: "session_info_changed", name: "renamed" } },
      { event: { type: "thinking_level_changed", level: "high" } },
      ...answerTurn("ok"),
    ]);
    const events = await reader.turn("Hi");
    expect(completedOf(events, "notice")[0]).toMatchObject({
      level: "warning",
      message: "Heads up",
    });
    const updates = events.filter((e) => e.type === "session.updated");
    expect(updates).toContainEqual(expect.objectContaining({ title: "renamed" }));
    expect(updates).toContainEqual(expect.objectContaining({ effort: "high" }));
    expect(validateEventStream(reader.all)).toEqual([]);
  });

  it("switches model and effort between turns", async () => {
    const { session, reader } = await open(answerTurn("ok"));
    await reader.turn("Hi");
    await session.configure?.({ model: "openai/gpt-5.6", effort: "high" });
    const events = await reader.turn("Again");
    expect(received("set_model")[0]).toMatchObject({ provider: "openai", modelId: "gpt-5.6" });
    expect(received("set_thinking_level")[0]).toMatchObject({ level: "high" });
    expect(events).toContainEqual(
      expect.objectContaining({ type: "session.updated", model: "openai/gpt-5.6" }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({ type: "session.updated", effort: "high" }),
    );
  });

  it("refreshes the model list without a session", async () => {
    const adapter = new PiAdapter({ executable: fakePi });
    // A given copy has no version, so the refresh talks to Pi directly.
    await adapter.refreshModels({ maxAgeMs: 60_000 });
    expect(adapter.models().map((m) => m.id)).toEqual([
      "anthropic/claude-sonnet-4-20250514",
      "openai/gpt-5.6",
    ]);
    expect(adapter.models()[0]).toMatchObject({ isDefault: true, contextWindow: 200000 });
    expect(adapter.models()[1]).toMatchObject({ efforts: ["minimal", "low", "medium", "high"] });
  });
});

describe("Pi pre_tool hooks", () => {
  const gate = { toolCallId: "tc1", toolName: "bash", input: { command: "git status" } };

  it.each([
    [undefined, "allow_once"],
    ["nope", "deny"],
  ])("answers Pi's gate with the hook's verdict (blocked: %s)", async (blocked, decision) => {
    const calls: unknown[] = [];
    const session = await new PiAdapter({ executable: fakePi }).openSession(
      options(toolTurn(gate)),
      undefined,
      {
        preTool: async (call) => {
          calls.push(call);
          return { ...(blocked ? { blocked } : {}), warnings: ["hook warned"] };
        },
      },
    );
    sessions.push(session);
    const events = await new Reader(session).turn("go");
    expect(calls).toEqual([{ toolName: "bash", input: gate.input }]);
    expect(completedOf(events, "notice")).toContainEqual(
      expect.objectContaining({ message: "hook warned" }),
    );
    expect(JSON.stringify(logged())).toContain(decision);
  });
});

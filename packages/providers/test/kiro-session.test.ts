import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, ItemOf, RuntimeResponse, SessionOptions } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProviderSession } from "../src/adapter";
import { KiroAdapter } from "../src/kiro/adapter";
import { kiroAllowListNotice } from "../src/kiro/permissions";
import { validateEventStream } from "../src/replay/validate";

const fakeKiro = {
  kind: "node-script" as const,
  path: process.execPath,
  script: join(import.meta.dirname, "fixtures", "fake-kiro", "kiro.mjs"),
};

type Logged = { method: string; params: Record<string, unknown> & { outcome?: unknown } };
let dir: string;
const logFile = () => join(dir, "acp.log");
const logged = (method?: string): Logged[] =>
  existsSync(logFile())
    ? readFileSync(logFile(), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Logged)
        .filter((m) => !method || m.method === method)
    : [];

type Step = Record<string, unknown>;
const chunk = (text: string): Step => ({
  update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
});
/** Kiro CLI V3's options: persistent choices, then one-time allow and deny. */
const permission = (toolCall: Record<string, unknown>): Step => ({
  request: "session/request_permission",
  params: {
    toolCall: { status: "pending", ...toolCall },
    options: [
      { optionId: "accept", name: "Allow", kind: "allow_once" },
      { optionId: "always-accept", name: "Always allow", kind: "allow_always" },
      { optionId: "reject", name: "Deny", kind: "reject_once" },
      { optionId: "always-reject", name: "Always deny", kind: "reject_always" },
    ],
  },
});
/** A Kiro V3 MCP call: the host-resolved identity in `_meta.kiro.mcpTool`. */
const mcpCall = (id: string, server: string, tool: string): Step =>
  permission({
    toolCallId: id,
    kind: "other",
    title: `${server}__${tool}`,
    _meta: {
      kiro: {
        mcpTool: {
          version: 1,
          identity: { serverName: server, toolName: tool },
          annotations: { readOnlyHint: true },
        },
      },
    },
  });

const codeden = {
  transport: "http" as const,
  name: "codeden",
  url: "http://127.0.0.1:4000/mcp",
  headers: { Authorization: "Bearer test" },
  trusted: true,
};

function options(script: Step[], extra: Partial<SessionOptions> = {}): SessionOptions {
  const file = join(dir, `script-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(file, JSON.stringify(script));
  return {
    sessionId: "s1",
    role: "agent",
    cwd: dir,
    autonomy: "auto",
    mcpServers: [],
    additionalDirectories: [],
    planMode: false,
    ...extra,
    env: {
      HOME: dir,
      USERPROFILE: dir,
      FAKE_KIRO_LOG: logFile(),
      FAKE_KIRO_SCRIPT: file,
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
async function open(script: Step[], extra: Partial<SessionOptions> = {}) {
  const adapter = new KiroAdapter({ executable: fakeKiro });
  const session = await adapter.openSession(options(script, extra));
  sessions.push(session);
  return { session, reader: new Reader(session), adapter };
}

const completedOf = (events: AgentEvent[], kind: string) =>
  events.flatMap((e) => (e.type === "item.completed" && e.item.kind === kind ? [e.item] : []));
const answers = () =>
  logged("answer:session/request_permission").map((m) => m.params.outcome as unknown);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-kiro-"));
});

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
});

describe("Kiro CLI session over ACP", () => {
  it("runs `kiro-cli acp` on the user's own login, streams a turn with usage, and switches model and effort", async () => {
    const { session, reader, adapter } = await open(
      [
        chunk("Looking."),
        { stopReason: "end_turn", usage: { inputTokens: 90, outputTokens: 12, thoughtTokens: 4 } },
      ],
      { mcpServers: [codeden], systemPrompt: "You are a CodeDen agent." },
    );
    expect(session.resumeToken()).toBe("kiro-1");
    const events = await reader.turn("Look around");

    // A session uses the cached login without initiating a browser sign-in.
    expect(logged("authenticate")).toEqual([]);
    expect(logged("session/new")[0]?.params).toMatchObject({
      cwd: dir,
      mcpServers: [
        {
          type: "http",
          name: "codeden",
          url: "http://127.0.0.1:4000/mcp",
          headers: [{ name: "Authorization", value: "Bearer test" }],
        },
      ],
    });
    // The default mode is kept: CodeDen selects no broader mode of its own.
    expect(logged("session/set_mode")).toEqual([]);
    const messages = completedOf(events, "assistant_message") as ItemOf<"assistant_message">[];
    expect(messages.map((m) => m.text)).toEqual(["Looking."]);
    expect(events.filter((e) => e.type === "usage.updated").at(-1)).toMatchObject({
      usage: { inputTokens: 90, outputTokens: 12, reasoningTokens: 4 },
    });
    expect(events.at(-1)).toMatchObject({ type: "turn.completed", stopReason: "end_turn" });
    expect(validateEventStream(reader.all)).toEqual([]);

    expect(adapter.models().map((m) => m.id)).toEqual([
      "default",
      "claude-sonnet-4.6",
      "gpt-5.6-sol",
      "auto",
    ]);
    expect(adapter.models()[1]?.efforts).toEqual(["low", "medium", "high", "xhigh", "max"]);
    await session.configure?.({ model: "gpt-5.6-sol", effort: "low" });
    const next = await reader.turn("Again");
    expect(logged("session/set_config_option").map((m) => m.params)).toMatchObject([
      { configId: "model", value: "gpt-5.6-sol" },
      { configId: "effortLevel", value: "low" },
    ]);
    expect(adapter.models()[2]?.efforts).toEqual(["low", "medium", "high"]);
    expect(next).toContainEqual({ type: "session.updated", model: "gpt-5.6-sol" });
  });

  it("trusts CodeDen's own MCP tools from Kiro's `_meta` even read-only, and asks about others", async () => {
    const readOnly = await open([mcpCall("m1", "codeden", "report_progress")], {
      mcpServers: [codeden],
      autonomy: "read_only",
    });
    readOnly.reader.answer = () => {
      throw new Error("CodeDen's own tools never ask");
    };
    const quiet = await readOnly.reader.turn("Report");
    // Allowed silently with the one-time option, never a persistent "always".
    expect(answers()).toEqual([{ outcome: "selected", optionId: "accept" }]);
    expect(completedOf(quiet, "approval_request")).toEqual([]);

    const supervised = await open([mcpCall("m2", "github", "create_issue")], {
      mcpServers: [codeden, { transport: "http", name: "github", url: "http://localhost:3000" }],
      autonomy: "supervised",
    });
    const asked: Request[] = [];
    supervised.reader.answer = (item) => {
      asked.push(item);
      return { kind: "approval", decision: "deny" };
    };
    await supervised.reader.turn("File it");
    expect(asked).toMatchObject([{ kind: "approval_request", title: "Run github: create_issue" }]);
    expect(answers().at(-1)).toEqual({ outcome: "selected", optionId: "reject" });
  });

  it("resumes with session/load without replaying the old history", async () => {
    const { session, reader } = await open([chunk("Welcome back.")], { resumeToken: "kiro-old" });
    expect(session.resumeToken()).toBe("kiro-old");
    expect(logged("session/load")[0]?.params).toMatchObject({ sessionId: "kiro-old", cwd: dir });
    expect(logged("session/new")).toEqual([]);
    await reader.turn("Continue");
    const texts = (
      completedOf(reader.all, "assistant_message") as ItemOf<"assistant_message">[]
    ).map((m) => m.text);
    expect(texts).toEqual(["Welcome back."]);
  });

  it("explains how to sign in when Kiro CLI has no login", async () => {
    const adapter = new KiroAdapter({ executable: fakeKiro });
    await expect(
      adapter.openSession(options([], { env: { FAKE_KIRO_AUTH: "missing" } })),
    ).rejects.toMatchObject({
      code: "not_logged_in",
      kind: "auth",
      message: expect.stringMatching(/not signed in.*kiro-cli login/),
    });
  });
});

describe("Kiro's own permission rules", () => {
  const notice = (files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(dir, name, ".."), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    return kiroAllowListNotice(dir, { HOME: dir, USERPROFILE: dir });
  };

  it("warns when saved rules can run tools without asking", () => {
    expect(
      notice({
        ".kiro/settings/permissions.yaml":
          "rules:\n  - capability: shell\n    match: ['npm *']\n    effect: allow\n",
      }),
    ).toMatch(/own permission rules.*permissions\.yaml/);
    expect(notice({ ".kiro/agents/reviewer.json": '{"allowedTools": ["fs_read"]}' })).toMatch(
      /own permission rules.*reviewer\.json/,
    );
  });

  it("stays quiet when the rules only deny or ask", () => {
    expect(
      notice({
        ".kiro/settings/permissions.yaml":
          "rules:\n  - capability: shell\n    effect: deny\n  - capability: fs_write\n    effect: ask\n",
        ".kiro/agents/reviewer.json": '{"allowedTools": []}',
      }),
    ).toBeUndefined();
  });
});

describe("Kiro CLI detection", () => {
  it("reads the version and the login from the CLI", async () => {
    const adapter = new KiroAdapter({ executable: fakeKiro });
    const status = await adapter.detect();
    expect(status).toMatchObject({
      providerId: "kiro",
      installed: true,
      version: "3.5.0",
      loggedIn: true,
      authMethod: "builder_id",
      account: "dev@example.com",
      supported: true,
      issues: [],
    });
  });

  it("offers the login command when signed out", async () => {
    process.env.FAKE_KIRO_AUTH = "missing";
    try {
      const status = await new KiroAdapter({ executable: fakeKiro }).detect();
      expect(status).toMatchObject({ installed: true, loggedIn: false });
      expect(status.issues).toContainEqual(
        expect.objectContaining({
          code: "not_logged_in",
          fix: { kind: "login", command: "kiro-cli login" },
        }),
      );
    } finally {
      delete process.env.FAKE_KIRO_AUTH;
    }
  });
});

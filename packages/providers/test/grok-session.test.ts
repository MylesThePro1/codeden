import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, ItemOf, RuntimeResponse, SessionOptions } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProviderSession } from "../src/adapter";
import { GrokAdapter } from "../src/grok/adapter";
import { validateEventStream } from "../src/replay/validate";

const fakeGrok = {
  kind: "node-script" as const,
  path: process.execPath,
  script: join(import.meta.dirname, "fixtures", "fake-grok", "grok.mjs"),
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
      FAKE_GROK_LOG: logFile(),
      FAKE_GROK_SCRIPT: file,
      ...extra.env,
    },
  };
}

const isTurnEnd = (e: AgentEvent) =>
  e.type === "turn.completed" || e.type === "turn.failed" || e.type === "turn.interrupted";

/** Reads a session's events, answering its requests. */
class Reader {
  readonly all: AgentEvent[] = [];
  private readonly it: AsyncIterator<AgentEvent>;
  answer: (
    item: ItemOf<"approval_request"> | ItemOf<"user_question">,
  ) => RuntimeResponse | undefined = () => ({ kind: "approval", decision: "allow_once" });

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
  const adapter = new GrokAdapter({ executable: fakeGrok });
  const session = await adapter.openSession(options(script, extra));
  sessions.push(session);
  return { session, reader: new Reader(session), adapter };
}

const completedOf = (events: AgentEvent[], kind: string) =>
  events.flatMap((e) => (e.type === "item.completed" && e.item.kind === kind ? [e.item] : []));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-grok-"));
});

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
});

describe("Grok Build session over ACP", () => {
  it("runs `grok agent stdio` on the cached login, sets no mode it never listed, and streams a turn", async () => {
    const { session, reader, adapter } = await open(
      [
        chunk("Looking."),
        { stopReason: "end_turn", usage: { inputTokens: 90, outputTokens: 12, thoughtTokens: 4 } },
      ],
      { systemPrompt: "You are a CodeDen agent." },
    );
    expect(session.resumeToken()).toBe("grok-1");
    const events = await reader.turn("Look around");

    // The docs' ACP example: the cached login, marked headless so no sign-in flow starts.
    expect(logged("authenticate")[0]?.params).toMatchObject({
      methodId: "cached_token",
      _meta: { headless: true },
    });
    expect(logged("session/new")[0]?.params).toMatchObject({ cwd: dir });
    // No modes were listed, so none are set.
    expect(logged("session/set_mode")).toEqual([]);
    const messages = completedOf(events, "assistant_message") as ItemOf<"assistant_message">[];
    expect(messages.map((m) => m.text)).toEqual(["Looking."]);
    expect(events.filter((e) => e.type === "usage.updated").at(-1)).toMatchObject({
      usage: { inputTokens: 90, outputTokens: 12, reasoningTokens: 4 },
    });
    expect(events.at(-1)).toMatchObject({ type: "turn.completed", stopReason: "end_turn" });
    expect(validateEventStream(reader.all)).toEqual([]);

    expect(adapter.models().map((m) => m.id)).toEqual(["default", "grok-4.7", "grok-4.6"]);
    await session.configure?.({ model: "grok-4.6" });
    const next = await reader.turn("Again");
    expect(logged("session/set_config_option").map((m) => m.params)).toMatchObject([
      { configId: "model", value: "grok-4.6" },
    ]);
    expect(next).toContainEqual({ type: "session.updated", model: "grok-4.6" });
  });

  it("signs in with the API key when XAI_API_KEY is set", async () => {
    const { reader } = await open([chunk("hi")], { env: { XAI_API_KEY: "xai-test" } });
    await reader.turn("Hello");
    expect(logged("authenticate")[0]?.params).toMatchObject({ methodId: "xai.api_key" });
  });

  it("resumes with session/load without replaying the old history", async () => {
    const { session, reader } = await open([chunk("Welcome back.")], { resumeToken: "grok-old" });
    expect(session.resumeToken()).toBe("grok-old");
    expect(logged("session/load")[0]?.params).toMatchObject({ sessionId: "grok-old", cwd: dir });
    expect(logged("session/new")).toEqual([]);
    await reader.turn("Continue");
    const texts = (
      completedOf(reader.all, "assistant_message") as ItemOf<"assistant_message">[]
    ).map((m) => m.text);
    expect(texts).toEqual(["Welcome back."]);
  });

  it("explains how to sign in when Grok Build has no login", async () => {
    const adapter = new GrokAdapter({ executable: fakeGrok });
    await expect(
      adapter.openSession(options([], { env: { FAKE_GROK_AUTH: "missing" } })),
    ).rejects.toMatchObject({
      code: "not_logged_in",
      kind: "auth",
      message: expect.stringMatching(/not signed in.*Run `grok login`/),
    });
  });
});

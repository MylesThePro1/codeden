import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, ItemOf, SessionOptions } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProviderSession } from "../src/adapter";
import { FxAdapter } from "../src/fx/adapter";
import { validateEventStream } from "../src/replay/validate";

const fakeFx = {
  kind: "node-script" as const,
  path: process.execPath,
  script: join(import.meta.dirname, "fixtures", "fake-acp", "agent.mjs"),
};

type Logged = { method: string; params: Record<string, unknown> & { outcome?: unknown } };
type Step = Record<string, unknown>;
const chunk = (text: string): Step => ({
  update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
});
const isTurnEnd = (e: AgentEvent) =>
  e.type === "turn.completed" || e.type === "turn.failed" || e.type === "turn.interrupted";
const completedOf = (events: AgentEvent[], kind: string) =>
  events.flatMap((e) => (e.type === "item.completed" && e.item.kind === kind ? [e.item] : []));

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
    env: { FAKE_ACP_LOG: logFile(), FAKE_ACP_SCRIPT: file, ...extra.env },
  };
}

/** Reads a session's events until the turn ends. */
async function turn(session: ProviderSession, text: string): Promise<AgentEvent[]> {
  const all: AgentEvent[] = [];
  const it = session.events[Symbol.asyncIterator]();
  await session.send({ text, attachments: [] });
  for (;;) {
    const next = await it.next();
    if (next.done) throw new Error("event stream ended");
    all.push(next.value);
    if (isTurnEnd(next.value)) return all;
  }
}

const sessions: ProviderSession[] = [];
async function open(script: Step[], extra: Partial<SessionOptions> = {}) {
  const adapter = new FxAdapter({ executable: fakeFx });
  const session = await adapter.openSession(options(script, extra));
  sessions.push(session);
  return { session, adapter };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-fx-"));
});

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
});

describe("fx session over ACP", () => {
  it("runs `fx acp`, puts fx in ask mode and streams a turn", async () => {
    const { session, adapter } = await open([chunk("Hello.")]);
    expect(session.resumeToken()).toBe("sess-1");
    const events = await turn(session, "Hi");

    expect(logged("authenticate")).toEqual([]);
    // fx's own auto mode would run routine work unasked: CodeDen's sessions ask.
    expect(logged("session/set_mode").map((m) => m.params.modeId)).toEqual(["ask"]);
    const messages = completedOf(events, "assistant_message") as ItemOf<"assistant_message">[];
    expect(messages.map((m) => m.text)).toEqual(["Hello."]);
    expect(events.at(-1)).toMatchObject({ type: "turn.completed" });
    expect(validateEventStream(events)).toEqual([]);

    expect(adapter.models().map((m) => m.id)).toEqual(["default", "auto", "gpt-5", "sonnet-4.5"]);
  });

  it("resumes with session/load", async () => {
    const { session } = await open([chunk("Welcome back.")], { resumeToken: "fx-old" });
    expect(session.resumeToken()).toBe("fx-old");
    expect(logged("session/load")[0]?.params).toMatchObject({ sessionId: "fx-old", cwd: dir });
    expect(logged("session/new")).toEqual([]);
    await turn(session, "Continue");
  });

  it("explains how to sign in when fx needs a login", async () => {
    const adapter = new FxAdapter({ executable: fakeFx });
    await expect(
      adapter.openSession(options([], { env: { FAKE_ACP_NEW_AUTH: "missing" } })),
    ).rejects.toMatchObject({
      code: "not_logged_in",
      kind: "auth",
      message: expect.stringMatching(/not signed in.*Run `fx login`/),
    });
  });
});

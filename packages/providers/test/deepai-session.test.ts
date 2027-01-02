import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentEvent, type SessionOptions } from "@codeden/contracts";
import { afterEach, beforeEach, expect, it } from "vitest";
import { DeepaiAdapter, sessionTerminal } from "../src/deepai/adapter";
import { deepaiEnv } from "../src/deepai/cli";
import type { PtyModule } from "../src/util/pty";

let home: string;
const input = (text: string) => ({ text, attachments: [] });
const options = (extra: Partial<SessionOptions> = {}): SessionOptions => ({
  sessionId: "s1",
  role: "agent",
  cwd: home,
  model: "deepai/luna",
  autonomy: "unrestricted",
  mcpServers: [],
  additionalDirectories: [],
  planMode: false,
  ...extra,
});

/** A stand-in for the CLI: it records how it was called, then prints `lines`. */
async function adapter(lines: object[], tail = ""): Promise<DeepaiAdapter> {
  const script = join(home, "cli.mjs");
  await writeFile(
    script,
    `import { readFileSync, writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(join(home, "call.json"))}, JSON.stringify({ args: process.argv.slice(2), stdin: readFileSync(0, "utf8") }));
for (const line of ${JSON.stringify(lines)}) console.log(JSON.stringify(line));
${tail}`,
  );
  return new DeepaiAdapter({
    home,
    cli: { command: { kind: "native", path: process.execPath }, prefix: [script] },
  });
}
const call = async (): Promise<{ args: string[]; stdin: string }> =>
  JSON.parse(await readFile(join(home, "call.json"), "utf8"));

async function untilEnd(events: AsyncIterator<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = [];
  for (;;) {
    const { value, done } = await events.next();
    if (done) return seen;
    seen.push(value);
    if (/^turn\.(completed|failed|interrupted)$/.test(value.type)) return seen;
  }
}
const finished = (events: AgentEvent[]) =>
  events.flatMap((e) => (e.type === "item.completed" ? [e.item] : []));

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "deepai-"));
});
afterEach(() => rm(home, { recursive: true, force: true, maxRetries: 5 }));

it("keeps steps whose id is longer than an event may carry", async () => {
  const id = `call_${"x".repeat(400)}`;
  const session = await (
    await adapter([
      { type: "tool_start", id, tool: "command_execution", subject: "git status" },
      { type: "tool_end", id, tool: "command_execution", subject: "git status", exitCode: 0 },
      { type: "result", status: "completed", threadId: "thread-9" },
    ])
  ).openSession(options());
  const events = session.events[Symbol.asyncIterator]();
  await session.send(input("Go"));
  const seen = await untilEnd(events);
  const ids = seen.flatMap((e) =>
    (e.type === "item.started" || e.type === "item.completed") && e.item.kind === "tool_call"
      ? [e.item.id]
      : [],
  );
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe(ids[1]);
  for (const event of seen) expect(AgentEvent.safeParse(event).success).toBe(true);
});

it("shows the work and the answer, then continues the same thread", async () => {
  const session = await (
    await adapter([
      { type: "start", threadId: null },
      { type: "tool_start", id: "t1", tool: "command_execution", subject: "git status" },
      { type: "tool_end", id: "t1", tool: "command_execution", subject: "git status", exitCode: 0 },
      { type: "tool_start", id: "t2", tool: "file_change", subject: "a.ts" },
      { type: "tool_end", id: "t2", tool: "file_change", subject: "a.ts", status: "failed" },
      { type: "message_delta", messageId: "m1", text: "All " },
      { type: "message_delta", messageId: "m1", text: "done." },
      { type: "result", status: "completed", threadId: "thread-9" },
    ])
  ).openSession(options({ systemPrompt: "Be careful." }));
  const events = session.events[Symbol.asyncIterator]();
  await session.send(input('Fix "it" & 100%'));
  const seen = await untilEnd(events);
  expect(finished(seen)).toMatchObject([
    { kind: "user_message" },
    { toolKind: "command", command: "git status", exitCode: 0, status: "completed" },
    { toolKind: "file_edit", changes: [{ path: "a.ts" }], status: "failed" },
    { kind: "assistant_message", text: "All done." },
  ]);
  expect(seen.at(-1)?.type).toBe("turn.completed");
  expect(session.resumeToken()).toBe("thread-9");
  const first = await call();
  expect(first.stdin).toContain("Be careful.");
  expect(first.stdin).toContain('Fix "it" & 100%');
  expect(first.args).toEqual(expect.arrayContaining(["full-access", "deepai/luna"]));
  expect(first.args).not.toContain("--resume");

  await session.send(input("And the title"));
  await untilEnd(events);
  const second = await call();
  expect(second.args.slice(-2)).toEqual(["--resume", "thread-9"]);
  expect(second.stdin).toBe("And the title");
  await session.close();
});

it("reports the token usage the CLI's result line carries", async () => {
  const session = await (
    await adapter([
      { type: "message_delta", messageId: "m1", text: "Done." },
      {
        type: "result",
        status: "completed",
        threadId: "thread-9",
        usage: { inputTokens: 1200, outputTokens: 300 },
      },
    ])
  ).openSession(options());
  const events = session.events[Symbol.asyncIterator]();
  await session.send(input("Go"));
  const seen = await untilEnd(events);
  expect(seen.filter((e) => e.type === "usage.updated")).toMatchObject([
    { type: "usage.updated", usage: { inputTokens: 1200, outputTokens: 300 } },
  ]);
  expect(seen.at(-1)?.type).toBe("turn.completed");
  await session.close();
});

it("splits the turn's tokens from the CLI's own session file, not the folded result line", async () => {
  // What the CLI's own agent keeps per model call; the result line folds the cached reads and
  // writes into the prompt figure and drops the reasoning and the cost.
  const messages = [
    // An earlier turn's message must not count.
    { old: true, usage: { input: 9_000, output: 10 } },
    { usage: { input: 800, output: 100, cacheRead: 3_000, cacheWrite: 200, reasoning: 50 } },
    {
      usage: {
        input: 700,
        output: 60,
        cacheRead: 2_800,
        cacheWrite: 0,
        reasoning: 40,
        cost: { total: 0.012 },
      },
    },
  ];
  const sessionFile = join(
    home,
    "userdata",
    "deepai",
    "pi",
    "deepai",
    "sessions",
    "chat-dir",
    "chat.jsonl",
  );
  const script = join(home, "cli.mjs");
  await writeFile(
    script,
    `import { mkdirSync, writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(join(home, "call.json"))}, "{}");
mkdirSync(${JSON.stringify(join(sessionFile, ".."))}, { recursive: true });
writeFileSync(${JSON.stringify(sessionFile)}, [
  JSON.stringify({ type: "session", version: 3, id: "chat", timestamp: new Date().toISOString(), cwd: process.cwd() }),
  ...${JSON.stringify(messages)}.map((m) =>
    JSON.stringify({ type: "message", id: "x", parentId: null, timestamp: new Date().toISOString(), message: { role: "assistant", timestamp: m.old ? Date.now() - 60_000 : Date.now(), usage: m.usage } })),
].join("\\n") + "\\n");
console.log(JSON.stringify({ type: "message_delta", messageId: "m1", text: "Done." }));
console.log(JSON.stringify({ type: "result", status: "completed", threadId: "thread-9", usage: { inputTokens: 7_500, outputTokens: 160 } }));
`,
  );
  const deepai = new DeepaiAdapter({
    home,
    cli: { command: { kind: "native", path: process.execPath }, prefix: [script] },
  });
  const session = await deepai.openSession(options());
  const events = session.events[Symbol.asyncIterator]();
  await session.send(input("Go"));
  const seen = await untilEnd(events);
  expect(seen.filter((e) => e.type === "usage.updated")).toMatchObject([
    {
      type: "usage.updated",
      usage: {
        inputTokens: 1_500,
        outputTokens: 250,
        cachedInputTokens: 5_800,
        cacheWriteTokens: 200,
        reasoningTokens: 90,
        costUsd: 0.012,
      },
    },
  ]);
  expect(seen.at(-1)?.type).toBe("turn.completed");
  await session.close();
});

it("goes on with its folder's chat after a run that was cut off before it gave its id", async () => {
  const cutOff = await adapter([{ type: "start", threadId: null }], "process.exit(1);");
  const session = await cutOff.openSession(options());
  const events = session.events[Symbol.asyncIterator]();
  await session.send(input("Go"));
  expect((await untilEnd(events)).at(-1)?.type).toBe("turn.failed");
  const token = session.resumeToken();
  await session.close();

  const later = await (
    await adapter([{ type: "result", status: "completed", threadId: "thread-9" }])
  ).openSession(options({ resumeToken: token }));
  const more = later.events[Symbol.asyncIterator]();
  await later.send(input("Go on"));
  await untilEnd(more);
  expect((await call()).args.at(-1)).toBe("--continue");
  expect(later.resumeToken()).toBe("thread-9");
  await later.close();
});

it("reports why the CLI failed, with or without its own result line", async () => {
  const failing = [
    await adapter([{ type: "result", status: "usage", threadId: null, error: "No model" }]),
    "No model",
    await adapter([], 'console.error("signed out"); process.exitCode = 1;'),
    "signed out",
  ] as const;
  const session = await failing[2].openSession(options());
  const events = session.events[Symbol.asyncIterator]();
  await session.send(input("Hi"));
  expect((await untilEnd(events)).at(-1)).toMatchObject({ error: { message: failing[3] } });
  await session.close();

  const other = await (
    await adapter([{ type: "result", status: "usage", threadId: null, error: "No model" }])
  ).openSession(options());
  const more = other.events[Symbol.asyncIterator]();
  await other.send(input("Hi"));
  expect((await untilEnd(more)).at(-1)).toMatchObject({ error: { message: failing[1] } });
  await other.close();
});

it("stops a running turn and never lets a read-only session write", async () => {
  const session = await (await adapter([], "setInterval(() => {}, 1000);")).openSession(
    options({ readOnly: true }),
  );
  const events = session.events[Symbol.asyncIterator]();
  await session.send(input("Look"));
  await expect.poll(() => call().catch(() => null)).not.toBeNull();
  await session.interrupt();
  expect((await untilEnd(events)).at(-1)?.type).toBe("turn.interrupted");
  // On pipes there is no terminal to Ctrl+C, so the client was ended without its agent answering.
  expect(session.interruptOutcome?.()).toMatchObject({ mayBeRunning: true });
  expect((await call()).args).toContain("plan");
  await session.close();
});

it("keeps the CLI on pipes on Windows, where its GUI binary has no terminal to talk to", () => {
  const pty = () => ({}) as PtyModule;
  expect(sessionTerminal("win32", pty)).toBeUndefined();
  expect(sessionTerminal("darwin", pty)).toBe(pty);
  expect(sessionTerminal("win32", undefined)).toBeUndefined();
});

it("says how a CLI that stops without a result quit", async () => {
  const session = await (await adapter([], "process.exit(3);")).openSession(options());
  const events = session.events[Symbol.asyncIterator]();
  await session.send(input("Hi"));
  const seen = await untilEnd(events);
  expect(seen.at(-1)).toMatchObject({
    type: "turn.failed",
    error: { message: "DeepAI Code stopped early (exit code 3)" },
  });
  await session.close();
});

it("offers only the models that cost no credits, and says when nobody is signed in", async () => {
  await mkdir(join(home, "caches"));
  await writeFile(
    join(home, "caches", "deepai.json"),
    JSON.stringify({
      version: "1.3.0",
      auth: { status: "unauthenticated" },
      models: [
        { slug: "deepai/luna", name: "Luna", theosPerRequest: "0", isDefault: true },
        { slug: "deepai/pro", name: "Pro", theosPerRequest: "1" },
        { slug: "deepai/unknown", name: "Unknown" },
      ],
    }),
  );
  const deepai = await adapter([]);
  const status = await deepai.detect();
  expect(status).toMatchObject({ installed: true, loggedIn: false, version: "1.3.0" });
  expect(status.issues.map((i) => i.code)).toEqual(["not_logged_in"]);
  expect(deepai.models()).toMatchObject([{ id: "deepai/luna", free: true, isDefault: true }]);
});

it("runs the app's binary as its CLI, without CodeDen's own variables", () => {
  process.env.CODEDEN_SECRET_TEST = "x";
  try {
    const env = deepaiEnv(home, { MINE: "1" });
    expect(env).toMatchObject({ MINE: "1", T3CODE_HOME: home, ELECTRON_RUN_AS_NODE: "1" });
    expect(env).not.toHaveProperty("CODEDEN_SECRET_TEST");
  } finally {
    delete process.env.CODEDEN_SECRET_TEST;
  }
});

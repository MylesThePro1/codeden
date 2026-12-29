import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import type { AgentEvent, SessionOptions } from "@codeden/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FreecodeAdapter } from "../src/freecode/adapter";
import { type FreecodeAppOptions, launchMinimized } from "../src/freecode/app";
import { installFreecodeSkill } from "../src/freecode/skill";

const run = promisify(execFile);
let home: string;
let helper: string;
const input = (text: string) => ({ text, attachments: [] });
const options = (extra: Partial<SessionOptions> = {}): SessionOptions => ({
  sessionId: "s1",
  role: "agent",
  cwd: home,
  model: "helium",
  autonomy: "full",
  mcpServers: [],
  additionalDirectories: [],
  planMode: false,
  ...extra,
});
const adapter = (timings = {}, app: FreecodeAppOptions = { path: null, lock: null }) =>
  new FreecodeAdapter({ home, app, timings: { pollMs: 20, ...timings }, watchMs: 20 });

/** The agent in the freecode app: it only ever runs the skill's helper. */
async function agent(...args: string[]): Promise<string> {
  const env = {
    ...process.env,
    CODEDEN_FREECODE_DIR: join(home, "codeden"),
    CODEDEN_FREECODE_WAIT_MS: "3000",
    CODEDEN_FREECODE_LOCK: join(home, "lockfile"),
  };
  return (await run(process.execPath, [helper, ...args], { env })).stdout;
}
const idOf = (shown: string) => /^MESSAGE (\S+)/.exec(shown)?.[1] ?? "";

async function untilEnd(events: AsyncIterator<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = [];
  for (;;) {
    const { value, done } = await events.next();
    if (done) return seen;
    seen.push(value);
    if (/^turn\.(completed|failed|interrupted)$/.test(value.type)) return seen;
  }
}
const texts = (events: AgentEvent[]) =>
  events.flatMap((e) =>
    e.type === "item.completed" && e.item.kind === "assistant_message" ? [e.item.text] : [],
  );

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "freecode-"));
  helper = await installFreecodeSkill(home);
});
afterEach(() => rm(home, { recursive: true, force: true, maxRetries: 5 }));

it("shows updates and the answer in the chat, and gives the next message the history", async () => {
  const session = await adapter().openSession(options({ ownBranch: "work" }));
  const events = session.events[Symbol.asyncIterator]();
  const waiting = agent("wait", "helium");
  await session.send(input("Fix the title"));
  const shown = await waiting;
  expect(shown).toContain("Fix the title");
  expect(shown).toContain(`Folder: ${home}\nBranch: work`);
  const id = idOf(shown);
  await agent("say", id, "Looking.");
  const report = join(home, "report.md");
  await writeFile(report, 'Fixed "it".\n\n- one\n');
  await agent("done", id, "--file", report);
  const seen = await untilEnd(events);
  expect(texts(seen)).toEqual(["Looking.", 'Fixed "it".\n\n- one']);
  expect(seen.at(-1)?.type).toBe("turn.completed");
  await session.close();

  const later = await adapter().openSession(options({ resumeToken: session.resumeToken() ?? "" }));
  const laterEvents = later.events[Symbol.asyncIterator]();
  await later.send(input("Now test it"));
  const second = await agent("wait", "helium");
  expect(second).toContain("[user]\nFix the title");
  expect(second).toContain("[freecode]\nLooking.");
  await agent("done", idOf(second), "Tested.");
  expect(texts(await untilEnd(laterEvents))).toEqual(["Tested."]);
  await later.close();
});

it("opens a pull request for CodeDen's own branch, never for the user's checkout", async () => {
  const published: string[][] = [];
  const publishing = new FreecodeAdapter({
    home,
    app: { path: null, lock: null },
    timings: { pollMs: 20 },
    publish: async (...args) => {
      published.push(args);
      return "https://github.com/o/r/pull/7";
    },
  });
  const body = join(home, "body.md");
  await writeFile(body, "What changed.\n");
  const open = async (extra: Partial<SessionOptions>) => {
    const session = await publishing.openSession(options(extra));
    const events = session.events[Symbol.asyncIterator]();
    await session.send(input("Do it"));
    const id = idOf(await agent("wait", "helium"));
    const said = await agent("pr", id, "fix: it", "--file", body);
    await agent("done", id, "Done.");
    await untilEnd(events);
    await session.close();
    return said;
  };
  expect(await open({ ownBranch: "work" })).toContain("OPENED https://github.com/o/r/pull/7");
  expect(published).toEqual([[home, "work", "fix: it", "What changed."]]);
  expect(await open({ sessionId: "s2" })).toContain("NOT OPENED");
  expect(published).toHaveLength(1);
});

it("stops the agent when the user stops the turn", async () => {
  const session = await adapter().openSession(options());
  const events = session.events[Symbol.asyncIterator]();
  await session.send(input("Long job"));
  const id = idOf(await agent("wait", "helium"));
  await session.interrupt();
  expect((await untilEnd(events)).at(-1)?.type).toBe("turn.interrupted");
  expect(await agent("say", id, "Still going")).toContain("STOPPED");
  expect(await readdir(join(home, "codeden", "jobs"))).toEqual([]);
  await session.close();
});

it("tells the owner how to start freecode, and keeps the message queued until stopped", async () => {
  const session = await adapter().openSession(options());
  await session.send(input("Hello?"));
  const events = session.events[Symbol.asyncIterator]();
  const notice = await (async () => {
    for (;;) {
      const { value } = await events.next();
      if (value.type === "item.completed" && value.item.kind === "notice") return value;
      if (value.type === "turn.failed") throw new Error("turn failed instead of waiting");
    }
  })();
  expect(JSON.stringify(notice)).toContain("listen to CodeDen as helium");
  // The message stays queued: the turn keeps going until the user stops it.
  await session.interrupt();
  expect((await untilEnd(events)).at(-1)?.type).toBe("turn.interrupted");
  expect(await readdir(join(home, "codeden", "jobs"))).toEqual([]);
  await session.close();
});

it("keeps a message queued when nobody listens, and runs it once a chat does", async () => {
  const session = await adapter().openSession(options());
  const events = session.events[Symbol.asyncIterator]();
  await session.send(input("Hello?"));
  // With no chat listening: one notice, and the turn keeps going.
  const notice = await (async () => {
    for (;;) {
      const { value } = await events.next();
      if (value.type === "item.completed" && value.item.kind === "notice") return value;
      if (/^turn\.(failed|completed)$/.test(value.type)) throw new Error("turn ended early");
    }
  })();
  expect(JSON.stringify(notice)).toContain("listen to CodeDen as helium");
  // Once a chat listens, the queued message is handed to it and the turn completes.
  const waiting = agent("wait", "helium");
  await agent("done", idOf(await waiting), "All set.");
  const ended = await untilEnd(events);
  expect(texts(ended)).toEqual(["All set."]);
  expect(ended.at(-1)?.type).toBe("turn.completed");
  await session.close();
});

it("tells the owner once when the chat that was listening is gone before claiming", async () => {
  const listeners = join(home, "codeden", "listeners");
  await mkdir(listeners, { recursive: true });
  const listener = join(listeners, "helium@chat.json");
  await writeFile(listener, "");
  const session = await adapter({ claimMs: 100 }).openSession(options());
  const events = session.events[Symbol.asyncIterator]();
  await session.send(input("Hello?"));
  // The chat is gone before it claims: its listener file stops refreshing.
  void new Promise((r) => setTimeout(r, 40)).then(() => rm(listener));
  // No notice while a chat seems to listen; one once the claim window passes without a claim.
  let seen = 0;
  await (async () => {
    for (;;) {
      const { value } = await events.next();
      if (value.type === "item.completed" && value.item.kind === "notice") {
        seen++;
        expect(JSON.stringify(value)).toContain("listen to CodeDen as helium");
        if (seen > 1) throw new Error("told the owner twice");
        // The message stays queued: stop the turn now that the one notice has gone out.
        await session.interrupt();
      }
      if (/^turn\.(failed|completed|interrupted)$/.test(value.type)) {
        expect(seen).toBe(1);
        return;
      }
    }
  })();
  await session.close();
});

it("reports a failure and a chat that went quiet", async () => {
  const session = await adapter({ silenceMs: 1500 }).openSession(options());
  const events = session.events[Symbol.asyncIterator]();
  await session.send(input("One"));
  await agent("failed", idOf(await agent("wait", "helium")), "No access");
  expect((await untilEnd(events)).at(-1)).toMatchObject({ error: { message: "No access" } });
  await session.send(input("Two"));
  await agent("wait", "helium");
  expect((await untilEnd(events)).at(-1)).toMatchObject({ error: { code: "freecode_quiet" } });
  await session.close();
});

it("never gives one message to two listeners, or a message to another model", async () => {
  const a = await adapter().openSession(options());
  const b = await adapter().openSession(options({ sessionId: "s2", model: "ember" }));
  await a.send(input("for helium"));
  await b.send(input("for ember"));
  const [one, two] = await Promise.all([agent("wait", "helium"), agent("wait", "ember")]);
  expect(one).toContain("for helium");
  expect(two).toContain("for ember");
  await Promise.all([a.close(), b.close()]);
});

it("queues a second chat behind a long job and hands each message out once", async () => {
  const provider = adapter();
  const a = await provider.openSession(options());
  const b = await provider.openSession(options({ sessionId: "s2" }));
  await a.send(input("first"));
  const first = await agent("wait", "helium");
  await b.send(input("second"));
  await new Promise((r) => setTimeout(r, 400));
  await agent("done", idOf(first), "ok");
  const second = await agent("wait", "helium");
  expect(second).toContain("second");
  await agent("done", idOf(second), "ok too");
  expect(texts(await untilEnd(b.events[Symbol.asyncIterator]()))).toEqual(["ok too"]);
  await Promise.all([a.close(), b.close()]);
});

it("hands a job on when the app closes under it, and opens the app once", async () => {
  const lock = join(home, "lockfile");
  await writeFile(lock, "");
  const launched: string[] = [];
  const app = {
    path: process.execPath,
    lock,
    launch: (path: string) => void launched.push(path),
  };
  const provider = adapter({}, app);
  const session = await provider.openSession(options());
  await session.send(input("Long job"));
  const first = idOf(await agent("wait", "helium"));
  await provider.refreshModels();
  const ready = () => provider.models().some((m) => m.id === "helium" && !m.unavailable);
  expect(ready()).toBe(true);

  await rm(lock);
  await provider.refreshModels();
  expect(ready()).toBe(false);
  await vi.waitFor(() => expect(launched).toEqual([process.execPath]));

  await writeFile(lock, "");
  const again = await agent("wait", "helium");
  expect(idOf(again)).toBe(first);
  await agent("done", first, "Finished");
  expect(texts(await untilEnd(session.events[Symbol.asyncIterator]()))).toEqual(["Finished"]);
  expect(launched).toHaveLength(1);
  await session.close();
});

it.runIf(process.platform === "win32")(
  "really starts an app whose path has spaces",
  async () => {
    const dir = join(home, "my apps");
    await mkdir(dir);
    const app = join(dir, "app.cmd");
    await writeFile(app, '@echo started> "%~dp0started.txt"\r\n@exit\r\n');
    launchMinimized(app);
    await vi.waitFor(
      async () => expect(await readFile(join(dir, "started.txt"), "utf8")).toContain("started"),
      { timeout: 10_000, interval: 100 },
    );
  },
  15_000,
);

it("offers a model only while freecode listens for it", async () => {
  const provider = adapter();
  const usable = () =>
    provider
      .models()
      .filter((m) => !m.unavailable)
      .map((m) => m.id);
  await provider.refreshModels();
  expect(usable()).toEqual([]);
  const changed = new Promise<void>((resolve) => provider.onModelsChanged(resolve));
  const listening = agent("wait", "deepseek");
  await changed;
  expect(usable()).toEqual(["deepseek"]);
  expect(await listening).toContain("NO MESSAGE YET");
});

it("installs the skill only when the app is there", async () => {
  const elsewhere = join(home, "other");
  const missing = new FreecodeAdapter({ home: elsewhere, app: { path: join(home, "none.exe") } });
  expect((await missing.detect()).installed).toBe(false);
  await expect(readdir(elsewhere)).rejects.toThrow();
  const present = await new FreecodeAdapter({
    home: elsewhere,
    app: { path: process.execPath },
  }).detect();
  expect(present).toMatchObject({ installed: true, issues: [] });
  const skill = join(elsewhere, "skills", "codeden-chat", "SKILL.md");
  expect(await readFile(skill, "utf8")).toContain("name: codeden-chat");
});

it("lets two chats of one model work side by side, each keeping its own message", async () => {
  const one = await adapter().openSession(options({ sessionId: "p1" }));
  const two = await adapter().openSession(options({ sessionId: "p2" }));
  await one.send(input("First job"));
  const a = await agent("wait", "helium", "a");
  await two.send(input("Second job"));
  const b = await agent("wait", "helium", "b");
  expect(a).toContain("First job");
  expect(b).toContain("Second job");
  // Asking again shows a chat its own unfinished message, never the other's.
  expect(idOf(await agent("wait", "helium", "a"))).toBe(idOf(a));
  expect(idOf(await agent("wait", "helium", "b"))).toBe(idOf(b));
  await one.close();
  await two.close();
}, 20_000);

it("shows each step the agent takes in the app, and hides the helper's own calls", async () => {
  const folder = join(home, "native", "data", "opencode");
  await mkdir(folder, { recursive: true });
  const db = new DatabaseSync(join(folder, "opencode.db"));
  db.exec(`pragma journal_mode = wal;
    create table session_message (id text primary key, data text);
    create table session_part (message_id text, session_id text, ordinal integer, type text,
      time_created integer, time_updated integer, data text, primary key (message_id, ordinal));`);
  let clock = Date.now();
  const message = (id: string, written: boolean) =>
    db
      .prepare("insert or replace into session_message values (?, ?)")
      .run(id, JSON.stringify({ time: written ? { streamed: 1 } : {} }));
  const part = (id: string, ordinal: number, data: { type: string }, chat = "chat") =>
    db
      .prepare("insert or replace into session_part values (?, ?, ?, ?, ?, ?, ?)")
      .run(id, chat, ordinal, data.type, ++clock, clock, JSON.stringify(data));
  const shell = (command: string, status: string, text = "", exit = 0) => ({
    type: "tool",
    name: "shell",
    state: { status, input: { command }, content: [{ type: "text", text }], metadata: { exit } },
  });

  const session = await adapter().openSession(options());
  const events = session.events[Symbol.asyncIterator]();
  const waiting = agent("wait", "helium");
  await session.send(input("Fix the title"));
  const shown = await waiting;
  const id = idOf(shown);
  message("m0", true);
  part("m0", 0, { type: "text", text: "Earlier work." } as { type: string });
  part("m0", 1, shell("node codeden.mjs wait helium", "completed", shown));
  message("m1", true);
  part("m1", 0, { type: "text", text: "Running the tests." } as { type: string });
  part("m1", 1, shell("pnpm test", "running"));
  part("m1", 2, shell("ls", "completed"), "another chat");

  const until = async (test: (e: AgentEvent) => boolean): Promise<AgentEvent> => {
    for (;;) {
      const { value } = await events.next();
      if (test(value)) return value;
    }
  };
  const text = await until(
    (e) => e.type === "item.completed" && e.item.kind === "assistant_message",
  );
  expect(text).toMatchObject({ item: { kind: "assistant_message", text: "Running the tests." } });
  const running = await until((e) => e.type === "item.started");
  expect(running).toMatchObject({ item: { toolKind: "command", command: "pnpm test" } });
  part("m1", 1, shell("pnpm test", "completed", "1 failed", 1));
  const ended = await until((e) => e.type === "item.completed" && e.item.kind === "tool_call");
  expect(ended).toMatchObject({
    item: { status: "failed", exitCode: 1, output: { text: "1 failed" } },
  });
  expect(JSON.stringify(ended)).toContain(JSON.stringify(running).match(/"id":"([^"]+)"/)?.[1]);

  message("m2", false);
  part("m2", 0, { type: "text", text: "All" } as { type: string });
  await new Promise((r) => setTimeout(r, 100));
  message("m2", true);
  part("m2", 0, { type: "text", text: "All fixed." } as { type: string });
  part("m2", 1, shell(`node "x/codeden.mjs" done ${id} "All fixed."`, "running"));
  await agent("done", id, "All fixed.");
  const rest = await untilEnd(events);
  expect(texts(rest)).toEqual(["All fixed."]);
  expect(rest.filter((e) => e.type.startsWith("item."))).toHaveLength(1);
  await session.close();
  db.close();
}, 20_000);

it("reports the turn's tokens from the app's assistant messages", async () => {
  const folder = join(home, "native", "data", "opencode");
  await mkdir(folder, { recursive: true });
  const db = new DatabaseSync(join(folder, "opencode.db"));
  db.exec(`create table session_message (id text primary key, session_id text, type text, data text);
    create table session_part (message_id text, session_id text, ordinal integer, type text,
      time_created integer, time_updated integer, data text, primary key (message_id, ordinal));`);
  const tokens = (input: number, output: number, reasoning: number) =>
    JSON.stringify({
      time: { completed: Date.now() },
      tokens: { input, output, reasoning, cache: { read: 300, write: 50 } },
      cost: 0,
    });
  const session = await adapter().openSession(options());
  const events = session.events[Symbol.asyncIterator]();
  const waiting = agent("wait", "helium");
  await session.send(input("Fix the title"));
  const shown = await waiting;
  const id = idOf(shown);
  const now = Date.now();
  let count = 0;
  const say = (message: string) =>
    db
      .prepare("insert into session_message values (?, 'chat', 'assistant', ?)")
      .run(`m${++count}`, message);
  say(tokens(1000, 100, 20));
  db.prepare("insert into session_part values ('m1', 'chat', 0, 'tool', ?, ?, ?)").run(
    now,
    now,
    JSON.stringify({
      type: "tool",
      name: "shell",
      state: {
        status: "completed",
        input: { command: "wait" },
        content: [{ type: "text", text: shown }],
      },
    }),
  );
  await agent("say", id, "Looking.");
  say(tokens(500, 50, 10));
  db.prepare("insert into session_part values ('m2', 'chat', 0, 'text', ?, ?, ?)").run(
    now,
    now,
    JSON.stringify({ type: "text", text: "Looking." }),
  );
  await agent("done", id, "All set.");
  const seen = await untilEnd(events);
  expect(seen.at(-1)?.type).toBe("turn.completed");
  expect(seen.filter((e) => e.type === "usage.updated").at(-1)).toMatchObject({
    usage: {
      inputTokens: 1500,
      outputTokens: 180,
      cachedInputTokens: 600,
      cacheWriteTokens: 100,
      reasoningTokens: 30,
    },
  });
  await session.close();
  db.close();
}, 20_000);

it("counts the chats listening for a model", async () => {
  const waits = [agent("wait", "helium", "a"), agent("wait", "helium", "b")];
  await Promise.all(waits);
  const provider = adapter();
  await provider.refreshModels();
  const parallel = (id: string) => provider.models().find((m) => m.id === id)?.parallelTurns;
  expect([parallel("helium"), parallel("deepseek")]).toEqual([2, 0]);
});

it("tells the chat to wait in the background, where a message wakes it", async () => {
  expect(await agent("wait", "helium", "a")).toMatch(
    /^NO MESSAGE YET\. Listen again: .*background: true, then end your turn: node ".*" wait helium a$/m,
  );
});

it("leaves messages alone once the app that started the wait was reopened", async () => {
  const lock = join(home, "lockfile");
  await writeFile(lock, "");
  const waiting = agent("wait", "helium");
  await new Promise((r) => setTimeout(r, 700));
  await rm(lock);
  expect(await waiting).toBe("");
});

it("stops with freecode's own words when it says the allowance is used up", async () => {
  const folder = join(home, "native", "data", "opencode");
  await mkdir(folder, { recursive: true });
  const db = new DatabaseSync(join(folder, "opencode.db"));
  db.exec(`create table session_message (id text primary key, session_id text, type text, data text);
    create table session_part (message_id text, session_id text, ordinal integer, type text,
      time_created integer, time_updated integer, data text);`);
  const say = (id: string, error?: { message: string; status: number }) =>
    db
      .prepare("insert into session_message values (?, 'chat', 'assistant', ?)")
      .run(id, JSON.stringify({ time: { completed: 1 }, ...(error ? { error } : {}) }));
  const session = await adapter().openSession(options());
  const waiting = agent("wait", "helium");
  await session.send(input("Fix the title"));
  const shown = await waiting;
  say("m0");
  const now = Date.now();
  const read = { type: "tool", name: "shell", state: { status: "completed", output: shown } };
  db.prepare("insert into session_part values ('m0', 'chat', 0, 'tool', ?, ?, ?)").run(
    now,
    now,
    JSON.stringify(read),
  );
  // Too many chats at once passes by itself, so it ends nothing.
  say("m1", { message: "All runs are busy. Wait for a reply to finish.", status: 429 });
  const end = untilEnd(session.events[Symbol.asyncIterator]());
  const early = new Promise((r) => setTimeout(() => r("still working"), 400));
  expect(await Promise.race([end, early])).toBe("still working");
  say("m2", { message: "Your free allowance is used up.", status: 429 });
  expect((await end).at(-1)).toMatchObject({
    type: "turn.failed",
    error: { kind: "usage_limit", message: "Your free allowance is used up." },
  });
  await session.close();
  db.close();
}, 20_000);

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentEvent, SessionOptions } from "@codeden/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProviderSession } from "../src/adapter";
import { FreebuffAdapter } from "../src/freebuff/adapter";

let home: string;
let db: DatabaseSync;
let events: AgentEvent[];
let session: ProviderSession | undefined;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "freebuff-test-"));
  mkdirSync(join(home, "projects", "p1"), { recursive: true });
  db = new DatabaseSync(join(home, "projects", "p1", "desktop-v2.db"));
  db.exec(`pragma journal_mode = wal;
    create table threads (id text primary key, project_path text, turn_state text,
      last_turn_outcome text, last_turn_finished_at integer, last_prompt_at integer);
    create table messages (seq integer primary key autoincrement, thread_id text, role text,
      parts_json text, attachments_json text not null default '[]',
      metrics_json text not null default '{}', ts integer);`);
  events = [];
});
afterEach(async () => {
  await session?.close();
  session = undefined;
  db.close();
  rmSync(home, { recursive: true, force: true });
});

async function open(extra: Partial<SessionOptions> = {}, timings = {}) {
  const adapter = new FreebuffAdapter({
    app: null,
    root: home,
    timings: { pollMs: 10, ...timings },
  });
  session = await adapter.openSession({
    sessionId: "s1",
    role: "agent",
    cwd: home,
    autonomy: "full",
    mcpServers: [],
    additionalDirectories: [],
    planMode: false,
    ...extra,
  });
  const from = session;
  void (async () => {
    for await (const event of from.events) events.push(event);
  })();
  return from;
}
const items = () => events.flatMap((e) => (e.type === "item.completed" ? [e.item] : []));
const said = () => items().flatMap((i) => (i.kind === "assistant_message" ? [i.text] : []));
const ends = () => events.filter((e) => /^turn\.(completed|failed|interrupted)$/.test(e.type));
/** The text in the code block, as its copy button gives it. */
async function toCopy(n = 0): Promise<string> {
  await vi.waitFor(() => expect(said()[n]).toContain("CodeDen task"));
  return /^(`{3,})text\n([\s\S]*)\n\1$/m.exec(said()[n] ?? "")?.[2] ?? "";
}
/** What the person does in Freebuff. */
function personSends(text: string, folder = home): void {
  const now = Date.now();
  db.prepare("insert or replace into threads values ('t1', ?, 'running', null, null, ?)").run(
    folder,
    now,
  );
  add("user", [{ kind: "text", text }]);
}
function add(role: string, parts: unknown[], metrics: unknown = {}): number {
  return Number(
    db
      .prepare(
        "insert into messages (thread_id, role, parts_json, metrics_json, ts) values ('t1', ?, ?, ?, ?)",
      )
      .run(role, JSON.stringify(parts), JSON.stringify(metrics), Date.now()).lastInsertRowid,
  );
}
/** A long message the app filed as a text attachment, leaving the parts empty. */
function personSendsAttached(text: string): void {
  const now = Date.now();
  db.prepare("insert or replace into threads values ('t1', ?, 'running', null, null, ?)").run(
    home,
    now,
  );
  db.prepare(
    "insert into messages (thread_id, role, parts_json, attachments_json, ts) values ('t1', 'user', ?, ?, ?)",
  ).run(JSON.stringify([{ kind: "text", text: "" }]), JSON.stringify([{ content: text }]), now);
}
function ended(outcome: string): void {
  db.prepare(
    "update threads set turn_state = 'idle', last_turn_outcome = ?, last_turn_finished_at = ?",
  ).run(outcome, Date.now() + 1);
}

it("shows the message to send, then the agent's work and answer", async () => {
  const s = await open({ systemPrompt: "Be careful." });
  await s.send({ text: "Fix it:\n```js\nx\n```", attachments: [] });
  const text = await toCopy();
  expect(text).toContain("Be careful.");
  expect(text).toContain("Fix it:\n```js\nx\n```");
  expect(said()[0]).toContain(home);

  personSends(text);
  const tool = {
    kind: "tool",
    id: "c1",
    toolName: "run_terminal_command",
    input: { command: "git status" },
  };
  const row = add("assistant", [{ kind: "text", text: "Looking." }, tool]);
  await vi.waitFor(() =>
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "item.started",
        item: expect.objectContaining({ toolKind: "command", command: "git status" }),
      }),
    ),
  );
  expect(said()).toContain("Looking.");
  expect(ends()).toEqual([]);

  db.prepare("update messages set parts_json = ?, metrics_json = ? where seq = ?").run(
    JSON.stringify([
      { kind: "text", text: "Looking." },
      { ...tool, status: "success", output: "clean", exitCode: 0 },
      { kind: "ad", id: "a1", ad: {} },
      { kind: "text", text: "Fixed." },
    ]),
    JSON.stringify({ usage: { inputTokens: 100, cachedInputTokens: 80, outputTokens: 5 } }),
    row,
  );
  ended("completed");
  await vi.waitFor(() => expect(ends()).toHaveLength(1));
  expect(ends()[0]).toMatchObject({ type: "turn.completed" });
  expect(said().slice(1)).toEqual(["Looking.", "Fixed."]);
  expect(items().filter((i) => i.kind === "tool_call")).toEqual([
    expect.objectContaining({ status: "completed", exitCode: 0 }),
  ]);
  expect(events.find((e) => e.type === "usage.updated")).toMatchObject({
    usage: { inputTokens: 20, cachedInputTokens: 80, outputTokens: 5 },
  });
  expect(s.resumeToken()).toBe("t1");
});

it("continues in the same Freebuff chat and shows only the new answer", async () => {
  personSends("[CodeDen task old]");
  add("assistant", [{ kind: "text", text: "Old answer" }]);
  ended("completed");
  const s = await open({ resumeToken: "t1", systemPrompt: "Be careful." });
  await s.send({ text: "More", attachments: [] });
  const text = await toCopy();
  expect(said()[0]).toContain("same Freebuff chat");
  expect(text).not.toContain("Be careful.");
  personSends(text);
  add("assistant", [{ kind: "text", text: "New answer" }]);
  ended("completed");
  await vi.waitFor(() => expect(ends()).toHaveLength(1));
  expect(said().slice(1)).toEqual(["New answer"]);
});

it("does not take another chat's turn for its own", async () => {
  const s = await open({}, { sendMs: 300 });
  await s.send({ text: "Mine", attachments: [] });
  await toCopy();
  personSends("something else");
  add("assistant", [{ kind: "text", text: "Not yours" }]);
  ended("completed");
  await vi.waitFor(() => expect(ends()).toHaveLength(1));
  expect(ends()[0]).toMatchObject({ type: "turn.failed", error: { kind: "setup" } });
  expect(said()).toHaveLength(1);
});

it("fails when Freebuff's turn did not complete, and warns about another folder", async () => {
  const s = await open();
  await s.send({ text: "Go", attachments: [] });
  personSends(await toCopy(), join(home, "elsewhere"));
  ended("error");
  await vi.waitFor(() => expect(ends()).toHaveLength(1));
  expect(ends()[0]).toMatchObject({ type: "turn.failed", error: { code: "freebuff_ended" } });
  expect(items()).toContainEqual(
    expect.objectContaining({ kind: "notice", message: expect.stringContaining("elsewhere") }),
  );
});

it("follows a long message the app filed as a text attachment", async () => {
  const s = await open();
  await s.send({ text: "A long task", attachments: [] });
  personSendsAttached(await toCopy());
  add("assistant", [{ kind: "text", text: "Done anyway" }]);
  ended("completed");
  await vi.waitFor(() => expect(ends()).toHaveLength(1));
  expect(ends()[0]).toMatchObject({ type: "turn.completed" });
  expect(said().slice(1)).toEqual(["Done anyway"]);
});

it("stops waiting when the user stops the turn", async () => {
  const s = await open();
  await s.send({ text: "Go", attachments: [] });
  await toCopy();
  await s.interrupt();
  await vi.waitFor(() => expect(ends()).toMatchObject([{ type: "turn.interrupted" }]));
});

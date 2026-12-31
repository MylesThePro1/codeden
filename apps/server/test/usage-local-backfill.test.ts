import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { backfillLocalUsage } from "../src/services/usage/local-backfill";

/**
 * Past turns whose row holds only an estimate, filled from the tools' own records (read-only):
 * DeepAI's chat files, Freebuff's CLI log and freecode's app messages.
 */

const BASE = Date.parse("2026-12-30T10:00:00.000Z");
const at = (ms: number) => new Date(BASE + ms).toISOString();

let home: string;
let database: Database;
let toolDb: Database | undefined;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "codeden-local-backfill-"));
  database = openDatabase(":memory:");
});
afterEach(() => {
  database.close();
  toolDb?.close();
  toolDb = undefined;
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

function seed(
  provider: string,
  cwd: string,
  turns: { id: string; start: number; done?: number }[],
): void {
  database.client
    .prepare(
      `insert into sessions (id, role, started_by, purpose, work_key, scope, provider, autonomy,
         status, cwd, created_at, updated_at)
       values (?, 'agent', '{}', 'work', ?, '{}', ?, 'auto', 'idle', ?, ?, ?)`,
    )
    .run(`${provider}-s`, "wk", provider, cwd, at(0), at(0));
  for (const turn of turns) {
    database.client
      .prepare(
        `insert into turns (session_id, id, thread_id, status, started_at, completed_at)
         values (?, ?, 'thread-root', 'completed', ?, ?)`,
      )
      .run(
        `${provider}-s`,
        turn.id,
        at(turn.start),
        turn.done === undefined ? null : at(turn.done),
      );
    database.client
      .prepare(
        `insert into usage_ledger (session_id, turn_id, thread_id, provider, model, role, source,
           tokens_estimated, ts, updated_at)
         values (?, ?, 'thread-root', ?, 'm', 'agent', 'user', 1, ?, ?)`,
      )
      .run(`${provider}-s`, turn.id, provider, at(turn.start), at(turn.start));
  }
}

function row(provider: string, turnId: string): Record<string, unknown> {
  return (
    (database.client
      .prepare(`select * from usage_ledger where session_id = ? and turn_id = ?`)
      .get(`${provider}-s`, turnId) as Record<string, unknown>) ?? {}
  );
}

describe("DeepAI turns filled from the CLI's chat files", () => {
  it("splits the cached reads a stopped turn's result line never reported", () => {
    const cwd = "E:\\proj\\wt-a";
    seed("deepai", cwd, [
      { id: "u1", start: 1_000 },
      { id: "u2", start: 40_000 },
    ]);
    // u2 reported its own usage: the backfill must leave it alone.
    database.client
      .prepare(
        `update usage_ledger set tokens_estimated = 0, input_tokens = 100, output_tokens = 20
          where session_id = ? and turn_id = 'u2'`,
      )
      .run("deepai-s");
    const dir = join(home, "userdata", "deepai", "pi", "deepai", "sessions", "--E--proj--wt-a--");
    mkdirSync(dir, { recursive: true });
    const message = (offset: number, usage: object): string =>
      JSON.stringify({
        type: "message",
        id: "x",
        parentId: null,
        timestamp: at(offset),
        message: { role: "assistant", timestamp: BASE + offset, usage },
      });
    const lines = [
      JSON.stringify({ type: "session", version: 3, id: "chat", timestamp: at(0), cwd }),
      // Before the turn began, and inside it; a second file is a subagent's own chat.
      message(-1_000, { input: 9_000, output: 10 }),
      message(2_000, {
        input: 500,
        output: 50,
        cacheRead: 4_000,
        cacheWrite: 100,
        reasoning: 30,
        cost: { total: 0 },
      }),
      message(3_000, {
        input: 500,
        output: 40,
        cacheRead: 4_000,
        cacheWrite: 0,
        reasoning: 20,
        cost: { total: 0.012 },
      }),
      // Turn u2's range: its row was reported, so these must not touch it.
      message(41_000, { input: 99_999, output: 0 }),
    ];
    writeFileSync(join(dir, "chat.jsonl"), `${lines.join("\n")}\n`);
    writeFileSync(
      join(dir, "sub.jsonl"),
      `${[
        JSON.stringify({ type: "session", version: 3, id: "sub", timestamp: at(0), cwd }),
        message(2_500, { input: 200, output: 10 }),
      ].join("\n")}\n`,
    );
    // Another working folder's chats are nobody else's.
    const other = join(home, "userdata", "deepai", "pi", "deepai", "sessions", "--E--proj--wt-b--");
    mkdirSync(other, { recursive: true });
    writeFileSync(
      join(other, "chat.jsonl"),
      `${[
        JSON.stringify({
          type: "session",
          version: 3,
          id: "o",
          timestamp: at(0),
          cwd: "E:\\proj\\wt-b",
        }),
        message(2_000, { input: 777_777, output: 0 }),
      ].join("\n")}\n`,
    );

    expect(backfillLocalUsage(database.db, { deepai: home })).toBe(1);
    expect(row("deepai", "u1")).toMatchObject({
      input_tokens: 1_200,
      output_tokens: 150,
      cache_read_tokens: 8_000,
      cache_write_tokens: 100,
      reasoning_tokens: 50,
      reported_cost_usd: 0.012,
      tokens_estimated: 0,
    });
    // The reported row is untouched.
    expect(row("deepai", "u2")).toMatchObject({ input_tokens: 100, tokens_estimated: 0 });
    // Nothing left to fill: the pass is its own no-op.
    expect(backfillLocalUsage(database.db, { deepai: home })).toBe(0);
  });
});

describe("Freebuff turns filled from the CLI's own log", () => {
  it("counts the context each model call re-read, per turn", () => {
    seed("freebuff", "E:\\proj\\wt-c", [
      { id: "u1", start: 1_000 },
      { id: "u2", start: 40_000 },
    ]);
    for (const [turnId, text] of [
      ["u1", "[CodeDen task abcd1234]\nFix the bug."],
      ["u2", "[CodeDen task eeee5678]\nAnd the tests."],
    ] as const) {
      database.client
        .prepare(
          `insert into items (session_id, id, thread_id, turn_id, position, kind, status, data, created_at, updated_at)
           values (?, ?, 'thread-root', ?, 1, 'user_message', 'completed', ?, ?, ?)`,
        )
        .run(
          "freebuff-s",
          `i-${turnId}`,
          turnId,
          JSON.stringify({
            id: `i-${turnId}`,
            kind: "user_message",
            status: "completed",
            input: { text, attachments: [] },
          }),
          at(0),
          at(0),
        );
    }
    const chat = join(home, "projects", "p1", "chats", "chat-1");
    mkdirSync(chat, { recursive: true });
    writeFileSync(
      join(chat, "chat-messages.json"),
      JSON.stringify([
        { variant: "user", content: "[CodeDen task abcd1234] Fix the bug." },
        { variant: "ai", isComplete: true },
        { variant: "user", content: "[CodeDen task eeee5678] And the tests." },
      ]),
    );
    const entry = (ms: number, context: number, msg = "Start agent base3 step 3 (run)"): string =>
      JSON.stringify({
        timestamp: at(ms),
        msg,
        data: { iteration: 1, contextTokenCount: context },
      });
    writeFileSync(
      join(chat, "log.jsonl"),
      `${[
        entry(-1_000, 500),
        entry(2_000, 12_000),
        // A line that carries the key but is no step line stays out of the sum.
        entry(2_500, 7_000, "some other line"),
        // A compaction call's own usage, with its cache read apart.
        JSON.stringify({
          timestamp: at(2_600),
          msg: "Compaction attempt finished",
          data: { input: 900, cached: 300, output: 40 },
        }),
        entry(41_000, 30_000),
      ].join("\n")}\n`,
    );
    // A chat of somebody else's: its context never counts here.
    const other = join(home, "projects", "p1", "chats", "chat-2");
    mkdirSync(other, { recursive: true });
    writeFileSync(
      join(other, "chat-messages.json"),
      JSON.stringify([{ variant: "user", content: "my own chat" }]),
    );
    writeFileSync(join(other, "log.jsonl"), `${[entry(2_000, 888_888)].join("\n")}\n`);

    expect(backfillLocalUsage(database.db, { freebuffCli: home })).toBe(2);
    expect(row("freebuff", "u1")).toMatchObject({
      input_tokens: 12_000 + 900,
      output_tokens: 40,
      cache_read_tokens: 300,
      tokens_estimated: 1,
    });
    expect(row("freebuff", "u2")).toMatchObject({ input_tokens: 30_000, tokens_estimated: 1 });
    expect(backfillLocalUsage(database.db, { freebuffCli: home })).toBe(0);
  });
});

describe("freecode turns filled from the app's own messages", () => {
  it("counts the work between the wake that took the message and the next one", () => {
    const cwd = "E:\\proj\\wt-d";
    seed("freecode", cwd, [{ id: "u1", start: 1_000, done: 30_000 }]);
    const app = join(home, "opencode.db");
    const toolDb = openDatabase(app);
    toolDbRef(toolDb);
    toolDb.client.exec(`create table session_message (
      id text primary key, session_id text, type text, seq integer,
      time_created integer, time_updated integer, data text)`);
    const embedded = (job: string, folder: string): string =>
      JSON.stringify({
        text: `<background-result kind="codemode" id="cm_1" state="completed">\nLogs:\n{"exitCode":0,"output":"MESSAGE ${job}\\nFolder: ${folder.replace(/\\/g, "\\\\")}\\nBranch: b\\n\\nDo the work."}`,
      });
    const assistant = (input: number, output: number, read: number): string =>
      JSON.stringify({ tokens: { input, output, reasoning: 5, cache: { read } }, cost: 0.25 });
    const wake1 = embedded("job-1", cwd);
    const insert = toolDb.client.prepare(
      `insert into session_message (id, session_id, type, seq, time_created, time_updated, data)
       values (?, 'chat-1', ?, 1, ?, ?, ?)`,
    );
    insert.run("w1", "user", BASE + 2_000, BASE + 2_000, wake1);
    insert.run("a0", "assistant", BASE - 1_000, BASE - 1_000, assistant(999_999, 0, 0));
    insert.run("a1", "assistant", BASE + 3_000, BASE + 3_000, assistant(100, 40, 800));
    insert.run("a2", "assistant", BASE + 4_000, BASE + 4_000, assistant(60, 20, 700));

    expect(backfillLocalUsage(database.db, { freecode: app })).toBe(1);
    const filled = row("freecode", "u1");
    expect(filled).toMatchObject({
      input_tokens: 160,
      output_tokens: 70,
      cache_read_tokens: 1_500,
      reasoning_tokens: 10,
      reported_cost_usd: 0.5,
      // The counts are the app's own, but they are context sizes resent each step: estimated.
      tokens_estimated: 1,
    });
    void toolDb;
    expect(backfillLocalUsage(database.db, { freecode: app })).toBe(0);
  });
});

function toolDbRef(db: Database): void {
  toolDb = db;
}

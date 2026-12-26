import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import type { LedgerRow, PricedRow } from "../src/services/usage/aggregate";
import { LocalUsage } from "../src/services/usage/local-usage";
import type { CodeDenLink } from "../src/services/usage/local-usage-turns";
import { buildReport } from "../src/services/usage/report";
import { inSlices } from "../src/services/usage/slices";
import { UsageService } from "../src/services/usage/usage-service";

let dir: string;
let home: string;
let open: Database[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-local-usage-"));
  home = join(dir, "home");
  mkdirSync(home);
});
afterEach(() => {
  for (const db of open) db.close();
  open = [];
  rmSync(dir, { recursive: true, force: true });
});

const NONE: CodeDenLink = { sessions: () => new Map(), hasTurn: () => false };

function linked(
  tokens: Record<string, { sessionId: string; projectId: string | null }>,
  ledger: string[] = [],
): CodeDenLink {
  return {
    sessions: () => new Map(Object.entries(tokens)),
    hasTurn: (sessionId, turnId) => ledger.includes(`${sessionId}/${turnId}`),
  };
}

function local(codeden: CodeDenLink = NONE): LocalUsage {
  return new LocalUsage({ cacheFile: join(dir, "cache.json"), codeden, home, intervalMs: 0 });
}

/** A Claude Code transcript line for one assistant message. */
function claude(o: {
  id: string;
  session?: string;
  model?: string;
  at?: string;
  input?: number;
  output?: number;
  read?: number;
  write?: number;
  cwd?: string;
}): string {
  return `${JSON.stringify({
    type: "assistant",
    sessionId: o.session ?? "sess-a",
    timestamp: o.at ?? "2026-12-20T10:15:00.000Z",
    cwd: o.cwd ?? "C:\\work\\projectA",
    message: {
      id: o.id,
      model: o.model ?? "claude-opus-5-5",
      usage: {
        input_tokens: o.input ?? 100,
        output_tokens: o.output ?? 10,
        cache_read_input_tokens: o.read ?? 1000,
        cache_creation_input_tokens: o.write ?? 50,
      },
    },
  })}\n`;
}

function projectFile(name: string, lines: string[]): string {
  const folder = join(home, ".claude", "projects", "proj");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, name);
  writeFileSync(file, lines.join(""));
  return file;
}

const total = (rows: LedgerRow[], pick: (r: LedgerRow) => number) =>
  rows.reduce((sum, r) => sum + pick(r), 0);

describe("Claude Code transcripts", () => {
  it("counts a message once, keeping the reading with the most output", async () => {
    projectFile("a.jsonl", [claude({ id: "m1", output: 10 }), claude({ id: "m2", output: 7 })]);
    projectFile("b.jsonl", [claude({ id: "m1", output: 50 }), claude({ id: "m1", output: 30 })]);
    const usage = local();
    await usage.scan();
    const rows = usage.current();
    expect(total(rows, (r) => r.outputTokens)).toBe(57);
    expect(total(rows, (r) => r.inputTokens)).toBe(200);
  });

  it("skips synthetic messages and lines that are not assistant turns", async () => {
    projectFile("a.jsonl", [
      claude({ id: "s1", model: "<synthetic>", output: 99 }),
      claude({ id: "m1", output: 4 }),
      `${JSON.stringify({ type: "user", sessionId: "sess-a", message: { usage: {} } })}\n`,
    ]);
    const usage = local();
    await usage.scan();
    expect(total(usage.current(), (r) => r.outputTokens)).toBe(4);
  });

  it("leaves a partly written last line for the next read, then resumes after it", async () => {
    const first = claude({ id: "m1", output: 5 });
    const second = claude({ id: "m2", output: 8 });
    const file = projectFile("a.jsonl", [first, second.slice(0, 40)]);
    const usage = local();
    await usage.scan();
    expect(total(usage.current(), (r) => r.outputTokens)).toBe(5);

    appendFileSync(file, `${second.slice(40)}`);
    await usage.scan();
    expect(total(usage.current(), (r) => r.outputTokens)).toBe(13);
  });

  it("reads only what was added since the last scan", async () => {
    const file = projectFile("a.jsonl", [claude({ id: "m1", output: 5 })]);
    const usage = local();
    await usage.scan();
    await usage.scan();
    expect(total(usage.current(), (r) => r.outputTokens)).toBe(5);

    appendFileSync(file, claude({ id: "m2", output: 6 }));
    await usage.scan();
    expect(total(usage.current(), (r) => r.outputTokens)).toBe(11);
  });

  it("reads a rewritten, smaller transcript again from the start", async () => {
    const file = projectFile("a.jsonl", [
      claude({ id: "m1", output: 5 }),
      claude({ id: "m2", output: 6 }),
      claude({ id: "m3", output: 7 }),
    ]);
    const usage = local();
    await usage.scan();
    expect(total(usage.current(), (r) => r.outputTokens)).toBe(18);

    writeFileSync(file, claude({ id: "n1", output: 2 }));
    await usage.scan();
    expect(total(usage.current(), (r) => r.outputTokens)).toBe(2);
  });

  it("aggregates one row per session, hour and model", async () => {
    projectFile("a.jsonl", [
      claude({ id: "m1", at: "2026-12-20T10:05:00.000Z", output: 1 }),
      claude({ id: "m2", at: "2026-12-20T10:55:00.000Z", output: 2 }),
      claude({ id: "m3", at: "2026-12-20T11:01:00.000Z", output: 4 }),
      claude({ id: "m4", at: "2026-12-20T10:30:00.000Z", model: "claude-haiku-5-5", output: 8 }),
    ]);
    const usage = local();
    await usage.scan();
    const rows = usage.current();
    expect(rows).toHaveLength(3);
    expect(
      rows.find((r) => r.model === "claude-opus-5-5" && r.ts.startsWith("2026-12-20T10"))
        ?.outputTokens,
    ).toBe(3);
    expect(usage.session(rows[0]?.sessionId ?? "")?.title).toBe("Claude Code: projectA");
  });
});

describe("CodeDen's own sessions", () => {
  it("leaves out a Claude Code session that CodeDen started", async () => {
    projectFile("a.jsonl", [
      claude({ id: "m1", session: "cd-token", output: 100 }),
      claude({ id: "m2", session: "outside", output: 3 }),
    ]);
    const usage = local(linked({ "cd-token": { sessionId: "cd-1", projectId: "p1" } }));
    await usage.scan();
    const rows = usage.current();
    expect(rows.map((r) => r.sessionId)).toEqual(["outside"]);
    expect(total(rows, (r) => r.outputTokens)).toBe(3);
  });

  it("does not count a DeepAI turn that CodeDen's ledger already has", async () => {
    mkdirSync(join(home, ".deepai-code", "userdata"), { recursive: true });
    deepaiFixture(join(home, ".deepai-code", "userdata", "statev2.sqlite"), [
      { turn: "t1", thread: "th", input: 1000, cached: 0, output: 20 },
      { turn: "t2", thread: "th", input: 500, cached: 0, output: 5 },
    ]);
    const usage = local(linked({ th: { sessionId: "cd-2", projectId: "p2" } }, ["cd-2/deepai:t1"]));
    await usage.scan();
    const rows = usage.current().filter((r) => r.provider === "deepai");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.sessionId).toBe("cd-2");
    expect(rows[0]?.projectId).toBe("p2");
    expect(rows[0]?.outputTokens).toBe(5);
  });
});

describe("DeepAI Code and freecode", () => {
  it("subtracts cached input from the provider's input count", async () => {
    mkdirSync(join(home, ".deepai-code", "userdata"), { recursive: true });
    deepaiFixture(join(home, ".deepai-code", "userdata", "statev2.sqlite"), [
      { turn: "t1", thread: "th", input: 1000, cached: 300, output: 20, write: 40 },
    ]);
    const usage = local();
    await usage.scan();
    const [row] = usage.current();
    expect(row?.provider).toBe("deepai");
    expect(row?.inputTokens).toBe(700);
    expect(row?.cacheReadTokens).toBe(300);
    expect(row?.cacheWriteTokens).toBe(40);
    expect(row?.reportedCostUsd).toBe(0);
    expect(row?.model).toBe("deepai/glm-5.3-flash");
    expect(usage.session(row?.sessionId ?? "")?.title).toBe("DeepAI Code: Build the thing");
  });

  it("reads freecode's completed assistant messages with their model names", async () => {
    const dbDir = join(home, ".freecode", "native", "data", "opencode");
    mkdirSync(dbDir, { recursive: true });
    const db = new DatabaseSync(join(dbDir, "opencode.db"));
    db.exec(`create table session_message (id text, session_id text, type text, data text);
      create table session_v2 (id text, directory text, title text);`);
    db.prepare("insert into session_v2 values ('fs1', 'C:/work/fc', 'Chat')").run();
    const done = (model: string, input: number) =>
      JSON.stringify({
        time: { created: 1798164697733, completed: 1798164703004 },
        model: { id: model },
        tokens: { input, output: 10, reasoning: 2, cache: { read: 5, write: 1 } },
      });
    db.prepare("insert into session_message values (?, 'fs1', 'assistant', ?)").run(
      "a1",
      done("free", 100),
    );
    db.prepare("insert into session_message values (?, 'fs1', 'assistant', ?)").run(
      "a2",
      done("muse-ember", 50),
    );
    db.prepare("insert into session_message values ('a3', 'fs1', 'assistant', '{}')").run();
    db.close();
    const usage = local();
    await usage.scan();
    const rows = usage.current().filter((r) => r.provider === "freecode");
    expect(rows.map((r) => r.model).sort()).toEqual(["DeepSeek V4.1 Flash", "Muse Ember"]);
    expect(total(rows, (r) => r.inputTokens)).toBe(150);
    expect(total(rows, (r) => r.reasoningTokens)).toBe(4);
    expect(rows.every((r) => r.reportedCostUsd === 0)).toBe(true);
    expect(usage.session(rows[0]?.sessionId ?? "")?.title).toBe("freecode: Chat");
  });

  it("gives no rows for an app that is not installed, and skips a corrupt file once", async () => {
    const messages: string[] = [];
    mkdirSync(join(home, ".deepai-code", "userdata"), { recursive: true });
    writeFileSync(join(home, ".deepai-code", "userdata", "statev2.sqlite"), "not a database");
    const usage = new LocalUsage({
      cacheFile: join(dir, "cache.json"),
      codeden: NONE,
      home,
      intervalMs: 0,
      log: (m) => messages.push(m),
    });
    await usage.scan();
    await usage.scan();
    expect(usage.current()).toEqual([]);
    expect(messages).toHaveLength(1);
  });
});

describe("the report", () => {
  it("includes the other apps' usage, and budgets and spend never do", async () => {
    projectFile("a.jsonl", [claude({ id: "m1", at: "2026-12-20T10:00:00.000Z", output: 1000 })]);
    const database = openDatabase(":memory:");
    open.push(database);
    const usage = new UsageService({
      db: database.db,
      store: new EventStore(database.db),
      settingsFile: join(dir, "usage-settings.json"),
      local: await scanned(),
    });
    const report = await usage.report({ from: "2026-12-20", to: "2026-12-20" });
    expect(report.totals.outputTokens).toBe(1000);
    expect(usage.spendSince("2026-12-01")).toEqual({ usd: 0, tokens: 0 });
    expect((await usage.projectSpend("nope")).last7Usd).toBe(0);
  });
});

describe("Freepi", () => {
  const row = (model: string, outputTokens: number) =>
    ({
      sessionId: model,
      turnId: "t",
      projectId: null,
      provider: "pi",
      model,
      role: "agent",
      source: "user",
      automationId: null,
      kind: "work",
      inputTokens: 1,
      outputTokens,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      reportedCostUsd: null,
      ts: "2026-12-20T10:00:00.000Z",
      day: "2026-12-20",
      costUsd: 0,
      costSource: "estimated",
    }) as unknown as PricedRow;

  it("is a source of its own, and can be picked", async () => {
    const rows = [row("freepi/deepseek-v4.1-flash", 5), row("opencode-go/beam", 7)];
    const names = {
      project: () => null,
      automation: () => null,
      session: () => null,
      merged: () => false,
    };
    const range = { from: "2026-12-20", to: "2026-12-20" };
    const all = await inSlices(buildReport(rows, range, "UTC", names, {}));
    expect(all.series.provider.map((s) => [s.label, s.tokens]).sort()).toEqual([
      ["Freepi", 6],
      ["Pi", 8],
    ]);
    const one = await inSlices(
      buildReport(rows, { ...range, provider: "freepi" }, "UTC", names, {}),
    );
    expect(one.totals.outputTokens).toBe(5);
  });
});

async function scanned(): Promise<LocalUsage> {
  const usage = local();
  await usage.scan();
  return usage;
}

/** A DeepAI state database with the tables and fields the reader uses. */
function deepaiFixture(
  file: string,
  turns: {
    turn: string;
    thread: string;
    input: number;
    cached: number;
    output: number;
    write?: number;
  }[],
): void {
  const db = new DatabaseSync(file);
  db.exec(`create table orchestration_v2_projection_threads (thread_id text, title text);
    create table orchestration_v2_projection_provider_sessions (thread_id text, model text, updated_at text);
    create table orchestration_v2_projection_provider_turns (provider_turn_id text, thread_id text, started_at text, payload_json text);`);
  db.prepare(
    "insert into orchestration_v2_projection_threads values ('th', 'Build the thing')",
  ).run();
  db.prepare(
    "insert into orchestration_v2_projection_provider_sessions values ('th', 'deepai/glm-5.3-flash', '2026-12-20')",
  ).run();
  for (const t of turns) {
    db.prepare(
      "insert into orchestration_v2_projection_provider_turns values (?, ?, '2026-12-20T09:00:00.000Z', ?)",
    ).run(
      t.turn,
      t.thread,
      JSON.stringify({
        turnTokenUsage: {
          inputTokens: t.input,
          cachedInputTokens: t.cached,
          cacheCreationTokens: t.write ?? 0,
          outputTokens: t.output,
        },
      }),
    );
  }
  db.close();
}

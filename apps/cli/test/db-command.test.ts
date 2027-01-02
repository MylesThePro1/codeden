import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { dbCommand } from "../src/db-command";

const DAY = 86_400_000;
const NOW = new Date("2027-01-01T00:00:00.000Z");

interface FixtureRow {
  type: string;
  payload: unknown;
  ts: string;
}

function isoDaysAgo(days: number): string {
  return new Date(NOW.getTime() - days * DAY).toISOString();
}

function makeHome(rows: FixtureRow[]): string {
  const home = mkdtempSync(join(tmpdir(), "codeden-db-command-"));
  const db = new DatabaseSync(join(home, "codeden.db"));
  db.exec(`CREATE TABLE events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT,
    type TEXT NOT NULL,
    payload TEXT NOT NULL,
    ts TEXT NOT NULL
  )`);
  const insert = db.prepare(
    "INSERT INTO events (session_id, type, payload, ts) VALUES (?, ?, ?, ?)",
  );
  for (const row of rows) insert.run("s1", row.type, JSON.stringify(row.payload), row.ts);
  db.close();
  return home;
}

interface StoredRow {
  seq: number;
  type: string;
  payload: string;
  ts: string;
}

function allRows(home: string): StoredRow[] {
  const db = new DatabaseSync(join(home, "codeden.db"));
  const rows = db
    .prepare("SELECT seq, type, payload, ts FROM events ORDER BY seq")
    .all() as unknown as StoredRow[];
  db.close();
  return rows;
}

async function quietly<T>(fn: () => Promise<T>): Promise<{ result: T; out: string; err: string }> {
  let out = "";
  let err = "";
  const log = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    out += `${args.join(" ")}\n`;
  });
  const error = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    err += `${args.join(" ")}\n`;
  });
  try {
    const result = await fn();
    return { result, out, err };
  } finally {
    log.mockRestore();
    error.mockRestore();
  }
}

const OLD_PAYLOAD = { text: "x".repeat(400) };

function fixture(): { home: string; rows: FixtureRow[] } {
  const rows: FixtureRow[] = [
    // Older than compactAfterDays, younger than pruneAfterDays: payload becomes a stub.
    { type: "session.updated", payload: OLD_PAYLOAD, ts: isoDaysAgo(30) },
    // Older than pruneAfterDays: deleted.
    { type: "agent.usage.updated", payload: OLD_PAYLOAD, ts: isoDaysAgo(120) },
    // Recent: untouched.
    { type: "session.updated", payload: { text: "recent" }, ts: isoDaysAgo(1) },
    // Chat events: kept unless --include-chat-history.
    { type: "agent.item.completed", payload: OLD_PAYLOAD, ts: isoDaysAgo(30) },
    { type: "agent.turn.completed", payload: OLD_PAYLOAD, ts: isoDaysAgo(120) },
  ];
  return { home: makeHome(rows), rows };
}

describe("codeden db", () => {
  it("compacts old redundant events, prunes older ones and leaves recent and chat rows alone", async () => {
    const { home } = fixture();
    const { result } = await quietly(() =>
      dbCommand(home, "maintain", {
        compactDays: "7",
        pruneDays: "90",
        noVacuum: true,
        now: NOW,
      }),
    );
    expect(result).toBe(0);

    const rows = allRows(home);
    expect(rows.map((r) => r.type)).toEqual([
      "session.updated",
      "session.updated",
      "agent.item.completed",
      "agent.turn.completed",
    ]);
    const [compacted, recent, oldChat, olderChat] = rows;
    if (!compacted || !recent || !oldChat || !olderChat) throw new Error("missing rows");
    const stub = JSON.parse(compacted.payload) as { compacted: boolean; bytes: number };
    expect(stub.compacted).toBe(true);
    expect(stub.bytes).toBe(JSON.stringify(OLD_PAYLOAD).length);
    // Same row: seq and ts unchanged.
    expect(compacted.seq).toBe(1);
    expect(compacted.ts).toBe(isoDaysAgo(30));
    // Recent row untouched.
    expect(JSON.parse(recent.payload)).toEqual({ text: "recent" });
    expect(recent.ts).toBe(isoDaysAgo(1));
    // Chat rows untouched without --include-chat-history.
    expect(JSON.parse(oldChat.payload)).toEqual(OLD_PAYLOAD);
    expect(JSON.parse(olderChat.payload)).toEqual(OLD_PAYLOAD);
    // The default backup was written next to the home before anything changed.
    const stamp = NOW.toISOString().replace(/[:.]/g, "-");
    expect(existsSync(join(home, "backups", `codeden-${stamp}.db`))).toBe(true);
  });

  it("backup holds the pre-maintenance rows", async () => {
    const { home } = fixture();
    const backup = join(home, "custom-backup.db");
    const { result } = await quietly(() =>
      dbCommand(home, "maintain", {
        compactDays: "7",
        pruneDays: "90",
        noVacuum: true,
        backup,
        now: NOW,
      }),
    );
    expect(result).toBe(0);
    const db = new DatabaseSync(backup, { readOnly: true });
    const count = db.prepare("SELECT count(*) AS n FROM events").get() as { n: number };
    db.close();
    expect(count.n).toBe(5);
  });

  it("--dry-run changes nothing", async () => {
    const { home } = fixture();
    const before = allRows(home);
    const { result } = await quietly(() =>
      dbCommand(home, "maintain", {
        compactDays: "7",
        pruneDays: "90",
        dryRun: true,
        now: NOW,
      }),
    );
    expect(result).toBe(0);
    expect(allRows(home)).toEqual(before);
    expect(existsSync(join(home, "backups"))).toBe(false);
  });

  it("--include-chat-history compacts and prunes chat events too", async () => {
    const { home } = fixture();
    const { result } = await quietly(() =>
      dbCommand(home, "maintain", {
        compactDays: "7",
        pruneDays: "90",
        includeChatHistory: true,
        noVacuum: true,
        noBackup: true,
        now: NOW,
      }),
    );
    expect(result).toBe(0);
    const rows = allRows(home);
    expect(rows.map((r) => r.type)).toEqual([
      "session.updated",
      "session.updated",
      "agent.item.completed",
    ]);
    const chat = rows[2];
    if (!chat) throw new Error("missing chat row");
    expect((JSON.parse(chat.payload) as { compacted: boolean }).compacted).toBe(true);
    expect(chat.ts).toBe(isoDaysAgo(30));
  });

  it("rejects --prune-days not greater than --compact-days as a usage error", async () => {
    const { home } = fixture();
    const before = allRows(home);
    for (const [compactDays, pruneDays] of [
      ["7", "7"],
      ["30", "7"],
    ]) {
      const { result, err } = await quietly(() =>
        dbCommand(home, "maintain", { compactDays, pruneDays, now: NOW }),
      );
      expect(result).toBe(2);
      expect(err).toContain("must be greater than");
    }
    expect(allRows(home)).toEqual(before);
  });

  it("stats prints a table and JSON", async () => {
    const { home } = fixture();
    const json = await quietly(() => dbCommand(home, "stats", { json: true }));
    expect(json.result).toBe(0);
    const stats = JSON.parse(json.out) as {
      fileBytes: number;
      eventTypes: Array<{ type: string; rows: number; payloadBytes: number }>;
    };
    expect(stats.fileBytes).toBeGreaterThan(0);
    const session = stats.eventTypes.find((t) => t.type === "session.updated");
    expect(session?.rows).toBe(2);
    expect(session?.payloadBytes).toBeGreaterThan(0);

    const table = await quietly(() => dbCommand(home, "stats"));
    expect(table.result).toBe(0);
    expect(table.out).toContain("Events by type:");
    expect(table.out).toContain("session.updated");
  });

  it("fails with a clear message when the database does not exist", async () => {
    const home = mkdtempSync(join(tmpdir(), "codeden-db-empty-"));
    const { result, err } = await quietly(() => dbCommand(home, "stats"));
    expect(result).toBe(1);
    expect(err).toContain("No database");
  });

  it("refuses to maintain while the runner is alive", async () => {
    const { home } = fixture();
    mkdirSync(join(home, "runner"), { recursive: true });
    writeFileSync(
      join(home, "runner", "runner.json"),
      JSON.stringify({
        pid: process.pid,
        port: 4999,
        token: "0123456789abcdef0123",
        version: "0.18.0",
        protocolVersion: 1,
        runnerId: "runner-test",
        startedAt: new Date().toISOString(),
        providers: [],
      }),
    );
    const before = allRows(home);
    const { result, err } = await quietly(() =>
      dbCommand(home, "maintain", { compactDays: "7", pruneDays: "90", now: NOW }),
    );
    expect(result).toBe(1);
    expect(err).toContain("runner");
    expect(allRows(home)).toEqual(before);
  });
});

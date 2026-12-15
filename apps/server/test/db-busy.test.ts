import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isDatabaseBusy, retryOnDatabaseBusy } from "../src/db/busy";
import { type Database, openDatabase } from "../src/db/client";
import { events, sessions } from "../src/db/schema";
import { lastAckedSeq } from "../src/events/ingest";
import { ingestRunnerEvents } from "../src/events/ingest-batch";
import { EventStore } from "../src/events/store";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

const BUSY = Object.assign(new Error("database is locked"), { errcode: 5 });

describe("isDatabaseBusy / retryOnDatabaseBusy", () => {
  it("recognises SQLITE_BUSY and SQLITE_LOCKED, including extended codes", () => {
    expect(isDatabaseBusy(BUSY)).toBe(true);
    expect(isDatabaseBusy(Object.assign(new Error("busy"), { errcode: 517 }))).toBe(true);
    expect(isDatabaseBusy(Object.assign(new Error("locked"), { errcode: 6 }))).toBe(true);
    expect(isDatabaseBusy(new Error("database is locked"))).toBe(true);
    expect(isDatabaseBusy(Object.assign(new Error("constraint"), { errcode: 19 }))).toBe(false);
    // Drizzle wraps the driver error: the busy code is on the cause.
    expect(isDatabaseBusy(Object.assign(new Error("Failed query"), { cause: BUSY }))).toBe(true);
    expect(isDatabaseBusy(new Error("boom"))).toBe(false);
    expect(isDatabaseBusy(undefined)).toBe(false);
  });

  it("retries busy failures and returns the result", () => {
    let calls = 0;
    const result = retryOnDatabaseBusy(() => {
      calls += 1;
      if (calls < 3) throw BUSY;
      return "done";
    }, [0, 0]);
    expect(result).toBe("done");
    expect(calls).toBe(3);
  });

  it("gives up after the last delay, and never retries other errors", () => {
    let calls = 0;
    expect(() =>
      retryOnDatabaseBusy(() => {
        calls += 1;
        throw BUSY;
      }, [0, 0]),
    ).toThrow("database is locked");
    expect(calls).toBe(3);

    calls = 0;
    expect(() =>
      retryOnDatabaseBusy(() => {
        calls += 1;
        throw new Error("constraint failed");
      }, [0, 0]),
    ).toThrow("constraint failed");
    expect(calls).toBe(1);
  });
});

describe("EventStore under a locked database", () => {
  let dir: string;
  let database: Database;
  let store: EventStore;
  let locker: Worker | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "codeden-db-busy-"));
    database = openDatabase(join(dir, "codeden.db"));
    store = new EventStore(database.db);
  });

  afterEach(async () => {
    await locker?.terminate();
    locker = undefined;
    database.close();
    await removeTree(dir);
  });

  /** A second connection holding an exclusive lock on the fixture database, in a worker. */
  function lockDatabase(holdMs: number): Promise<void> {
    const script = join(dir, "locker.cjs");
    writeFileSync(
      script,
      `
const { DatabaseSync } = require("node:sqlite");
const { parentPort, workerData } = require("node:worker_threads");
const db = new DatabaseSync(workerData.file);
db.exec("CREATE TABLE IF NOT EXISTS lockprobe (x INTEGER)");
db.exec("BEGIN EXCLUSIVE");
db.prepare("INSERT INTO lockprobe (x) VALUES (1)").run();
parentPort.postMessage("locked");
setTimeout(() => {
  db.exec("ROLLBACK");
  parentPort.postMessage("released");
}, workerData.holdMs);
`,
    );
    locker = new Worker(script, { workerData: { file: join(dir, "codeden.db"), holdMs } });
    return new Promise((resolve, reject) => {
      locker?.once("message", (m) => (m === "locked" ? resolve() : reject(new Error(String(m)))));
      locker?.once("error", reject);
    });
  }

  it("retries the whole transaction and stores the event and its projection once", async () => {
    // No pragma wait: only the transaction retry can get this write through.
    database.client.exec("PRAGMA busy_timeout = 0;");
    await lockDatabase(300);

    const stored = store.append([
      { type: "session.created", sessionId: "s1", payload: { session: sampleSession } },
    ]);

    expect(stored.length).toBeGreaterThan(0);
    expect(database.db.select().from(events).all()).toHaveLength(stored.length);
    expect(database.db.select().from(sessions).where(eq(sessions.id, "s1")).all()).toHaveLength(1);
  });

  it("stores a retried batch's pty.exited exactly once and refuses its duplicate once", async () => {
    database.client.exec("PRAGMA busy_timeout = 0;");
    await lockDatabase(300);

    const source = { untrusted: true, ownsPty: (id: string) => id === "pty1" };
    const exited = (seq: number) => ({
      type: "event" as const,
      seq,
      ts: "2026-11-07T10:00:00.000Z",
      event: { kind: "pty.exited" as const, ptyId: "pty1", exitCode: 0 },
    });
    // The first attempt's builds record the exit, then its first insert finds the database
    // locked and the whole transaction rolls back; a retry must not refuse the exit it
    // rolled back, nor duplicate the stored/refused lists.
    const result = ingestRunnerEvents(database.db, store, "r1", [exited(1), exited(2)], source);

    expect(result.stored.map((m) => m.seq)).toEqual([1]);
    expect(result.refused.map((r) => r.msg.seq)).toEqual([2]);
    expect(result.events.filter((e) => e.type === "pty.exited")).toHaveLength(1);
    expect(
      database.db.select().from(events).where(eq(events.type, "pty.exited")).all(),
    ).toHaveLength(1);
    expect(lastAckedSeq(database.db, "r1")).toBe(2);
  });

  it("surfaces a non-busy failure as it is, with nothing stored", () => {
    const broken = { ...sampleSession, role: null as never };
    expect(() =>
      store.append([{ type: "session.created", sessionId: "s1", payload: { session: broken } }]),
    ).toThrow();
    expect(database.db.select().from(events).all()).toHaveLength(0);
    expect(store.headSeq()).toBe(0);
  });
});

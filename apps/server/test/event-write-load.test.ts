import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentEvent, agentEventToNewEvent, type RunnerEvent } from "@codeden/contracts";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { items } from "../src/db/schema";
import { EventStore } from "../src/events/store";
import { RunnerClient } from "../src/runner/client";
import { sampleSession } from "./helpers";
import { type FakeRunner, startFakeRunner } from "./support/fake-runner";
import { removeTree } from "./support/remove-tree";

/**
 * Writing a streamed reply must cost about what the reply costs, not what its length
 * squared costs (#7). Every runner event is stored in its own transaction and rewrites the
 * whole transcript item, so a long answer binds the growing item over and over. This drives
 * the real runner intake with a burst of deltas and counts the characters bound to SQL.
 */

const DELTAS = 400;
const CHUNK = 250; // a 100 KB reply: the item averages 50 KB, so main binds about 40 MB.

let dir: string;
let database: Database;
let store: EventStore;
let runner: FakeRunner;
let client: RunnerClient | undefined;

const agent = (event: AgentEvent): RunnerEvent => ({ kind: "agent", sessionId: "s1", event });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "codeden-write-load-"));
  database = openDatabase(join(dir, "codeden.db"));
  store = new EventStore(database.db);
  const a = (event: AgentEvent) => agentEventToNewEvent("s1", event);
  store.append([
    { type: "session.created", sessionId: "s1", payload: { session: sampleSession } },
    a({ type: "thread.started", thread: { id: "t1" } }),
    a({ type: "turn.started", threadId: "t1", turnId: "u1" }),
    a({
      type: "item.started",
      threadId: "t1",
      turnId: "u1",
      item: { id: "i1", kind: "assistant_message", status: "in_progress", text: "" },
    }),
  ]);
  runner = await startFakeRunner(dir, "r-1");
});

afterEach(async () => {
  await client?.stop();
  client = undefined;
  await runner.close();
  database.close();
  await removeTree(dir);
});

/** Characters passed to SQLite statements, and how many statements ran, while it is on. */
function countSqlWork() {
  const sqlite = database.client as unknown as {
    prepare: (sql: string) => {
      run: (...args: unknown[]) => unknown;
      get: (...args: unknown[]) => unknown;
      all: (...args: unknown[]) => unknown;
    };
  };
  const original = sqlite.prepare.bind(sqlite);
  const work = { boundChars: 0, statements: 0 };
  sqlite.prepare = (sql: string) => {
    work.statements += 1;
    const statement = original(sql);
    const run = statement.run.bind(statement);
    statement.run = (...args: unknown[]) => {
      for (const arg of args) {
        if (typeof arg === "string") work.boundChars += arg.length;
        else if (Array.isArray(arg)) {
          for (const one of arg) if (typeof one === "string") work.boundChars += one.length;
        }
      }
      return run(...args);
    };
    return statement;
  };
  return { work, stop: () => (sqlite.prepare = original) };
}

describe("a streamed reply", () => {
  it("is not rewritten in full for every delta", async () => {
    client = new RunnerClient({
      home: dir,
      lockFile: runner.lockFile,
      db: database.db,
      store,
      launch: null,
      watchdog: false,
    });
    await client.start();

    const counter = countSqlWork();
    const chunk = "x".repeat(CHUNK);
    const sends: Promise<void>[] = [];
    for (let i = 1; i <= DELTAS; i++) {
      sends.push(
        runner.send(
          i,
          agent({
            type: "item.delta",
            threadId: "t1",
            turnId: "u1",
            itemId: "i1",
            delta: { type: "text", text: chunk },
          }),
        ),
      );
    }
    await Promise.all(sends);
    counter.stop();

    // Every delta reached the transcript: nothing was dropped on the way.
    const item = database.db.select().from(items).where(eq(items.id, "i1")).get();
    const text = (item?.data as { text: string } | undefined)?.text ?? "";
    expect(text).toHaveLength(DELTAS * CHUNK);
    // 100 KB stored should bind a few times that, not the 40 MB the full-row rewrites cost.
    expect(counter.work.boundChars).toBeLessThan(5_000_000);
  });
});

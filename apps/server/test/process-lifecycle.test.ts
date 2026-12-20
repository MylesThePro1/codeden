import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, NewEvent, RunnerEvent, RunnerEventMessage } from "@codeden/contracts";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { items } from "../src/db/schema";
import { ingestRunnerEvent } from "../src/events/ingest";
import { EventStore } from "../src/events/store";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

let dir: string;
let database: Database;
let store: EventStore;
let seq = 0;

beforeEach(() => {
  seq = 0;
  dir = mkdtempSync(join(tmpdir(), "codeden-process-lifecycle-"));
  database = openDatabase(join(dir, "codeden.db"));
  store = new EventStore(database.db);
  store.append([{ type: "session.created", sessionId: "s1", payload: { session: sampleSession } }]);
});
afterEach(async () => {
  database.close();
  await removeTree(dir);
});

const msg = (event: RunnerEvent): RunnerEventMessage => ({
  type: "event",
  seq: ++seq,
  ts: "2026-11-07T10:00:00.000Z",
  event,
});
const agent = (event: AgentEvent): RunnerEventMessage =>
  msg({ kind: "agent", sessionId: "s1", event });

describe("process lifecycle cancels open request items", () => {
  it("cancels an approval item on crash and keeps it cancelled after replay", () => {
    ingestRunnerEvent(
      database.db,
      store,
      "r1",
      agent({ type: "thread.started", thread: { id: "t" } }),
    );
    ingestRunnerEvent(
      database.db,
      store,
      "r1",
      agent({ type: "turn.started", threadId: "t", turnId: "u" }),
    );
    ingestRunnerEvent(
      database.db,
      store,
      "r1",
      agent({
        type: "item.started",
        threadId: "t",
        turnId: "u",
        item: {
          id: "a",
          kind: "approval_request",
          status: "in_progress",
          requestId: "r",
          action: "command",
          title: "Approve?",
          options: ["allow_once", "deny"],
        },
      }),
    );
    ingestRunnerEvent(
      database.db,
      store,
      "r1",
      msg({ kind: "session.process", sessionId: "s1", state: "crashed", error: { message: "x" } }),
    );
    const row = database.db.select().from(items).where(eq(items.id, "a")).get() as {
      status?: string;
    };
    expect(row?.status).toBe("cancelled");

    const freshDb = openDatabase(join(dir, "rebuilt.db"));
    try {
      const freshStore = new EventStore(freshDb.db);
      const raw = store.listAfter(0, 10_000);
      freshStore.append(
        raw.map((e) => ({
          type: e.type,
          sessionId: e.sessionId,
          payload: e.payload,
        })) as NewEvent[],
      );
      const replayed = freshDb.db.select().from(items).where(eq(items.id, "a")).get() as {
        status?: string;
      };
      expect(replayed?.status).toBe("cancelled");
    } finally {
      freshDb.close();
    }
  });

  it("keeps a deferred ask_user question item on crash", () => {
    ingestRunnerEvent(
      database.db,
      store,
      "r1",
      agent({ type: "thread.started", thread: { id: "t" } }),
    );
    ingestRunnerEvent(
      database.db,
      store,
      "r1",
      agent({ type: "turn.started", threadId: "t", turnId: "u" }),
    );
    ingestRunnerEvent(
      database.db,
      store,
      "r1",
      agent({
        type: "item.started",
        threadId: "t",
        turnId: "u",
        item: {
          id: "q",
          kind: "user_question",
          status: "in_progress",
          requestId: "rq",
          deferred: true,
          questions: [
            { id: "d", question: "Which?", options: [], multiSelect: false, allowFreeText: true },
          ],
        },
      }),
    );
    ingestRunnerEvent(
      database.db,
      store,
      "r1",
      msg({ kind: "session.process", sessionId: "s1", state: "crashed", error: { message: "x" } }),
    );
    const row = database.db.select().from(items).where(eq(items.id, "q")).get() as {
      status?: string;
    };
    expect(row?.status).toBe("in_progress");
  });
});

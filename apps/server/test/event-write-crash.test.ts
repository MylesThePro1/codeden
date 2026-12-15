import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentEventToNewEvent, type RunnerEventMessage } from "@codeden/contracts";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { items } from "../src/db/schema";
import { lastAckedSeq } from "../src/events/ingest";
import { ingestRunnerEvents } from "../src/events/ingest-batch";
import { EventStore } from "../src/events/store";
import { sampleSession } from "./helpers";
import { waitUntil } from "./support/harness";
import { removeTree } from "./support/remove-tree";

/**
 * A crash in the middle of a batched write must leave the log as it was: the batch is one
 * transaction and the ack position commits with it, so a runner that died mid-write has
 * nothing half-saved and redelivers everything after the last ack.
 */

const COUNT = 40;
const CRASH_AFTER = 20;

let dir: string;
let database: Database | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-write-crash-"));
});

afterEach(async () => {
  database?.close();
  database = undefined;
  await removeTree(dir);
});

/** The runner events the child writes half of; also the redelivery the server sees after it dies. */
function messages(): RunnerEventMessage[] {
  return Array.from({ length: COUNT }, (_, i) => ({
    type: "event" as const,
    seq: i + 1,
    ts: "2026-12-13T10:00:00.000Z",
    event: {
      kind: "agent" as const,
      sessionId: "s1",
      event: {
        type: "item.started" as const,
        threadId: "t1",
        turnId: "u1",
        item: {
          id: `crash-${i + 1}`,
          kind: "assistant_message" as const,
          status: "in_progress" as const,
          text: "",
        },
      },
    },
  }));
}

it("keeps a batch atomic when the process dies mid-write", async () => {
  const dbFile = join(dir, "codeden.db");
  const marker = join(dir, "crashed");
  let open = openDatabase(dbFile);
  database = open;
  const store = new EventStore(open.db);
  store.append([
    { type: "session.created", sessionId: "s1", payload: { session: sampleSession } },
    agentEventToNewEvent("s1", { type: "thread.started", thread: { id: "t1" } }),
    agentEventToNewEvent("s1", { type: "turn.started", threadId: "t1", turnId: "u1" }),
  ]);
  const seeded = store.headSeq();
  open.close();
  database = undefined;

  // The child writes half the batch inside one transaction, says so, and blocks; it is killed there.
  const child = spawn(
    process.execPath,
    [
      join(import.meta.dirname, "fixtures", "crash-writer.mjs"),
      dbFile,
      marker,
      String(COUNT),
      String(CRASH_AFTER),
    ],
    { stdio: ["ignore", "ignore", "inherit"], windowsHide: true },
  );
  const exited = new Promise((resolve) => child.once("exit", resolve));
  try {
    await waitUntil(() => existsSync(marker), 30_000);
  } finally {
    child.kill("SIGKILL");
    await exited;
  }

  // Reopened after the crash: SQLite rolled the uncommitted batch back, ack position and all.
  open = openDatabase(dbFile);
  database = open;
  const recovered = new EventStore(open.db);
  expect(open.client.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
  expect(recovered.headSeq()).toBe(seeded);
  expect(open.db.select().from(items).all()).toHaveLength(0);
  expect(lastAckedSeq(open.db, "r-crash")).toBe(0);

  // The runner redelivers the batch: every event is stored now, exactly once.
  const result = ingestRunnerEvents(open.db, recovered, "r-crash", messages());
  expect(result.ackSeq).toBe(COUNT);
  expect(lastAckedSeq(open.db, "r-crash")).toBe(COUNT);
  const rows = open.db.select().from(items).all();
  expect(rows).toHaveLength(COUNT);
  expect(new Set(rows.map((row) => row.id)).size).toBe(COUNT);
  expect(rows.map((row) => row.position).sort((a, b) => a - b)).toEqual(
    Array.from({ length: COUNT }, (_, i) => i),
  );
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, RunnerEvent } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import { RunnerClient } from "../src/runner/client";
import { sampleSession } from "./helpers";
import { type FakeRunner, startFakeRunner } from "./support/fake-runner";
import { removeTree } from "./support/remove-tree";

/**
 * Streaming writes: a runner sends a turn's output as many small `item.delta`s over one
 * connection, and the server stores each one as its own transaction before acking. Under
 * several agents writing at once that is what makes the server slow (#599), so this sends a
 * burst of deltas through a real RunnerClient and checks the time it takes to store and ack.
 */
const CHUNKS = 300;
const CHUNK = "x".repeat(2_000);

let dir: string;
let database: Database;
let store: EventStore;
let runner: FakeRunner;
let client: RunnerClient | undefined;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "codeden-throughput-"));
  database = openDatabase(join(dir, "codeden.db"));
  store = new EventStore(database.db);
  store.append([{ type: "session.created", sessionId: "s1", payload: { session: sampleSession } }]);
  runner = await startFakeRunner(dir, "r-1");
});

afterEach(async () => {
  await client?.stop();
  client = undefined;
  await runner.close();
  database.close();
  await removeTree(dir);
});

const agent = (event: AgentEvent): RunnerEvent => ({ kind: "agent", sessionId: "s1", event });

describe("a runner streaming a turn", () => {
  it("doesn't cost far more to store when the deltas arrive one by one", async () => {
    client = new RunnerClient({
      home: dir,
      lockFile: runner.lockFile,
      db: database.db,
      store,
      launch: null,
      watchdog: false,
    });
    await client.start();

    let seq = 0;
    const send = (event: RunnerEvent) => runner.send(++seq, event);
    await send(agent({ type: "thread.started", thread: { id: "t1" } }));
    await send(agent({ type: "turn.started", threadId: "t1", turnId: "u1" }));
    await send(
      agent({
        type: "item.started",
        threadId: "t1",
        turnId: "u1",
        item: { id: "i1", kind: "assistant_message", status: "in_progress", text: "" },
      }),
    );

    const started = performance.now();
    await Promise.all(
      Array.from({ length: CHUNKS }, () =>
        send(
          agent({
            type: "item.delta",
            threadId: "t1",
            turnId: "u1",
            itemId: "i1",
            delta: { type: "text", text: CHUNK },
          }),
        ),
      ),
    );
    const streamedMs = performance.now() - started;

    const row = database.client.prepare("select data from items where id = ?").get("i1") as {
      data: string;
    };
    const text = (JSON.parse(row.data) as { text: string }).text;
    expect(text.length).toBe(CHUNKS * CHUNK.length);

    // 300 deltas take 3-4 s while each one is its own transaction; a batched path is ~10x faster.
    console.log(`${CHUNKS} deltas through the runner: ${streamedMs.toFixed(0)} ms`);
    expect(streamedMs, `${CHUNKS} streamed deltas took ${streamedMs.toFixed(0)} ms`).toBeLessThan(
      2_000,
    );
  });
});

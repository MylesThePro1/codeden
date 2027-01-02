import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, NewEvent, RunnerEvent, RunnerEventMessage } from "@codeden/contracts";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { events, sessions } from "../src/db/schema";
import { ingestRunnerEvents, mergeUsageReports } from "../src/events/ingest-batch";
import { boundPayload, DEFAULT_MAX_EVENT_PAYLOAD_BYTES } from "../src/events/payload-bound";
import { EventStore } from "../src/events/store";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value) as string, "utf8");

function shape(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(shape);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, shape((value as Record<string, unknown>)[key])]),
    );
  }
  return typeof value;
}

describe("boundPayload", () => {
  it("returns a payload whose JSON fits unchanged (the same value)", () => {
    const small = { session: sampleSession, note: "hello", list: [1, 2, 3] };
    const bounded = boundPayload(small, DEFAULT_MAX_EVENT_PAYLOAD_BYTES);
    expect(bounded).toBe(small);
    expect(bounded).toEqual(small);
  });

  it("bounds an oversized nested object and keeps its shape and valid JSON", () => {
    const payload = {
      items: [
        { id: "a", text: "x".repeat(5_000) },
        { id: "b", text: "y".repeat(20_000), nested: { deep: { text: "z".repeat(3_000) } } },
      ],
      meta: { title: "short", tags: ["t1", "t2"], count: 2, ok: true, empty: null },
      big: "q".repeat(30_000),
    };
    const maxBytes = 8_000;
    const bounded = boundPayload(payload, maxBytes) as typeof payload;
    expect(bounded).not.toBe(payload);
    expect(shape(bounded)).toEqual(shape(payload));
    expect(bytes(bounded)).toBeLessThanOrEqual(maxBytes);
    expect(JSON.parse(JSON.stringify(bounded))).toEqual(bounded);
    // Short strings are untouched; only the long ones are cut.
    expect(bounded.meta).toEqual(payload.meta);
    expect(bounded.items[0]?.id).toBe("a");
    // The longest strings cover the cut; the shorter nested one is left alone.
    expect(bounded.items[1]?.nested?.deep?.text).toBe(payload.items[1]?.nested?.deep?.text);
    // The original is not modified.
    expect(payload.big.length).toBe(30_000);
    // Every cut string says how many characters it lost.
    for (const [before, after] of [
      [payload.big, bounded.big],
      [payload.items[0]?.text ?? "", bounded.items[0]?.text ?? ""],
      [payload.items[1]?.text ?? "", bounded.items[1]?.text ?? ""],
    ] as [string, string][]) {
      const match = /^([\s\S]*)… \[truncated (\d+) characters\]$/.exec(after);
      expect(match, after.slice(-60)).not.toBeNull();
      const kept = match?.[1] ?? "";
      expect(before.startsWith(kept)).toBe(true);
      expect(kept.length + Number(match?.[2])).toBe(before.length);
    }
  });

  it("cuts the longest strings first", () => {
    const payload = { longest: "a".repeat(10_000), shorter: "b".repeat(500), tiny: "c" };
    const bounded = boundPayload(payload, bytes(payload) - 1_000) as typeof payload;
    expect(bounded.longest).not.toBe(payload.longest);
    expect(bounded.shorter).toBe(payload.shorter);
    expect(bounded.tiny).toBe(payload.tiny);
    expect(bytes(bounded)).toBeLessThanOrEqual(bytes(payload) - 1_000);
  });

  it("stays valid with an array payload and is measured with the default cap", () => {
    const payload = { chunks: Array.from({ length: 64 }, (_, i) => `${i}:${"w".repeat(10_000)}`) };
    expect(bytes(payload)).toBeGreaterThan(DEFAULT_MAX_EVENT_PAYLOAD_BYTES);
    const bounded = boundPayload(payload, DEFAULT_MAX_EVENT_PAYLOAD_BYTES) as typeof payload;
    expect(bounded.chunks).toHaveLength(payload.chunks.length);
    expect(bytes(bounded)).toBeLessThanOrEqual(DEFAULT_MAX_EVENT_PAYLOAD_BYTES);
  });
});

let seq = 0;
const msg = (event: RunnerEvent): RunnerEventMessage => ({
  type: "event",
  seq: ++seq,
  ts: "2026-11-07T10:00:00.000Z",
  event,
});
const agent = (sessionId: string, event: AgentEvent) => msg({ kind: "agent", sessionId, event });
const usage = (sessionId: string, turnId: string | undefined, inputTokens: number) =>
  agent(sessionId, {
    type: "usage.updated",
    threadId: "t",
    ...(turnId === undefined ? {} : { turnId }),
    usage: { inputTokens, outputTokens: 1 },
  });
const text = (sessionId: string, itemId: string, t: string) =>
  agent(sessionId, {
    type: "item.delta",
    threadId: "t",
    turnId: "u",
    itemId,
    delta: { type: "text", text: t },
  });

describe("mergeUsageReports", () => {
  it("keeps only the last usage report per (sessionId, turnId), in place", () => {
    seq = 0;
    const batch = [
      agent("s1", { type: "thread.started", thread: { id: "t" } }),
      usage("s1", "u", 100),
      text("s1", "a", "hi"),
      usage("s1", "u", 250),
      usage("s1", "u2", 10),
      usage("s1", "u2", 20),
      usage("s2", "u", 7),
      usage("s2", undefined, 1),
      usage("s2", undefined, 2),
      text("s1", "a", "!"),
    ];
    const merged = mergeUsageReports(batch);
    expect(merged.map((m) => m.seq)).toEqual([1, 3, 4, 6, 7, 8, 9, 10]);
    const lastS1 = merged.find((m) => m.seq === 4);
    expect(lastS1?.event.kind === "agent" && lastS1.event.event.type === "usage.updated").toBe(
      true,
    );
    if (lastS1?.event.kind === "agent" && lastS1.event.event.type === "usage.updated") {
      expect(lastS1.event.event.usage.inputTokens).toBe(250);
    }
  });

  it("leaves a batch with no duplicate reports alone", () => {
    seq = 0;
    const batch = [usage("s1", "u", 1), text("s1", "a", "x"), usage("s1", "u2", 2)];
    expect(mergeUsageReports(batch).map((m) => m.seq)).toEqual([1, 2, 3]);
  });
});

let dir: string;
const open: Database[] = [];

function freshStore(opts?: { maxPayloadBytes?: number }): {
  database: Database;
  store: EventStore;
} {
  const database = openDatabase(join(dir, `codeden-${open.length}.db`));
  open.push(database);
  const store = new EventStore(database.db, opts);
  store.append([{ type: "session.created", sessionId: "s1", payload: { session: sampleSession } }]);
  return { database, store };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-payload-bound-"));
});

afterEach(async () => {
  for (const database of open.splice(0)) database.close();
  await removeTree(dir);
});

describe("ingestRunnerEvents with duplicate usage reports", () => {
  it("stores only the last report of a turn and projects what it says", () => {
    const { database, store } = freshStore();
    seq = 0;
    const result = ingestRunnerEvents(database.db, store, "r1", [
      agent("s1", { type: "thread.started", thread: { id: "t" } }),
      agent("s1", { type: "turn.started", threadId: "t", turnId: "u" }),
      usage("s1", "u", 100),
      text("s1", "a", "hi"),
      usage("s1", "u", 250),
    ]);
    // The first report of the turn is dropped; every other event is stored in order.
    expect(result.stored.map((m) => m.seq)).toEqual([1, 2, 4, 5]);
    const row = database.db.select().from(sessions).where(eq(sessions.id, "s1")).get();
    expect((row?.usage as { inputTokens?: number } | null)?.inputTokens).toBe(250);
  });
});

describe("EventStore payload bound", () => {
  it("stores a bounded row but returns and notifies the full payload", () => {
    const { database, store } = freshStore({ maxPayloadBytes: 4_000 });
    const output = "o".repeat(20_000);
    const payload = {
      command: {
        id: "c1",
        sessionId: "s1",
        label: "build",
        command: "pnpm build",
        state: "completed",
        startedAt: "2026-11-07T10:00:00.000Z",
        exitCode: 0,
        outputTail: "",
      },
      output,
    };
    const seen: unknown[] = [];
    store.subscribe((batch) => seen.push(batch[0]?.payload));
    const stored = store.append([
      { type: "background.completed", sessionId: null, payload } as unknown as NewEvent,
    ]);

    // The caller, live listeners and the projection see the full payload.
    expect(stored[0]?.payload).toBe(payload);
    expect(seen).toEqual([payload]);
    // The stored row is bounded and still valid JSON of the same shape.
    const row = database.db
      .select()
      .from(events)
      .where(eq(events.seq, stored[0]?.seq ?? 0))
      .get();
    const storedPayload = row?.payload as typeof payload;
    expect(storedPayload).not.toBe(payload);
    expect(bytes(storedPayload)).toBeLessThanOrEqual(4_000);
    expect(shape(storedPayload)).toEqual(shape(payload));
    expect(storedPayload.command).toEqual(payload.command);
    expect(storedPayload.output.length).toBeLessThan(output.length);
  });

  it("stores a small payload as given", () => {
    const { database, store } = freshStore();
    const payload = { chunks: ["one", "two"] };
    const stored = store.append([
      { type: "background.completed", sessionId: null, payload } as unknown as NewEvent,
    ]);
    const row = database.db
      .select()
      .from(events)
      .where(eq(events.seq, stored[0]?.seq ?? 0))
      .get();
    expect(row?.payload).toEqual(payload);
    expect(bytes(stored[0]?.payload)).toBeLessThanOrEqual(DEFAULT_MAX_EVENT_PAYLOAD_BYTES);
  });
});

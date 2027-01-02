import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Settings } from "@codeden/contracts";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { events } from "../src/db/schema";
import { compactEvents, pruneEvents } from "../src/services/storage/maintenance";
import { maintainFromSettings } from "../src/services/storage/service";
import { databaseStats } from "../src/services/storage/sizes";

const OLD = "2020-01-01T00:00:00.000Z";
const CUTOFF = "2025-01-01T00:00:00.000Z";
const RECENT = "2026-06-01T00:00:00.000Z";

let dir: string;
let handle: Database;
let db: Database["db"];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-storage-"));
  handle = openDatabase(join(dir, "codeden.db"));
  db = handle.db;
});

afterEach(() => {
  handle.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

interface StoredEvent {
  seq: number;
  sessionId: string | null;
  type: string;
  payload: string;
  ts: string;
}

function addEvent(type: string, ts: string, payload: unknown = { text: "x".repeat(100) }): number {
  const row = db
    .insert(events)
    .values({ type, ts, sessionId: "session-1", payload })
    .returning({ seq: events.seq })
    .get();
  return row.seq;
}

function stored(seq: number): StoredEvent | undefined {
  return db.get<StoredEvent>(sql`
    select seq, session_id as sessionId, type, payload, ts from events where seq = ${seq}`);
}

function allSeq(): number[] {
  return db.all<{ seq: number }>(sql`select seq from events order by seq`).map((row) => row.seq);
}

function stubOf(bytes: number): unknown {
  return { compacted: true, bytes };
}

describe("compactEvents", () => {
  it("replaces the payload of an old redundant event and leaves recent rows and other types alone", () => {
    const payload = { turns: [{ id: "t1", text: "y".repeat(500) }] };
    const oldSeq = addEvent("agent.usage.updated", OLD, payload);
    const recentSeq = addEvent("agent.usage.updated", RECENT, payload);
    const chatSeq = addEvent("agent.item.completed", OLD, payload);
    const otherSeq = addEvent("project.created", OLD, payload);
    const bytes = JSON.stringify(payload).length;

    const report = compactEvents(db, { before: CUTOFF, includeChatHistory: false });

    expect(report.dryRun).toBe(false);
    expect(report.events).toBe(1);
    expect(report.compacted).toEqual({
      "agent.usage.updated": {
        events: 1,
        bytesBefore: bytes,
        bytesAfter: JSON.stringify(stubOf(bytes)).length,
      },
    });
    expect(report.bytesBefore).toBe(bytes);
    expect(report.bytesAfter).toBe(JSON.stringify(stubOf(bytes)).length);

    const compacted = stored(oldSeq);
    // The row itself stays: same seq, ts, type and session; only its payload changed.
    expect(compacted?.type).toBe("agent.usage.updated");
    expect(compacted?.ts).toBe(OLD);
    expect(compacted?.sessionId).toBe("session-1");
    expect(JSON.parse(compacted?.payload ?? "null")).toEqual(stubOf(bytes));
    expect(compacted?.payload).toBe(JSON.stringify(stubOf(bytes)));

    for (const seq of [recentSeq, chatSeq, otherSeq]) {
      expect(JSON.parse(stored(seq)?.payload ?? "null")).toEqual(payload);
    }
  });

  it("compacts chat events only with includeChatHistory and skips stubs on a second run", () => {
    const payload = { text: "z".repeat(200) };
    const chatSeq = addEvent("agent.item.completed", OLD, payload);
    const usageSeq = addEvent("agent.usage.updated", OLD, payload);

    const first = compactEvents(db, { before: CUTOFF, includeChatHistory: true });
    expect(first.compacted["agent.item.completed"]?.events).toBe(1);
    expect(first.compacted["agent.usage.updated"]?.events).toBe(1);
    expect(JSON.parse(stored(chatSeq)?.payload ?? "null")).toEqual(
      stubOf(JSON.stringify(payload).length),
    );

    const second = compactEvents(db, { before: CUTOFF, includeChatHistory: true });
    expect(second.events).toBe(0);
    expect(second.compacted).toEqual({});
    expect(JSON.parse(stored(usageSeq)?.payload ?? "null")).toEqual(
      stubOf(JSON.stringify(payload).length),
    );
  });

  it("dryRun reports what would change and writes nothing", () => {
    const payload = { text: "d".repeat(300) };
    const seq = addEvent("session.updated", OLD, payload);
    const bytes = JSON.stringify(payload).length;

    const report = compactEvents(db, { before: CUTOFF, dryRun: true });

    expect(report.dryRun).toBe(true);
    expect(report.events).toBe(1);
    expect(report.compacted["session.updated"]).toEqual({
      events: 1,
      bytesBefore: bytes,
      bytesAfter: JSON.stringify(stubOf(bytes)).length,
    });
    expect(JSON.parse(stored(seq)?.payload ?? "null")).toEqual(payload);
  });
});

describe("pruneEvents", () => {
  it("deletes old rows of the redundant tier only, and chat rows only with includeChatHistory", () => {
    const oldRedundant = addEvent("agent.item.delta", OLD);
    const oldChat = addEvent("agent.item.completed", OLD);
    const recentRedundant = addEvent("agent.item.delta", RECENT);
    const oldOther = addEvent("project.created", OLD);

    const report = pruneEvents(db, { before: CUTOFF, includeChatHistory: false });

    expect(report.dryRun).toBe(false);
    expect(report.pruned).toEqual({ "agent.item.delta": 1 });
    expect(report.events).toBe(1);
    expect(report.bytesAfter).toBe(0);
    expect(allSeq()).toEqual([oldChat, recentRedundant, oldOther]);
    expect(stored(oldRedundant)).toBeUndefined();

    const withChat = pruneEvents(db, { before: CUTOFF, includeChatHistory: true });
    expect(withChat.pruned).toEqual({ "agent.item.completed": 1 });
    expect(allSeq()).toEqual([recentRedundant, oldOther]);
  });

  it("dryRun reports what would be deleted and deletes nothing", () => {
    const payload = { text: "p".repeat(150) };
    const seq = addEvent("message.queued", OLD, payload);

    const report = pruneEvents(db, { before: CUTOFF, dryRun: true });

    expect(report.dryRun).toBe(true);
    expect(report.pruned).toEqual({ "message.queued": 1 });
    expect(report.bytesBefore).toBe(JSON.stringify(payload).length);
    expect(stored(seq)).toBeDefined();
    expect(allSeq()).toEqual([seq]);
  });
});

describe("maintainFromSettings", () => {
  const now = new Date("2026-01-01T00:00:00.000Z");
  const daysAgo = (days: number) =>
    new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();

  const settings = (overrides: Partial<Settings["storage"]> = {}) =>
    Settings.parse({
      storage: {
        autoMaintain: true,
        compactAfterDays: 7,
        pruneAfterDays: 30,
        pruneChatHistory: false,
        ...overrides,
      },
    });

  it("compacts and prunes the redundant tier with the settings cutoffs", () => {
    const fresh = addEvent("agent.usage.updated", daysAgo(3));
    const compactedOnly = addEvent("agent.usage.updated", daysAgo(10));
    const pruned = addEvent("agent.usage.updated", daysAgo(40));
    const chat = addEvent("agent.item.completed", daysAgo(40));

    const result = maintainFromSettings(db, settings(), { now: () => now });

    expect(result).not.toBeNull();
    expect(result?.compacted.events).toBeGreaterThanOrEqual(2);
    expect(result?.compacted.events).toBe(2);
    expect(result?.pruned.pruned).toEqual({ "agent.usage.updated": 1 });
    expect(allSeq()).toEqual([fresh, compactedOnly, chat]);
    expect(JSON.parse(stored(compactedOnly)?.payload ?? "null")).toMatchObject({ compacted: true });
    // Kept as is: the fresh row and the chat history the user did not opt into pruning.
    expect(JSON.parse(stored(fresh)?.payload ?? "null")).toMatchObject({
      text: expect.any(String),
    });
    expect(JSON.parse(stored(chat)?.payload ?? "null")).toMatchObject({ text: expect.any(String) });
    expect(stored(pruned)).toBeUndefined();
  });

  it("returns null and changes nothing when autoMaintain is off", () => {
    const seq = addEvent("agent.usage.updated", daysAgo(400));

    const result = maintainFromSettings(db, settings({ autoMaintain: false }), { now: () => now });

    expect(result).toBeNull();
    expect(allSeq()).toEqual([seq]);
    expect(JSON.parse(stored(seq)?.payload ?? "null")).toMatchObject({ text: expect.any(String) });
  });
});

describe("databaseStats", () => {
  it("reports event payload sizes per type, largest first", () => {
    const small = { text: "s".repeat(20) };
    const large = { text: "l".repeat(500) };
    addEvent("session.updated", RECENT, small);
    addEvent("session.updated", RECENT, large);
    addEvent("project.created", RECENT, small);

    const stats = databaseStats(db);

    expect(stats.pageSize).toBeGreaterThan(0);
    expect(stats.pageCount).toBeGreaterThan(0);
    expect(stats.fileBytes).toBeGreaterThan(0);
    expect(stats.freelistBytes).toBeGreaterThanOrEqual(0);
    expect(Array.isArray(stats.objects)).toBe(true);
    expect(stats.eventTypes.map((entry) => entry.type)).toEqual([
      "session.updated",
      "project.created",
    ]);
    const sessionSizes = stats.eventTypes[0];
    expect(sessionSizes?.rows).toBe(2);
    expect(sessionSizes?.payloadBytes).toBe(
      JSON.stringify(small).length + JSON.stringify(large).length,
    );
    expect(sessionSizes?.maxPayloadBytes).toBe(JSON.stringify(large).length);
  });
});

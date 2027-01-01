import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentEvent,
  agentEventToNewEvent,
  type NewEvent,
  type Session,
} from "@codeden/contracts";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import { type Database, openDatabase } from "../src/db/client";
import { sessions } from "../src/db/schema";
import { EventStore } from "../src/events/store";
import type { Exec } from "../src/services/exec";
import { RequestPace } from "../src/services/maintenance/request-pace";
import { SessionArchive } from "../src/services/maintenance/session-archive";
import { SearchBackfill } from "../src/services/search/backfill";
import { sessionSnapshot } from "../src/services/sessions/snapshot";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

const NOW = Date.parse("2026-12-31T12:00:00.000Z");
const OLD = "2026-10-01T00:00:00.000Z";
const RECENT = "2026-12-20T00:00:00.000Z";

let dir: string;
let database: Database;
let store: EventStore;
let archivesDir: string;
let archive: SessionArchive;

function eventsFor(id: string, text: string): NewEvent[] {
  const session: Session = {
    ...sampleSession,
    id,
    title: id,
    workKey: `request:${id}`,
    status: "completed",
    endedAt: "2026-10-01T00:00:00.000Z",
  };
  const a = (event: AgentEvent) => agentEventToNewEvent(id, event);
  return [
    { type: "session.created", sessionId: id, payload: { session } },
    a({ type: "thread.started", thread: { id: "t1" } }),
    a({ type: "turn.started", threadId: "t1", turnId: "u1" }),
    a({
      type: "item.started",
      threadId: "t1",
      turnId: "u1",
      item: { id: "i1", kind: "assistant_message", status: "in_progress", text: "" },
    }),
    a({
      type: "item.delta",
      threadId: "t1",
      turnId: "u1",
      itemId: "i1",
      delta: { type: "text", text },
    }),
    a({ type: "turn.completed", threadId: "t1", turnId: "u1" }),
  ];
}

function count(sql: string, ...params: Array<string | number>): number {
  const row = database.db.$client
    .prepare(`SELECT count(*) AS n FROM ${sql}`)
    .get(...params) as unknown as { n: number };
  return row.n;
}

function snapshotOf(id: string) {
  return sessionSnapshot(
    {
      db: database.db,
      store,
      artifacts: { artifactForPath: () => undefined },
    } as unknown as Parameters<typeof sessionSnapshot>[0],
    id,
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-archive-"));
  database = openDatabase(join(dir, "codeden.db"));
  store = new EventStore(database.db);
  archivesDir = join(dir, "archives");
  archive = new SessionArchive(database.db, { archivesDir, batchSize: 2 });
});

afterEach(async () => {
  await archive.stop();
  database.close();
  await removeTree(dir);
});

describe("cold archives of old archived sessions (#640)", () => {
  it("compacts only old archived sessions and restores their transcript and search rows", async () => {
    store.append(eventsFor("old", "Hello archive world"));
    store.append(eventsFor("recent", "Recent transcript"));
    store.append(eventsFor("open", "Open transcript"));
    database.db.update(sessions).set({ archivedAt: OLD }).where(eq(sessions.id, "old")).run();
    database.db.update(sessions).set({ archivedAt: RECENT }).where(eq(sessions.id, "recent")).run();

    const oldEvents = count("events WHERE session_id = ?", "old");
    const recentEvents = count("events WHERE session_id = ?", "recent");
    const openEvents = count("events WHERE session_id = ?", "open");
    expect(oldEvents).toBeGreaterThan(0);
    expect(count("items WHERE session_id = ?", "old")).toBe(1);
    expect(count("item_search WHERE session_id = ?", "old")).toBe(1);

    const result = await archive.runOnce(NOW);
    expect(result).toEqual({ compacted: 1, items: 1, events: oldEvents });
    expect(count("events WHERE session_id = ?", "old")).toBe(0);
    expect(count("items WHERE session_id = ?", "old")).toBe(0);
    expect(count("item_search WHERE session_id = ?", "old")).toBe(0);
    // The session row, threads and turns stay; only the large transcript rows moved.
    expect(count("sessions WHERE id = ?", "old")).toBe(1);
    expect(count("threads WHERE session_id = ?", "old")).toBe(1);
    expect(count("turns WHERE session_id = ?", "old")).toBe(1);
    expect(archive.hasArchive("old")).toBe(true);
    expect(existsSync(archive.archiveFile("old"))).toBe(true);
    expect(snapshotOf("old").items).toHaveLength(0);

    // Recent archived and open sessions are untouched.
    expect(archive.hasArchive("recent")).toBe(false);
    expect(count("items WHERE session_id = ?", "recent")).toBe(1);
    expect(count("events WHERE session_id = ?", "recent")).toBe(recentEvents);
    expect(archive.hasArchive("open")).toBe(false);
    expect(count("items WHERE session_id = ?", "open")).toBe(1);
    expect(count("events WHERE session_id = ?", "open")).toBe(openEvents);

    // A second pass does nothing for the already compacted session.
    expect(await archive.runOnce(NOW)).toEqual({ compacted: 0, items: 0, events: 0 });

    expect(await archive.restore("old")).toBe(true);
    expect(archive.hasArchive("old")).toBe(false);
    expect(existsSync(archive.archiveFile("old"))).toBe(false);
    expect(count("items WHERE session_id = ?", "old")).toBe(1);
    expect(count("events WHERE session_id = ?", "old")).toBe(oldEvents);
    expect(count("item_search WHERE session_id = ?", "old")).toBe(1);
    const searchText = (
      database.db.$client
        .prepare("SELECT text FROM item_search WHERE session_id = ?")
        .get("old") as unknown as { text: string }
    ).text;
    expect(searchText).toContain("Hello archive world");
    expect(snapshotOf("old").items.map((record) => record.item)).toEqual([
      expect.objectContaining({ id: "i1", text: "Hello archive world" }),
    ]);

    // Restoring again is a no-op, and an unarchived session is not compacted again.
    expect(await archive.restore("old")).toBe(false);
    database.db.update(sessions).set({ archivedAt: null }).where(eq(sessions.id, "old")).run();
    expect(await archive.runOnce(NOW)).toEqual({ compacted: 0, items: 0, events: 0 });
    expect(count("items WHERE session_id = ?", "old")).toBe(1);
  });

  it("restores a compacted session when the snapshot route reads it", async () => {
    const userHome = join(dir, "user");
    mkdirSync(join(userHome, "work", "app"), { recursive: true });
    const token = "c".repeat(64);
    const exec: Exec = async (command) => ({
      code: null,
      stdout: "",
      stderr: "",
      notFound: true,
      timedOut: false,
      path: command,
    });
    let server: RunningServer | undefined;
    try {
      const srv = await startServer({
        port: 0,
        dataDir: join(dir, "server-data"),
        token,
        runner: false,
        secrets: "memory",
        checkSetupOnStart: false,
        exec,
        userHome,
        sessionArchive: { initialDelayMs: 60_000 },
      });
      server = srv;
      srv.store.append(eventsFor("s1", "Restored from the route"));
      srv.database.db.update(sessions).set({ archivedAt: OLD }).where(eq(sessions.id, "s1")).run();
      expect(await srv.services.sessionArchive.runOnce(NOW)).toMatchObject({ compacted: 1 });
      const dbCount = (sql: string): number =>
        (
          srv.database.db.$client.prepare(sql).get("s1") as unknown as {
            n: number;
          }
        ).n;
      expect(dbCount("SELECT count(*) AS n FROM items WHERE session_id = ?")).toBe(0);
      expect(srv.services.sessionArchive.hasArchive("s1")).toBe(true);

      const res = await fetch(`${srv.url}/api/sessions/s1/snapshot`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        items: Array<{ item: { text?: string } }>;
      };
      expect(body.items[0]?.item.text).toBe("Restored from the route");
      expect(srv.services.sessionArchive.hasArchive("s1")).toBe(false);
      expect(dbCount("SELECT count(*) AS n FROM item_search WHERE session_id = ?")).toBe(1);
    } finally {
      await server?.close();
    }
  });
});

describe("background work yields to requests (#640)", () => {
  it("waits while a request is active and caps the wait for a stuck request", async () => {
    const pace = new RequestPace({ quietMs: 15, pollMs: 2, maxWaitMs: 60 });
    const end = pace.begin();
    let resolved = false;
    const waiting = pace.waitForQuiet().then(() => {
      resolved = true;
    });
    await delay(25);
    expect(resolved).toBe(false);
    end();
    await waiting;
    expect(resolved).toBe(true);

    const endStuck = pace.begin();
    const started = Date.now();
    await pace.waitForQuiet();
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
    endStuck();
  });

  it("holds the search backfill while a request is active, then indexes everything", async () => {
    store.append(eventsFor("s1", "Alpha beta gamma"));
    store.append(eventsFor("s2", "Delta epsilon"));
    database.db.$client.exec("DELETE FROM item_search; DELETE FROM item_search_backfill;");
    const pace = new RequestPace({ quietMs: 5, pollMs: 2, maxWaitMs: 500 });
    const backfill = new SearchBackfill(database.db, { batchSize: 2, pace });
    const end = pace.begin();
    const running = backfill.run();
    await delay(40);
    expect(backfill.pending()).toBe(2);
    expect(count("item_search")).toBe(0);
    end();
    await running;
    expect(backfill.pending()).toBe(0);
    expect(count("item_search")).toBe(2);
  });
});

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

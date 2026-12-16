import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TranscriptSearchQuery } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findMigrationsDir, openDatabase } from "../src/db/client";
import { CANDIDATE_BUDGET, searchTranscripts } from "../src/services/search/search";
import { removeTree } from "./support/remove-tree";

const migrations = findMigrationsDir();
let dir: string;
let database: ReturnType<typeof openDatabase>;

function makeDatabase(): { dir: string; db: ReturnType<typeof openDatabase> } {
  const d = mkdtempSync(join(tmpdir(), "codeden-search-filters-"));
  return { dir: d, db: openDatabase(join(d, "test.db"), migrations) };
}

const TS = "2026-01-01T00:00:00.000Z";
const day = (n: number) => `2026-01-${String(n).padStart(2, "0")}T10:00:00.000Z`;

function addProject(db: ReturnType<typeof openDatabase>, id: string): void {
  db.client
    .prepare(
      "INSERT INTO projects (id, kind, name, slug, path, created_at, updated_at) VALUES (?, 'local', ?, ?, ?, ?, ?)",
    )
    .run(id, id, id, `/tmp/${id}`, TS, TS);
}

function addSession(
  db: ReturnType<typeof openDatabase>,
  id: string,
  projectId: string,
  archivedAt: string | null,
): void {
  db.client
    .prepare(
      `INSERT INTO sessions (id, project_id, role, started_by, purpose, work_key, scope, provider,
         autonomy, status, cwd, created_at, updated_at, archived_at)
       VALUES (?, ?, 'agent', '{}', 'purpose', ?, '{}', 'fake', 'auto', 'idle', '/tmp', ?, ?, ?)`,
    )
    .run(id, projectId, `wk-${id}`, TS, TS, archivedAt);
}

const positions = new Map<string, number>();
function addItem(
  db: ReturnType<typeof openDatabase>,
  sessionId: string,
  itemId: string,
  kind: string,
  text: string,
  createdAt: string,
  toolKind?: string,
): void {
  const position = (positions.get(sessionId) ?? 0) + 1;
  positions.set(sessionId, position);
  const insert = db.client.prepare(
    `INSERT INTO items (session_id, id, thread_id, turn_id, position, kind, status, data, created_at, updated_at)
     VALUES (?, ?, ?, 'u1', ?, ?, 'completed', ?, ?, ?)`,
  );
  const data = { id: itemId, kind, status: "completed", text, ...(toolKind ? { toolKind } : {}) };
  insert.run(
    sessionId,
    itemId,
    `t-${sessionId}`,
    position,
    kind,
    JSON.stringify(data),
    createdAt,
    createdAt,
  );
  const rowid = (db.client.prepare("SELECT last_insert_rowid() AS id").get() as { id: number }).id;
  db.client
    .prepare("INSERT INTO item_search (id, session_id, item_id, text) VALUES (?, ?, ?, ?)")
    .run(rowid, sessionId, itemId, text);
}

/** Two projects, three sessions (one archived), `gradlew` said in each (#107 filters). */
function seedGradlew(db: ReturnType<typeof openDatabase>): void {
  addProject(db, "p1");
  addProject(db, "p2");
  addSession(db, "s1", "p1", null);
  addSession(db, "s2", "p2", null);
  addSession(db, "s3", "p1", "2026-02-01T00:00:00.000Z");
  addItem(db, "s1", "m1", "user_message", "Please run the gradlew build", day(1));
  addItem(db, "s1", "c1", "tool_call", "gradlew test", day(2), "command");
  addItem(db, "s1", "a1", "assistant_message", "The gradlew build passed", day(3));
  addItem(db, "s2", "c2", "tool_call", "./gradlew assembleRelease", day(4), "command");
  addItem(db, "s3", "c3", "tool_call", "gradlew clean", day(5), "command");
}

const search = (overrides: Record<string, unknown> = {}) =>
  searchTranscripts(database.db, TranscriptSearchQuery.parse({ q: "gradlew", ...overrides }));

const ids = (hits: { itemId: string }[]) => hits.map((h) => h.itemId);

beforeEach(() => {
  positions.clear();
  const made = makeDatabase();
  dir = made.dir;
  database = made.db;
  seedGradlew(database);
});

afterEach(async () => {
  database.close();
  await removeTree(dir);
});

describe("transcript search item filters (#107)", () => {
  it("finds a command item across two projects, newest first", () => {
    const res = search();
    expect(ids(res.hits)).toEqual(["c3", "c2", "a1", "c1", "m1"]);
    expect(res.hits.map((h) => h.sessionId)).toContain("s2");
    expect(res.hits.map((h) => h.sessionId)).toContain("s1");
    expect(res.nextCursor).toBeNull();
  });

  it("filters by item kind and by tool kind", () => {
    expect(ids(search({ kinds: ["tool_call"] }).hits)).toEqual(["c3", "c2", "c1"]);
    expect(ids(search({ kinds: ["user_message"] }).hits)).toEqual(["m1"]);
    expect(ids(search({ kinds: ["user_message", "assistant_message"] }).hits)).toEqual([
      "a1",
      "m1",
    ]);
    expect(ids(search({ toolKinds: ["command"] }).hits)).toEqual(["c3", "c2", "c1"]);
    const none = search({ toolKinds: ["file_read"] });
    expect(none.hits).toEqual([]);
    expect(none.nextCursor).toBeNull();
  });

  it("leaves out archived sessions when asked", () => {
    expect(ids(search({ includeArchived: false }).hits)).toEqual(["c2", "a1", "c1", "m1"]);
    expect(ids(search({ kinds: ["tool_call"], includeArchived: false }).hits)).toEqual([
      "c2",
      "c1",
    ]);
  });

  it("filters by the date range, both ends included", () => {
    expect(
      ids(search({ from: "2026-01-02T12:00:00.000Z", to: "2026-01-04T23:59:59.000Z" }).hits),
    ).toEqual(["c2", "a1"]);
    // Exactly on the boundary counts.
    expect(ids(search({ from: day(3), to: day(3) }).hits)).toEqual(["a1"]);
    expect(ids(search({ to: day(1) }).hits)).toEqual(["m1"]);
  });

  it("composes filters with the cursor: disjoint pages in order", () => {
    const page1 = search({ kinds: ["tool_call"], limit: 2 });
    expect(ids(page1.hits)).toEqual(["c3", "c2"]);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = search({ kinds: ["tool_call"], limit: 2, cursor: page1.nextCursor });
    expect(ids(page2.hits)).toEqual(["c1"]);
    expect(page2.nextCursor).toBeNull();
    expect(new Set([...ids(page1.hits), ...ids(page2.hits)]).size).toBe(3);
  });
});

describe("bounded scan with item filters (#107)", () => {
  it("returns an honest empty page with a cursor when the budget stops before any match", async () => {
    const made = makeDatabase();
    positions.clear();
    try {
      const db = made.db;
      addProject(db, "p1");
      addSession(db, "s1", "p1", null);
      // The one matching item is the oldest; newer fillers that fail the kind filter
      // exhaust the scan budget first.
      addItem(db, "s1", "target", "tool_call", "gradlew test", day(1), "command");
      for (let i = 0; i < CANDIDATE_BUDGET + 5; i++) {
        addItem(db, "s1", `f${i}`, "user_message", `gradlew filler ${i}`, day(2));
      }
      const run = (overrides: Record<string, unknown>) =>
        searchTranscripts(
          db.db,
          TranscriptSearchQuery.parse({ q: "gradlew", kinds: ["tool_call"], ...overrides }),
        );
      const page1 = run({ limit: 20 });
      // Honest empty: no hits, but a cursor — older candidates were not looked at yet.
      expect(page1.hits).toEqual([]);
      expect(page1.nextCursor).not.toBeNull();
      const page2 = run({ limit: 20, cursor: page1.nextCursor });
      expect(ids(page2.hits)).toEqual(["target"]);
      expect(page2.nextCursor).toBeNull();
    } finally {
      made.db.close();
      await removeTree(made.dir);
    }
  }, 120_000);
});

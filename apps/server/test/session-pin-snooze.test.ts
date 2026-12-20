import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import { SessionRepo } from "../src/services/sessions/repo";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

describe("session pin/snooze projection (#266)", () => {
  const dirs: string[] = [];
  const dbs: Database[] = [];

  function open() {
    const dir = mkdtempSync(join(tmpdir(), "codeden-pin-"));
    dirs.push(dir);
    const opened = openDatabase(join(dir, "codeden.db"));
    dbs.push(opened);
    const store = new EventStore(opened.db);
    return { db: opened.db, store, repo: new SessionRepo(opened.db, store) };
  }

  afterEach(() => {
    for (const db of dbs.splice(0)) db.close();
    for (const dir of dirs.splice(0)) removeTree(dir);
  });

  it("persists pinned and snoozedUntil through session.updated and reads them back", () => {
    const first = open();
    const session = { ...sampleSession, status: "idle" as const };
    first.repo.create(session, {
      workspaceMode: "worktree",
      workspaceFallback: null,
      forced: null,
      queuedBehind: [],
    });

    const until = "2026-11-10T11:00:00.000Z";
    const updated = first.repo.update(session.id, (s) => ({
      ...s,
      pinned: true,
      snoozedUntil: until,
    }));
    expect(updated.pinned).toBe(true);
    expect(updated.snoozedUntil).toBe(until);

    // A fresh repo over the same database reads the projected row, as after a restart.
    const store2 = new EventStore(first.db);
    const repo2 = new SessionRepo(first.db, store2);
    const found = repo2.find(session.id);
    expect(found?.session.pinned).toBe(true);
    expect(found?.session.snoozedUntil).toBe(until);

    // Clearing the snooze persists as null.
    repo2.update(session.id, (s) => ({ ...s, pinned: false, snoozedUntil: null }));
    const cleared = repo2.find(session.id);
    expect(cleared?.session.pinned).toBe(false);
    expect(cleared?.session.snoozedUntil).toBeNull();
  });
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import { SessionRepo } from "../src/services/sessions/repo";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

let dir: string | undefined;
let database: Database | undefined;
afterEach(() => {
  database?.close();
  if (dir) removeTree(dir);
  database = undefined;
  dir = undefined;
});

const meta = {
  workspaceMode: "worktree" as const,
  workspaceFallback: null,
  forced: null,
  queuedBehind: [],
};

it("keeps large-context mode through storage and later updates, without a column of its own", () => {
  dir = mkdtempSync(join(tmpdir(), "codeden-large-context-"));
  database = openDatabase(join(dir, "codeden.db"));
  const repo = new SessionRepo(database.db, new EventStore(database.db));

  repo.create({ ...sampleSession, id: "big", largeContext: true }, meta);
  repo.create({ ...sampleSession, id: "small" }, meta);

  expect(repo.get("big").largeContext).toBe(true);
  expect(repo.get("small").largeContext).toBeUndefined();
  expect(repo.find("big")?.startMeta?.largeContext).toBe(true);

  repo.update("big", (s) => ({ ...s, title: "renamed" }));
  repo.setStartMeta("big", (m) => ({ ...(m ?? meta), turnFromUser: true }));
  expect(repo.get("big")).toMatchObject({ title: "renamed", largeContext: true });
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { githubIssues } from "../src/db/schema";
import { GithubStore } from "../src/services/github/store";
import { removeTree } from "./support/remove-tree";

let db: Database | undefined;
let dir = "";

afterEach(() => {
  db?.close();
  removeTree(dir);
});

it("lists completed issues, and never decodes a project's sessions to read an issue", () => {
  dir = mkdtempSync(join(tmpdir(), "codeden-issue-lookups-"));
  db = openDatabase(join(dir, "codeden.db"));
  const at = "2026-11-07T10:00:00.000Z";
  const issue = (number: number, state: "open" | "closed", stateReason: string | null) => ({
    projectId: "p",
    number,
    title: `Issue ${number}`,
    url: `https://github.com/o/r/issues/${number}`,
    state,
    stateReason,
    labels: [],
    syncedAt: at,
    createdAt: at,
    updatedAt: at,
  });
  db.db
    .insert(githubIssues)
    .values([
      issue(1, "closed", "completed"),
      issue(2, "closed", "not_planned"),
      issue(3, "open", null),
    ] as never)
    .run();
  const store = new GithubStore(db.db);
  const sessions = vi.spyOn(store, "projectSessions");
  expect([...store.completedIssues("p")]).toEqual([1]);
  expect(store.completedIssues("other").size).toBe(0);
  expect(store.issue("p", 1)?.number).toBe(1);
  expect(store.issues("p", "all")).toHaveLength(3);
  expect(sessions).not.toHaveBeenCalled();
});

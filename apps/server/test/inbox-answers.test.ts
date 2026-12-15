import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxItem } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import { resolveClosedDecisions } from "../src/services/github/triage-inbox";
import { InboxService } from "../src/services/inbox-service";
import { removeTree } from "./support/remove-tree";

describe("answering factory decisions (§11.1)", () => {
  let dir: string;
  let db: Database;
  let inbox: InboxService;
  const sent: Array<[string, string]> = [];
  const answerer = vi.fn(async (sessionId: string, text: string) => {
    sent.push([sessionId, text]);
    if (sessionId === "s-fail") throw new Error("runner offline");
  });

  const at = "2026-12-13T12:00:00.000Z";
  const decision = { question: "Which database?", recommendation: "SQLite", options: [] };
  const item = (id: string, over: Partial<InboxItem> = {}): InboxItem => ({
    id,
    kind: "message",
    status: "open",
    priority: "low",
    notify: "factory",
    title: "Factory decided: Which database?",
    body: null,
    projectId: "p1",
    sessionId: null,
    threadId: null,
    itemId: null,
    requestId: null,
    issue: null,
    pr: null,
    automationRunId: null,
    createdAt: at,
    updatedAt: at,
    resolvedAt: null,
    resolution: null,
    ...over,
  });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "codeden-inbox-answers-"));
    db = openDatabase(join(dir, "codeden.db"));
    sent.length = 0;
    answerer.mockClear();
    inbox = new InboxService(
      db.db,
      new EventStore(db.db),
      () => async () => {},
      () => answerer,
    );
  });

  afterEach(async () => {
    db.close();
    await removeTree(dir);
  });

  it("answers each decision in its own session, and resolves it with the answer", async () => {
    inbox.put(item("d1", { sessionId: "s1", decision }));
    inbox.put(item("d2", { sessionId: "s2", decision }));
    const res = await inbox.answerMany([
      { id: "d1", answer: "Yes" },
      { id: "d2", answer: "No" },
    ]);
    expect(res.results).toEqual([
      { id: "d1", ok: true },
      { id: "d2", ok: true },
    ]);
    expect(sent).toEqual([
      ["s1", "Yes"],
      ["s2", "No"],
    ]);
    expect(inbox.get("d1")).toMatchObject({
      status: "resolved",
      resolution: { by: "user", answer: "Yes" },
    });
  });

  it("resolves a decision with no session without sending anything", async () => {
    inbox.put(item("d1", { decision }));
    const res = await inbox.answerMany([{ id: "d1", answer: "Yes" }]);
    expect(res.results).toEqual([{ id: "d1", ok: true }]);
    expect(answerer).not.toHaveBeenCalled();
    expect(inbox.get("d1").status).toBe("resolved");
  });

  it("refuses items that are not factory decisions, sending and resolving nothing", async () => {
    inbox.put(item("plain"));
    const res = await inbox.answerMany([{ id: "plain", answer: "hi" }]);
    expect(res.results[0]).toMatchObject({ id: "plain", ok: false });
    expect(answerer).not.toHaveBeenCalled();
    expect(inbox.get("plain").status).toBe("open");
  });

  it("closes a note when its issue is done, and leaves the others", async () => {
    const issue = {
      number: 7,
      url: "https://github.com/acme/app/issues/7",
      title: "Add a counter",
    };
    inbox.put(item("done", { decision, issue }));
    inbox.put(item("still", { decision, issue: { ...issue, number: 8 } }));
    const settled = resolveClosedDecisions(inbox, [
      {
        projectId: "p1",
        number: 7,
        state: "closed",
        stateReason: "completed",
      },
    ]);
    expect(settled.map((i) => i.id)).toEqual(["done"]);
    expect(inbox.get("done").resolution).toEqual({
      by: "codeden",
      note: "Issue #7 was closed as completed",
    });
    expect(inbox.get("still").status).toBe("open");
  });

  it("keeps going when one answer fails, and leaves that one open", async () => {
    inbox.put(item("bad", { sessionId: "s-fail", decision }));
    inbox.put(item("good", { sessionId: "s1", decision }));
    const res = await inbox.answerMany([
      { id: "bad", answer: "x" },
      { id: "good", answer: "y" },
    ]);
    expect(res.results.map((r) => r.ok)).toEqual([false, true]);
    expect(res.results[0]?.error).toMatch(/runner offline/);
    expect(inbox.get("bad").status).toBe("open");
    expect(inbox.get("good").status).toBe("resolved");
  });
});

import type { InboxItem } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { FACTORY_QUESTIONS, groupFactoryQuestions, groupInbox } from "@/lib/inbox";

const at = (min: number) => new Date(Date.UTC(2026, 11, 13, 12, min)).toISOString();

const item = (over: Partial<InboxItem> & Pick<InboxItem, "id">): InboxItem => ({
  kind: "message",
  status: "open",
  priority: "low",
  notify: "factory",
  title: `Factory decided: ${over.id}`,
  body: null,
  projectId: "p1",
  sessionId: "s1",
  threadId: null,
  itemId: null,
  requestId: null,
  issue: null,
  pr: null,
  automationRunId: null,
  createdAt: at(0),
  updatedAt: at(0),
  resolvedAt: null,
  resolution: null,
  ...over,
});

const decision = (question: string, recommendation: string, options: string[] = []) => ({
  question,
  recommendation,
  options,
});

describe("groupFactoryQuestions (§11.1)", () => {
  it("merges repeats from several projects by question", () => {
    const groups = groupFactoryQuestions([
      item({
        id: "a",
        projectId: "p1",
        createdAt: at(1),
        decision: decision("Which database?", "SQLite", ["SQLite", "Postgres"]),
      }),
      item({
        id: "b",
        projectId: "p2",
        createdAt: at(2),
        decision: decision("which  DATABASE", "SQLite", ["SQLite", "MySQL"]),
      }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.items.map((i) => i.id)).toEqual(["b", "a"]);
    // Newest first, deduplicated, at most three.
    expect(groups[0]?.options).toEqual(["SQLite", "MySQL", "Postgres"]);
    expect(groups[0]?.question).toBe("which  DATABASE");
  });

  it("keeps flagged repeats waiting and collapses the ones that need nothing", () => {
    const groups = groupFactoryQuestions([
      item({ id: "flagged", priority: "high", notify: "needs_you", decision: decision("Q?", "A") }),
      item({ id: "note", decision: decision("Q", "A") }),
      item({ id: "other", decision: decision("Another?", "B") }),
    ]);
    expect(groups.map((g) => g.key)).toEqual(["q", "another"]);
    expect(groups[0]?.waiting.map((i) => i.id)).toEqual(["flagged"]);
    expect(groups[0]?.decided.map((i) => i.id)).toEqual(["note"]);
    expect(groups[1]?.waiting).toEqual([]);
  });

  it("lists decisions as their own group in the asks view, not under messages", () => {
    const asked = item({ id: "d", decision: decision("Which database?", "SQLite") });
    const plain = item({ id: "m", title: "Just a message" });
    const all = groupInbox([asked, plain]);
    expect(all[0]?.id).toBe(FACTORY_QUESTIONS);
    expect(all[0]?.items.map((i) => i.id)).toEqual(["d"]);
    expect(all.find((g) => g.id === "message")?.items.map((i) => i.id)).toEqual(["m"]);
    expect(groupInbox([asked, plain], "asks").map((g) => g.id)).toEqual([FACTORY_QUESTIONS]);
    expect(groupInbox([asked, plain], "reviews").map((g) => g.id)).toEqual(["message"]);
  });

  it("leaves other messages and closed decisions out", () => {
    expect(
      groupFactoryQuestions([
        item({ id: "plain" }),
        item({ id: "closed", status: "resolved", decision: decision("Q?", "A") }),
      ]),
    ).toEqual([]);
  });
});

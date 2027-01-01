import { describe, expect, it } from "vitest";
import { queueOrder } from "../src/services/factory/policy";

describe("factory queue tie-break", () => {
  it("breaks a tie in source, score and age by issue number, then id, whatever the input order", () => {
    const createdAt = new Date(Date.UTC(2026, 10, 11, 14, 0)).toISOString();
    const issue = (number: number) => ({ number, url: `https://github.com/o/r/issues/${number}` });
    const tied = [
      { id: "a", source: "issue", score: null, createdAt, dueAt: null, issue: issue(9) },
      { id: "d", source: "issue", score: null, createdAt, dueAt: null, issue: null },
      { id: "c", source: "issue", score: null, createdAt, dueAt: null, issue: issue(7) },
      { id: "b", source: "issue", score: null, createdAt, dueAt: null, issue: null },
    ] as const;
    const expected = ["c", "a", "b", "d"];
    const reversed = [...tied].reverse();
    expect([...tied].sort((a, b) => queueOrder(a, b)).map((i) => i.id)).toEqual(expected);
    expect([...reversed].sort((a, b) => queueOrder(a, b)).map((i) => i.id)).toEqual(expected);
  });
});

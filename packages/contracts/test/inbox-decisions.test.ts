import { describe, expect, it } from "vitest";
import {
  AnswerInboxRequest,
  AnswerInboxResponse,
  FactoryDecisionRequest,
  InboxDecision,
  InboxItem,
  isFactoryDecision,
  normalizeInboxQuestion,
} from "../src";
import { sampleInboxItem } from "./fixtures";

describe("factory decision inbox items", () => {
  it("carries a structured decision, and none on other items", () => {
    const decision = InboxDecision.parse({
      question: "Which database?",
      recommendation: "SQLite",
      options: ["SQLite", "Postgres"],
    });
    const item = InboxItem.parse({ ...sampleInboxItem, kind: "message", decision });
    expect(item.decision).toEqual(decision);
    expect(isFactoryDecision(item)).toBe(true);
    // The field is absent on items raised before it existed, and on every other kind.
    expect(InboxItem.parse(sampleInboxItem).decision).toBeUndefined();
    expect(isFactoryDecision({ kind: "question", decision })).toBe(false);
  });

  it("merges questions by case, spacing and trailing punctuation", () => {
    const key = normalizeInboxQuestion("Should we ship?");
    expect(normalizeInboxQuestion("  should   WE ship ")).toBe(key);
    expect(normalizeInboxQuestion("Should we ship")).toBe(key);
    expect(normalizeInboxQuestion("Should we ship now?")).not.toBe(key);
  });

  it("asks for at most three short options", () => {
    const req = FactoryDecisionRequest.parse({
      question: "q",
      decision: "d",
      reasoning: "r",
    });
    expect(req.options).toEqual([]);
    expect(
      FactoryDecisionRequest.parse({
        question: "q",
        decision: "d",
        reasoning: "r",
        options: ["a", "b", "c"],
      }).options,
    ).toHaveLength(3);
    expect(() =>
      FactoryDecisionRequest.parse({
        question: "q",
        decision: "d",
        reasoning: "r",
        options: ["a", "b", "c", "d"],
      }),
    ).toThrow();
  });

  it("round-trips answers to several decisions", () => {
    const req = AnswerInboxRequest.parse({
      answers: [
        { id: "x1", answer: "Ship it" },
        { id: "x2", answer: "Wait" },
      ],
    });
    expect(req.answers.map((a) => a.answer)).toEqual(["Ship it", "Wait"]);
    const res = AnswerInboxResponse.parse({
      results: [
        { id: "x1", ok: true },
        { id: "x2", ok: false, error: "Not a factory decision" },
      ],
    });
    expect(res.results[1]?.error).toBe("Not a factory decision");
  });
});

import { describe, expect, it } from "vitest";
import {
  Decision,
  ListDecisionsResponse,
  normalizeDecisionTopic,
  RecordDecisionRequest,
  RecordDecisionResponse,
} from "../src/decisions";

describe("normalizeDecisionTopic", () => {
  it("folds case, space and trailing punctuation", () => {
    expect(normalizeDecisionTopic("  Package   Manager!! ")).toBe("package manager");
    expect(normalizeDecisionTopic("Use PNPM")).toBe("use pnpm");
  });
});

describe("Decision contracts", () => {
  it("round-trips a decision record", () => {
    const decision = Decision.parse({
      id: "dec_1",
      scope: { kind: "project", projectId: "p1" },
      topic: "Package manager",
      topicKey: "package manager",
      body: "Use pnpm only.",
      createdBy: "owner",
      createdAt: "2026-12-16T10:00:00.000Z",
      supersedesId: null,
      status: "active",
    });
    expect(Decision.parse(JSON.parse(JSON.stringify(decision)))).toEqual(decision);
  });

  it("round-trips record request and response", () => {
    const req = RecordDecisionRequest.parse({
      scope: { kind: "global" },
      topic: " Package manager ",
      body: " Use pnpm. ",
    });
    expect(req.topic).toBe("Package manager");
    const res = RecordDecisionResponse.parse({
      decision: {
        id: "dec_2",
        scope: { kind: "global" },
        topic: "Package manager",
        topicKey: "package manager",
        body: "Use pnpm.",
        createdBy: "owner",
        createdAt: "2026-12-16T10:00:00.000Z",
        supersedesId: "dec_1",
        status: "active",
      },
      superseded: {
        id: "dec_1",
        scope: { kind: "global" },
        topic: "Package manager",
        topicKey: "package manager",
        body: "Use npm.",
        createdBy: "owner",
        createdAt: "2026-12-15T10:00:00.000Z",
        supersedesId: null,
        status: "superseded",
      },
    });
    expect(RecordDecisionResponse.parse(JSON.parse(JSON.stringify(res)))).toEqual(res);
  });

  it("round-trips a list response with history", () => {
    const res = ListDecisionsResponse.parse({
      groups: [
        {
          scope: { kind: "global" },
          projectName: null,
          topics: [
            {
              active: {
                id: "dec_2",
                scope: { kind: "global" },
                topic: "Package manager",
                topicKey: "package manager",
                body: "Use pnpm.",
                createdBy: "owner",
                createdAt: "2026-12-16T10:00:00.000Z",
                supersedesId: "dec_1",
                status: "active",
              },
              history: [
                {
                  id: "dec_1",
                  scope: { kind: "global" },
                  topic: "Package manager",
                  topicKey: "package manager",
                  body: "Use npm.",
                  createdBy: "owner",
                  createdAt: "2026-12-15T10:00:00.000Z",
                  supersedesId: null,
                  status: "superseded",
                },
              ],
            },
          ],
        },
      ],
    });
    expect(ListDecisionsResponse.parse(JSON.parse(JSON.stringify(res)))).toEqual(res);
  });
});

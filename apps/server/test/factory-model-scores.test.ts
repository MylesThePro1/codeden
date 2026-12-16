import type { FactoryItem } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { modelScores } from "../src/services/factory/scorecard";

/**
 * The Control page's model scores (#35): accepted, sent back and failed per provider and
 * model across projects, builder and reviewer separate, from the same finished items the
 * per-project scorecard counts. Scripted items only; no storage or second pipeline.
 */

const NOW = new Date("2026-12-14T12:00:00.000Z");
const DAY = 86_400_000;
const at = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * DAY).toISOString();

let seq = 0;
/** A finished item, as the scorecard reads it; only the fields it counts on are set. */
function item(patch: Partial<FactoryItem>): FactoryItem {
  seq++;
  return {
    id: `i${seq}`,
    projectId: "p1",
    source: "issue",
    stage: "merged",
    mergedAt: at(1),
    finishedAt: null,
    attempts: 0,
    builderProvider: "codex",
    builderSessionId: "b-codex",
    reviewerProvider: "claude",
    reviewerSessionId: "r-opus",
    nudges: {},
    failureKind: null,
    reason: null,
    ...patch,
  } as unknown as FactoryItem;
}

const models = new Map<string, string | null>([
  ["b-codex", "gpt-5.5"],
  ["r-opus", "claude-opus-4-5"],
  ["b-sonnet", "claude-sonnet-4-5"],
]);

/** p1 (codex built, claude reviewed) and p2 (same codex builder, codex reviewed). */
const scripted = [
  // Accepted in p1: merged with no revise round.
  item({ attempts: 0 }),
  // Sent back in p1: merged after two revise rounds.
  item({ attempts: 2, mergedAt: at(2) }),
  // Sent back in p1: merged cleanly, then reverted.
  item({ attempts: 0, mergedAt: at(3), nudges: { reverted_at: at(0) } }),
  // Failed in p1, after a revise round: counts as failed, not also as sent back.
  item({
    stage: "failed",
    mergedAt: null,
    finishedAt: at(1),
    attempts: 1,
    reason: "Review rounds exhausted",
  }),
  // Infrastructure failure: not a result for either model.
  item({ stage: "failed", mergedAt: null, finishedAt: at(1), failureKind: "infrastructure" }),
  // Outside a 30-day window.
  item({ mergedAt: at(40) }),
  // The factory's own revert: never counts.
  item({ source: "revert" }),
  // p2: the same builder model accepted again; codex reviews its own work here.
  item({
    projectId: "p2",
    builderSessionId: "b-codex-2",
    reviewerProvider: "codex",
    reviewerSessionId: "b-codex",
  }),
  // p2: a different builder that failed, and work with no agent review.
  item({
    projectId: "p2",
    builderProvider: "claude",
    builderSessionId: "b-sonnet",
    reviewerProvider: null,
    reviewerSessionId: null,
    stage: "failed",
    mergedAt: null,
    finishedAt: at(2),
    reason: "Checks kept failing",
  }),
];

const withP2Builder = new Map(models).set("b-codex-2", "gpt-5.5");

describe("model scores across projects (#35)", () => {
  it("aggregates accepted, sent back and failed per provider and model, builder and reviewer separate", () => {
    const scores = modelScores(scripted, withP2Builder, NOW, 30);
    expect(scores).toMatchObject({ days: 30, finished: 6 });
    expect(scores.since).toBe(at(30));
    expect(scores.builders).toEqual([
      {
        agent: { provider: "codex", model: "gpt-5.5" },
        finished: 5,
        accepted: 2,
        sentBack: 2,
        failed: 1,
        reviseRounds: 3,
        projectIds: ["p1", "p2"],
      },
      {
        agent: { provider: "claude", model: "claude-sonnet-4-5" },
        finished: 1,
        accepted: 0,
        sentBack: 0,
        failed: 1,
        reviseRounds: 0,
        projectIds: ["p2"],
      },
    ]);
    // The reviewer list is the same items counted for their reviewers, never merged into
    // the builder rows: codex as reviewer has only the p2 acceptance.
    expect(scores.reviewers).toEqual([
      {
        agent: { provider: "claude", model: "claude-opus-4-5" },
        finished: 4,
        accepted: 1,
        sentBack: 2,
        failed: 1,
        reviseRounds: 3,
        projectIds: ["p1"],
      },
      {
        agent: { provider: "codex", model: "gpt-5.5" },
        finished: 1,
        accepted: 1,
        sentBack: 0,
        failed: 0,
        reviseRounds: 0,
        projectIds: ["p2"],
      },
      {
        agent: null,
        finished: 1,
        accepted: 0,
        sentBack: 0,
        failed: 1,
        reviseRounds: 0,
        projectIds: ["p2"],
      },
    ]);
    // The three outcomes partition the finished work in every row.
    for (const row of [...scores.builders, ...scores.reviewers]) {
      expect(row.accepted + row.sentBack + row.failed).toBe(row.finished);
    }
  });

  it("counts only work that finished inside the window", () => {
    const tenDaysAgo = [item({ mergedAt: at(10) }), item({ mergedAt: at(1) })];
    expect(modelScores(tenDaysAgo, models, NOW, 7).builders).toMatchObject([
      { finished: 1, accepted: 1 },
    ]);
    expect(modelScores(tenDaysAgo, models, NOW, 30).builders).toMatchObject([
      { finished: 2, accepted: 2 },
    ]);
    expect(modelScores(tenDaysAgo, models, NOW, 30).days).toBe(30);
    expect(modelScores(tenDaysAgo, models, NOW, 7).since).toBe(at(7));
  });

  it("reads a session with no reported model as the provider's default model", () => {
    const scores = modelScores([item({ builderSessionId: "unknown" })], models, NOW, 30);
    expect(scores.builders[0]?.agent).toEqual({ provider: "codex", model: null });
  });

  it("carries a currently chosen model with no finished work as a no-data row, not as zero-failure work", () => {
    const scores = modelScores([], models, NOW, 30, {
      builders: [{ agent: { provider: "opencode", model: "glm-5" }, projectId: "p3" }],
      reviewers: [{ agent: { provider: "opencode", model: "glm-5" }, projectId: "p3" }],
    });
    expect(scores.finished).toBe(0);
    expect(scores.builders).toEqual([
      {
        agent: { provider: "opencode", model: "glm-5" },
        finished: 0,
        accepted: 0,
        sentBack: 0,
        failed: 0,
        reviseRounds: 0,
        projectIds: ["p3"],
      },
    ]);
    expect(scores.reviewers).toMatchObject([{ finished: 0, projectIds: ["p3"] }]);
  });

  it("is empty (no rows at all) when nothing finished and nothing is chosen", () => {
    expect(modelScores([], models, NOW, 7)).toEqual({
      days: 7,
      since: at(7),
      finished: 0,
      builders: [],
      reviewers: [],
    });
  });
});

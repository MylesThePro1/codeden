import { type FactoryItem, FactoryTuning } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { buildModelScores, modelScores } from "../src/services/factory/scorecard";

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

  // An alias (`opus`) and the full id it runs (`claude-opus-4-5`) are one model. The resolver
  // canonicalizes both the model a session reported and the model settings choose, in either
  // direction, so they never split into a data row and a no-data row.
  const resolveClaude = (provider: string, model: string | null) =>
    provider === "claude" && (model === "opus" || model === "claude-opus-4-5")
      ? "claude-opus-4-5"
      : model;
  const claudeItem = (sessionModel: string, patch: Partial<FactoryItem> = {}) =>
    item({
      builderProvider: "claude",
      builderSessionId: `s-${sessionModel}`,
      reviewerProvider: null,
      reviewerSessionId: null,
      ...patch,
      // the session's reported model, via the models map below
    });

  it("treats alias and full id as one model in both directions (review #110)", () => {
    const sessionModels = new Map([
      ["s-opus", "opus"],
      ["s-claude-opus-4-5", "claude-opus-4-5"],
    ]);
    // Session reports the alias, settings choose the full id.
    expect(
      modelScores(
        [claudeItem("opus")],
        sessionModels,
        NOW,
        30,
        {
          builders: [{ agent: { provider: "claude", model: "claude-opus-4-5" }, projectId: "p9" }],
          reviewers: [],
        },
        resolveClaude,
      ).builders,
    ).toEqual([
      {
        agent: { provider: "claude", model: "claude-opus-4-5" },
        finished: 1,
        accepted: 1,
        sentBack: 0,
        failed: 0,
        reviseRounds: 0,
        projectIds: ["p1", "p9"],
      },
    ]);
    // Session reports the full id, settings choose the alias.
    expect(
      modelScores(
        [claudeItem("claude-opus-4-5")],
        sessionModels,
        NOW,
        30,
        {
          builders: [{ agent: { provider: "claude", model: "opus" }, projectId: "p9" }],
          reviewers: [],
        },
        resolveClaude,
      ).builders,
    ).toMatchObject([
      {
        agent: { provider: "claude", model: "claude-opus-4-5" },
        finished: 1,
        projectIds: ["p1", "p9"],
      },
    ]);
    // Two sessions reporting the two spellings are one row, not two.
    const both = modelScores(
      [claudeItem("opus"), claudeItem("claude-opus-4-5")],
      sessionModels,
      NOW,
      30,
      { builders: [], reviewers: [] },
      resolveClaude,
    );
    expect(both.builders).toMatchObject([
      { agent: { provider: "claude", model: "claude-opus-4-5" }, finished: 2, accepted: 2 },
    ]);
  });
});

/** A fake `buildModelScores` context; `projects.list` mirrors the real one's archived filter. */
function buildCtx(opts: {
  projects: Array<{ id: string; archivedAt: string | null }>;
  items?: Record<string, FactoryItem[]>;
  tunings?: Record<string, ReturnType<typeof FactoryTuning.parse>>;
  sessionModels?: ReadonlyMap<string, string | null>;
  catalog?: Record<string, Array<{ id: string; resolvedId?: string; label: string }>>;
}) {
  const sessionModels = opts.sessionModels ?? new Map<string, string | null>();
  return {
    projects: {
      list: (o: { includeArchived?: boolean } = {}) =>
        opts.projects.filter((p) => o.includeArchived || p.archivedAt === null),
    },
    now: () => NOW,
    store: {
      items: (id: string) => opts.items?.[id] ?? [],
      loop: (id: string) => (opts.tunings?.[id] ? { tuning: opts.tunings[id] } : undefined),
    },
    repo: {
      modelsOf: (ids: Iterable<string>) =>
        new Map(
          [...ids]
            .filter((id) => sessionModels.has(id))
            .map((id) => [id, sessionModels.get(id) ?? null]),
        ),
    },
    sessions: { models: (provider: string) => opts.catalog?.[provider] ?? [] },
  } as unknown as Parameters<typeof buildModelScores>[0];
}

const CLAUDE_CATALOG = {
  claude: [{ id: "opus", resolvedId: "claude-opus-4-5", label: "Opus" }],
};

describe("buildModelScores (#110 review)", () => {
  it("groups across projects and orders by finished, then accepted, then key", () => {
    const accepted = (patch: Partial<FactoryItem>) =>
      item({ reviewerProvider: null, reviewerSessionId: null, ...patch });
    const ctx = buildCtx({
      projects: [
        { id: "p1", archivedAt: null },
        { id: "p2", archivedAt: null },
      ],
      items: {
        p1: [
          accepted({ builderSessionId: "bc1" }),
          accepted({ builderSessionId: "bc1" }),
          accepted({
            builderProvider: "claude",
            builderSessionId: "bo1",
          }),
        ],
        p2: [
          accepted({ projectId: "p2", builderSessionId: "bc2" }),
          accepted({
            projectId: "p2",
            builderProvider: "opencode",
            builderSessionId: "bg1",
          }),
        ],
      },
      sessionModels: new Map([
        ["bc1", "gpt-5.5"],
        ["bc2", "gpt-5.5"],
        ["bo1", "claude-opus-4-5"],
        ["bg1", "glm-5"],
      ]),
      catalog: CLAUDE_CATALOG,
    });
    const scores = buildModelScores(ctx, 30);
    expect(scores.finished).toBe(5);
    // codex: most finished. claude and opencode tie on finished and accepted, so the stable
    // key order decides (claude-opus-4-5 before glm-5).
    expect(scores.builders.map((r) => [r.agent?.provider, r.finished, r.accepted])).toEqual([
      ["codex", 3, 3],
      ["claude", 1, 1],
      ["opencode", 1, 1],
    ]);
    expect(scores.builders[0]?.projectIds).toEqual(["p1", "p2"]);
  });

  it("reads as no data when there are no projects, and seeds an idle choice as finished 0", () => {
    expect(buildModelScores(buildCtx({ projects: [] }), 7)).toEqual({
      days: 7,
      since: at(7),
      finished: 0,
      builders: [],
      reviewers: [],
    });
    const idle = buildModelScores(
      buildCtx({
        projects: [{ id: "p3", archivedAt: null }],
        tunings: {
          p3: FactoryTuning.parse({ builderProvider: "claude", builderModel: "opus" }),
        },
        catalog: CLAUDE_CATALOG,
      }),
      30,
    );
    expect(idle.builders).toEqual([
      {
        agent: { provider: "claude", model: "claude-opus-4-5" },
        finished: 0,
        accepted: 0,
        sentBack: 0,
        failed: 0,
        reviseRounds: 0,
        projectIds: ["p3"],
      },
    ]);
  });

  it("merges alias choices and alias-reporting sessions into one row through the catalog", () => {
    const ctx = buildCtx({
      projects: [
        { id: "p3", archivedAt: null },
        { id: "p4", archivedAt: null },
        { id: "p5", archivedAt: null },
      ],
      items: {
        p4: [
          item({
            projectId: "p4",
            builderProvider: "claude",
            builderSessionId: "alias-session",
            reviewerProvider: null,
            reviewerSessionId: null,
          }),
        ],
      },
      tunings: {
        p3: FactoryTuning.parse({ builderProvider: "claude", builderModel: "opus" }),
        p5: FactoryTuning.parse({
          builderProvider: "claude",
          builderModel: "claude-opus-4-5",
        }),
      },
      sessionModels: new Map([["alias-session", "opus"]]),
      catalog: CLAUDE_CATALOG,
    });
    expect(buildModelScores(ctx, 30).builders).toEqual([
      {
        agent: { provider: "claude", model: "claude-opus-4-5" },
        finished: 1,
        accepted: 1,
        sentBack: 0,
        failed: 0,
        reviseRounds: 0,
        projectIds: ["p3", "p4", "p5"],
      },
    ]);
  });

  it("excludes archived projects' items and choices, so no raw archived id reaches the Control page", () => {
    const ctx = buildCtx({
      projects: [
        { id: "p1", archivedAt: null },
        { id: "p-archived", archivedAt: at(1) },
      ],
      items: {
        p1: [item({ reviewerProvider: null, reviewerSessionId: null })],
        "p-archived": [
          item({
            projectId: "p-archived",
            builderSessionId: "bc1",
            reviewerProvider: null,
            reviewerSessionId: null,
          }),
          item({
            projectId: "p-archived",
            builderProvider: "opencode",
            builderSessionId: "bg1",
            reviewerProvider: null,
            reviewerSessionId: null,
          }),
        ],
      },
      tunings: {
        "p-archived": FactoryTuning.parse({
          builderProvider: "opencode",
          builderModel: "glm-5",
        }),
      },
      sessionModels: new Map([
        ["b-codex", "gpt-5.5"],
        ["bc1", "gpt-5.5"],
        ["bg1", "glm-5"],
      ]),
    });
    const scores = buildModelScores(ctx, 30);
    expect(scores.finished).toBe(1);
    expect(scores.builders).toMatchObject([
      { agent: { provider: "codex", model: "gpt-5.5" }, finished: 1, projectIds: ["p1"] },
    ]);
    expect(scores.builders.flatMap((r) => r.projectIds)).not.toContain("p-archived");
  });
});

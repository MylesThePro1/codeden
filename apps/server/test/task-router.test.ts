import { describe, expect, it } from "vitest";
import { resolveTaskRoute, taskKindForWorkType } from "../src/services/providers/task-router";

const baseSettings = {
  enabled: true,
  source: "measured" as const,
  rules: [] as { task: string; model?: string; maxInputTokens?: number }[],
};

const claude = {
  provider: "claude",
  model: "claude-sonnet",
  mayTrain: false,
  benched: false,
  limited: false,
  supportsReadOnly: true,
};
const codex = {
  provider: "codex",
  model: "gpt-codex",
  mayTrain: false,
  benched: false,
  limited: false,
  supportsReadOnly: true,
};
const candidates = [claude, codex];

describe("task router (#567/#575)", () => {
  it("maps factory work types to task kinds", () => {
    expect(taskKindForWorkType("docs")).toBe("docs");
    expect(taskKindForWorkType("bug")).toBe("bug");
    expect(taskKindForWorkType("feature")).toBe("feature");
    expect(taskKindForWorkType(null)).toBe("feature");
  });

  it("routes by explicit rules first (docs vs bug)", () => {
    const settings = {
      ...baseSettings,
      source: "rules" as const,
      rules: [
        { task: "docs", model: "claude/claude-sonnet" },
        { task: "bug", model: "codex/gpt-codex" },
      ],
    };
    const docs = resolveTaskRoute({
      task: "docs",
      settings,
      candidates,
      outcomes: [],
      roleDefault: null,
      blocksTraining: false,
      requireReadOnly: false,
    });
    const bug = resolveTaskRoute({
      task: "bug",
      settings,
      candidates,
      outcomes: [],
      roleDefault: null,
      blocksTraining: false,
      requireReadOnly: false,
    });
    expect(docs).toMatchObject({ provider: "claude", model: "claude-sonnet", source: "rule" });
    expect(bug).toMatchObject({ provider: "codex", model: "gpt-codex", source: "rule" });
  });

  it("falls back to role default when no rules and no measured data", () => {
    const res = resolveTaskRoute({
      task: "docs",
      settings: baseSettings,
      candidates,
      outcomes: [],
      roleDefault: { provider: "codex", model: "gpt-codex" },
      blocksTraining: false,
      requireReadOnly: false,
    });
    expect(res).toMatchObject({ provider: "codex", model: "gpt-codex", source: "default" });
  });

  it("returns null when nothing matches and no default is eligible", () => {
    const res = resolveTaskRoute({
      task: "docs",
      settings: baseSettings,
      candidates: [],
      outcomes: [],
      roleDefault: null,
      blocksTraining: false,
      requireReadOnly: false,
    });
    expect(res).toBeNull();
  });

  it("filters may-train models for projects that block training", () => {
    const res = resolveTaskRoute({
      task: "bug",
      settings: {
        ...baseSettings,
        source: "rules" as const,
        rules: [
          { task: "bug", model: "claude/claude-sonnet" },
          { task: "bug", model: "codex/gpt-codex" },
        ],
      },
      candidates: [{ ...claude, mayTrain: true }, codex],
      outcomes: [],
      roleDefault: null,
      blocksTraining: true,
      requireReadOnly: false,
    });
    expect(res).toMatchObject({ provider: "codex", model: "gpt-codex" });
  });

  it("filters benched and limited models", () => {
    const res = resolveTaskRoute({
      task: "bug",
      settings: {
        ...baseSettings,
        source: "rules" as const,
        rules: [
          { task: "bug", model: "claude/claude-sonnet" },
          { task: "bug", model: "codex/gpt-codex" },
        ],
      },
      candidates: [
        { ...claude, benched: true },
        { ...codex, limited: true },
      ],
      outcomes: [],
      roleDefault: { provider: "codex", model: "gpt-codex" },
      blocksTraining: false,
      requireReadOnly: false,
    });
    // Both rule targets filtered; falls back to role default but it's limited too -> null (no eligible)
    // role default points to codex/gpt-codex which is limited, so router should not return it as eligible.
    expect(res).toBeNull();
  });

  it("filters out providers that cannot enforce read-only for reviewer role", () => {
    const res = resolveTaskRoute({
      task: "review",
      settings: {
        ...baseSettings,
        source: "rules" as const,
        rules: [{ task: "review", model: "claude/claude-sonnet" }],
      },
      candidates: [{ ...claude, supportsReadOnly: false }, codex],
      outcomes: [],
      roleDefault: { provider: "codex", model: "gpt-codex" },
      blocksTraining: false,
      requireReadOnly: true,
    });
    expect(res).toMatchObject({ provider: "codex", model: "gpt-codex", source: "default" });
  });

  it("uses measured outcomes when source is measured and ranks small samples last", () => {
    const outcomes = [
      {
        provider: "claude",
        model: "claude-sonnet",
        finished: 2,
        merged: 2,
        failed: 0,
        firstPass: 2,
        reverted: 0,
      }, // small sample
      {
        provider: "codex",
        model: "gpt-codex",
        finished: 10,
        merged: 9,
        failed: 1,
        firstPass: 8,
        reverted: 0,
      },
    ];
    const res = resolveTaskRoute({
      task: "feature",
      settings: baseSettings,
      candidates,
      outcomes,
      roleDefault: null,
      blocksTraining: false,
      requireReadOnly: false,
    });
    expect(res).toMatchObject({ provider: "codex", model: "gpt-codex", source: "measured" });
    expect(res?.reason).toContain("accepted");
  });

  it("ignores measured outcomes when source is rules", () => {
    const outcomes = [
      {
        provider: "codex",
        model: "gpt-codex",
        finished: 10,
        merged: 10,
        failed: 0,
        firstPass: 10,
        reverted: 0,
      },
    ];
    const res = resolveTaskRoute({
      task: "feature",
      settings: { ...baseSettings, source: "rules" as const },
      candidates,
      outcomes,
      roleDefault: { provider: "claude", model: "claude-sonnet" },
      blocksTraining: false,
      requireReadOnly: false,
    });
    expect(res).toMatchObject({ provider: "claude", model: "claude-sonnet", source: "default" });
  });
});

import { resolveMeasuredAgent } from "../src/services/factory/agent-choice";

function fakeCtx(opts: {
  rules: { task: string; model?: string }[];
  source?: "rules" | "measured";
}) {
  const settings = {
    providers: {
      taskRouting: { enabled: true, source: opts.source ?? "measured", rules: opts.rules },
      agent: { provider: "auto", model: null },
    },
  };
  const providers = [
    {
      id: "claude",
      displayName: "Claude",
      capabilities: { readOnly: true },
      models: [
        { id: "claude-sonnet", label: "Sonnet" },
        { id: "claude-haiku", label: "Haiku" },
      ],
    },
    {
      id: "codex",
      displayName: "Codex",
      capabilities: { readOnly: true },
      models: [{ id: "gpt-codex", label: "Codex" }],
    },
  ];
  return {
    settings: { get: () => settings },
    store: { items: () => [] },
    repo: { modelsOf: () => new Map() },
    now: () => new Date("2026-01-01T00:00:00Z"),
    sessions: {
      registered: () => providers.map((p) => p.id),
      provider: (id: string) => providers.find((p) => p.id === id),
      models: (id: string) => providers.find((p) => p.id === id)?.models ?? [],
      modelUnavailable: () => null,
      displayName: (id: string) => id,
    },
  } as unknown as Parameters<typeof resolveMeasuredAgent>[0];
}

const project = {
  id: "p1",
  defaultProvider: null,
  blockTrainingModels: true,
} as unknown as Parameters<typeof resolveMeasuredAgent>[1];

describe("factory measured builder selection (#575)", () => {
  it("routes a docs item to a different model than a bug item when rules require it", () => {
    const ctx = fakeCtx({
      rules: [
        { task: "docs", model: "claude/claude-haiku" },
        { task: "bug", model: "codex/gpt-codex" },
      ],
    });
    const docs = resolveMeasuredAgent(ctx, project, { type: "docs" }, "builder");
    const bug = resolveMeasuredAgent(ctx, project, { type: "bug" }, "builder");
    expect(docs).toMatchObject({ provider: "claude", model: "claude-haiku" });
    expect(bug).toMatchObject({ provider: "codex", model: "gpt-codex" });
    expect(docs?.routeReason).toContain("Auto (measured)");
  });

  it("falls back to role default (null) when no rules and no measured data", () => {
    const ctx = fakeCtx({ rules: [] });
    expect(resolveMeasuredAgent(ctx, project, { type: "docs" }, "builder")).toBeNull();
    expect(resolveMeasuredAgent(ctx, project, { type: "bug" }, "builder")).toBeNull();
  });

  it("routes reviewers by review task rules", () => {
    const ctx = fakeCtx({ rules: [{ task: "review", model: "codex/gpt-codex" }] });
    const review = resolveMeasuredAgent(ctx, project, { type: "feature" }, "reviewer");
    expect(review).toMatchObject({ provider: "codex", model: "gpt-codex" });
  });
});

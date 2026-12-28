import type { ModelDataPolicy, ModelTraining, ProviderInfo } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  modelLimitKey,
  routeTask,
  TASK_ROUTING_MIN_SAMPLE,
  type TaskRouterHealth,
} from "../src/services/providers/task-router";

/**
 * The pure task router: filters (may-train block, health benches, per-model limits, the
 * role's `read_only` capability) before any score is read, then orders rules first, measured
 * 30-day outcomes second (small samples labelled and ranked last) and the role default last.
 */

const policy = (training: ModelTraining): ModelDataPolicy => ({
  training,
  retention: "unknown",
  source: "https://example.com/terms",
  checkedAt: "2026-01-01",
});

const provider = (
  id: string,
  opts: {
    readOnly?: boolean;
    models: Array<{ id: string; training?: ModelTraining; isDefault?: boolean }>;
  },
): ProviderInfo =>
  ({
    id,
    displayName: id,
    // The real capability shape has many required flags; only `read_only` matters here.
    capabilities: { readOnly: opts.readOnly },
    models: opts.models.map((m) => ({
      id: m.id,
      label: m.id,
      efforts: [],
      dataPolicy: policy(m.training ?? "no-train"),
      isDefault: m.isDefault,
    })),
  }) as unknown as ProviderInfo;

const providers: ProviderInfo[] = [
  provider("claude", {
    models: [{ id: "claude-strong", training: "no-train", isDefault: true }],
  }),
  provider("openai", {
    models: [
      { id: "gpt-may-train", training: "may-train" },
      { id: "gpt-strong", isDefault: true },
    ],
  }),
  provider("free", {
    readOnly: true,
    models: [{ id: "free-small", isDefault: true }],
  }),
];

const NOW = Date.parse("2026-07-01T12:00:00.000Z");

const row = (providerId: string, model: string | null, finished: number, accepted: number) => ({
  agent: { provider: providerId, model },
  finished,
  accepted,
  sentBack: finished - accepted,
  failed: 0,
  reviseRounds: 0,
  projectIds: ["p1"],
});

const benched = (targets: Array<{ provider: string; model: string | null }>): TaskRouterHealth => ({
  isBenched: (target) => targets.some((t) => modelLimitKey(t) === modelLimitKey(target)),
});

const settings = (overrides: Partial<{ enabled: boolean; source: "rules" | "measured" }> = {}) => ({
  enabled: true,
  rules: [],
  source: "rules" as const,
  ...overrides,
});

describe("routeTask", () => {
  it("routes nothing when taskRouting is off", () => {
    const picks = routeTask({
      task: "debug",
      role: "builder",
      settings: {
        ...settings({ enabled: false }),
        rules: [{ task: "debug", model: "claude/claude-strong" }],
      },
      providers,
      measured: [row("claude", "claude-strong", 30, 30)],
    });
    expect(picks).toEqual([]);
  });

  it("puts explicit taskRouting rules first, in the saved order, within their size limit", () => {
    const picks = routeTask({
      task: "rename",
      role: "builder",
      settings: {
        ...settings(),
        rules: [
          { task: "rename", model: "free/free-small" },
          { task: "rename", model: "claude/claude-strong" },
        ],
      },
      providers,
    });
    expect(picks.map((p) => `${p.provider}/${p.model}`)).toEqual([
      "free/free-small",
      "claude/claude-strong",
    ]);
    expect(picks[0]).toMatchObject({ source: "rules" });
  });

  it("skips a rule whose request is over its maxInputTokens", () => {
    const picks = routeTask({
      task: "debug",
      role: "builder",
      settings: {
        ...settings(),
        rules: [{ task: "debug", model: "free/free-small", maxInputTokens: 100 }],
      },
      providers,
      inputTokens: 500,
    });
    expect(picks).toEqual([]);
  });

  it("blocks a may-train model for a project that blocks training, before any score is read", () => {
    const scores = [row("openai", "gpt-may-train", 30, 30)];
    const picks = routeTask({
      task: "debug",
      role: "builder",
      settings: settings({ source: "measured" }),
      providers,
      blocksTraining: true,
      measured: scores,
    });
    expect(picks.map((p) => p.model)).not.toContain("gpt-may-train");
  });

  it("skips a benched model", () => {
    const picks = routeTask({
      task: "debug",
      role: "builder",
      settings: settings({ source: "measured" }),
      providers,
      health: benched([{ provider: "claude", model: "claude-strong" }]),
      measured: [row("claude", "claude-strong", 30, 30), row("openai", "gpt-strong", 20, 10)],
    });
    expect(picks.map((p) => p.model)).toEqual(["gpt-strong"]);
  });

  it("skips a target whose usage limit has not reset, provider-wide and per model", () => {
    const limited = {
      [modelLimitKey({ provider: "claude", model: null })]: "2026-07-01T13:00:00.000Z",
      [modelLimitKey({ provider: "openai", model: "gpt-strong" })]: "2026-07-01T14:00:00.000Z",
    };
    const picks = routeTask({
      task: "debug",
      role: "builder",
      settings: settings({ source: "measured" }),
      providers,
      limited,
      now: NOW,
      measured: [
        row("claude", "claude-strong", 30, 30),
        row("openai", "gpt-strong", 20, 10),
        row("free", "free-small", 10, 5),
      ],
    });
    expect(picks.map((p) => p.model)).toEqual(["free-small"]);
  });

  it("serves a read-only role only from providers that enforce read_only natively", () => {
    const picks = routeTask({
      task: "review",
      role: "reviewer",
      settings: settings({ source: "measured" }),
      providers,
      readOnly: true,
      measured: [row("claude", "claude-strong", 30, 30), row("free", "free-small", 10, 5)],
    });
    expect(picks.map((p) => p.provider)).toEqual(["free"]);
  });

  it("ranks measured outcomes by accepted rate, then accepted, then finished", () => {
    const picks = routeTask({
      task: "debug",
      role: "builder",
      settings: settings({ source: "measured" }),
      providers,
      measured: [
        row("openai", "gpt-strong", 20, 10), // 50%
        row("claude", "claude-strong", 30, 30), // 100%
        row("free", "free-small", 10, 6), // 60%
      ],
    });
    expect(picks.map((p) => p.model)).toEqual(["claude-strong", "free-small", "gpt-strong"]);
  });

  it("labels small samples and ranks them last, above nothing but the role default", () => {
    const picks = routeTask({
      task: "debug",
      role: "builder",
      settings: settings({ source: "measured" }),
      providers,
      roleDefault: { provider: "claude", model: "claude-strong" },
      measured: [
        row("free", "free-small", TASK_ROUTING_MIN_SAMPLE - 1, TASK_ROUTING_MIN_SAMPLE - 1), // small, 100%
        row("openai", "gpt-strong", TASK_ROUTING_MIN_SAMPLE, TASK_ROUTING_MIN_SAMPLE - 1), // adequate, 80%
      ],
    });
    expect(picks.map((p) => [p.model, p.smallSample ?? false])).toEqual([
      ["gpt-strong", false],
      ["free-small", true],
      ["claude-strong", false],
    ]);
    expect(picks[2]).toMatchObject({ source: "default" });
  });

  it("lets a model with no finished work fall through to the role default", () => {
    const picks = routeTask({
      task: "debug",
      role: "builder",
      settings: settings({ source: "measured" }),
      providers,
      roleDefault: { provider: "claude", model: "claude-strong" },
      measured: [row("openai", "gpt-strong", 0, 0)],
    });
    expect(picks).toEqual([
      {
        provider: "claude",
        model: "claude-strong",
        source: "default",
        why: expect.any(String),
      },
    ]);
  });

  it("keeps the rules-only source from ranking measured outcomes at all", () => {
    const picks = routeTask({
      task: "debug",
      role: "builder",
      settings: settings(),
      providers,
      measured: [row("claude", "claude-strong", 30, 30)],
      roleDefault: { provider: "openai", model: "gpt-strong" },
    });
    expect(picks.map((p) => [p.source, p.model])).toEqual([["default", "gpt-strong"]]);
  });

  it("never names the same target twice", () => {
    const picks = routeTask({
      task: "debug",
      role: "builder",
      settings: {
        ...settings({ source: "measured" }),
        rules: [{ task: "debug", model: "claude/claude-strong" }],
      },
      providers,
      measured: [row("claude", "claude-strong", 30, 30)],
      roleDefault: { provider: "claude", model: "claude-strong" },
    });
    expect(picks).toHaveLength(1);
    expect(picks[0]).toMatchObject({ source: "rules", provider: "claude" });
  });
});

import { describe, expect, it } from "vitest";
import {
  cacheSupportForKind,
  ModelCatalogSnapshot,
  ModelProviderCredential,
  ModelProviderModel,
  qualifiedModelId,
  RouterConfig,
  resolveTaskModel,
  Settings,
  splitQualifiedModelId,
  TaskModelChoice,
  TaskRoutingSettings,
} from "../src";

const router = {
  id: "my-router",
  name: "My Router",
  baseUrl: "https://router.example/v1",
  models: [{ id: "worker/Worker", label: "Worker" }],
  modelsAt: null,
  modelsError: null,
};

describe("model providers on the router rail", () => {
  it("extends a router with a wire shape, key source and cache facts, all optional", () => {
    // An existing settings file (no new fields) still parses, unchanged.
    expect(RouterConfig.parse(router)).toEqual(router);

    const saved = Settings.parse({
      providers: {
        routers: [
          {
            ...router,
            kind: "anthropic-native",
            authHeader: "x-api-key",
            credential: { type: "env", name: "MY_ROUTER_KEY" },
            enabled: true,
            local: false,
          },
        ],
      },
    });
    expect(saved.providers.routers[0]).toMatchObject({
      id: "my-router",
      kind: "anthropic-native",
      credential: { type: "env", name: "MY_ROUTER_KEY" },
    });
    expect(Settings.parse(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
  });

  it("keeps a key out of the saved shape: credentials are names or markers", () => {
    expect(ModelProviderCredential.safeParse({ type: "keychain" }).success).toBe(true);
    expect(ModelProviderCredential.safeParse({ type: "env", name: "A_KEY" }).success).toBe(true);
    expect(ModelProviderCredential.safeParse({ type: "plain", value: "sk-x" }).success).toBe(false);
    const parsed = RouterConfig.parse({ ...router, apiKey: "sk-should-never-survive" });
    expect(JSON.stringify(parsed)).not.toContain("sk-should-never-survive");
  });

  it("defaults the catalog and the task-routing shape", () => {
    const settings = Settings.parse({});
    expect(settings.providers.catalog).toEqual({
      url: "https://models.dev/api.json",
      ttlHours: 24,
    });
    expect(settings.providers.taskRouting).toEqual({
      enabled: false,
      rules: [],
      source: "rules",
    });
    expect(settings.providers.routers).toEqual([]);
  });

  it("states cache support per wire shape, from what each API reports", () => {
    expect(cacheSupportForKind("anthropic-native")).toEqual({
      reports: "cached-input-and-writes",
      controllable: true,
      ttlSeconds: 300,
    });
    expect(cacheSupportForKind("openai-compatible")).toEqual({
      reports: "cached-input",
      controllable: false,
      ttlSeconds: null,
    });
    expect(cacheSupportForKind("gemini-native")).toEqual({
      reports: "cached-input",
      controllable: false,
      ttlSeconds: null,
    });
  });

  it("routes a task only by an explicit rule, within its size limit", () => {
    const rules = [
      { task: "rename" as const, model: "cheap/small" },
      { task: "debug" as const, model: "strong/big", maxInputTokens: 1000 },
    ];
    expect(resolveTaskModel("rename", rules)).toBe("cheap/small");
    expect(resolveTaskModel("debug", rules, 500)).toBe("strong/big");
    expect(resolveTaskModel("debug", rules, 5000)).toBeUndefined();
    expect(resolveTaskModel("format", rules)).toBeUndefined();
  });

  it("carries a routing source and an Auto model choice, and round-trips", () => {
    const saved = Settings.parse({
      providers: {
        taskRouting: {
          enabled: true,
          source: "measured",
          rules: [{ task: "debug", model: "strong/big" }],
        },
      },
    });
    expect(saved.providers.taskRouting).toEqual({
      enabled: true,
      source: "measured",
      rules: [{ task: "debug", model: "strong/big" }],
    });
    expect(Settings.parse(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
    // A saved shape without a source keeps the rules-only default.
    expect(TaskRoutingSettings.parse({ enabled: true, rules: [] })).toEqual({
      enabled: true,
      rules: [],
      source: "rules",
    });
    // The Auto option and an explicit target are both model choices.
    expect(TaskModelChoice.parse({ auto: true })).toEqual({ auto: true });
    expect(TaskModelChoice.parse({ provider: "opencode", model: null })).toEqual({
      auto: false,
      provider: "opencode",
      model: null,
    });
    expect(TaskModelChoice.parse({ provider: "opencode", model: "m" })).toEqual({
      auto: false,
      provider: "opencode",
      model: "m",
    });
  });

  it("qualifies model ids with their provider, keeping the model's own slashes", () => {
    expect(qualifiedModelId("my-router", "worker/Worker")).toBe("my-router/worker/Worker");
    expect(splitQualifiedModelId("my-router/worker/Worker")).toEqual({
      provider: "my-router",
      model: "worker/Worker",
    });
    expect(splitQualifiedModelId("bare")).toBeNull();
    expect(ModelProviderModel.parse({ id: "m", contextWindow: 1000 })).toEqual({
      id: "m",
      contextWindow: 1000,
    });
  });

  it("parses a bounded catalog snapshot", () => {
    const snapshot = ModelCatalogSnapshot.parse({
      sourceUrl: "https://models.dev/api.json",
      fetchedAt: "2026-12-16T10:00:00.000Z",
      providers: [
        {
          id: "openai",
          name: "OpenAI",
          api: "https://api.openai.com/v1",
          env: ["OPENAI_API_KEY"],
          models: [{ id: "gpt-x", name: "GPT X", contextWindow: 128000, toolCall: true }],
        },
      ],
    });
    expect(snapshot.providers[0]?.models[0]).toMatchObject({ id: "gpt-x", toolCall: true });
  });
});

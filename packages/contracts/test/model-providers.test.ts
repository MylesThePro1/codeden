import { describe, expect, it } from "vitest";
import {
  cacheSupportForKind,
  ModelCatalogSnapshot,
  ModelProviderPreset,
  ModelProviderPresets,
  ModelProviderSecretKey,
  modelProviderSecretKey,
  qualifiedModelId,
  resolveTaskModel,
  Settings,
  splitQualifiedModelId,
} from "../src";

const preset = {
  id: "my-router" as const,
  name: "My Router",
  kind: "openai-compatible" as const,
  baseUrl: "https://router.example/v1",
  authHeader: "authorization-bearer" as const,
  credential: { type: "env" as const, name: "MY_ROUTER_KEY" },
  enabled: true,
  local: false,
  models: [{ id: "worker/Worker", label: "Worker" }],
};

describe("model provider presets", () => {
  it("round-trips through settings, defaults filled in", () => {
    const settings = Settings.parse({ providers: { presets: { "my-router": preset } } });
    const saved = settings.providers.presets["my-router"];
    expect(saved).toEqual({
      ...preset,
      models: [{ id: "worker/Worker", label: "Worker" }],
      cacheSupport: { reports: "none", controllable: false, ttlSeconds: null },
    });
    expect(Settings.parse(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
    expect(settings.providers.catalog).toEqual({
      url: "https://models.dev/api.json",
      ttlHours: 24,
    });
    expect(Settings.parse({}).providers.presets).toEqual({});
  });

  it("keeps a key out of the parsed preset: there is no field for it", () => {
    const parsed = ModelProviderPreset.parse({
      ...preset,
      apiKey: "sk-should-never-survive",
      credential: { type: "keychain" },
    });
    expect(parsed.credential).toEqual({ type: "keychain" });
    expect(JSON.stringify(parsed)).not.toContain("sk-should-never-survive");
  });

  it("names one keychain account per preset, never a value", () => {
    expect(modelProviderSecretKey("my-router")).toBe("modelProvider.my-router.apiKey");
    expect(ModelProviderSecretKey.parse("modelProvider.my-router.apiKey")).toBe(
      "modelProvider.my-router.apiKey",
    );
    expect(ModelProviderSecretKey.safeParse("modelProvider.My_Router.apiKey").success).toBe(false);
    expect(() => modelProviderSecretKey("Bad Id")).toThrow(/Invalid model provider id/);
  });

  it("refuses a record entry whose id differs from its key", () => {
    const parsed = ModelProviderPresets.safeParse({ other: preset });
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues[0]?.message).toMatch(/same id/);
  });

  it("qualifies model ids with their provider, keeping the model's own slashes", () => {
    expect(qualifiedModelId("my-router", "worker/Worker")).toBe("my-router/worker/Worker");
    expect(splitQualifiedModelId("my-router/worker/Worker")).toEqual({
      provider: "my-router",
      model: "worker/Worker",
    });
    expect(splitQualifiedModelId("bare")).toBeNull();
    expect(splitQualifiedModelId("/x")).toBeNull();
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
    expect(Settings.parse({}).providers.taskRouting).toEqual({ enabled: false, rules: [] });
  });

  it("rejects a malformed preset id or kind", () => {
    expect(ModelProviderPreset.safeParse({ ...preset, id: "Bad Id" }).success).toBe(false);
    expect(ModelProviderPreset.safeParse({ ...preset, kind: "openai" }).success).toBe(false);
    expect(ModelProviderPreset.safeParse({ ...preset, baseUrl: "not a url" }).success).toBe(false);
  });
});

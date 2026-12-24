import { describe, expect, it } from "vitest";
import { mcpTarget } from "../src/pi/items";
import {
  effortsOf,
  fallbackPiModels,
  freeStatusOf,
  modelId,
  modelInfoFromPi,
  piModelList,
  splitModelId,
} from "../src/pi/models";

const model = {
  id: "claude-sonnet-4",
  name: "Claude Sonnet 4",
  provider: "anthropic",
  reasoning: true,
  contextWindow: 200000,
};

describe("Pi models", () => {
  it("names models by provider and id, and splits them back", () => {
    expect(modelId(model)).toBe("anthropic/claude-sonnet-4");
    expect(splitModelId("anthropic/claude-sonnet-4")).toEqual({
      provider: "anthropic",
      modelId: "claude-sonnet-4",
    });
    // A model id may itself hold slashes (OpenRouter): only the first part is the provider.
    expect(splitModelId("openrouter/anthropic/claude")).toEqual({
      provider: "openrouter",
      modelId: "anthropic/claude",
    });
    expect(splitModelId("plain")).toEqual({ provider: "", modelId: "plain" });
  });

  it("lists the thinking levels a model really has", () => {
    expect(effortsOf({ reasoning: false })).toEqual([]);
    // No map: the standard levels; xhigh and max are opt-in and not claimed.
    expect(effortsOf({ reasoning: true })).toEqual(["minimal", "low", "medium", "high"]);
    // A map hides what it maps to null, and shows what it gives a value.
    expect(
      effortsOf({
        reasoning: true,
        thinkingLevelMap: { off: "none", minimal: null, low: "low", high: "high", xhigh: "xhigh" },
      }),
    ).toEqual(["low", "high", "xhigh"]);
  });

  it("maps a model to ModelInfo with its context window", () => {
    expect(modelInfoFromPi({ ...model, input: ["text", "image"] }, true)).toMatchObject({
      id: "anthropic/claude-sonnet-4",
      label: "Claude Sonnet 4",
      description: "anthropic",
      isDefault: true,
      contextWindow: 200000,
      efforts: ["minimal", "low", "medium", "high"],
    });
  });

  it("marks Google's free-tier models free although Pi lists their paid price", () => {
    const cost = { input: 1.5, output: 7.5 };
    const google = (id: string) => modelInfoFromPi({ id, provider: "google", cost }).free;
    expect(google("gemini-helium")).toBe(true);
    expect(google("gemini-4-carbon")).toBe(false);
  });

  it("puts the default model first and drops duplicates", () => {
    const other = { id: "gpt", provider: "openai" };
    expect(piModelList([other, model], model).map((m) => m.id)).toEqual([
      "anthropic/claude-sonnet-4",
      "openai/gpt",
    ]);
    expect(piModelList([model, model]).map((m) => m.id)).toEqual(["anthropic/claude-sonnet-4"]);
  });

  it("keeps a fallback entry that leaves the model to Pi's config", () => {
    expect(fallbackPiModels("discovery failed")[0]).toMatchObject({
      id: "default",
      isDefault: true,
      description: expect.stringContaining("discovery failed"),
    });
  });

  it("recognises MCP tool names, including sanitized server names", () => {
    expect(mcpTarget("mcp__codeden__finish", ["codeden"])).toEqual({
      server: "codeden",
      tool: "finish",
    });
    expect(mcpTarget("mcp__github_tools__create_issue", ["github-tools"])).toEqual({
      server: "github-tools",
      tool: "create_issue",
    });
    expect(mcpTarget("bash", ["codeden"])).toBeUndefined();
  });

  it("reads free status from Pi's price, and leaves it unknown without one", () => {
    const go = { id: "subq-savant-1.4-free", provider: "opencode-go" };
    expect(freeStatusOf({ cost: { input: 0, output: 0, cacheRead: 0 } })).toBe(true);
    expect(freeStatusOf({ cost: { input: 0.1, output: 0.2 } })).toBe(false);
    expect(freeStatusOf({ cost: { output: 0.2 } })).toBe(false);
    expect(freeStatusOf({})).toBeUndefined();
    expect(freeStatusOf({ cost: { cacheRead: 0 } })).toBeUndefined();
    expect(modelInfoFromPi({ ...go, cost: { input: 0, output: 0 } }).free).toBe(true);
    expect(modelInfoFromPi(go)).not.toHaveProperty("free");
  });
});

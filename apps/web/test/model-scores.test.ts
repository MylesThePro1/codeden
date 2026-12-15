import { FactoryTuning, type ProviderInfo } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  dropModelPatch,
  isSmallSample,
  SMALL_SAMPLE,
} from "../src/components/orchestration/model-scores";

/**
 * Dropping a weak model from a project's choices (#35): the patch built from the saved
 * tuning for the existing Agents settings. Only the matching role's explicit choices go.
 */

const providers = [
  {
    id: "claude",
    models: [{ id: "opus", resolvedId: "claude-opus-4-5", label: "Opus" }],
  },
  { id: "codex", models: [{ id: "gpt-5.5", label: "GPT-5.5" }] },
] as unknown as ProviderInfo[];

const tuning = FactoryTuning.parse({
  builderProvider: "codex",
  builderModel: "gpt-5.5",
  docsBuilderProvider: "codex",
  docsBuilderModel: "gpt-5.5",
  builderModels: [
    { provider: "codex", model: "gpt-5.5" },
    { provider: "claude", model: "claude-opus-4-5" },
  ],
  reviewerProvider: "claude",
  reviewerModel: "opus",
  reviewerModels: [{ provider: "codex", model: "gpt-5.5" }],
});

describe("dropping a model from choices (#35)", () => {
  it("clears the builder's chosen and docs models and removes its fallback entries", () => {
    expect(
      dropModelPatch(tuning, "builder", { provider: "codex", model: "gpt-5.5" }, providers),
    ).toEqual({
      builderModel: null,
      docsBuilderModel: null,
      builderModels: [{ provider: "claude", model: "claude-opus-4-5" }],
    });
  });

  it("matches a chosen alias by the full id its sessions report", () => {
    expect(
      dropModelPatch(
        tuning,
        "reviewer",
        { provider: "claude", model: "claude-opus-4-5" },
        providers,
      ),
    ).toEqual({ reviewerModel: null });
  });

  it("removes only the reviewer's fallback entries and leaves the builder choices alone", () => {
    expect(
      dropModelPatch(tuning, "reviewer", { provider: "codex", model: "gpt-5.5" }, providers),
    ).toEqual({ reviewerModels: [] });
  });

  it("does nothing when the settings do not choose the model for that role", () => {
    // A model on another provider, a provider default (no model reported), and the right
    // model in the wrong role's primary choice are not a choice to drop here.
    expect(
      dropModelPatch(tuning, "reviewer", { provider: "codex", model: "gpt-9" }, providers),
    ).toBeNull();
    expect(
      dropModelPatch(tuning, "builder", { provider: "codex", model: null }, providers),
    ).toBeNull();
    expect(
      dropModelPatch(
        tuning,
        "builder",
        { provider: "claude", model: "claude-opus-4-5" },
        providers,
      ),
    ).toEqual({ builderModels: [{ provider: "codex", model: "gpt-5.5" }] });
  });

  it("labels rows under the small-sample threshold, and no-data rows not at all", () => {
    const row = (finished: number) => ({
      agent: null,
      finished,
      accepted: 0,
      sentBack: 0,
      failed: 0,
      reviseRounds: 0,
      projectIds: [],
    });
    expect(isSmallSample(row(0))).toBe(false);
    expect(isSmallSample(row(1))).toBe(true);
    expect(isSmallSample(row(SMALL_SAMPLE - 1))).toBe(true);
    expect(isSmallSample(row(SMALL_SAMPLE))).toBe(false);
  });
});

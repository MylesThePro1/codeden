import { ModelInfo, type ProviderInfo } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { factoryModelWarning } from "../src/components/factory/model-warning";

/** Only the fields the warning reads; the rest of ProviderInfo is not its business. */
const provider = (models: ProviderInfo["models"]) =>
  ({ id: "opencode", displayName: "OpenCode", models }) as unknown as ProviderInfo;

const live = ModelInfo.parse({ id: "live", label: "Live", free: true });

describe("Settings → Factory model warning", () => {
  it("flags a saved model the provider no longer lists", () => {
    expect(factoryModelWarning(provider([live]), "dead-model")).toContain(
      'doesn\'t list "dead-model"',
    );
  });

  it("does not flag an available one, and still flags a custom model that can't run for free", () => {
    // A custom model isn't called "missing", but the free-models-only rule still says it can't run.
    expect(factoryModelWarning(provider([live]), "dead-model", ["dead-model"])).toContain(
      "can't run now",
    );
    expect(factoryModelWarning(provider([live]), "live")).toBeNull();
    // Nothing listed yet (the runner still loading): nothing to judge.
    expect(factoryModelWarning(provider([]), "dead-model")).toBeNull();
  });

  it("flags a listed model that can't run now, with its fix", () => {
    const blocked = ModelInfo.parse({
      id: "blocked",
      label: "Blocked",
      unavailable: {
        reason: "OpenAI is not connected in OpenCode",
        fixCommand: "opencode auth login",
      },
    });
    expect(factoryModelWarning(provider([blocked]), "blocked")).toBe(
      "Blocked can't run now: OpenAI is not connected in OpenCode (run opencode auth login).",
    );
  });
});
